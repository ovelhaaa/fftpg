/**
 * Selective Freeze Module (id: 'selectiveFreeze') — M4
 *
 * Dedicated selective spectral freezing module distinct from legacy Blur & Freeze:
 * - Select Modes (5): full, band, peak, texture, inverse (smooth raised-cosine & local-ref masks)
 * - Phase Policies (3): live, coherent (instantaneous angular frequency tracking), diffuse (gentle PRNG)
 * - Sources: 'local' (built-in atomic stereo capture) or Memory Bank slots 'M1'..'M8'
 * - Smooth attack/release freeze envelope + optional gradual memory decay
 *
 * Pure ES module, zero DOM/Web Audio/Node dependencies, zero hot-path allocations.
 * Prepared for future C/C++ (CMSIS-DSP) porting.
 */

import { clamp, wrapPhase, computeSmoothingAlpha, finiteOr } from '../core/math.js';
import { stepXorshift32 } from '../core/prng.js';
import { SPECTRAL_REPRESENTATIONS } from '../core/spectral-frame.js';
import { STATE_POLICIES } from '../runtime/state-lifecycle.js';
import { clampSafeMagnitude } from '../core/spectral-normalization.js';
import {
  buildOctaveSmoothCoeffs,
  extractLocalSpectralReference,
} from '../core/spectral-envelope.js';
import {
  lerpMag,
  complexLerpPolar,
  buildFreqRangeMask,
} from '../core/spectral-interpolation.js';
import { MEMORY_SLOT_IDS } from '../core/spectral-memory-bank.js';

const F32 = Float32Array.BYTES_PER_ELEMENT;
const FREEZE_PRNG_SEED = 0x51a7b3c9;

export const SELECTIVE_FREEZE_MODES = Object.freeze([
  'full',
  'band',
  'peak',
  'texture',
  'inverse',
]);

export const SELECTIVE_FREEZE_PHASE_MODES = Object.freeze([
  'live',
  'coherent',
  'diffuse',
]);

export const SELECTIVE_FREEZE_SOURCES = Object.freeze(['local', ...MEMORY_SLOT_IDS]);

export const SELECTIVE_FREEZE_PARAM_SPECS = Object.freeze({
  bypass: Object.freeze({
    type: 'boolean',
    default: true,
    unit: null,
    mutability: 'topological',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: true,
  }),
  hold: Object.freeze({
    type: 'boolean',
    default: true,
    unit: null,
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  amount: Object.freeze({
    type: 'number',
    min: 0,
    max: 1,
    default: 0.85,
    unit: 'ratio',
    mutability: 'realtime',
    smoothing: { kind: 'frame-exponential', tauMs: 18 },
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  selectMode: Object.freeze({
    type: 'enum',
    values: SELECTIVE_FREEZE_MODES,
    default: 'band',
    unit: null,
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  phaseMode: Object.freeze({
    type: 'enum',
    values: SELECTIVE_FREEZE_PHASE_MODES,
    default: 'coherent',
    unit: null,
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  freqMin: Object.freeze({
    type: 'number',
    min: 20,
    max: 20000,
    default: 200,
    unit: 'Hz',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  freqMax: Object.freeze({
    type: 'number',
    min: 20,
    max: 20000,
    default: 4000,
    unit: 'Hz',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  threshold: Object.freeze({
    type: 'number',
    min: 0.25,
    max: 3.0,
    default: 1.25,
    unit: 'ratio',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  attack: Object.freeze({
    type: 'number',
    min: 0.005,
    max: 2.0,
    default: 0.06,
    unit: 's',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  release: Object.freeze({
    type: 'number',
    min: 0.005,
    max: 3.0,
    default: 0.25,
    unit: 's',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  decay: Object.freeze({
    type: 'number',
    min: 0,
    max: 1.0,
    default: 0.0,
    unit: 'ratio',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  diffusion: Object.freeze({
    type: 'number',
    min: 0,
    max: 1.0,
    default: 0.35,
    unit: 'ratio',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  source: Object.freeze({
    type: 'enum',
    values: SELECTIVE_FREEZE_SOURCES,
    default: 'local',
    unit: null,
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
});

export const selectiveFreezeDescriptor = Object.freeze({
  id: 'selectiveFreeze',
  name: 'Selective Freeze',
  shortName: 'Sel. Freeze',
  category: 'spectral-freeze',
  accentColor: '#06b6d4',
  version: '1.0.0',
  inputs: Object.freeze(['mainStereo']),
  outputs: Object.freeze(['mainStereo']),
  domain: SPECTRAL_REPRESENTATIONS.POLAR,
  preferredRepresentation: SPECTRAL_REPRESENTATIONS.POLAR,
  stereoMode: 'stereo-coherent',
  stateful: true,
  stochastic: true,
  usesSidechain: false,
  latencyFrames: 0,
  resetOnBypass: false,
  resetOnReorder: true,
  supportedBackends: Object.freeze(['js-audioworklet', 'js-offline']),
  compilerSuitability: 'high',
  parameters: SELECTIVE_FREEZE_PARAM_SPECS,
});

export function updateSelectiveFreezeParameters(state, parameters) {
  const hopSec = state.meta.hopSize / state.meta.sampleRate;
  const atk = clamp(finiteOr(parameters.attack, 0.06), 0.005, 2.0);
  const rel = clamp(finiteOr(parameters.release, 0.25), 0.005, 3.0);
  state.coefficients.attackAlpha = computeSmoothingAlpha(hopSec, atk);
  state.coefficients.releaseAlpha = computeSmoothingAlpha(hopSec, rel);

  // Decay: 0 = infinite hold (factor 1.0); >0 maps smoothly to T60 from 15s down to 0.35s
  const dec = clamp(finiteOr(parameters.decay, 0), 0, 1);
  if (dec <= 1e-4) {
    state.coefficients.decayFactor = 1.0;
  } else {
    const t60 = 15.0 * Math.pow(0.35 / 15.0, dec);
    state.coefficients.decayFactor = Math.exp((-Math.LN10 * 3.0 * hopSec) / t60);
  }

  buildFreqRangeMask(
    state.meta.numBins,
    state.meta.fftSize,
    state.meta.sampleRate,
    parameters.freqMin,
    parameters.freqMax,
    state.coefficients.freqMask,
    0.25
  );
}

export function prepareSelectiveFreeze(config, _shared, parameters) {
  const numBins = (config.fftSize >> 1) + 1;
  const hopSize = config.fftSize / config.overlap;
  const p = parameters || {};

  const smoothAlpha = new Float32Array(numBins);
  buildOctaveSmoothCoeffs(numBins, config.fftSize, config.sampleRate, 0.5, smoothAlpha);

  const state = {
    persistent: {
      smoothedAmount: p.amount !== undefined ? p.amount : SELECTIVE_FREEZE_PARAM_SPECS.amount.default,
      freezeEnv: 0.0,
      hasCapture: false,
      capturePending: false,
      hasPrevPhase: false,
      rngState: FREEZE_PRNG_SEED,
      lastSlotId: 'local',
      lastSlotRevision: -1,
      channels: [
        {
          prevMag: new Float32Array(numBins),
          prevPhase: new Float32Array(numBins),
          frozenMag: new Float32Array(numBins),
          frozenPhase: new Float32Array(numBins),
          frozenPhaseDelta: new Float32Array(numBins),
        },
        {
          prevMag: new Float32Array(numBins),
          prevPhase: new Float32Array(numBins),
          frozenMag: new Float32Array(numBins),
          frozenPhase: new Float32Array(numBins),
          frozenPhaseDelta: new Float32Array(numBins),
        },
      ],
    },
    scratch: {
      maskBuf: new Float32Array(numBins),
      linkedMag: new Float32Array(numBins),
      refRaw: new Float32Array(numBins),
      fwdScratch: new Float32Array(numBins),
      complexPair: new Float32Array(2),
    },
    coefficients: {
      freqMask: new Float32Array(numBins).fill(1.0),
      smoothAlpha,
      attackAlpha: 0.5,
      releaseAlpha: 0.85,
      decayFactor: 1.0,
    },
    meta: {
      numBins,
      fftSize: config.fftSize,
      hopSize,
      sampleRate: config.sampleRate,
      coherentGain: config.coherentGain,
    },
  };

  updateSelectiveFreezeParameters(state, {
    attack: p.attack !== undefined ? p.attack : SELECTIVE_FREEZE_PARAM_SPECS.attack.default,
    release: p.release !== undefined ? p.release : SELECTIVE_FREEZE_PARAM_SPECS.release.default,
    decay: p.decay !== undefined ? p.decay : SELECTIVE_FREEZE_PARAM_SPECS.decay.default,
    freqMin: p.freqMin !== undefined ? p.freqMin : SELECTIVE_FREEZE_PARAM_SPECS.freqMin.default,
    freqMax: p.freqMax !== undefined ? p.freqMax : SELECTIVE_FREEZE_PARAM_SPECS.freqMax.default,
  });

  return state;
}

export function triggerSelectiveFreezeCapture(state) {
  if (!state || !state.persistent) return false;
  state.persistent.capturePending = true;
  return true;
}

export function resetSelectiveFreeze(state, policy = STATE_POLICIES.RESET, parameters = null) {
  if (policy === STATE_POLICIES.PRESERVE) return;
  state.persistent.freezeEnv = 0.0;
  state.persistent.hasCapture = false;
  state.persistent.capturePending = false;
  state.persistent.hasPrevPhase = false;
  state.persistent.rngState = FREEZE_PRNG_SEED;
  state.persistent.lastSlotId = 'local';
  state.persistent.lastSlotRevision = -1;
  for (let ch = 0; ch < 2; ch++) {
    const c = state.persistent.channels[ch];
    c.prevMag.fill(0);
    c.prevPhase.fill(0);
    c.frozenMag.fill(0);
    c.frozenPhase.fill(0);
    c.frozenPhaseDelta.fill(0);
  }
  if (parameters) {
    state.persistent.smoothedAmount = parameters.amount;
  }
}

export function stepSelectiveFreezeSmoother(state, parameters, alpha, snap) {
  if (snap) {
    state.persistent.smoothedAmount = parameters.amount;
    return;
  }
  state.persistent.smoothedAmount =
    state.persistent.smoothedAmount * alpha + parameters.amount * (1.0 - alpha);
}

export function onSelectiveFreezeParamChange(state, parameters, key) {
  if (key === 'attack' || key === 'release' || key === 'decay' || key === 'freqMin' || key === 'freqMax') {
    updateSelectiveFreezeParameters(state, parameters);
  } else if (key === 'source') {
    const nextSrc = parameters.source || 'local';
    if (nextSrc === 'local' && state.persistent.lastSlotId !== 'local') {
      // Returning from a memory slot to local mode clears slot state so local auto-capture/recapture is unambiguous
      state.persistent.hasCapture = false;
      state.persistent.lastSlotId = 'local';
    }
    state.persistent.lastSlotRevision = -1;
  } else if (key === 'bypass' && parameters.bypass) {
    state.persistent.hasPrevPhase = false;
  }
}

function snapRealEndpointPhase(re) {
  return re < 0 ? Math.PI : 0;
}

export function processSelectiveFreeze(frame, state, parameters, context) {
  const numBins = frame.numBins;
  const fftSize = frame.fftSize;
  const hopSize = frame.hopSize;
  const magL = frame.magL;
  const phaseL = frame.phaseL;
  const magR = frame.magR;
  const phaseR = frame.phaseR;
  const omega = frame.shared.omega;
  const diagnostics = context ? context.diagnostics : null;

  const ch0 = state.persistent.channels[0];
  const ch1 = state.persistent.channels[1];

  const useSmoothed = Boolean(context && context.inStftLoop && context.paramSmoothingEnabled);
  const rawAmount = useSmoothed ? state.persistent.smoothedAmount : parameters.amount;
  const amount = clamp(Number.isFinite(rawAmount) ? rawAmount : 0, 0, 1);
  const hold = Boolean(parameters.hold);
  const selectMode = parameters.selectMode || 'band';
  const phaseMode = parameters.phaseMode || 'coherent';
  const threshold = clamp(finiteOr(parameters.threshold, 1.25), 0.25, 3.0);
  const diffusion = clamp(finiteOr(parameters.diffusion, 0.35), 0, 1);
  const sourceId = parameters.source || 'local';
  const lastBin = numBins - 1;
  const reliableFloor = Math.max(1e-7, fftSize * frame.coherentGain * 1e-6);

  // 1. Check live energy for auto-capture on first valid non-silent frame
  let livePeak = 0;
  for (let k = 0; k < numBins; k++) {
    if (magL[k] > livePeak) livePeak = magL[k];
    if (magR[k] > livePeak) livePeak = magR[k];
  }

  // 2. Capture or load frozen spectrum
  let usingMemorySlot = false;
  let slotHasPhase = false;
  let capturedThisFrame = false;
  if (sourceId !== 'local' && context && context.memoryBank) {
    const slot = context.memoryBank.getSlot(sourceId);
    if (slot && slot.occupied && slot.valid) {
      usingMemorySlot = true;
      slotHasPhase = slot.hasPhase;
      if (state.persistent.lastSlotId !== sourceId || state.persistent.lastSlotRevision !== slot.revision) {
        const isStereoSlot = slot.channels === 2;
        ch0.frozenMag.set(slot.mag);
        ch1.frozenMag.set(isStereoSlot ? slot.magR : slot.mag);
        if (slot.hasPhase) {
          ch0.frozenPhase.set(slot.phase);
          ch1.frozenPhase.set(isStereoSlot ? slot.phaseR : slot.phase);
        } else {
          ch0.frozenPhase.set(phaseL);
          ch1.frozenPhase.set(phaseR);
        }
        for (let k = 0; k < numBins; k++) {
          const d0 = slot.hasInstantFreq ? slot.omegaInstant[k] * hopSize : omega[k];
          const d1 = slot.hasInstantFreq
            ? (isStereoSlot ? slot.omegaInstantR[k] : slot.omegaInstant[k]) * hopSize
            : omega[k];
          ch0.frozenPhaseDelta[k] = k === 0 || k === lastBin ? 0 : d0;
          ch1.frozenPhaseDelta[k] = k === 0 || k === lastBin ? 0 : d1;
        }
        state.persistent.hasCapture = true;
        state.persistent.lastSlotId = sourceId;
        state.persistent.lastSlotRevision = slot.revision;
        capturedThisFrame = true;
      }
    } else {
      // Empty memory slot -> keep live passthrough cleanly
      ch0.prevMag.set(magL);
      ch1.prevMag.set(magR);
      ch0.prevPhase.set(phaseL);
      ch1.prevPhase.set(phaseR);
      state.persistent.hasPrevPhase = true;
      return;
    }
  } else {
    // Local capture mode
    if (state.persistent.lastSlotId !== 'local') {
      state.persistent.hasCapture = false;
      state.persistent.lastSlotId = 'local';
      state.persistent.lastSlotRevision = -1;
    }
    const needAutoCapture = hold && !state.persistent.hasCapture && state.persistent.hasPrevPhase && livePeak > 1e-6;
    if ((state.persistent.capturePending || needAutoCapture) && state.persistent.hasPrevPhase) {
      for (let ch = 0; ch < 2; ch++) {
        const c = ch === 0 ? ch0 : ch1;
        const mIn = ch === 0 ? magL : magR;
        const pIn = ch === 0 ? phaseL : phaseR;
        const prevM = c.prevMag;
        for (let k = 0; k < numBins; k++) {
          const m = mIn[k];
          const p = pIn[k];
          c.frozenMag[k] = m;
          if (k === 0 || k === lastBin) {
            c.frozenPhase[k] = snapRealEndpointPhase(Math.cos(p));
            c.frozenPhaseDelta[k] = 0;
          } else {
            c.frozenPhase[k] = p;
            // Instantaneous frequency requires BOTH current and previous frame magnitudes above reliableFloor
            if (m > reliableFloor && prevM[k] > reliableFloor) {
              const expected = omega[k];
              const dev = wrapPhase(p - c.prevPhase[k] - expected);
              c.frozenPhaseDelta[k] = expected + dev;
            } else {
              c.frozenPhaseDelta[k] = omega[k];
            }
          }
        }
      }
      state.persistent.hasCapture = true;
      state.persistent.capturePending = false;
      capturedThisFrame = true;
    }
  }

  // Always update prevMag & prevPhase history at this chain point for future coherent captures
  ch0.prevMag.set(magL);
  ch1.prevMag.set(magR);
  ch0.prevPhase.set(phaseL);
  ch1.prevPhase.set(phaseR);
  state.persistent.hasPrevPhase = true;

  // 3. Advance smooth attack / release freeze envelope
  const targetEnv = hold && state.persistent.hasCapture ? 1.0 : 0.0;
  const envAlpha = targetEnv > state.persistent.freezeEnv
    ? state.coefficients.attackAlpha
    : state.coefficients.releaseAlpha;
  state.persistent.freezeEnv = state.persistent.freezeEnv * envAlpha + targetEnv * (1.0 - envAlpha);

  if (!state.persistent.hasCapture || state.persistent.freezeEnv <= 1e-5 || amount <= 1e-6) {
    return;
  }

  // 4. Optional decay of frozen magnitude (local capture only)
  const decayFactor = state.coefficients.decayFactor;
  if (!usingMemorySlot && decayFactor < 0.99999) {
    for (let k = 0; k < numBins; k++) {
      ch0.frozenMag[k] *= decayFactor;
      ch1.frozenMag[k] *= decayFactor;
    }
  }

  // 5. Build smooth Freeze Mask W[k] in [0, 1]
  const maskBuf = state.scratch.maskBuf;
  const freqMask = state.coefficients.freqMask;

  if (selectMode === 'full') {
    maskBuf.fill(1.0);
  } else if (selectMode === 'band') {
    maskBuf.set(freqMask);
  } else if (selectMode === 'inverse') {
    for (let k = 0; k < numBins; k++) {
      maskBuf[k] = 1.0 - freqMask[k];
    }
  } else {
    // 'peak' or 'texture' relative to O(K) local spectral reference of frozen spectrum
    const linkedMag = state.scratch.linkedMag;
    const refRaw = state.scratch.refRaw;
    for (let k = 0; k < numBins; k++) {
      const l = ch0.frozenMag[k];
      const r = ch1.frozenMag[k];
      linkedMag[k] = Math.sqrt(0.5 * (l * l + r * r));
    }
    extractLocalSpectralReference(linkedMag, numBins, state.coefficients.smoothAlpha, state.scratch.fwdScratch, refRaw);

    for (let k = 0; k < numBins; k++) {
      const ref = refRaw[k] > 1e-7 ? refRaw[k] : 1e-7;
      const ratio = linkedMag[k] / ref;
      // Smooth continuous transition around threshold (avoids binary bin flickering)
      const x = clamp((ratio - threshold * 0.65) / (threshold * 0.7), 0, 1);
      const peakMask = x * x * (3.0 - 2.0 * x); // C1 smoothstep
      const sel = selectMode === 'peak' ? peakMask : 1.0 - peakMask;
      maskBuf[k] = freqMask[k] * sel;
    }
  }

  // 6. Evolve frozen phase & synthesize stereo channels (synchronized PRNG keeps mono centered)
  const effPhaseMode = usingMemorySlot && !slotHasPhase && phaseMode === 'coherent' ? 'diffuse' : phaseMode;
  const magKnee = fftSize * 1.1;
  const magCeiling = fftSize * 1.6;
  const freezeScale = state.persistent.freezeEnv * amount;
  const pair = state.scratch.complexPair;
  let rng = state.persistent.rngState;
  const savedRng = rng;

  for (let ch = 0; ch < 2; ch++) {
    rng = savedRng; // Synchronized L/R PRNG stream preserves exact mono centering
    const c = ch === 0 ? ch0 : ch1;
    const mag = ch === 0 ? magL : magR;
    const phase = ch === 0 ? phaseL : phaseR;
    const fMag = c.frozenMag;
    const fPhase = c.frozenPhase;
    const fDelta = c.frozenPhaseDelta;

    for (let k = 0; k < numBins; k++) {
      const w = maskBuf[k] * freezeScale;
      const isRealBin = k === 0 || k === lastBin;

      // Advance coherent/diffuse phase starting on the frame AFTER capture (Sec 8.2: no premature advance on capture frame)
      let pFrz;
      if (isRealBin) {
        pFrz = snapRealEndpointPhase(Math.cos(fPhase[k]));
      } else if (effPhaseMode === 'live') {
        pFrz = phase[k];
      } else if (capturedThisFrame) {
        pFrz = fPhase[k];
      } else if (effPhaseMode === 'diffuse') {
        rng = stepXorshift32(rng);
        const u = (rng >>> 0) / 4294967296 - 0.5;
        const jitter = diffusion * 0.65 * Math.PI * u;
        pFrz = wrapPhase(fPhase[k] + fDelta[k] + jitter);
        fPhase[k] = pFrz;
      } else {
        // 'coherent'
        pFrz = wrapPhase(fPhase[k] + fDelta[k]);
        fPhase[k] = pFrz;
      }

      if (w <= 1e-6) continue;

      if (effPhaseMode === 'live') {
        const outM = lerpMag(mag[k], fMag[k], w);
        mag[k] = clampSafeMagnitude(outM, magKnee, magCeiling, diagnostics);
      } else if (isRealBin) {
        const reOut = (1.0 - w) * mag[k] * Math.cos(phase[k]) + w * fMag[k] * Math.cos(pFrz);
        mag[k] = clampSafeMagnitude(Math.abs(reOut), magKnee, magCeiling, diagnostics);
        phase[k] = snapRealEndpointPhase(reOut);
      } else {
        complexLerpPolar(mag[k], phase[k], fMag[k], pFrz, w, pair);
        mag[k] = clampSafeMagnitude(pair[0], magKnee, magCeiling, diagnostics);
        phase[k] = Number.isFinite(pair[1]) ? pair[1] : phase[k];
      }
    }
  }

  state.persistent.rngState = rng;
}

export function processSelectiveFreezeBypass(frame, state) {
  // Keep prevMag & prevPhase updated smoothly so enabling freeze captures coherent phase immediately
  state.persistent.channels[0].prevMag.set(frame.magL);
  state.persistent.channels[1].prevMag.set(frame.magR);
  state.persistent.channels[0].prevPhase.set(frame.phaseL);
  state.persistent.channels[1].prevPhase.set(frame.phaseR);
  state.persistent.hasPrevPhase = true;
  state.persistent.freezeEnv = 0.0;
}

export function estimateSelectiveFreezeResources(config) {
  const numBins = (config.fftSize >> 1) + 1;
  const f32Buf = numBins * F32;

  const persistentBytes = 2 * 5 * f32Buf; // 2ch * (prevMag, prevPhase, frozenMag, frozenPhase, frozenPhaseDelta)
  const scratchBytes = 4 * f32Buf + 2 * F32; // maskBuf, linkedMag, refRaw, fwdScratch, complexPair
  const coefficientBytes = 2 * f32Buf; // freqMask, smoothAlpha

  return {
    moduleId: 'selectiveFreeze',
    persistentBytes,
    scratchBytes,
    coefficientBytes,
    totalBytes: persistentBytes + scratchBytes + coefficientBytes,
    buffers: [
      { name: 'channels[2].prevMag', classification: 'persistent', dtype: 'Float32Array', length: 2 * numBins, bytes: 2 * f32Buf },
      { name: 'channels[2].prevPhase', classification: 'persistent', dtype: 'Float32Array', length: 2 * numBins, bytes: 2 * f32Buf },
      { name: 'channels[2].frozenMag', classification: 'persistent', dtype: 'Float32Array', length: 2 * numBins, bytes: 2 * f32Buf },
      { name: 'channels[2].frozenPhase', classification: 'persistent', dtype: 'Float32Array', length: 2 * numBins, bytes: 2 * f32Buf },
      { name: 'channels[2].frozenPhaseDelta', classification: 'persistent', dtype: 'Float32Array', length: 2 * numBins, bytes: 2 * f32Buf },
      { name: 'maskBuf', classification: 'scratch', dtype: 'Float32Array', length: numBins, bytes: f32Buf },
      { name: 'linkedMag', classification: 'scratch', dtype: 'Float32Array', length: numBins, bytes: f32Buf },
      { name: 'refRaw', classification: 'scratch', dtype: 'Float32Array', length: numBins, bytes: f32Buf },
      { name: 'fwdScratch', classification: 'scratch', dtype: 'Float32Array', length: numBins, bytes: f32Buf },
      { name: 'complexPair', classification: 'scratch', dtype: 'Float32Array', length: 2, bytes: 2 * F32 },
      { name: 'freqMask', classification: 'coefficients', dtype: 'Float32Array', length: numBins, bytes: f32Buf },
      { name: 'smoothAlpha', classification: 'coefficients', dtype: 'Float32Array', length: numBins, bytes: f32Buf },
    ],
    complexityClass: 'O(K)',
    opsPerFrameEstimate: null,
    details: {
      temporalHistory: '2-ch frozen polar + instantaneous phase advance (8*numBins F32)',
      usesSidechain: false,
      dependsOnMagnitude: true,
      dependsOnPhase: true,
      dependsOnEnvelope: true,
      needsSmoothing: true,
      scratchReusable: true,
    },
  };
}

export const selectiveFreezeModule = Object.freeze({
  descriptor: selectiveFreezeDescriptor,
  prepare: prepareSelectiveFreeze,
  reset: resetSelectiveFreeze,
  updateParameters: updateSelectiveFreezeParameters,
  process: processSelectiveFreeze,
  processBypass: processSelectiveFreezeBypass,
  estimateResources: estimateSelectiveFreezeResources,
  stepFrameSmoother: stepSelectiveFreezeSmoother,
  onParamChange: onSelectiveFreezeParamChange,
  triggerCapture: triggerSelectiveFreezeCapture,
  requiresSidechain: () => false,
});
