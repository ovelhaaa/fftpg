/**
 * Dual Musical Step Sequencer Engine (M6 Part I)
 *
 * Two independent 16-step modulation sequencers (`seq1`, `seq2`):
 * - Driven strictly by GlobalTransport (zero wall-clock timers)
 * - Divisions: 1/4, 1/8, 1/16, 1/32 (straight, dotted, triplet)
 * - Directions: 'forward', 'reverse', 'pingPong', 'random', 'brownian'
 * - Per-step: { value, enabled, probability, glide }
 * - Independent deterministic xorshift32 PRNG per sequencer
 * - Skip policies: 'hold', 'zero', 'skip' (cycle duration preserved)
 * - Swing (P1): pair-preserving timing offset with zero cumulative drift
 * - Zero hot-path allocations, zero DOM/Web Audio dependencies.
 */

import { clamp, finiteOr } from '../core/math.js';
import { stepXorshift32 } from '../core/prng.js';
import { isValidMusicalDivision, divisionToBeats } from './transport.js';

export const STEP_SEQ_COUNT = 2;
export const STEP_SEQ_MAX_STEPS = 16;
export const STEP_SEQ_IDS = Object.freeze(['seq1', 'seq2']);

export const STEP_SEQ_DIRECTIONS = Object.freeze([
  'forward',
  'reverse',
  'pingPong',
  'random',
  'brownian',
]);

export const STEP_SEQ_SKIP_POLICIES = Object.freeze(['hold', 'zero', 'skip']);

const DEFAULT_SEQ_SEEDS = Object.freeze([0x41c64e6d, 0x9b05688c]);

export function createDefaultSteps(count = STEP_SEQ_MAX_STEPS) {
  const steps = [];
  for (let i = 0; i < count; i++) {
    steps.push({
      value: (i % 4) / 3.0,
      enabled: true,
      probability: 1.0,
      glide: 0.0,
    });
  }
  return steps;
}

export function createDefaultStepSequencerConfig(index = 0) {
  return {
    id: STEP_SEQ_IDS[index] || `seq${index + 1}`,
    enabled: false,
    division: '1/16',
    length: 8,
    direction: 'forward',
    skipPolicy: 'hold',
    swing: 0.0, // [0, 0.5]: 0 = straight 50/50, 0.5 = 75/25 pair
    globalGlide: 0.0,
    seed: DEFAULT_SEQ_SEEDS[index % DEFAULT_SEQ_SEEDS.length],
    steps: createDefaultSteps(STEP_SEQ_MAX_STEPS),
  };
}

/**
 * Computes pair-preserving swung step index and fractional progress within that step
 * from absolute musical `beatPosition` and `stepBeats`.
 * Total duration of every pair of steps is strictly `2 * stepBeats` (zero drift).
 * Optional `out` object avoids heap allocations in the STFT hot path.
 */
export function evaluateSwungStepClock(beatPosition, stepBeats, swing, out = null) {
  const target = out || { tickIndex: 0, phaseInStep: 0 };
  if (stepBeats <= 0 || beatPosition < 0) {
    target.tickIndex = 0;
    target.phaseInStep = 0;
    return target;
  }
  const s = clamp(swing, 0, 0.5);
  const pairBeats = 2.0 * stepBeats;
  const pairIndex = Math.floor(beatPosition / pairBeats);
  const posInPair = beatPosition - pairIndex * pairBeats;
  const firstDur = stepBeats * (1.0 + s); // [stepBeats, 1.5 * stepBeats]
  const secondDur = pairBeats - firstDur; // [stepBeats, 0.5 * stepBeats]

  if (posInPair < firstDur) {
    target.tickIndex = pairIndex * 2;
    target.phaseInStep = firstDur > 1e-9 ? posInPair / firstDur : 0;
    return target;
  }
  target.tickIndex = pairIndex * 2 + 1;
  target.phaseInStep = secondDur > 1e-9 ? (posInPair - firstDur) / secondDur : 0;
  return target;
}

export class StepSequencerEngine {
  constructor() {
    this.sequencers = [];
    for (let i = 0; i < STEP_SEQ_COUNT; i++) {
      const cfg = createDefaultStepSequencerConfig(i);
      this.sequencers.push({
        index: i,
        id: cfg.id,
        config: cfg,
        rngState: cfg.seed,
        lastTickIndex: -1,
        currentStepIndex: 0,
        pingPongDir: 1,
        prevStepValue: 0,
        targetStepValue: cfg.steps[0].value,
        currentValue: 0,
        stepTriggeredThisFrame: false,
        _clockScratch: { tickIndex: 0, phaseInStep: 0 },
      });
    }
  }

  getSequencer(idOrIndex) {
    if (typeof idOrIndex === 'number') return this.sequencers[idOrIndex] || null;
    for (let i = 0; i < STEP_SEQ_COUNT; i++) {
      if (this.sequencers[i].id === idOrIndex) return this.sequencers[i];
    }
    return null;
  }

  setParam(idOrIndex, key, value) {
    const seq = this.getSequencer(idOrIndex);
    if (!seq) return false;
    const cfg = seq.config;
    switch (key) {
      case 'enabled':
        cfg.enabled = Boolean(value);
        return true;
      case 'division':
        if (!isValidMusicalDivision(value)) return false;
        cfg.division = value;
        return true;
      case 'length':
        if (typeof value !== 'number' || !Number.isFinite(value)) return false;
        cfg.length = clamp(Math.round(value), 1, STEP_SEQ_MAX_STEPS);
        return true;
      case 'direction':
        if (!STEP_SEQ_DIRECTIONS.includes(value)) return false;
        cfg.direction = value;
        return true;
      case 'skipPolicy':
        if (!STEP_SEQ_SKIP_POLICIES.includes(value)) return false;
        cfg.skipPolicy = value;
        return true;
      case 'swing':
        if (typeof value !== 'number' || !Number.isFinite(value)) return false;
        cfg.swing = clamp(value, 0, 0.5);
        return true;
      case 'globalGlide':
        if (typeof value !== 'number' || !Number.isFinite(value)) return false;
        cfg.globalGlide = clamp(value, 0, 1);
        return true;
      case 'seed':
        if (typeof value !== 'number' || !Number.isFinite(value)) return false;
        cfg.seed = (Math.floor(Math.abs(value)) >>> 0) || DEFAULT_SEQ_SEEDS[seq.index];
        seq.rngState = cfg.seed;
        return true;
      default:
        return false;
    }
  }

  setStep(idOrIndex, stepIndex, patch) {
    const seq = this.getSequencer(idOrIndex);
    if (!seq || stepIndex < 0 || stepIndex >= STEP_SEQ_MAX_STEPS || !patch) return false;
    const st = seq.config.steps[stepIndex];
    if (patch.value !== undefined && Number.isFinite(patch.value)) {
      st.value = clamp(patch.value, 0, 1);
    }
    if (patch.enabled !== undefined) st.enabled = Boolean(patch.enabled);
    if (patch.probability !== undefined && Number.isFinite(patch.probability)) {
      st.probability = clamp(patch.probability, 0, 1);
    }
    if (patch.glide !== undefined && Number.isFinite(patch.glide)) {
      st.glide = clamp(patch.glide, 0, 1);
    }
    return true;
  }

  resetSequencer(idOrIndex) {
    const seq = this.getSequencer(idOrIndex);
    if (!seq) return false;
    seq.rngState = (seq.config.seed >>> 0) || DEFAULT_SEQ_SEEDS[seq.index];
    seq.lastTickIndex = -1;
    seq.currentStepIndex = seq.config.direction === 'reverse' ? seq.config.length - 1 : 0;
    seq.pingPongDir = 1;
    seq.prevStepValue = seq.config.steps[0].value;
    seq.targetStepValue = seq.config.steps[0].value;
    seq.currentValue = seq.config.enabled ? seq.targetStepValue : 0;
    seq.stepTriggeredThisFrame = false;
    return true;
  }

  resetAll() {
    for (let i = 0; i < STEP_SEQ_COUNT; i++) {
      this.resetSequencer(i);
    }
  }

  _advanceStepIndex(seq, tickIndex) {
    const cfg = seq.config;
    const len = cfg.length;
    if (len <= 1) return 0;

    if (cfg.direction === 'forward') {
      return tickIndex % len;
    }
    if (cfg.direction === 'reverse') {
      return (len - 1) - (tickIndex % len);
    }
    if (cfg.direction === 'pingPong') {
      const period = 2 * (len - 1);
      const pos = tickIndex % period;
      return pos < len ? pos : period - pos;
    }
    if (cfg.direction === 'random') {
      seq.rngState = stepXorshift32(seq.rngState);
      return (seq.rngState >>> 0) % len;
    }
    // brownian
    seq.rngState = stepXorshift32(seq.rngState);
    const r = (seq.rngState >>> 0) % 3; // 0: -1, 1: 0, 2: +1
    const delta = r - 1;
    return (seq.currentStepIndex + delta + len) % len;
  }

  /**
   * Advances both step sequencers according to GlobalTransport. Zero heap allocations.
   */
  step(transport) {
    const playing = transport ? transport.playing : true;
    const beatPos = transport ? transport.beatPosition : 0;
    const tsNum = transport ? transport.timeSignatureNumerator : 4;
    const tsDen = transport ? transport.timeSignatureDenominator : 4;

    for (let i = 0; i < STEP_SEQ_COUNT; i++) {
      const seq = this.sequencers[i];
      const cfg = seq.config;
      seq.stepTriggeredThisFrame = false;

      if (!cfg.enabled) {
        seq.currentValue = 0;
        continue;
      }

      const stepBeats = divisionToBeats(cfg.division, tsNum, tsDen);
      const clock = evaluateSwungStepClock(beatPos, stepBeats, cfg.swing, seq._clockScratch);

      if (playing && clock.tickIndex !== seq.lastTickIndex) {
        // Handle backward transport jumps (restart / resyncPhase) cleanly instead of advancing forward
        if (seq.lastTickIndex >= 0 && clock.tickIndex < seq.lastTickIndex) {
          seq.lastTickIndex = clock.tickIndex - 1;
        }
        const ticksToStep =
          seq.lastTickIndex < 0 ? 1 : clamp(clock.tickIndex - seq.lastTickIndex, 1, 16);
        const startTick = seq.lastTickIndex < 0 ? clock.tickIndex : seq.lastTickIndex + 1;

        for (let t = 0; t < ticksToStep; t++) {
          const tick = startTick + t;
          let nextIdx = this._advanceStepIndex(seq, tick);
          if (cfg.skipPolicy === 'skip' && !cfg.steps[nextIdx].enabled) {
            for (let probe = 1; probe < cfg.length; probe++) {
              const cand =
                cfg.direction === 'reverse'
                  ? (nextIdx - probe + cfg.length) % cfg.length
                  : (nextIdx + probe) % cfg.length;
              if (cfg.steps[cand].enabled) {
                nextIdx = cand;
                break;
              }
            }
          }
          seq.currentStepIndex = nextIdx;
          const st = cfg.steps[nextIdx];

          let fires = st.enabled;
          if (fires && st.probability < 0.9999) {
            seq.rngState = stepXorshift32(seq.rngState);
            const u = (seq.rngState >>> 0) / 4294967296;
            fires = u <= st.probability;
          }

          seq.prevStepValue = seq.currentValue;
          if (fires) {
            seq.targetStepValue = st.value;
            seq.stepTriggeredThisFrame = true;
          } else if (cfg.skipPolicy === 'zero') {
            seq.targetStepValue = 0;
          }
        }
        seq.lastTickIndex = clock.tickIndex;
      }

      // Glide interpolation within step without altering step timing
      const st = cfg.steps[seq.currentStepIndex];
      const effGlide = clamp(Math.max(cfg.globalGlide, st.glide), 0, 1);
      if (effGlide <= 1e-4) {
        seq.currentValue = seq.targetStepValue;
      } else {
        const u = clamp(clock.phaseInStep / Math.max(1e-4, effGlide), 0, 1);
        const smoothU = u * u * (3.0 - 2.0 * u);
        seq.currentValue = seq.prevStepValue + (seq.targetStepValue - seq.prevStepValue) * smoothU;
      }
    }
  }

  getValue(idOrIndex) {
    const seq = this.getSequencer(idOrIndex);
    return seq ? seq.currentValue : 0;
  }

  didTriggerStep(idOrIndex) {
    const seq = this.getSequencer(idOrIndex);
    return seq ? seq.stepTriggeredThisFrame : false;
  }

  resetConfigToDefaults() {
    for (let i = 0; i < STEP_SEQ_COUNT; i++) {
      this.sequencers[i].config = createDefaultStepSequencerConfig(i);
    }
    this.resetAll();
  }

  exportConfig() {
    return this.sequencers.map((s) => ({
      id: s.config.id,
      enabled: s.config.enabled,
      division: s.config.division,
      length: s.config.length,
      direction: s.config.direction,
      skipPolicy: s.config.skipPolicy,
      swing: s.config.swing,
      globalGlide: s.config.globalGlide,
      seed: s.config.seed,
      steps: s.config.steps.map((st) => ({ ...st })),
    }));
  }

  importConfig(configs) {
    if (!Array.isArray(configs)) return;
    for (let i = 0; i < configs.length; i++) {
      const src = configs[i];
      if (!src || typeof src !== 'object') continue;
      const target = typeof src.id === 'string' ? this.getSequencer(src.id) : this.sequencers[i];
      if (!target) continue;
      for (const k of ['enabled', 'division', 'length', 'direction', 'skipPolicy', 'swing', 'globalGlide', 'seed']) {
        if (src[k] !== undefined) this.setParam(target.index, k, src[k]);
      }
      if (Array.isArray(src.steps)) {
        for (let st = 0; st < Math.min(STEP_SEQ_MAX_STEPS, src.steps.length); st++) {
          this.setStep(target.index, st, src.steps[st]);
        }
      }
    }
  }
}
