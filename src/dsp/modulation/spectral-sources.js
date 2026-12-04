/**
 * Spectral Modulation Sources (M6 Part E)
 *
 * Lightweight modulation descriptors derived directly from the active STFT
 * spectrum without executing any additional FFTs:
 * - Band Energy: LOW, MID, HIGH (configurable minHz/maxHz, 'relative' or 'absolute')
 * - Spectral Centroid: power-weighted frequency centroid, log-normalized to [0, 1]
 * - Spectral Flux: positive half-wave rectified magnitude change between frames
 * - Spectral Flatness: geometricMean(power) / arithmeticMean(power), silence-safe
 *
 * Strict efficiency & integrity guarantees:
 * - Lazy evaluation: computes ONLY descriptors requested by active routes/triggers.
 * - Single shared O(K) bin pass for Energy + Band Energy + Centroid + Flux + Flatness.
 * - Zero hot-path heap allocations, zero DOM/Web Audio dependencies.
 * - Explicit `estimateResources(config)` for Resource Analyzer integration.
 */

import { clamp, finiteOr } from '../core/math.js';

const F32 = Float32Array.BYTES_PER_ELEMENT;

export const SPECTRAL_MOD_SOURCE_IDS = Object.freeze([
  'bandLow',
  'bandMid',
  'bandHigh',
  'spectralCentroid',
  'spectralFlux',
  'spectralFlatness',
]);

export const SPECTRAL_MOD_INPUTS = Object.freeze(['inputA', 'inputB', 'output']);
export const BAND_ENERGY_MODES = Object.freeze(['relative', 'absolute']);

export function createDefaultSpectralSourcesConfig() {
  return {
    source: 'inputA',
    bandMode: 'relative',
    centroidLogScale: true,
    fluxSensitivity: 2.5,
    smoothingMs: 18,
    bands: {
      low: { minHz: 20, maxHz: 250 },
      mid: { minHz: 250, maxHz: 2500 },
      high: { minHz: 2500, maxHz: 16000 },
    },
  };
}

export class SpectralModulationSources {
  constructor(config = {}) {
    this.config = createDefaultSpectralSourcesConfig();
    this.numBins = 0;
    this.fftSize = 2048;
    this.sampleRate = 48000;
    this.coherentGain = 0.5;
    this.prevMag = new Float32Array(1);
    this.hasPrevMag = false;

    // Precomputed bin boundaries for the 3 bands
    this._bandBounds = new Int32Array(6); // [lowLo, lowHi, midLo, midHi, highLo, highHi]

    // Current raw & smoothed descriptor values in [0, 1]
    this.values = {
      bandLow: 0,
      bandMid: 0,
      bandHigh: 0,
      spectralCentroid: 0,
      spectralFlux: 0,
      spectralFlatness: 0,
    };

    // Cached post-FX descriptors for source === 'output' (consumed on next frame)
    this._outputValues = {
      bandLow: 0,
      bandMid: 0,
      bandHigh: 0,
      spectralCentroid: 0,
      spectralFlux: 0,
      spectralFlatness: 0,
    };

    this.configure(config);
  }

  configure(config = {}) {
    this.sampleRate = Number.isFinite(config.sampleRate) && config.sampleRate >= 8000 ? config.sampleRate : 48000;
    this.fftSize = Number.isFinite(config.fftSize) && config.fftSize >= 64 ? config.fftSize : 2048;
    this.coherentGain = Number.isFinite(config.coherentGain) && config.coherentGain > 0 ? config.coherentGain : 0.5;
    const nextBins = (this.fftSize >> 1) + 1;
    if (nextBins !== this.numBins) {
      this.numBins = nextBins;
      this.prevMag = new Float32Array(nextBins);
      this.hasPrevMag = false;
    }
    this._updateBandBounds();
  }

  _updateBandBounds() {
    const binHz = this.sampleRate / this.fftSize;
    const maxBin = Math.max(1, this.numBins - 1);
    const b = this.config.bands;
    const list = [b.low, b.mid, b.high];
    for (let i = 0; i < 3; i++) {
      const loHz = Math.min(list[i].minHz, list[i].maxHz);
      const hiHz = Math.max(list[i].minHz, list[i].maxHz);
      const kLo = clamp(Math.floor(loHz / binHz), 1, maxBin);
      const kHi = clamp(Math.ceil(hiHz / binHz), kLo, maxBin);
      this._bandBounds[i * 2] = kLo;
      this._bandBounds[i * 2 + 1] = kHi;
    }
  }

  setParam(key, value) {
    switch (key) {
      case 'source':
        if (!SPECTRAL_MOD_INPUTS.includes(value)) return false;
        this.config.source = value;
        this.hasPrevMag = false;
        return true;
      case 'bandMode':
        if (!BAND_ENERGY_MODES.includes(value)) return false;
        this.config.bandMode = value;
        return true;
      case 'centroidLogScale':
        this.config.centroidLogScale = Boolean(value);
        return true;
      case 'fluxSensitivity':
        if (typeof value !== 'number' || !Number.isFinite(value)) return false;
        this.config.fluxSensitivity = clamp(value, 0.1, 10.0);
        return true;
      case 'smoothingMs':
        if (typeof value !== 'number' || !Number.isFinite(value)) return false;
        this.config.smoothingMs = clamp(value, 0, 500);
        return true;
      default:
        return false;
    }
  }

  setBandRange(bandName, minHz, maxHz) {
    if (!this.config.bands[bandName]) return false;
    if (typeof minHz !== 'number' || typeof maxHz !== 'number' || !Number.isFinite(minHz) || !Number.isFinite(maxHz)) {
      return false;
    }
    const lo = clamp(Math.min(minHz, maxHz), 20, 22000);
    const hi = clamp(Math.max(minHz, maxHz), lo + 10, 24000);
    this.config.bands[bandName].minHz = lo;
    this.config.bands[bandName].maxHz = hi;
    this._updateBandBounds();
    return true;
  }

  reset() {
    this.prevMag.fill(0);
    this.hasPrevMag = false;
    for (let i = 0; i < SPECTRAL_MOD_SOURCE_IDS.length; i++) {
      const id = SPECTRAL_MOD_SOURCE_IDS[i];
      this.values[id] = 0;
      this._outputValues[id] = 0;
    }
  }

  /**
   * Evaluates requested spectral descriptors in a single shared O(K) pass.
   * `activeMask`: bitmask of needed descriptors:
   *   bit 0 (1): bandLow
   *   bit 1 (2): bandMid
   *   bit 2 (4): bandHigh
   *   bit 3 (8): spectralCentroid
   *   bit 4 (16): spectralFlux
   *   bit 5 (32): spectralFlatness
   * If `activeMask === 0`, performs ZERO work.
   */
  evaluateFrame(frame, dtSeconds, activeMask, targetStore = null) {
    if (!frame || activeMask === 0) return;

    const dst = targetStore || this.values;
    // If configured for 'output' and we are in pre-FX evaluation, copy cached post-FX values
    if (!targetStore && this.config.source === 'output') {
      dst.bandLow = this._outputValues.bandLow;
      dst.bandMid = this._outputValues.bandMid;
      dst.bandHigh = this._outputValues.bandHigh;
      dst.spectralCentroid = this._outputValues.spectralCentroid;
      dst.spectralFlux = this._outputValues.spectralFlux;
      dst.spectralFlatness = this._outputValues.spectralFlatness;
      return;
    }

    let magL = frame.magL;
    let magR = frame.magR;
    let isStereo = true;
    if (!targetStore && this.config.source === 'inputB') {
      if (!frame.sidechain || !frame.sidechain.valid) {
        dst.bandLow = 0;
        dst.bandMid = 0;
        dst.bandHigh = 0;
        dst.spectralCentroid = 0;
        dst.spectralFlux = 0;
        dst.spectralFlatness = 0;
        return;
      }
      magL = frame.sidechain.mag;
      magR = null;
      isStereo = false;
    }

    const numBins = frame.numBins;
    const lastBin = numBins - 1;
    const binHz = this.sampleRate / this.fftSize;
    const normScale = this.fftSize * this.coherentGain * 0.5;
    const invNorm = normScale > 1e-9 ? 1.0 / normScale : 1.0;

    const needBands = (activeMask & 7) !== 0;
    const needCentroid = (activeMask & 8) !== 0;
    const needFlux = (activeMask & 16) !== 0;
    const needFlatness = (activeMask & 32) !== 0;

    const lowLo = this._bandBounds[0];
    const lowHi = this._bandBounds[1];
    const midLo = this._bandBounds[2];
    const midHi = this._bandBounds[3];
    const highLo = this._bandBounds[4];
    const highHi = this._bandBounds[5];
    const prevMag = this.prevMag;
    const hasPrev = this.hasPrevMag;

    let totalPower = 0;
    let lowPower = 0;
    let midPower = 0;
    let highPower = 0;
    let weightedFreqSum = 0;
    let fluxSum = 0;
    let logPowerSum = 0;
    let flatBins = 0;

    for (let k = 1; k < lastBin; k++) {
      const mL = magL[k] * invNorm;
      const mag = isStereo && magR ? Math.sqrt(0.5 * (mL * mL + (magR[k] * invNorm) * (magR[k] * invNorm))) : mL;
      const pwr = mag * mag;
      totalPower += pwr;

      if (needBands) {
        if (k >= lowLo && k <= lowHi) lowPower += pwr;
        if (k >= midLo && k <= midHi) midPower += pwr;
        if (k >= highLo && k <= highHi) highPower += pwr;
      }
      if (needCentroid) {
        weightedFreqSum += k * binHz * pwr;
      }
      if (needFlux) {
        if (hasPrev) {
          const diff = mag - prevMag[k];
          if (diff > 0) fluxSum += diff;
        }
        prevMag[k] = mag;
      }
      if (needFlatness) {
        logPowerSum += Math.log(pwr + 1e-12);
        flatBins++;
      }
    }
    if (needFlux) {
      this.hasPrevMag = true;
    }

    const alpha =
      this.config.smoothingMs > 0.1 && dtSeconds > 0
        ? Math.exp(-dtSeconds / (this.config.smoothingMs * 0.001))
        : 0;
    const oneMinusA = 1.0 - alpha;

    const isSilence = totalPower <= 1e-10;

    if (needBands) {
      let rawLow = 0;
      let rawMid = 0;
      let rawHigh = 0;
      if (!isSilence) {
        if (this.config.bandMode === 'relative') {
          const invTot = 1.0 / (totalPower + 1e-12);
          rawLow = clamp(lowPower * invTot, 0, 1);
          rawMid = clamp(midPower * invTot, 0, 1);
          rawHigh = clamp(highPower * invTot, 0, 1);
        } else {
          rawLow = clamp(Math.sqrt(lowPower), 0, 1);
          rawMid = clamp(Math.sqrt(midPower), 0, 1);
          rawHigh = clamp(Math.sqrt(highPower), 0, 1);
        }
      }
      dst.bandLow = dst.bandLow * alpha + rawLow * oneMinusA;
      dst.bandMid = dst.bandMid * alpha + rawMid * oneMinusA;
      dst.bandHigh = dst.bandHigh * alpha + rawHigh * oneMinusA;
    }

    if (needCentroid) {
      let rawCentroid = 0;
      if (!isSilence) {
        const centroidHz = weightedFreqSum / (totalPower + 1e-12);
        const nyquist = this.sampleRate * 0.5;
        if (this.config.centroidLogScale) {
          const minLog = Math.log2(40);
          const maxLog = Math.log2(Math.max(80, nyquist));
          rawCentroid = clamp((Math.log2(Math.max(40, centroidHz)) - minLog) / (maxLog - minLog), 0, 1);
        } else {
          rawCentroid = clamp(centroidHz / nyquist, 0, 1);
        }
      }
      dst.spectralCentroid = dst.spectralCentroid * alpha + rawCentroid * oneMinusA;
    }

    if (needFlux) {
      const invCount = 1.0 / Math.max(1, lastBin - 1);
      const rawFlux = clamp(fluxSum * invCount * 16.0 * this.config.fluxSensitivity, 0, 1);
      dst.spectralFlux = dst.spectralFlux * alpha + rawFlux * oneMinusA;
    }

    if (needFlatness) {
      let rawFlat = 0;
      if (!isSilence && flatBins > 0) {
        const arithMean = totalPower / flatBins;
        const geomMean = Math.exp(logPowerSum / flatBins);
        rawFlat = arithMean > 1e-12 ? clamp(geomMean / arithMean, 0, 1) : 0;
      }
      dst.spectralFlatness = dst.spectralFlatness * alpha + rawFlat * oneMinusA;
    }
  }

  captureOutputFrame(frame, dtSeconds, activeMask) {
    if (this.config.source !== 'output' || activeMask === 0) return;
    this.evaluateFrame(frame, dtSeconds, activeMask, this._outputValues);
  }

  getValue(id) {
    return Object.prototype.hasOwnProperty.call(this.values, id) ? this.values[id] : 0;
  }

  needsSidechain(activeMask) {
    return activeMask !== 0 && this.config.source === 'inputB';
  }

  resetConfigToDefaults() {
    this.config = createDefaultSpectralSourcesConfig();
    this._updateBandBounds();
    this.reset();
  }

  exportConfig() {
    return {
      source: this.config.source,
      bandMode: this.config.bandMode,
      centroidLogScale: this.config.centroidLogScale,
      fluxSensitivity: this.config.fluxSensitivity,
      smoothingMs: this.config.smoothingMs,
      bands: {
        low: { ...this.config.bands.low },
        mid: { ...this.config.bands.mid },
        high: { ...this.config.bands.high },
      },
    };
  }

  importConfig(cfg) {
    if (!cfg || typeof cfg !== 'object') return;
    if (cfg.source !== undefined) this.setParam('source', cfg.source);
    if (cfg.bandMode !== undefined) this.setParam('bandMode', cfg.bandMode);
    if (cfg.centroidLogScale !== undefined) this.setParam('centroidLogScale', cfg.centroidLogScale);
    if (cfg.fluxSensitivity !== undefined) this.setParam('fluxSensitivity', cfg.fluxSensitivity);
    if (cfg.smoothingMs !== undefined) this.setParam('smoothingMs', cfg.smoothingMs);
    if (cfg.bands && typeof cfg.bands === 'object') {
      for (const name of ['low', 'mid', 'high']) {
        if (cfg.bands[name]) {
          this.setBandRange(name, cfg.bands[name].minHz, cfg.bands[name].maxHz);
        }
      }
    }
  }

  static estimateResources(config) {
    const fftSize = config && config.fftSize ? config.fftSize : 2048;
    const numBins = (fftSize >> 1) + 1;
    const prevMagBytes = numBins * F32;
    const bandBoundsBytes = 6 * Int32Array.BYTES_PER_ELEMENT;
    return {
      prevMagBytes,
      bandBoundsBytes,
      totalBytes: prevMagBytes + bandBoundsBytes,
      complexityClass: 'O(K) shared single-pass (lazy)',
    };
  }
}
