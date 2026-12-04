/**
 * Spectral Memory Sequencer (M6 Part J, hardened in M6.1 Part C)
 *
 * Sequences references to Spectral Memory Bank slots (M1..M8) driven by GlobalTransport,
 * exposing a pre-allocated logical source `'memSeq'` through `SpectralSourceProvider`:
 * - Zero slot copying on steady steps; pre-allocated scratch for interrupted crossfades (A -> B -> C)
 * - Distinct transition modes:
 *   - 'step': discrete switch with short 12 ms anti-click microfade
 *   - 'crossfade': linear magnitude interpolation
 *   - 'magnitudeMorph': perceptual log-magnitude (geometric) interpolation
 *   - 'envelopeMorph': smoothed log-frequency spectral envelope extraction & timbral interpolation
 *   - 'hold': holds the currently latched memory slot/snapshot across ticks
 * - Separate descriptor fields: `sourceIdentity`, monotonic `contentRevision`,
 *   `transitionProgress`, `transitioning`, `phaseCompatible`
 * - Strict representation & phase compatibility: never fabricates phase during magnitude-only
 *   or crossfade transitions (`hasPhase = false`, `hasInstantFreq = false`)
 * - Never activates Sidechain B FFT unnecessarily
 * - Zero hot-path allocations, zero DOM/Web Audio dependencies.
 */

import { clamp, finiteOr } from '../core/math.js';
import { stepXorshift32 } from '../core/prng.js';
import { MEMORY_SLOT_IDS } from '../core/spectral-memory-bank.js';
import { isValidMusicalDivision, divisionToBeats } from './transport.js';

const F32 = Float32Array.BYTES_PER_ELEMENT;

export const MEM_SEQ_SOURCE_ID = 'memSeq';
export const MEM_SEQ_MAX_STEPS = 16;
export const MEM_SEQ_TRANSITION_MODES = Object.freeze([
  'step',
  'crossfade',
  'magnitudeMorph',
  'envelopeMorph',
  'hold',
]);
export const MEM_SEQ_EMPTY_POLICIES = Object.freeze(['hold', 'passthrough', 'skip']);
export const MEM_SEQ_DIRECTIONS = Object.freeze(['forward', 'reverse', 'pingPong', 'random']);

const MEM_SEQ_DEFAULT_SEED = 0x510e527f;

export function createDefaultMemorySequencerConfig() {
  const steps = [];
  for (let i = 0; i < MEM_SEQ_MAX_STEPS; i++) {
    steps.push({
      slotId: MEMORY_SLOT_IDS[i % MEMORY_SLOT_IDS.length],
      enabled: true,
      probability: 1.0,
    });
  }
  return {
    enabled: false,
    division: '1/4',
    length: 4,
    direction: 'forward',
    transitionMode: 'crossfade',
    crossfadeMs: 35,
    emptySlotPolicy: 'hold',
    seed: MEM_SEQ_DEFAULT_SEED,
    steps,
  };
}

/**
 * Extracts a smooth log-frequency spectral envelope into `outEnv` (zero allocations).
 */
function extractSmoothedLogEnvelope(mag, numBins, outEnv) {
  if (numBins <= 0) return;
  outEnv[0] = mag[0];
  let running = mag[0];
  for (let k = 1; k < numBins; k++) {
    // Wider smoothing window at higher frequencies to approximate log-band spectral envelope
    const alpha = clamp(0.45 + 0.48 * (k / numBins), 0.45, 0.94);
    running = running * alpha + mag[k] * (1.0 - alpha);
    outEnv[k] = running;
  }
  // Backward pass for zero-phase symmetric envelope smoothing
  running = outEnv[numBins - 1];
  for (let k = numBins - 2; k >= 1; k--) {
    const alpha = clamp(0.45 + 0.48 * (k / numBins), 0.45, 0.94);
    running = running * alpha + outEnv[k] * (1.0 - alpha);
    outEnv[k] = running;
  }
}

export class SpectralMemorySequencer {
  constructor(config = {}) {
    this.config = createDefaultMemorySequencerConfig();
    this.numBins = 0;
    this.sampleRate = 48000;
    this.hopSize = 512;

    this.rngState = this.config.seed;
    this.lastTickIndex = -1;
    this.currentStepIndex = 0;
    this.activeSlotId = null;
    this.prevSlotId = null;
    this.xfadeAlpha = 1.0; // 0 = from state, 1 = activeSlot
    this.stepTriggeredThisFrame = false;
    this.outputRevision = 0;
    this._contentRevision = 0;
    this._lastCurSlotRevision = -1;
    this._lastValidState = false;
    this._lastRenderedValid = false;
    this._lastRenderedStereo = false;
    this._lastRenderedRepresentation = 'magnitude';
    this._hasXfadeFromScratch = false;
    this._xfadeFromSilent = true;
    this._xfadeFromIsEnvelope = false;
    this._cachedSteadyEnvSlotId = null;
    this._cachedSteadyEnvSlotRev = -1;
    this._cachedSteadyEnvMode = null;

    // Pre-allocated crossfade & envelope scratch buffers (zero hot-path allocations)
    this.magL = new Float32Array(1);
    this.magR = new Float32Array(1);
    this.xfadeFromMagL = new Float32Array(1);
    this.xfadeFromMagR = new Float32Array(1);
    this.envScratchA = new Float32Array(1);
    this.envScratchB = new Float32Array(1);

    // Pre-allocated output descriptor consumed by SpectralSourceProvider
    this.outputDescriptor = {
      sourceId: MEM_SEQ_SOURCE_ID,
      sourceIdentity: 'memSeq:none',
      isLiveSidechain: false,
      available: false,
      valid: false,
      silent: true,
      revision: 0,
      contentRevision: 0,
      transitionProgress: 1.0,
      transitioning: false,
      phaseCompatible: false,
      representation: 'magnitude',
      channels: 1,
      hasPhase: false,
      hasInstantFreq: false,
      magnitude: null,
      magnitudeR: null,
      phase: null,
      phaseR: null,
      instantaneousFrequency: null,
      instantaneousFrequencyR: null,
    };

    this.configure(config);
  }

  configure(config = {}) {
    this.sampleRate = Number.isFinite(config.sampleRate) && config.sampleRate >= 8000 ? config.sampleRate : 48000;
    const fftSize = Number.isFinite(config.fftSize) && config.fftSize >= 64 ? config.fftSize : 2048;
    const overlap = Number.isFinite(config.overlap) && config.overlap >= 1 ? config.overlap : 4;
    this.hopSize = fftSize / overlap;
    const nextBins = (fftSize >> 1) + 1;
    if (nextBins !== this.numBins) {
      this.numBins = nextBins;
      this.magL = new Float32Array(nextBins);
      this.magR = new Float32Array(nextBins);
      this.xfadeFromMagL = new Float32Array(nextBins);
      this.xfadeFromMagR = new Float32Array(nextBins);
      this.envScratchA = new Float32Array(nextBins);
      this.envScratchB = new Float32Array(nextBins);
      this._hasXfadeFromScratch = false;
      this._xfadeFromIsEnvelope = false;
      this._cachedSteadyEnvSlotId = null;
      this._cachedSteadyEnvSlotRev = -1;
      this._cachedSteadyEnvMode = null;
    }
  }

  setParam(key, value) {
    const cfg = this.config;
    switch (key) {
      case 'enabled': {
        const next = Boolean(value);
        if (next !== cfg.enabled) {
          cfg.enabled = next;
          this._contentRevision++;
        }
        return true;
      }
      case 'division':
        if (!isValidMusicalDivision(value)) return false;
        cfg.division = value;
        return true;
      case 'length':
        if (typeof value !== 'number' || !Number.isFinite(value)) return false;
        cfg.length = clamp(Math.round(value), 1, MEM_SEQ_MAX_STEPS);
        return true;
      case 'direction':
        if (!MEM_SEQ_DIRECTIONS.includes(value)) return false;
        cfg.direction = value;
        return true;
      case 'transitionMode':
        if (!MEM_SEQ_TRANSITION_MODES.includes(value)) return false;
        if (cfg.transitionMode !== value) {
          cfg.transitionMode = value;
          this._cachedSteadyEnvSlotId = null;
          this._cachedSteadyEnvSlotRev = -1;
          this._cachedSteadyEnvMode = null;
          this._contentRevision++;
        }
        return true;
      case 'crossfadeMs':
        if (typeof value !== 'number' || !Number.isFinite(value)) return false;
        cfg.crossfadeMs = clamp(value, 0, 1000);
        return true;
      case 'emptySlotPolicy':
        if (!MEM_SEQ_EMPTY_POLICIES.includes(value)) return false;
        cfg.emptySlotPolicy = value;
        return true;
      case 'seed':
        if (typeof value !== 'number' || !Number.isFinite(value)) return false;
        cfg.seed = (Math.floor(Math.abs(value)) >>> 0) || MEM_SEQ_DEFAULT_SEED;
        this.rngState = cfg.seed;
        return true;
      default:
        return false;
    }
  }

  setStep(stepIndex, patch) {
    if (stepIndex < 0 || stepIndex >= MEM_SEQ_MAX_STEPS || !patch) return false;
    const st = this.config.steps[stepIndex];
    if (patch.slotId !== undefined) {
      if (patch.slotId === null || MEMORY_SLOT_IDS.includes(patch.slotId)) {
        st.slotId = patch.slotId;
      } else {
        return false;
      }
    }
    if (patch.enabled !== undefined) st.enabled = Boolean(patch.enabled);
    if (patch.probability !== undefined && Number.isFinite(patch.probability)) {
      st.probability = clamp(patch.probability, 0, 1);
    }
    return true;
  }

  reset() {
    this.rngState = (this.config.seed >>> 0) || MEM_SEQ_DEFAULT_SEED;
    this.lastTickIndex = -1;
    this.currentStepIndex = 0;
    this.activeSlotId = null;
    this.prevSlotId = null;
    this.xfadeAlpha = 1.0;
    this.stepTriggeredThisFrame = false;
    this._lastCurSlotRevision = -1;
    this._lastValidState = false;
    this._lastRenderedValid = false;
    this._lastRenderedRepresentation = 'magnitude';
    this._hasXfadeFromScratch = false;
    this._xfadeFromIsEnvelope = false;
    this._cachedSteadyEnvSlotId = null;
    this._cachedSteadyEnvSlotRev = -1;
    this._cachedSteadyEnvMode = null;
    this._contentRevision++;
    this.outputDescriptor.sourceIdentity = 'memSeq:none';
    this.outputDescriptor.contentRevision = this._contentRevision;
    this.outputDescriptor.revision = this._contentRevision;
    this.outputDescriptor.transitionProgress = 1.0;
    this.outputDescriptor.transitioning = false;
    this.outputDescriptor.phaseCompatible = false;
    this.outputDescriptor.available = false;
    this.outputDescriptor.valid = false;
    this.outputDescriptor.silent = true;
  }

  _resolveStepIndex(tickIndex) {
    const cfg = this.config;
    const len = cfg.length;
    if (len <= 1) return 0;
    if (cfg.direction === 'forward') return tickIndex % len;
    if (cfg.direction === 'reverse') return (len - 1) - (tickIndex % len);
    if (cfg.direction === 'pingPong') {
      const period = 2 * (len - 1);
      const pos = tickIndex % period;
      return pos < len ? pos : period - pos;
    }
    this.rngState = stepXorshift32(this.rngState);
    return (this.rngState >>> 0) % len;
  }

  _isSlotUsable(memoryBank, slotId) {
    if (!memoryBank || !slotId) return null;
    const slot = memoryBank.getSlot(slotId);
    if (!slot || !slot.occupied || !slot.valid) return null;
    return slot;
  }

  _extractSlotEnvelope(mag, isAlreadyEnvelope, numBins, outEnv) {
    if (isAlreadyEnvelope) {
      for (let k = 0; k < numBins; k++) {
        outEnv[k] = mag[k];
      }
    } else {
      extractSmoothedLogEnvelope(mag, numBins, outEnv);
    }
  }

  _captureCurrentOutputToScratch(memoryBank) {
    const K = this.numBins;
    if (this._hasXfadeFromScratch || (this.xfadeAlpha < 0.9999 && this._lastRenderedValid)) {
      this.xfadeFromMagL.set(this.magL);
      if (this._lastRenderedStereo) {
        this.xfadeFromMagR.set(this.magR);
      } else {
        this.xfadeFromMagR.set(this.magL);
      }
      this._hasXfadeFromScratch = true;
      this._xfadeFromSilent = false;
      this._xfadeFromIsEnvelope = this._lastRenderedRepresentation === 'envelope';
      return;
    }
    const prevLiveSlot = this._isSlotUsable(memoryBank, this.activeSlotId);
    if (prevLiveSlot) {
      const slotIsEnv = prevLiveSlot.representation === 'envelope';
      if (this.config.transitionMode === 'envelopeMorph') {
        this._extractSlotEnvelope(prevLiveSlot.mag, slotIsEnv, K, this.xfadeFromMagL);
        if (prevLiveSlot.channels === 2) {
          this._extractSlotEnvelope(prevLiveSlot.magR, slotIsEnv, K, this.xfadeFromMagR);
        } else {
          this.xfadeFromMagR.set(this.xfadeFromMagL);
        }
        this._xfadeFromIsEnvelope = true;
      } else {
        for (let k = 0; k < K; k++) {
          this.xfadeFromMagL[k] = prevLiveSlot.mag[k];
          this.xfadeFromMagR[k] = prevLiveSlot.channels === 2 ? prevLiveSlot.magR[k] : prevLiveSlot.mag[k];
        }
        this._xfadeFromIsEnvelope = slotIsEnv;
      }
      this._hasXfadeFromScratch = true;
      this._xfadeFromSilent = prevLiveSlot.silent;
    } else {
      this.xfadeFromMagL.fill(0);
      this.xfadeFromMagR.fill(0);
      this._hasXfadeFromScratch = false;
      this._xfadeFromSilent = true;
      this._xfadeFromIsEnvelope = false;
    }
  }

  _clearInvalidDescriptor(desc) {
    if (this._lastValidState) {
      this._contentRevision++;
      this._lastValidState = false;
    }
    this._lastRenderedValid = false;
    this._lastRenderedRepresentation = 'magnitude';
    this._hasXfadeFromScratch = false;
    this._xfadeFromIsEnvelope = false;
    desc.sourceIdentity = 'memSeq:none';
    desc.available = false;
    desc.valid = false;
    desc.silent = true;
    desc.contentRevision = this._contentRevision;
    desc.revision = this._contentRevision;
    desc.transitionProgress = 1.0;
    desc.transitioning = false;
    desc.phaseCompatible = false;
    desc.magnitude = null;
    desc.magnitudeR = null;
    desc.phase = null;
    desc.phaseR = null;
    desc.instantaneousFrequency = null;
    desc.instantaneousFrequencyR = null;
    return desc;
  }

  /**
   * Advances the Memory Sequencer on STFT frame boundary and updates `outputDescriptor` in-place.
   * Strictly zero heap allocations.
   */
  step(transport, memoryBank, dtSeconds) {
    this.stepTriggeredThisFrame = false;
    const desc = this.outputDescriptor;
    const cfg = this.config;

    if (!cfg.enabled || !memoryBank) {
      return this._clearInvalidDescriptor(desc);
    }

    const playing = transport ? transport.playing : true;
    const beatPos = transport ? transport.beatPosition : 0;
    const tsNum = transport ? transport.timeSignatureNumerator : 4;
    const tsDen = transport ? transport.timeSignatureDenominator : 4;
    const stepBeats = divisionToBeats(cfg.division, tsNum, tsDen);
    const tickIndex = stepBeats > 0 ? Math.floor(Math.max(0, beatPos) / stepBeats) : 0;

    if ((playing && tickIndex !== this.lastTickIndex) || this.lastTickIndex < 0) {
      if (this.lastTickIndex >= 0 && tickIndex < this.lastTickIndex) {
        this.lastTickIndex = tickIndex - 1;
      }
      const ticksToStep =
        this.lastTickIndex < 0 ? 1 : clamp(tickIndex - this.lastTickIndex, 1, 16);
      const startTick = this.lastTickIndex < 0 ? tickIndex : this.lastTickIndex + 1;

      for (let t = 0; t < ticksToStep; t++) {
        const curTick = startTick + t;
        let idx = this._resolveStepIndex(curTick);

        // Hold mode: keep holding the latched active slot once acquired
        if (cfg.transitionMode === 'hold' && this._isSlotUsable(memoryBank, this.activeSlotId)) {
          this.currentStepIndex = idx;
          continue;
        }

        let candidateSlotId = null;
        let probabilitySkipped = false;
        const maxProbes = cfg.emptySlotPolicy === 'skip' ? cfg.length : 1;
        const probeDir = cfg.direction === 'reverse' ? -1 : 1;

        for (let p = 0; p < maxProbes; p++) {
          const probeIdx = ((idx + p * probeDir) % cfg.length + cfg.length) % cfg.length;
          const st = cfg.steps[probeIdx];
          if (!st.enabled) continue;
          const usable = this._isSlotUsable(memoryBank, st.slotId);
          if (!usable) continue;

          if (st.probability < 0.9999) {
            this.rngState = stepXorshift32(this.rngState);
            if ((this.rngState >>> 0) / 4294967296 > st.probability) {
              probabilitySkipped = true;
              idx = probeIdx;
              break;
            }
          }
          idx = probeIdx;
          candidateSlotId = st.slotId;
          break;
        }

        this.currentStepIndex = idx;

        if (candidateSlotId) {
          if (candidateSlotId !== this.activeSlotId) {
            this._captureCurrentOutputToScratch(memoryBank);
            this.prevSlotId = this.activeSlotId;
            this.activeSlotId = candidateSlotId;
            this.xfadeAlpha = cfg.transitionMode === 'hold' ? 1.0 : 0.0;
            this.outputRevision++;
            this._contentRevision++;
          }
          this.stepTriggeredThisFrame = true;
        } else if (!probabilitySkipped && cfg.emptySlotPolicy === 'passthrough') {
          if (this.activeSlotId !== null) {
            this.prevSlotId = null;
            this.activeSlotId = null;
            this.xfadeAlpha = 1.0;
            this._hasXfadeFromScratch = false;
            this.outputRevision++;
            this._contentRevision++;
          }
        }
      }

      this.lastTickIndex = tickIndex;
    }

    const curSlot = this._isSlotUsable(memoryBank, this.activeSlotId);
    if (!curSlot) {
      return this._clearInvalidDescriptor(desc);
    }

    if (!this._lastValidState) {
      this._lastValidState = true;
      this._contentRevision++;
    }
    if (this._lastCurSlotRevision !== curSlot.revision) {
      // Underlying Memory Bank slot content changed (capture/import/replace)
      if (this._lastCurSlotRevision >= 0 && this.xfadeAlpha < 0.9999) {
        this._captureCurrentOutputToScratch(memoryBank);
      }
      this._lastCurSlotRevision = curSlot.revision;
      this._contentRevision++;
    }

    const prevSlot = this._isSlotUsable(memoryBank, this.prevSlotId);
    const hasFromSource = Boolean(prevSlot || this._hasXfadeFromScratch);
    const mode = cfg.transitionMode;

    // Advance crossfade envelope
    if (this.xfadeAlpha < 1.0) {
      const fadeSec = mode === 'step' ? 0.012 : Math.max(0.005, cfg.crossfadeMs * 0.001);
      const stepAlpha = dtSeconds > 0 ? dtSeconds / fadeSec : 1.0;
      this.xfadeAlpha = clamp(this.xfadeAlpha + stepAlpha, 0, 1);
    }

    const steady = !hasFromSource || prevSlot === curSlot || this.xfadeAlpha >= 0.9999 || mode === 'hold';
    if (steady) {
      this._hasXfadeFromScratch = false;
      const isStereo = curSlot.channels === 2;
      this._lastRenderedValid = true;
      this._lastRenderedStereo = isStereo;

      if (mode === 'envelopeMorph') {
        // Alternative A (Envelope Output): steady endpoint stays an envelope representation,
        // preventing any timbral discontinuity when transition finishes.
        const K = this.numBins;
        const slotIsEnv = curSlot.representation === 'envelope';
        if (
          this._cachedSteadyEnvSlotId !== this.activeSlotId ||
          this._cachedSteadyEnvSlotRev !== curSlot.revision ||
          this._cachedSteadyEnvMode !== mode
        ) {
          this._extractSlotEnvelope(curSlot.mag, slotIsEnv, K, this.magL);
          if (isStereo) {
            this._extractSlotEnvelope(curSlot.magR, slotIsEnv, K, this.magR);
          }
          this._cachedSteadyEnvSlotId = this.activeSlotId;
          this._cachedSteadyEnvSlotRev = curSlot.revision;
          this._cachedSteadyEnvMode = mode;
        }
        this._lastRenderedRepresentation = 'envelope';

        desc.sourceIdentity = `memSeq:${this.activeSlotId}`;
        desc.available = true;
        desc.valid = true;
        desc.silent = curSlot.silent;
        desc.contentRevision = this._contentRevision;
        desc.revision = this._contentRevision;
        desc.transitionProgress = 1.0;
        desc.transitioning = false;
        desc.phaseCompatible = false;
        desc.representation = 'envelope';
        desc.channels = curSlot.channels;
        desc.hasPhase = false;
        desc.hasInstantFreq = false;
        desc.magnitude = this.magL;
        desc.magnitudeR = isStereo ? this.magR : this.magL;
        desc.phase = null;
        desc.phaseR = null;
        desc.instantaneousFrequency = null;
        desc.instantaneousFrequencyR = null;
        return desc;
      }

      this._lastRenderedRepresentation = curSlot.representation;
      desc.sourceIdentity = `memSeq:${this.activeSlotId}`;
      desc.available = true;
      desc.valid = true;
      desc.silent = curSlot.silent;
      desc.contentRevision = this._contentRevision;
      desc.revision = this._contentRevision;
      desc.transitionProgress = 1.0;
      desc.transitioning = false;
      desc.phaseCompatible = Boolean(curSlot.hasPhase);
      desc.representation = curSlot.representation;
      desc.channels = curSlot.channels;
      desc.hasPhase = curSlot.hasPhase;
      desc.hasInstantFreq = curSlot.hasInstantFreq;
      desc.magnitude = curSlot.mag;
      desc.magnitudeR = isStereo ? curSlot.magR : curSlot.mag;
      desc.phase = curSlot.hasPhase ? curSlot.phase : null;
      desc.phaseR = curSlot.hasPhase ? (isStereo ? curSlot.phaseR : curSlot.phase) : null;
      desc.instantaneousFrequency = curSlot.hasInstantFreq ? curSlot.omegaInstant : null;
      desc.instantaneousFrequencyR = curSlot.hasInstantFreq
        ? (isStereo ? curSlot.omegaInstantR : curSlot.omegaInstant)
        : null;
      return desc;
    }

    // Active transition: use captured scratch if interrupted/cleared, else prevSlot directly
    const a = this.xfadeAlpha;
    const oneMinusA = 1.0 - a;
    const useScratch = this._hasXfadeFromScratch;
    const pMagL = useScratch ? this.xfadeFromMagL : prevSlot.mag;
    const pMagR = useScratch
      ? this.xfadeFromMagR
      : prevSlot.channels === 2
      ? prevSlot.magR
      : prevSlot.mag;
    const isStereo =
      curSlot.channels === 2 || (useScratch ? this._lastRenderedStereo : prevSlot.channels === 2);

    const cMagL = curSlot.mag;
    const cMagR = curSlot.channels === 2 ? curSlot.magR : curSlot.mag;
    const outL = this.magL;
    const outR = this.magR;
    const K = this.numBins;

    if (mode === 'magnitudeMorph') {
      // Log-magnitude (geometric / perceptual dB-linear) interpolation
      const eps = 1e-6;
      for (let k = 0; k < K; k++) {
        const l0 = Math.log(pMagL[k] + eps);
        const l1 = Math.log(cMagL[k] + eps);
        outL[k] = Math.max(0, Math.exp(l0 * oneMinusA + l1 * a) - eps);
        if (isStereo) {
          const r0 = Math.log(pMagR[k] + eps);
          const r1 = Math.log(cMagR[k] + eps);
          outR[k] = Math.max(0, Math.exp(r0 * oneMinusA + r1 * a) - eps);
        }
      }
    } else if (mode === 'envelopeMorph') {
      // Spectral envelope extraction + timbral envelope interpolation (zero extra FFTs)
      const envA = this.envScratchA;
      const envB = this.envScratchB;
      const pIsEnv = useScratch ? this._xfadeFromIsEnvelope : prevSlot.representation === 'envelope';
      const cIsEnv = curSlot.representation === 'envelope';
      this._extractSlotEnvelope(pMagL, pIsEnv, K, envA);
      this._extractSlotEnvelope(cMagL, cIsEnv, K, envB);
      for (let k = 0; k < K; k++) {
        outL[k] = envA[k] * oneMinusA + envB[k] * a;
      }
      if (isStereo) {
        this._extractSlotEnvelope(pMagR, pIsEnv, K, envA);
        this._extractSlotEnvelope(cMagR, cIsEnv, K, envB);
        for (let k = 0; k < K; k++) {
          outR[k] = envA[k] * oneMinusA + envB[k] * a;
        }
      }
    } else {
      // 'step' (12 ms anti-click microfade) and 'crossfade' (linear magnitude lerp)
      for (let k = 0; k < K; k++) {
        outL[k] = pMagL[k] * oneMinusA + cMagL[k] * a;
        if (isStereo) {
          outR[k] = pMagR[k] * oneMinusA + cMagR[k] * a;
        }
      }
    }

    this._lastRenderedValid = true;
    this._lastRenderedStereo = isStereo;
    this._lastRenderedRepresentation = mode === 'envelopeMorph' ? 'envelope' : 'magnitude';

    desc.sourceIdentity = this.prevSlotId
      ? `memSeq:${this.prevSlotId}->${this.activeSlotId}`
      : `memSeq:${this.activeSlotId}`;
    desc.available = true;
    desc.valid = true;
    desc.silent = (useScratch ? this._xfadeFromSilent : prevSlot.silent) && curSlot.silent;
    desc.contentRevision = this._contentRevision;
    desc.revision = this._contentRevision;
    desc.transitionProgress = a;
    desc.transitioning = true;
    desc.phaseCompatible = false;
    desc.representation = mode === 'envelopeMorph' ? 'envelope' : 'magnitude';
    desc.channels = isStereo ? 2 : 1;
    // Strictly preserve magnitude-only phase flags during transitions (M6.1 Sec 23)
    desc.hasPhase = false;
    desc.hasInstantFreq = false;
    desc.magnitude = outL;
    desc.magnitudeR = isStereo ? outR : outL;
    desc.phase = null;
    desc.phaseR = null;
    desc.instantaneousFrequency = null;
    desc.instantaneousFrequencyR = null;
    return desc;
  }

  resetConfigToDefaults() {
    this.config = createDefaultMemorySequencerConfig();
    this.reset();
  }

  exportConfig() {
    return {
      enabled: this.config.enabled,
      division: this.config.division,
      length: this.config.length,
      direction: this.config.direction,
      transitionMode: this.config.transitionMode,
      crossfadeMs: this.config.crossfadeMs,
      emptySlotPolicy: this.config.emptySlotPolicy,
      seed: this.config.seed,
      steps: this.config.steps.map((st) => ({ ...st })),
    };
  }

  importConfig(cfg) {
    if (!cfg || typeof cfg !== 'object') return;
    for (const k of ['enabled', 'division', 'length', 'direction', 'transitionMode', 'crossfadeMs', 'emptySlotPolicy', 'seed']) {
      if (cfg[k] !== undefined) this.setParam(k, cfg[k]);
    }
    if (Array.isArray(cfg.steps)) {
      for (let i = 0; i < Math.min(MEM_SEQ_MAX_STEPS, cfg.steps.length); i++) {
        this.setStep(i, cfg.steps[i]);
      }
    }
  }

  static estimateResources(config) {
    const fftSize = config && config.fftSize ? config.fftSize : 2048;
    const numBins = (fftSize >> 1) + 1;
    // magL + magR + xfadeFromMagL + xfadeFromMagR + envScratchA + envScratchB
    const scratchBytes = 6 * numBins * F32;
    return {
      scratchBytes,
      totalBytes: scratchBytes,
      complexityClass: 'O(1) steady / O(K) during crossfade or envelopeMorph',
    };
  }
}
