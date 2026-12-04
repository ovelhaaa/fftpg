/**
 * Dual Envelope Follower Engine (M6 Part D)
 *
 * Two independent dynamic envelope followers (`env1`, `env2`):
 * - Sources: 'inputA', 'inputB', 'output', 'aL', 'aR'
 * - Detectors: 'peak', 'rms', 'spectralEnergy' (reuses STFT spectrum, zero extra FFT)
 * - Stereo modes: 'linkedMax', 'linkedRms', 'left', 'right'
 * - Time-constant Attack (1..2000 ms) & Release (5..10000 ms): alpha = exp(-dt / tau)
 * - Sensitivity, Threshold with hysteresis gate, Output range [outMin, outMax], Curve, Invert
 * - Output-derived envelope feeds the NEXT control frame (no circular dependency)
 * - Zero hot-path allocations, zero DOM/Web Audio dependencies.
 */

import { clamp, finiteOr } from '../core/math.js';

export const ENV_COUNT = 2;
export const ENV_IDS = Object.freeze(['env1', 'env2']);

export const ENV_SOURCES = Object.freeze(['inputA', 'inputB', 'output', 'aL', 'aR']);
export const ENV_DETECTORS = Object.freeze(['peak', 'rms', 'spectralEnergy']);
export const ENV_STEREO_MODES = Object.freeze(['linkedMax', 'linkedRms', 'left', 'right']);
export const ENV_CURVES = Object.freeze(['linear', 'exponential', 'logarithmic', 'smoothstep']);

export function createDefaultEnvelopeConfig(index = 0) {
  return {
    id: ENV_IDS[index] || `env${index + 1}`,
    enabled: false,
    source: index === 0 ? 'inputA' : 'inputB',
    detector: 'rms',
    stereoMode: 'linkedRms',
    attackMs: 12,
    releaseMs: 160,
    sensitivity: 1.5,
    threshold: 0.01,
    hysteresis: 0.005,
    outMin: 0.0,
    outMax: 1.0,
    curve: 'linear',
    invert: false,
    bandMinHz: 20,
    bandMaxHz: 20000,
  };
}

function applyCurve01(u, curve) {
  const x = clamp(u, 0, 1);
  if (curve === 'exponential') return x * x;
  if (curve === 'logarithmic') return Math.sqrt(x);
  if (curve === 'smoothstep') return x * x * (3.0 - 2.0 * x);
  return x;
}

export class EnvelopeFollowerEngine {
  constructor() {
    this.envelopes = [];
    for (let i = 0; i < ENV_COUNT; i++) {
      this.envelopes.push({
        index: i,
        id: ENV_IDS[i],
        config: createDefaultEnvelopeConfig(i),
        envState: 0,
        gateOpen: false,
        currentValue: 0,
        // Cached previous-frame output metrics (avoids circular dependency for source='output')
        prevOutputPeakL: 0,
        prevOutputPeakR: 0,
        prevOutputRmsL: 0,
        prevOutputRmsR: 0,
        prevOutputSpectralEnergy: 0,
      });
    }
  }

  getEnvelope(idOrIndex) {
    if (typeof idOrIndex === 'number') return this.envelopes[idOrIndex] || null;
    for (let i = 0; i < ENV_COUNT; i++) {
      if (this.envelopes[i].id === idOrIndex) return this.envelopes[i];
    }
    return null;
  }

  setParam(idOrIndex, key, value) {
    const env = this.getEnvelope(idOrIndex);
    if (!env) return false;
    const cfg = env.config;
    switch (key) {
      case 'enabled':
        cfg.enabled = Boolean(value);
        return true;
      case 'source':
        if (!ENV_SOURCES.includes(value)) return false;
        cfg.source = value;
        return true;
      case 'detector':
        if (!ENV_DETECTORS.includes(value)) return false;
        cfg.detector = value;
        return true;
      case 'stereoMode':
        if (!ENV_STEREO_MODES.includes(value)) return false;
        cfg.stereoMode = value;
        return true;
      case 'attackMs':
        if (typeof value !== 'number' || !Number.isFinite(value)) return false;
        cfg.attackMs = clamp(value, 1.0, 2000.0);
        return true;
      case 'releaseMs':
        if (typeof value !== 'number' || !Number.isFinite(value)) return false;
        cfg.releaseMs = clamp(value, 5.0, 10000.0);
        return true;
      case 'sensitivity':
        if (typeof value !== 'number' || !Number.isFinite(value)) return false;
        cfg.sensitivity = clamp(value, 0.1, 8.0);
        return true;
      case 'threshold':
        if (typeof value !== 'number' || !Number.isFinite(value)) return false;
        cfg.threshold = clamp(value, 0, 1.0);
        return true;
      case 'hysteresis':
        if (typeof value !== 'number' || !Number.isFinite(value)) return false;
        cfg.hysteresis = clamp(value, 0, 0.5);
        return true;
      case 'outMin':
        if (typeof value !== 'number' || !Number.isFinite(value)) return false;
        cfg.outMin = clamp(value, 0, 1);
        return true;
      case 'outMax':
        if (typeof value !== 'number' || !Number.isFinite(value)) return false;
        cfg.outMax = clamp(value, 0, 1);
        return true;
      case 'curve':
        if (!ENV_CURVES.includes(value)) return false;
        cfg.curve = value;
        return true;
      case 'invert':
        cfg.invert = Boolean(value);
        return true;
      case 'bandMinHz':
        if (typeof value !== 'number' || !Number.isFinite(value)) return false;
        cfg.bandMinHz = clamp(value, 20, 20000);
        return true;
      case 'bandMaxHz':
        if (typeof value !== 'number' || !Number.isFinite(value)) return false;
        cfg.bandMaxHz = clamp(value, 20, 24000);
        return true;
      default:
        return false;
    }
  }

  needsSidechain() {
    for (let i = 0; i < ENV_COUNT; i++) {
      const cfg = this.envelopes[i].config;
      if (cfg.enabled && cfg.source === 'inputB' && cfg.detector === 'spectralEnergy') {
        return true;
      }
    }
    return false;
  }

  resetAll() {
    for (let i = 0; i < ENV_COUNT; i++) {
      const env = this.envelopes[i];
      env.envState = 0;
      env.gateOpen = false;
      env.currentValue = 0;
      env.prevOutputPeakL = 0;
      env.prevOutputPeakR = 0;
      env.prevOutputRmsL = 0;
      env.prevOutputRmsR = 0;
      env.prevOutputSpectralEnergy = 0;
    }
  }

  /**
   * Computes spectral energy in [minHz, maxHz] from an already-computed polar STFT frame.
   */
  _computeSpectralEnergy(magL, magR, isStereo, numBins, sampleRate, fftSize, coherentGain, cfg) {
    const binHz = sampleRate / fftSize;
    const minHz = Math.min(cfg.bandMinHz, cfg.bandMaxHz);
    const maxHz = Math.max(cfg.bandMinHz, cfg.bandMaxHz);
    const kStart = clamp(Math.floor(minHz / binHz), 1, numBins - 2);
    const kEnd = clamp(Math.ceil(maxHz / binHz), kStart, numBins - 1);
    const normScale = fftSize * (coherentGain > 0 ? coherentGain : 0.5) * 0.5;
    const invNormSq = normScale > 1e-9 ? 1.0 / (normScale * normScale) : 1.0;

    let sumL = 0;
    let sumR = 0;
    for (let k = kStart; k <= kEnd; k++) {
      const mL = magL[k];
      sumL += mL * mL;
      if (isStereo && magR) {
        const mR = magR[k];
        sumR += mR * mR;
      }
    }
    const eL = Math.sqrt(sumL * invNormSq);
    if (!isStereo || !magR) return eL;
    const eR = Math.sqrt(sumR * invNormSq);
    if (cfg.stereoMode === 'left') return eL;
    if (cfg.stereoMode === 'right') return eR;
    if (cfg.stereoMode === 'linkedMax') return eL > eR ? eL : eR;
    return Math.sqrt(0.5 * (eL * eL + eR * eR));
  }

  /**
   * Captures post-FX output energy at the END of a frame so `source === 'output'`
   * drives modulation on the NEXT frame cleanly without circular dependency.
   */
  captureOutputFrame(frame, outPeakL, outPeakR, outRmsL, outRmsR) {
    for (let i = 0; i < ENV_COUNT; i++) {
      const env = this.envelopes[i];
      if (!env.config.enabled || env.config.source !== 'output') continue;
      env.prevOutputPeakL = outPeakL;
      env.prevOutputPeakR = outPeakR;
      env.prevOutputRmsL = outRmsL;
      env.prevOutputRmsR = outRmsR;
      if (env.config.detector === 'spectralEnergy' && frame) {
        env.prevOutputSpectralEnergy = this._computeSpectralEnergy(
          frame.magL,
          frame.magR,
          true,
          frame.numBins,
          frame.sampleRate,
          frame.fftSize,
          frame.coherentGain,
          env.config
        );
      }
    }
  }

  /**
   * Evaluates all enabled envelope followers for the current control interval `dtSeconds`.
   * `metrics` is a pre-allocated plain object with time-domain peak/rms for A and B.
   * Strictly zero heap allocations.
   */
  step(dtSeconds, metrics, frame) {
    const safeDt = Number.isFinite(dtSeconds) && dtSeconds > 0 ? dtSeconds : 0.01;

    for (let i = 0; i < ENV_COUNT; i++) {
      const env = this.envelopes[i];
      const cfg = env.config;
      if (!cfg.enabled) {
        env.envState = 0;
        env.gateOpen = false;
        env.currentValue = 0;
        continue;
      }

      let detected = 0;
      if (cfg.detector === 'spectralEnergy' && frame) {
        if (cfg.source === 'output') {
          detected = env.prevOutputSpectralEnergy;
        } else if (cfg.source === 'inputB') {
          if (frame.sidechain && frame.sidechain.valid) {
            detected = this._computeSpectralEnergy(
              frame.sidechain.mag,
              null,
              false,
              frame.numBins,
              frame.sampleRate,
              frame.fftSize,
              frame.coherentGain,
              cfg
            );
          }
        } else if (cfg.source === 'aL') {
          detected = this._computeSpectralEnergy(
            frame.magL,
            null,
            false,
            frame.numBins,
            frame.sampleRate,
            frame.fftSize,
            frame.coherentGain,
            cfg
          );
        } else if (cfg.source === 'aR') {
          detected = this._computeSpectralEnergy(
            frame.magR,
            null,
            false,
            frame.numBins,
            frame.sampleRate,
            frame.fftSize,
            frame.coherentGain,
            cfg
          );
        } else {
          detected = this._computeSpectralEnergy(
            frame.magL,
            frame.magR,
            true,
            frame.numBins,
            frame.sampleRate,
            frame.fftSize,
            frame.coherentGain,
            cfg
          );
        }
      } else if (metrics) {
        const isPeak = cfg.detector === 'peak';
        if (cfg.source === 'inputB') {
          detected = isPeak ? metrics.scPeak : metrics.scRms;
        } else if (cfg.source === 'aL') {
          detected = isPeak ? metrics.inPeakL : metrics.inRmsL;
        } else if (cfg.source === 'aR') {
          detected = isPeak ? metrics.inPeakR : metrics.inRmsR;
        } else if (cfg.source === 'output') {
          const vL = isPeak ? env.prevOutputPeakL : env.prevOutputRmsL;
          const vR = isPeak ? env.prevOutputPeakR : env.prevOutputRmsR;
          if (cfg.stereoMode === 'left') detected = vL;
          else if (cfg.stereoMode === 'right') detected = vR;
          else if (cfg.stereoMode === 'linkedMax') detected = vL > vR ? vL : vR;
          else detected = Math.sqrt(0.5 * (vL * vL + vR * vR));
        } else {
          // inputA
          const vL = isPeak ? metrics.inPeakL : metrics.inRmsL;
          const vR = isPeak ? metrics.inPeakR : metrics.inRmsR;
          if (cfg.stereoMode === 'left') detected = vL;
          else if (cfg.stereoMode === 'right') detected = vR;
          else if (cfg.stereoMode === 'linkedMax') detected = vL > vR ? vL : vR;
          else detected = Math.sqrt(0.5 * (vL * vL + vR * vR));
        }
      }

      // Hysteresis gate to prevent background noise floor from holding modulation open
      const openThresh = cfg.threshold;
      const closeThresh = Math.max(0, cfg.threshold - cfg.hysteresis);
      if (env.gateOpen) {
        if (detected < closeThresh) env.gateOpen = false;
      } else if (detected >= openThresh) {
        env.gateOpen = true;
      }

      const gatedLevel = env.gateOpen
        ? Math.max(0, detected - closeThresh) * cfg.sensitivity
        : 0;
      const target = clamp(gatedLevel, 0, 1);

      // Time-constant attack/release smoothing: alpha = exp(-dt / tau)
      const tauSec = target > env.envState ? cfg.attackMs * 0.001 : cfg.releaseMs * 0.001;
      const alpha = Math.exp(-safeDt / Math.max(1e-4, tauSec));
      env.envState = env.envState * alpha + target * (1.0 - alpha);

      let shaped = applyCurve01(env.envState, cfg.curve);
      if (cfg.invert) shaped = 1.0 - shaped;
      env.currentValue = clamp(cfg.outMin + shaped * (cfg.outMax - cfg.outMin), 0, 1);
    }
  }

  getValue(idOrIndex) {
    const env = this.getEnvelope(idOrIndex);
    return env ? env.currentValue : 0;
  }

  resetConfigToDefaults() {
    for (let i = 0; i < ENV_COUNT; i++) {
      Object.assign(this.envelopes[i].config, createDefaultEnvelopeConfig(i));
    }
    this.resetAll();
  }

  exportConfig() {
    return this.envelopes.map((e) => ({ ...e.config }));
  }

  importConfig(configs) {
    if (!Array.isArray(configs)) return;
    for (let i = 0; i < configs.length; i++) {
      const src = configs[i];
      if (!src || typeof src !== 'object') continue;
      const target = typeof src.id === 'string' ? this.getEnvelope(src.id) : this.envelopes[i];
      if (!target) continue;
      const keys = Object.keys(src);
      for (let k = 0; k < keys.length; k++) {
        this.setParam(target.index, keys[k], src[keys[k]]);
      }
    }
  }
}
