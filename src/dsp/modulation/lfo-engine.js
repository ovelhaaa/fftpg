/**
 * 4-Channel Deterministic LFO Engine (M6 Part C)
 *
 * Independent LFOs (`lfo1` .. `lfo4`) with:
 * - 11 mathematically defined waveforms:
 *   sine, triangle, square, sawUp, sawDown, sampleHold, smoothRandom, pulse,
 *   expRise, expFall, staircase
 * - Rate modes: 'free' (0.01..20 Hz), 'sync' (GlobalTransport BPM + musical division), 'oneShot'
 * - Phase offset (0..360 deg), bipolar [-1, +1] & unipolar [0, 1] polarity
 * - Reset modes: freeRunning, transportStart, trigger, noteEvent, manual
 * - Optional smoothing (0 = crisp rhythmic steps)
 * - Independent per-LFO deterministic xorshift32 PRNG (enabling LFO 2 never alters LFO 1)
 * - Zero hot-path allocations, zero DOM/Web Audio dependencies.
 */

import { clamp, finiteOr, TWO_PI } from '../core/math.js';
import { stepXorshift32 } from '../core/prng.js';
import {
  MUSICAL_DIVISIONS,
  isValidMusicalDivision,
  divisionToBeats,
} from './transport.js';

export const LFO_COUNT = 4;
export const LFO_IDS = Object.freeze(['lfo1', 'lfo2', 'lfo3', 'lfo4']);

export const LFO_WAVEFORMS = Object.freeze([
  'sine',
  'triangle',
  'square',
  'sawUp',
  'sawDown',
  'sampleHold',
  'smoothRandom',
  'pulse',
  'expRise',
  'expFall',
  'staircase',
]);

export const LFO_RATE_MODES = Object.freeze(['free', 'sync', 'oneShot']);
export const LFO_POLARITIES = Object.freeze(['bipolar', 'unipolar']);
export const LFO_ONE_SHOT_END_BEHAVIORS = Object.freeze(['hold', 'returnRest']);
export const LFO_RESET_MODES = Object.freeze([
  'freeRunning',
  'transportStart',
  'trigger',
  'noteEvent',
  'manual',
]);

const SMOOTH_WAVEFORMS = new Set(['sine', 'triangle']);

const DEFAULT_LFO_SEEDS = Object.freeze([
  0x13579bdf,
  0x2468ace1,
  0x5a3c7e91,
  0x7f1e3d5b,
]);

export function createDefaultLfoConfig(index = 0) {
  return {
    id: LFO_IDS[index] || `lfo${index + 1}`,
    enabled: false,
    waveform: 'sine',
    rateMode: 'sync',
    rateHz: 0.5,
    division: '1/4',
    phaseOffsetDeg: 0,
    pulseWidth: 0.5,
    depth: 1.0,
    offset: 0.0,
    polarity: 'bipolar',
    resetMode: 'freeRunning',
    oneShotEndBehavior: 'hold',
    smoothingMs: 0,
    seed: DEFAULT_LFO_SEEDS[index % DEFAULT_LFO_SEEDS.length],
  };
}

function nextLfoBipolarRandom(lfo) {
  lfo.rngState = stepXorshift32(lfo.rngState);
  return ((lfo.rngState >>> 0) / 4294967296) * 2.0 - 1.0;
}

function evaluateWaveformBipolar(waveform, phase01, lfo) {
  const p = phase01 - Math.floor(phase01);
  switch (waveform) {
    case 'sine':
      return Math.sin(p * TWO_PI);
    case 'triangle':
      if (p < 0.25) return p * 4.0;
      if (p < 0.75) return 2.0 - p * 4.0;
      return p * 4.0 - 4.0;
    case 'square':
      return p < 0.5 ? 1.0 : -1.0;
    case 'pulse': {
      const pw = clamp(lfo.config.pulseWidth, 0.05, 0.95);
      return p < pw ? 1.0 : -1.0;
    }
    case 'sawUp':
      return p * 2.0 - 1.0;
    case 'sawDown':
      return 1.0 - p * 2.0;
    case 'sampleHold':
      return lfo.shValue;
    case 'smoothRandom': {
      // Smoothstep cubic interpolation between deterministic cycle endpoints
      const t = p * p * (3.0 - 2.0 * p);
      return lfo.shPrev + (lfo.shNext - lfo.shPrev) * t;
    }
    case 'expRise': {
      const u = (Math.exp(3.0 * p) - 1.0) / (Math.exp(3.0) - 1.0);
      return u * 2.0 - 1.0;
    }
    case 'expFall': {
      const u = (Math.exp(3.0 * (1.0 - p)) - 1.0) / (Math.exp(3.0) - 1.0);
      return u * 2.0 - 1.0;
    }
    case 'staircase': {
      const steps = 4;
      const idx = Math.min(steps - 1, Math.floor(p * steps));
      return (idx / (steps - 1)) * 2.0 - 1.0;
    }
    default:
      return Math.sin(p * TWO_PI);
  }
}

export class LfoEngine {
  constructor() {
    this.lfos = [];
    for (let i = 0; i < LFO_COUNT; i++) {
      const cfg = createDefaultLfoConfig(i);
      const lfo = {
        index: i,
        id: cfg.id,
        config: cfg,
        effectiveRateHz: cfg.rateHz,
        effectiveDepth: cfg.depth,
        effectiveFreqHz: 0,
        syncRateLimited: false,
        phase: 0,
        lastSyncCycle: -1,
        rngState: cfg.seed,
        shValue: 0,
        shPrev: 0,
        shNext: 0,
        smoothedValue: 0,
        currentValue: 0,
        oneShotState: 'idle',
        oneShotActive: false,
        cycledThisStep: false,
      };
      this._initRandomState(lfo);
      this.lfos.push(lfo);
    }
  }

  resetEffectiveConfig() {
    for (let i = 0; i < LFO_COUNT; i++) {
      const lfo = this.lfos[i];
      lfo.effectiveRateHz = lfo.config.rateHz;
      lfo.effectiveDepth = lfo.config.depth;
    }
  }

  _initRandomState(lfo) {
    lfo.rngState = (lfo.config.seed >>> 0) || DEFAULT_LFO_SEEDS[lfo.index];
    lfo.shPrev = nextLfoBipolarRandom(lfo);
    lfo.shNext = nextLfoBipolarRandom(lfo);
    lfo.shValue = lfo.shPrev;
  }

  getLfo(idOrIndex) {
    if (typeof idOrIndex === 'number') {
      return this.lfos[idOrIndex] || null;
    }
    for (let i = 0; i < LFO_COUNT; i++) {
      if (this.lfos[i].id === idOrIndex) return this.lfos[i];
    }
    return null;
  }

  setParam(idOrIndex, key, value) {
    const lfo = this.getLfo(idOrIndex);
    if (!lfo) return false;
    const cfg = lfo.config;
    switch (key) {
      case 'enabled':
        cfg.enabled = Boolean(value);
        if (!cfg.enabled) {
          lfo.smoothedValue = 0;
          lfo.currentValue = 0;
          lfo.syncRateLimited = false;
          lfo.effectiveFreqHz = 0;
        }
        return true;
      case 'waveform':
        if (!LFO_WAVEFORMS.includes(value)) return false;
        cfg.waveform = value;
        return true;
      case 'rateMode':
        if (!LFO_RATE_MODES.includes(value)) return false;
        cfg.rateMode = value;
        if (value === 'oneShot') {
          lfo.oneShotState = 'idle';
          lfo.oneShotActive = false;
          lfo.phase = 0;
          lfo.smoothedValue = 0;
          lfo.currentValue = 0;
        }
        return true;
      case 'rateHz':
        if (typeof value !== 'number' || !Number.isFinite(value)) return false;
        cfg.rateHz = clamp(value, 0.01, 20.0);
        lfo.effectiveRateHz = cfg.rateHz;
        return true;
      case 'division':
        if (!isValidMusicalDivision(value)) return false;
        cfg.division = value;
        return true;
      case 'phaseOffsetDeg':
        if (typeof value !== 'number' || !Number.isFinite(value)) return false;
        cfg.phaseOffsetDeg = ((value % 360) + 360) % 360;
        return true;
      case 'pulseWidth':
        if (typeof value !== 'number' || !Number.isFinite(value)) return false;
        cfg.pulseWidth = clamp(value, 0.05, 0.95);
        return true;
      case 'depth':
        if (typeof value !== 'number' || !Number.isFinite(value)) return false;
        cfg.depth = clamp(value, 0, 1);
        lfo.effectiveDepth = cfg.depth;
        return true;
      case 'offset':
        if (typeof value !== 'number' || !Number.isFinite(value)) return false;
        cfg.offset = clamp(value, -1, 1);
        return true;
      case 'polarity':
        if (!LFO_POLARITIES.includes(value)) return false;
        cfg.polarity = value;
        return true;
      case 'resetMode':
        if (!LFO_RESET_MODES.includes(value)) return false;
        cfg.resetMode = value;
        return true;
      case 'oneShotEndBehavior':
        if (!LFO_ONE_SHOT_END_BEHAVIORS.includes(value)) return false;
        cfg.oneShotEndBehavior = value;
        return true;
      case 'smoothingMs':
        if (typeof value !== 'number' || !Number.isFinite(value)) return false;
        cfg.smoothingMs = clamp(value, 0, 500);
        return true;
      case 'seed':
        if (typeof value !== 'number' || !Number.isFinite(value)) return false;
        cfg.seed = (Math.floor(Math.abs(value)) >>> 0) || DEFAULT_LFO_SEEDS[lfo.index];
        this._initRandomState(lfo);
        return true;
      default:
        return false;
    }
  }

  resetLfo(idOrIndex, resetRandom = true) {
    const lfo = this.getLfo(idOrIndex);
    if (!lfo) return false;
    lfo.phase = 0;
    lfo.lastSyncCycle = -1;
    lfo.cycledThisStep = false;
    lfo.oneShotState = 'idle';
    lfo.oneShotActive = false;
    lfo.smoothedValue = 0;
    lfo.currentValue = 0;
    if (resetRandom) {
      this._initRandomState(lfo);
    }
    return true;
  }

  triggerLfo(idOrIndex) {
    const lfo = this.getLfo(idOrIndex);
    if (!lfo) return false;
    lfo.phase = 0;
    lfo.oneShotState = 'running';
    lfo.oneShotActive = true;
    lfo.shPrev = lfo.shNext;
    lfo.shNext = nextLfoBipolarRandom(lfo);
    lfo.shValue = lfo.shPrev;
    return true;
  }

  onTransportStart() {
    for (let i = 0; i < LFO_COUNT; i++) {
      const lfo = this.lfos[i];
      if (lfo.config.resetMode === 'transportStart') {
        this.resetLfo(i, true);
        if (lfo.config.rateMode === 'oneShot') {
          this.triggerLfo(i);
        }
      }
    }
  }

  onNoteEvent() {
    for (let i = 0; i < LFO_COUNT; i++) {
      const lfo = this.lfos[i];
      if (lfo.config.resetMode === 'noteEvent') {
        if (lfo.config.rateMode === 'oneShot') {
          this.triggerLfo(i);
        } else {
          this.resetLfo(i, false);
        }
      }
    }
  }

  resetAll() {
    for (let i = 0; i < LFO_COUNT; i++) {
      this.resetLfo(i, true);
    }
  }

  /**
   * Advances all enabled LFOs by `dtSeconds` and `deltaBeats` from GlobalTransport.
   * Strictly zero heap allocations.
   */
  step(dtSeconds, transport) {
    const safeDt = Number.isFinite(dtSeconds) && dtSeconds > 0 ? dtSeconds : 0;
    const playing = transport ? transport.playing : true;
    const beatPos = transport ? transport.beatPosition : 0;
    const deltaBeats = transport ? transport._lastDeltaBeats : 0;
    const tsNum = transport ? transport.timeSignatureNumerator : 4;
    const tsDen = transport ? transport.timeSignatureDenominator : 4;

    for (let i = 0; i < LFO_COUNT; i++) {
      const lfo = this.lfos[i];
      const cfg = lfo.config;
      lfo.cycledThisStep = false;

      if (!cfg.enabled) {
        lfo.smoothedValue = 0;
        lfo.currentValue = 0;
        lfo.syncRateLimited = false;
        lfo.effectiveFreqHz = 0;
        continue;
      }

      const phaseOffset = cfg.phaseOffsetDeg / 360.0;
      const effCfgRateHz = clamp(finiteOr(lfo.effectiveRateHz, cfg.rateHz), 0.01, 20.0);
      const effCfgDepth = clamp(finiteOr(lfo.effectiveDepth, cfg.depth), 0, 1);
      const maxNyquistFactor = SMOOTH_WAVEFORMS.has(cfg.waveform) ? 0.45 : 0.35;
      const maxControlRateHz = safeDt > 0 ? maxNyquistFactor / safeDt : 20.0;
      let evalPhase = lfo.phase + phaseOffset;
      let forceOneShotRest = false;

      if (cfg.rateMode === 'sync') {
        const divBeats = divisionToBeats(cfg.division, tsNum, tsDen);
        const rawPhaseDelta = playing && divBeats > 0 ? deltaBeats / divBeats : 0;
        const requestedFreqHz = safeDt > 0 ? rawPhaseDelta / safeDt : 0;
        const rateLimited = playing && safeDt > 0 && requestedFreqHz > maxControlRateHz;
        const effPhaseDelta = rateLimited ? maxControlRateHz * safeDt : rawPhaseDelta;
        lfo.syncRateLimited = rateLimited;
        lfo.effectiveFreqHz = rateLimited ? maxControlRateHz : requestedFreqHz;

        const prevFloor = Math.floor(lfo.phase);
        if (cfg.resetMode === 'transportStart' && playing && divBeats > 0 && !rateLimited) {
          // Locked to absolute musical beat position
          const targetPhase = beatPos / divBeats;
          const nextCycle = Math.floor(targetPhase);
          if (lfo.lastSyncCycle >= 0 && nextCycle > lfo.lastSyncCycle) {
            const steps = Math.min(8, nextCycle - lfo.lastSyncCycle);
            for (let s = 0; s < steps; s++) {
              lfo.shPrev = lfo.shNext;
              lfo.shNext = nextLfoBipolarRandom(lfo);
              lfo.shValue = lfo.shPrev;
            }
            lfo.cycledThisStep = true;
          }
          lfo.lastSyncCycle = nextCycle;
          lfo.phase = targetPhase;
        } else {
          lfo.phase += effPhaseDelta;
          const nextFloor = Math.floor(lfo.phase);
          if (nextFloor > prevFloor) {
            const steps = Math.min(8, nextFloor - prevFloor);
            for (let s = 0; s < steps; s++) {
              lfo.shPrev = lfo.shNext;
              lfo.shNext = nextLfoBipolarRandom(lfo);
              lfo.shValue = lfo.shPrev;
            }
            lfo.cycledThisStep = true;
          }
        }
        evalPhase = lfo.phase + phaseOffset;
      } else if (cfg.rateMode === 'oneShot') {
        if (lfo.oneShotState === 'idle') {
          lfo.effectiveFreqHz = 0;
          lfo.syncRateLimited = false;
          lfo.smoothedValue = 0;
          lfo.currentValue = 0;
          continue;
        }
        const effRateHz = Math.min(effCfgRateHz, maxControlRateHz);
        lfo.effectiveFreqHz = lfo.oneShotState === 'running' ? effRateHz : 0;
        lfo.syncRateLimited = false;
        if (lfo.oneShotState === 'running') {
          lfo.phase += effRateHz * safeDt;
          if (lfo.phase >= 1.0) {
            lfo.phase = 1.0;
            lfo.oneShotState = 'completed';
            lfo.oneShotActive = false;
            lfo.cycledThisStep = true;
          }
        }
        if (lfo.oneShotState === 'completed' && cfg.oneShotEndBehavior === 'returnRest') {
          forceOneShotRest = true;
        }
        // Clamp phase before phaseOffset so terminal value stays strictly at endpoint without wrapping to 0
        evalPhase = Math.min(0.999999, lfo.phase) + (lfo.phase >= 1.0 ? 0 : phaseOffset);
      } else {
        // Free-running Hz mode (respects Nyquist of control rate)
        const effRateHz = Math.min(effCfgRateHz, maxControlRateHz);
        lfo.effectiveFreqHz = effRateHz;
        lfo.syncRateLimited = effCfgRateHz > maxControlRateHz;
        const prevFloor = Math.floor(lfo.phase);
        lfo.phase += effRateHz * safeDt;
        const nextFloor = Math.floor(lfo.phase);
        if (nextFloor > prevFloor) {
          const steps = Math.min(8, nextFloor - prevFloor);
          for (let s = 0; s < steps; s++) {
            lfo.shPrev = lfo.shNext;
            lfo.shNext = nextLfoBipolarRandom(lfo);
            lfo.shValue = lfo.shPrev;
          }
          lfo.cycledThisStep = true;
        }
        evalPhase = lfo.phase + phaseOffset;
      }

      let rawOut = 0;
      if (!forceOneShotRest) {
        const rawBipolar = evaluateWaveformBipolar(cfg.waveform, evalPhase, lfo);
        rawOut = cfg.polarity === 'unipolar' ? 0.5 * (rawBipolar + 1.0) : rawBipolar;
        rawOut = rawOut * effCfgDepth + cfg.offset;
        rawOut = cfg.polarity === 'unipolar' ? clamp(rawOut, 0, 1) : clamp(rawOut, -1, 1);
      }

      if (cfg.smoothingMs > 0.1 && safeDt > 0) {
        const alpha = Math.exp(-safeDt / (cfg.smoothingMs * 0.001));
        lfo.smoothedValue = lfo.smoothedValue * alpha + rawOut * (1.0 - alpha);
        lfo.currentValue = lfo.smoothedValue;
      } else {
        lfo.smoothedValue = rawOut;
        lfo.currentValue = rawOut;
      }
    }
  }

  getValue(idOrIndex) {
    const lfo = this.getLfo(idOrIndex);
    return lfo ? lfo.currentValue : 0;
  }

  didCycle(idOrIndex) {
    const lfo = this.getLfo(idOrIndex);
    return lfo ? lfo.cycledThisStep : false;
  }

  resetConfigToDefaults() {
    for (let i = 0; i < LFO_COUNT; i++) {
      const lfo = this.lfos[i];
      Object.assign(lfo.config, createDefaultLfoConfig(i));
      lfo.effectiveRateHz = lfo.config.rateHz;
      lfo.effectiveDepth = lfo.config.depth;
      lfo.effectiveFreqHz = 0;
      lfo.syncRateLimited = false;
      this.resetLfo(i, true);
    }
  }

  exportConfig() {
    return this.lfos.map((l) => ({ ...l.config }));
  }

  importConfig(configs) {
    if (!Array.isArray(configs)) return;
    for (let i = 0; i < configs.length; i++) {
      const src = configs[i];
      if (!src || typeof src !== 'object') continue;
      const target = typeof src.id === 'string' ? this.getLfo(src.id) : this.lfos[i];
      if (!target) continue;
      const keys = Object.keys(src);
      for (let k = 0; k < keys.length; k++) {
        this.setParam(target.index, keys[k], src[keys[k]]);
      }
    }
  }
}
