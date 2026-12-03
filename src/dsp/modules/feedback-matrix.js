/**
 * Spectral Feedback Matrix Module (id: 'feedbackMatrix') — M5 Part D
 *
 * Sparse, structured, frequency-mapped spectral energy feedback routing:
 *   E_next[m+1] = D * R * E[m] + G * E_in[m]
 *
 * Provable Mathematical Stability (M5 Sec 36):
 * - Unilateral Parseval weights w = [1, 2, ..., 2, 1].
 * - Routing operator R maps every interior bin s (w[s]=2) to:
 *     (1 - transfer) at bin s, plus transfer * (1 - frac) at lo and transfer * frac at lo+1
 *   when destination k_dst = f_dst / binHz lies in [1, K-2] (and dissipates out-of-band energy).
 * - Column sum bound: sum_d w[d] * R[d, s] <= w[s] for EVERY bin s -> ||R||_{1,w} <= 1.0 exact!
 * - Optional unilateral-energy-conserving diffusion step preserves sum_k w[k] * E[k] identically.
 * - Per-bin energy retention D[k] = feedback^2 * dampingCurve[k] <= MAX_FEEDBACK^2 (0.96^2 = 0.9216 < 1),
 *   guaranteeing geometric decay under silence and strict BIBO boundedness under continuous input.
 * - Explicit internal unilateral energy ceiling (`maxEnergy`) independent of master limiter.
 * - Strictly order-independent double-buffered update with >= 1 STFT frame temporal separation.
 *
 * 7 Structured Routing Modes:
 *   upward, downward, octaveCascade, harmonicCascade, mirror, cyclic, diffuse
 *
 * Pure ES module, zero DOM/Web Audio/Node dependencies, zero hot-path allocations.
 * Prepared for future C/C++ (CMSIS-DSP) porting.
 */

import { clamp, finiteOr, wrapPhase } from '../core/math.js';
import { stepXorshift32 } from '../core/prng.js';
import { SPECTRAL_REPRESENTATIONS } from '../core/spectral-frame.js';
import { STATE_POLICIES } from '../runtime/state-lifecycle.js';
import { clampSafeMagnitude } from '../core/spectral-normalization.js';
import { diffuseScalarConservative } from '../core/spectral-diffusion.js';
import { blendPhaseCircular, complexLerpPolar } from '../core/spectral-interpolation.js';
import { MEMORY_SLOT_IDS } from '../core/spectral-memory-bank.js';

const F32 = Float32Array.BYTES_PER_ELEMENT;
const I32 = Int32Array.BYTES_PER_ELEMENT;
const MATRIX_PRNG_SEED = 0x6a09e667;

export const FEEDBACK_MATRIX_MAX_FEEDBACK = 0.96; // Strict < 1.0 BIBO stability ceiling
export const FEEDBACK_MATRIX_CYCLIC_BANDS = 16;
export const FEEDBACK_MATRIX_REF_HOP_SEC = 512 / 48000; // Reference hop (FFT 2048, overlap 4, 48 kHz)
export const FEEDBACK_MATRIX_TIME_MODES = Object.freeze(['perFrame', 'timeNormalized']);

export const FEEDBACK_MATRIX_MODES = Object.freeze([
  'upward',
  'downward',
  'octaveCascade',
  'harmonicCascade',
  'mirror',
  'cyclic',
  'diffuse',
]);

export const FEEDBACK_MATRIX_PHASE_MODES = Object.freeze([
  'propagate',
  'preserve',
  'diffuse',
]);

export const FEEDBACK_MATRIX_MEMORY_MODES = Object.freeze(['none', ...MEMORY_SLOT_IDS]);

export const FEEDBACK_MATRIX_PARAM_SPECS = Object.freeze({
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
  mode: Object.freeze({
    type: 'enum',
    values: FEEDBACK_MATRIX_MODES,
    default: 'upward',
    unit: null,
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  feedback: Object.freeze({
    type: 'number',
    min: 0,
    max: FEEDBACK_MATRIX_MAX_FEEDBACK,
    default: 0.72,
    unit: 'ratio',
    mutability: 'realtime',
    smoothing: { kind: 'frame-exponential', tauMs: 18 },
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  transfer: Object.freeze({
    type: 'number',
    min: 0,
    max: 1.0,
    default: 0.55,
    unit: 'ratio',
    mutability: 'realtime',
    smoothing: { kind: 'frame-exponential', tauMs: 18 },
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  interval: Object.freeze({
    type: 'number',
    min: -24,
    max: 24,
    default: 12,
    unit: 'semitones',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  center: Object.freeze({
    type: 'number',
    min: 100,
    max: 8000,
    default: 1000,
    unit: 'Hz',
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
    default: 0.2,
    unit: 'ratio',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  damping: Object.freeze({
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
  excitation: Object.freeze({
    type: 'number',
    min: 0,
    max: 2.0,
    default: 0.85,
    unit: 'linear',
    mutability: 'realtime',
    smoothing: { kind: 'frame-exponential', tauMs: 18 },
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  maxEnergy: Object.freeze({
    type: 'number',
    min: 0.2,
    max: 4.0,
    default: 1.5,
    unit: 'norm',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  phaseMode: Object.freeze({
    type: 'enum',
    values: FEEDBACK_MATRIX_PHASE_MODES,
    default: 'propagate',
    unit: null,
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  timeMode: Object.freeze({
    type: 'enum',
    values: FEEDBACK_MATRIX_TIME_MODES,
    default: 'perFrame',
    unit: null,
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  memorySlot: Object.freeze({
    type: 'enum',
    values: FEEDBACK_MATRIX_MEMORY_MODES,
    default: 'none',
    unit: null,
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  mix: Object.freeze({
    type: 'number',
    min: 0,
    max: 1.0,
    default: 0.6,
    unit: 'ratio',
    mutability: 'realtime',
    smoothing: { kind: 'frame-exponential', tauMs: 18 },
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
});

export const feedbackMatrixDescriptor = Object.freeze({
  id: 'feedbackMatrix',
  name: 'Spectral Feedback Matrix',
  shortName: 'Feedback Mtx',
  category: 'spectral-feedback',
  accentColor: '#ec4899',
  version: '1.0.0',
  inputs: Object.freeze(['mainStereo']),
  outputs: Object.freeze(['mainStereo']),
  domain: SPECTRAL_REPRESENTATIONS.POLAR,
  preferredRepresentation: SPECTRAL_REPRESENTATIONS.POLAR,
  stereoMode: 'stereo-independent-state',
  stateful: true,
  stochastic: true,
  usesSidechain: false,
  latencyFrames: 0,
  resetOnBypass: false,
  resetOnReorder: true,
  supportedBackends: Object.freeze(['js-audioworklet', 'js-offline']),
  compilerSuitability: 'high',
  parameters: FEEDBACK_MATRIX_PARAM_SPECS,
});

/**
 * Precomputes sparse 2-tap fractional bin routing table (dstLo, dstHi, dstWLo, dstWHi)
 * and frequency-dependent damping curve for the current routing mode.
 * Guarantees weighted column sum <= 1.0 for every source bin (provable stability).
 */
export function updateFeedbackMatrixParameters(state, parameters) {
  const { numBins, fftSize, sampleRate, hopSize } = state.meta;
  const binHz = sampleRate / fftSize;
  const maxFreq = sampleRate * 0.48;
  const lastBin = numBins - 1;
  const coeff = state.coefficients;

  const mode = parameters.mode || 'upward';
  const interval = clamp(finiteOr(parameters.interval, 12), -24, 24);
  const center = clamp(finiteOr(parameters.center, 1000), 100, 8000);
  const damping = clamp(finiteOr(parameters.damping, 0.35), 0, 1);
  const diffusion = clamp(finiteOr(parameters.diffusion, 0.2), 0, 1);

  const dstLo = coeff.dstLo;
  const dstHi = coeff.dstHi;
  const dstWLo = coeff.dstWLo;
  const dstWHi = coeff.dstWHi;
  const binDamp = coeff.binDamp;

  const absRatio = Math.pow(2.0, Math.abs(interval) / 12.0);
  const signedRatio = Math.pow(2.0, interval / 12.0);
  const logMin = Math.log2(40);
  const logMax = Math.log2(Math.min(16000, maxFreq));
  const logSpan = Math.max(1.0, logMax - logMin);
  const bandStep = Math.max(1, Math.round(Math.abs(interval) / 3) || 1);
  const bandDir = interval < 0 ? -1 : 1;

  // Build frequency-dependent energy damping curve in (0, 1]
  for (let k = 0; k < numBins; k++) {
    const f = Math.max(40, k * binHz);
    const normF = clamp((Math.log2(f) - logMin) / logSpan, 0, 1);
    // Damping attenuates high-frequency energy retention smoothly
    binDamp[k] = 1.0 - damping * 0.45 * normF * normF;
  }

  // Build sparse routing map (2 destinations per interior bin, exact column sum <= 1)
  dstLo[0] = 0;
  dstHi[0] = 0;
  dstWLo[0] = 0;
  dstWHi[0] = 0;
  dstLo[lastBin] = lastBin;
  dstHi[lastBin] = lastBin;
  dstWLo[lastBin] = 0;
  dstWHi[lastBin] = 0;

  let maxColSum = 0;
  for (let k = 1; k < lastBin; k++) {
    const fSrc = k * binHz;
    let fDst = fSrc;

    if (mode === 'upward') {
      fDst = fSrc * Math.max(1.02, absRatio);
    } else if (mode === 'downward') {
      fDst = fSrc / Math.max(1.02, absRatio);
    } else if (mode === 'octaveCascade') {
      fDst = interval < 0 ? fSrc * 0.5 : fSrc * 2.0;
    } else if (mode === 'harmonicCascade') {
      // Maps bin to harmonic ratio (default 1.5x fifth or 2x octave via interval)
      const hRatio = Math.abs(interval) < 0.5 ? 1.5 : signedRatio;
      fDst = fSrc * hRatio;
    } else if (mode === 'mirror') {
      // Log-frequency mirror around center Hz: log(fDst) = 2*log(center) - log(fSrc)
      fDst = fSrc > 1e-3 ? (center * center) / fSrc : 0;
    } else if (mode === 'cyclic') {
      // Cyclic permutation across 16 log-spaced spectral bands
      const norm = clamp((Math.log2(Math.max(40, fSrc)) - logMin) / logSpan, 0, 0.9999);
      const bandIdx = Math.floor(norm * FEEDBACK_MATRIX_CYCLIC_BANDS);
      const fracInBand = norm * FEEDBACK_MATRIX_CYCLIC_BANDS - bandIdx;
      const nextBand =
        ((bandIdx + bandDir * bandStep) % FEEDBACK_MATRIX_CYCLIC_BANDS + FEEDBACK_MATRIX_CYCLIC_BANDS) %
        FEEDBACK_MATRIX_CYCLIC_BANDS;
      const dstNorm = (nextBand + fracInBand) / FEEDBACK_MATRIX_CYCLIC_BANDS;
      fDst = Math.pow(2.0, logMin + dstNorm * logSpan);
    } else {
      // 'diffuse': identity routing (energy spread handled by conservative diffusion operator)
      fDst = fSrc;
    }

    const kDst = fDst / binHz;
    if (!Number.isFinite(kDst) || kDst < 1.0 || kDst > lastBin - 1) {
      // Out-of-band energy dissipates safely (never wraps around Nyquist/DC)
      dstLo[k] = k;
      dstHi[k] = k;
      dstWLo[k] = 0;
      dstWHi[k] = 0;
    } else {
      const lo = Math.floor(kDst);
      const hi = lo < lastBin - 1 ? lo + 1 : lo;
      const frac = hi > lo ? kDst - lo : 0;
      dstLo[k] = lo;
      dstHi[k] = hi;
      dstWLo[k] = 1.0 - frac;
      dstWHi[k] = frac;
      const colSum = dstWLo[k] + dstWHi[k];
      if (colSum > maxColSum) maxColSum = colSum;
    }
  }

  coeff.maxRoutingColumnSum = maxColSum; // Guaranteed <= 1.0
  const hopSec = hopSize / sampleRate;
  const baseDiff = mode === 'diffuse' ? Math.max(0.35, diffusion) : diffusion;
  coeff.diffusionStep = clamp(baseDiff * (1.0 - Math.exp(-hopSec * 24.0)) * 0.45, 0, 0.45);
}

export function prepareFeedbackMatrix(config, _shared, parameters) {
  const numBins = (config.fftSize >> 1) + 1;
  const hopSize = config.fftSize / config.overlap;
  const p = parameters || {};

  const state = {
    persistent: {
      smoothedMix: p.mix !== undefined ? p.mix : FEEDBACK_MATRIX_PARAM_SPECS.mix.default,
      smoothedFeedback: p.feedback !== undefined ? p.feedback : FEEDBACK_MATRIX_PARAM_SPECS.feedback.default,
      smoothedTransfer: p.transfer !== undefined ? p.transfer : FEEDBACK_MATRIX_PARAM_SPECS.transfer.default,
      smoothedExcitation: p.excitation !== undefined ? p.excitation : FEEDBACK_MATRIX_PARAM_SPECS.excitation.default,
      rngState: MATRIX_PRNG_SEED,
      clearing: false,
      clearFade: 1.0,
      saturationEvents: 0,
      lastPeakInternalEnergy: 0,
      channels: [
        {
          stateEnergy: new Float32Array(numBins),
          statePhase: new Float32Array(numBins),
        },
        {
          stateEnergy: new Float32Array(numBins),
          statePhase: new Float32Array(numBins),
        },
      ],
    },
    scratch: {
      nextEnergyL: new Float32Array(numBins),
      nextEnergyR: new Float32Array(numBins),
      diffScratch: new Float32Array(numBins),
      memMask: new Float32Array(numBins).fill(1.0),
      complexPair: new Float32Array(2),
    },
    coefficients: {
      dstLo: new Int32Array(numBins),
      dstHi: new Int32Array(numBins),
      dstWLo: new Float32Array(numBins),
      dstWHi: new Float32Array(numBins),
      binDamp: new Float32Array(numBins).fill(1.0),
      diffusionStep: 0.0,
      maxRoutingColumnSum: 1.0,
    },
    meta: {
      numBins,
      fftSize: config.fftSize,
      hopSize,
      sampleRate: config.sampleRate,
      coherentGain: config.coherentGain || 0.5,
    },
  };

  updateFeedbackMatrixParameters(state, {
    mode: p.mode !== undefined ? p.mode : FEEDBACK_MATRIX_PARAM_SPECS.mode.default,
    interval: p.interval !== undefined ? p.interval : FEEDBACK_MATRIX_PARAM_SPECS.interval.default,
    center: p.center !== undefined ? p.center : FEEDBACK_MATRIX_PARAM_SPECS.center.default,
    damping: p.damping !== undefined ? p.damping : FEEDBACK_MATRIX_PARAM_SPECS.damping.default,
    diffusion: p.diffusion !== undefined ? p.diffusion : FEEDBACK_MATRIX_PARAM_SPECS.diffusion.default,
  });

  return state;
}

export function clearFeedbackMatrixState(state, options = {}) {
  if (!state || !state.persistent) return false;
  if (options && options.immediate) {
    state.persistent.clearing = false;
    state.persistent.clearFade = 1.0;
    for (let ch = 0; ch < 2; ch++) {
      state.persistent.channels[ch].stateEnergy.fill(0);
      state.persistent.channels[ch].statePhase.fill(0);
    }
    return true;
  }
  state.persistent.clearing = true;
  state.persistent.clearFade = 1.0;
  return true;
}

export function resetFeedbackMatrix(state, policy = STATE_POLICIES.RESET, parameters = null) {
  if (policy === STATE_POLICIES.PRESERVE) return;
  clearFeedbackMatrixState(state, { immediate: true });
  state.persistent.rngState = MATRIX_PRNG_SEED;
  state.persistent.saturationEvents = 0;
  state.persistent.lastPeakInternalEnergy = 0;
  if (parameters) {
    state.persistent.smoothedMix = parameters.mix;
    state.persistent.smoothedFeedback = parameters.feedback;
    state.persistent.smoothedTransfer = parameters.transfer;
    state.persistent.smoothedExcitation = parameters.excitation;
  }
}

export function stepFeedbackMatrixSmoother(state, parameters, alpha, snap) {
  if (snap) {
    state.persistent.smoothedMix = parameters.mix;
    state.persistent.smoothedFeedback = parameters.feedback;
    state.persistent.smoothedTransfer = parameters.transfer;
    state.persistent.smoothedExcitation = parameters.excitation;
    return;
  }
  const oneMinusA = 1.0 - alpha;
  state.persistent.smoothedMix = state.persistent.smoothedMix * alpha + parameters.mix * oneMinusA;
  state.persistent.smoothedFeedback =
    state.persistent.smoothedFeedback * alpha + parameters.feedback * oneMinusA;
  state.persistent.smoothedTransfer =
    state.persistent.smoothedTransfer * alpha + parameters.transfer * oneMinusA;
  state.persistent.smoothedExcitation =
    state.persistent.smoothedExcitation * alpha + parameters.excitation * oneMinusA;
}

export function onFeedbackMatrixParamChange(state, parameters, key) {
  if (key === 'diffusion') {
    const hopSec = state.meta.hopSize / state.meta.sampleRate;
    const mode = parameters.mode || 'upward';
    const diffusion = clamp(finiteOr(parameters.diffusion, 0.2), 0, 1);
    const baseDiff = mode === 'diffuse' ? Math.max(0.35, diffusion) : diffusion;
    state.coefficients.diffusionStep = clamp(baseDiff * (1.0 - Math.exp(-hopSec * 24.0)) * 0.45, 0, 0.45);
    return;
  }
  if (
    key === 'mode' ||
    key === 'interval' ||
    key === 'center' ||
    key === 'damping'
  ) {
    updateFeedbackMatrixParameters(state, parameters);
  }
}

export function processFeedbackMatrix(frame, state, parameters, context) {
  const numBins = frame.numBins;
  const fftSize = frame.fftSize;
  const magL = frame.magL;
  const phaseL = frame.phaseL;
  const magR = frame.magR;
  const phaseR = frame.phaseR;
  const omega = frame.shared.omega;
  const diagnostics = context ? context.diagnostics : null;

  const useSmoothed = Boolean(context && context.inStftLoop && context.paramSmoothingEnabled);
  const rawMix = useSmoothed ? state.persistent.smoothedMix : parameters.mix;
  const mix = clamp(Number.isFinite(rawMix) ? rawMix : 0, 0, 1);
  const rawFb = useSmoothed ? state.persistent.smoothedFeedback : parameters.feedback;
  const feedback = clamp(Number.isFinite(rawFb) ? rawFb : 0.72, 0, FEEDBACK_MATRIX_MAX_FEEDBACK);
  const rawTr = useSmoothed ? state.persistent.smoothedTransfer : parameters.transfer;
  const transfer = clamp(Number.isFinite(rawTr) ? rawTr : 0.55, 0, 1);
  const rawExc = useSmoothed ? state.persistent.smoothedExcitation : parameters.excitation;
  const excitation = clamp(Number.isFinite(rawExc) ? rawExc : 0.85, 0, 2.0);

  const maxEnergyParam = clamp(finiteOr(parameters.maxEnergy, 1.5), 0.2, 4.0);
  const phaseMode = parameters.phaseMode || 'propagate';
  const memSlotId = parameters.memorySlot || 'none';
  const lastBin = numBins - 1;

  // Musical short fade-out clear (~20 ms)
  if (state.persistent.clearing) {
    const hopSec = state.meta.hopSize / state.meta.sampleRate;
    state.persistent.clearFade -= hopSec / 0.02;
    if (state.persistent.clearFade <= 0.001) {
      clearFeedbackMatrixState(state, { immediate: true });
    } else {
      const cf2 = state.persistent.clearFade * state.persistent.clearFade;
      for (let ch = 0; ch < 2; ch++) {
        const e = state.persistent.channels[ch].stateEnergy;
        for (let k = 0; k < numBins; k++) e[k] *= cf2;
      }
    }
  }

  // Optional Memory Slot spectral weighting mask (normalized to [0, 1] -> never increases column sum!)
  let hasMemMask = false;
  const memMask = state.scratch.memMask;
  if (memSlotId !== 'none' && context && context.memoryBank) {
    const slot = context.memoryBank.getSlot(memSlotId);
    if (slot && slot.occupied && slot.valid && !slot.silent) {
      let peakM = 0;
      for (let k = 0; k < numBins; k++) {
        if (slot.mag[k] > peakM) peakM = slot.mag[k];
      }
      if (peakM > 1e-9) {
        const invPeak = 1.0 / peakM;
        for (let k = 0; k < numBins; k++) {
          memMask[k] = clamp(slot.mag[k] * invPeak, 0, 1);
        }
        hasMemMask = true;
      }
    }
  }

  const coeff = state.coefficients;
  const dstLo = coeff.dstLo;
  const dstHi = coeff.dstHi;
  const dstWLo = coeff.dstWLo;
  const dstWHi = coeff.dstWHi;
  const binDamp = coeff.binDamp;
  const diffStep = coeff.diffusionStep;

  // Energy retention per frame:
  // - 'perFrame': legacy M5 behavior, feedback^2 <= 0.96^2 = 0.9216 < 1.0
  // - 'timeNormalized': converts feedback from reference hop (512/48000 s) to current hopSec
  //   so physical decay time (T60) is invariant across FFT sizes, overlaps, and sample rates.
  const timeMode = parameters.timeMode === 'timeNormalized' ? 'timeNormalized' : 'perFrame';
  let effFeedback = feedback;
  if (timeMode === 'timeNormalized') {
    const hopSec = state.meta.hopSize / state.meta.sampleRate;
    const hopRatio = hopSec / FEEDBACK_MATRIX_REF_HOP_SEC;
    const maxEffFb = Math.pow(FEEDBACK_MATRIX_MAX_FEEDBACK, hopRatio);
    effFeedback = feedback > 1e-6 ? Math.min(maxEffFb, Math.pow(feedback, hopRatio)) : 0;
  }
  const fbEnergy = effFeedback * effFeedback;
  const excEnergyGain = state.persistent.clearing ? 0 : excitation * excitation * 0.35;

  const fftRefScale = fftSize * frame.coherentGain * 0.5;
  const binEnergyCap = (maxEnergyParam * fftRefScale) * (maxEnergyParam * fftRefScale) * 0.9;
  const globalEnergyCap = (maxEnergyParam * fftRefScale) * (maxEnergyParam * fftRefScale) * 1.8;

  const ch0 = state.persistent.channels[0];
  const ch1 = state.persistent.channels[1];
  const nextEL = state.scratch.nextEnergyL;
  const nextER = state.scratch.nextEnergyR;
  const diffScratch = state.scratch.diffScratch;
  const savedRng = state.persistent.rngState;
  let rng = savedRng;

  // 1. Order-independent sparse energy routing: E_next = D * R * E_prev + G * E_in
  for (let ch = 0; ch < 2; ch++) {
    rng = savedRng; // Synchronized PRNG keeps mono centered
    const c = ch === 0 ? ch0 : ch1;
    const prevE = c.stateEnergy;
    const nextE = ch === 0 ? nextEL : nextER;
    const magIn = ch === 0 ? magL : magR;
    const phaseIn = ch === 0 ? phaseL : phaseR;
    const stPhase = c.statePhase;

    nextE.fill(0);

    // Scatter energy from previous frame state (strictly read-only prevE -> write-only nextE)
    for (let k = 1; k < lastBin; k++) {
      const eSrc = prevE[k];
      if (eSrc <= 1e-14) continue;
      const retained = eSrc * fbEnergy * binDamp[k];
      const effTr = hasMemMask ? transfer * memMask[k] : transfer;
      const stay = retained * (1.0 - effTr);
      const move = retained * effTr;
      nextE[k] += stay;
      const wLo = dstWLo[k];
      const wHi = dstWHi[k];
      if (wLo > 0) nextE[dstLo[k]] += move * wLo;
      if (wHi > 0) nextE[dstHi[k]] += move * wHi;
    }

    // Optional exact unilateral-energy-conserving diffusion
    if (diffStep > 1e-5) {
      diffuseScalarConservative(nextE, diffScratch, numBins, diffStep);
    }

    // Add live excitation energy with per-bin soft saturation & update phase
    for (let k = 0; k < numBins; k++) {
      const mIn = magIn[k];
      const eIn = mIn * mIn * excEnergyGain;
      let eTotal = nextE[k] + eIn;

      // Per-bin soft ceiling
      if (eTotal > binEnergyCap) {
        eTotal = binEnergyCap * (1.0 + 0.1 * Math.tanh((eTotal - binEnergyCap) / binEnergyCap));
        state.persistent.saturationEvents++;
      } else if (eTotal < 1e-14 || !Number.isFinite(eTotal)) {
        eTotal = 0;
      }
      nextE[k] = eTotal;

      // Destination-coherent phase evolution
      if (k === 0 || k === lastBin) {
        stPhase[k] = Math.cos(phaseIn[k]) < 0 ? Math.PI : 0;
      } else if (phaseMode === 'preserve') {
        stPhase[k] = phaseIn[k];
      } else {
        let jitter = 0;
        if (phaseMode === 'diffuse') {
          rng = stepXorshift32(rng);
          jitter = (((rng >>> 0) / 4294967296) - 0.5) * 0.45 * Math.PI;
        }
        const advanced = wrapPhase(stPhase[k] + omega[k] + jitter);
        if (eIn > 1e-10 && eTotal > 1e-10) {
          const blendW = clamp((eIn / eTotal) * 0.45, 0, 0.55);
          stPhase[k] = blendPhaseCircular(advanced, phaseIn[k], blendW);
        } else {
          stPhase[k] = advanced;
        }
      }
    }
  }

  state.persistent.rngState = rng;

  // 2. Stereo-linked global unilateral energy ceiling (provable bound independent of master limiter)
  let totalUnilateralL = nextEL[0] + nextEL[lastBin];
  let totalUnilateralR = nextER[0] + nextER[lastBin];
  for (let k = 1; k < lastBin; k++) {
    totalUnilateralL += 2.0 * nextEL[k];
    totalUnilateralR += 2.0 * nextER[k];
  }
  const stereoEnergy = 0.5 * (totalUnilateralL + totalUnilateralR);
  if (stereoEnergy > state.persistent.lastPeakInternalEnergy) {
    state.persistent.lastPeakInternalEnergy = stereoEnergy;
  }
  if (stereoEnergy > globalEnergyCap && stereoEnergy > 1e-12) {
    const scaleE = globalEnergyCap / stereoEnergy;
    for (let k = 0; k < numBins; k++) {
      nextEL[k] *= scaleE;
      nextER[k] *= scaleE;
    }
    state.persistent.saturationEvents++;
  }

  // Commit next state atomically
  ch0.stateEnergy.set(nextEL);
  ch1.stateEnergy.set(nextER);

  if (mix <= 1e-6) {
    return;
  }

  // 3. Complex dry/wet blend back to polar frame
  const pair = state.scratch.complexPair;
  const magKnee = fftSize * 1.1;
  const magCeiling = fftSize * 1.6;

  for (let ch = 0; ch < 2; ch++) {
    const c = ch === 0 ? ch0 : ch1;
    const mag = ch === 0 ? magL : magR;
    const phase = ch === 0 ? phaseL : phaseR;
    const stE = c.stateEnergy;
    const stP = c.statePhase;

    for (let k = 0; k < numBins; k++) {
      const wetMag = stE[k] > 0 ? Math.sqrt(stE[k]) : 0;
      if (k === 0 || k === lastBin) {
        const reOut = (1.0 - mix) * mag[k] * Math.cos(phase[k]) + mix * wetMag * Math.cos(stP[k]);
        mag[k] = clampSafeMagnitude(Math.abs(reOut), magKnee, magCeiling, diagnostics);
        phase[k] = reOut < 0 ? Math.PI : 0;
      } else {
        complexLerpPolar(mag[k], phase[k], wetMag, stP[k], mix, pair);
        mag[k] = clampSafeMagnitude(pair[0], magKnee, magCeiling, diagnostics);
        phase[k] = Number.isFinite(pair[1]) ? pair[1] : phase[k];
      }
    }
  }
}

export function processFeedbackMatrixBypass(_frame, _state) {
  // No-op in bypass
}

export function estimateFeedbackMatrixResources(config) {
  const numBins = (config.fftSize >> 1) + 1;
  const f32Buf = numBins * F32;
  const i32Buf = numBins * I32;

  // Persistent: 2ch * (stateEnergy, statePhase)
  const persistentBytes = 2 * 2 * f32Buf;
  // Scratch: nextEnergyL, nextEnergyR, diffScratch, memMask, complexPair
  const scratchBytes = 4 * f32Buf + 2 * F32;
  // Coefficients: dstLo(I32), dstHi(I32), dstWLo(F32), dstWHi(F32), binDamp(F32)
  const coefficientBytes = 2 * i32Buf + 3 * f32Buf;

  return {
    moduleId: 'feedbackMatrix',
    persistentBytes,
    scratchBytes,
    coefficientBytes,
    totalBytes: persistentBytes + scratchBytes + coefficientBytes,
    buffers: [
      { name: 'channels[2].stateEnergy/statePhase', classification: 'persistent', dtype: 'Float32Array', length: 4 * numBins, bytes: persistentBytes },
      { name: 'nextEnergyL/R + diffScratch + memMask', classification: 'scratch', dtype: 'Float32Array', length: 4 * numBins + 2, bytes: scratchBytes },
      { name: 'sparseRouting(dstLo/Hi, wLo/Hi) + binDamp', classification: 'coefficients', dtype: 'Mixed', length: 5 * numBins, bytes: coefficientBytes },
    ],
    complexityClass: 'O(K * 2)',
    opsPerFrameEstimate: null,
    details: {
      connectionsPerBin: 2,
      cyclicBands: FEEDBACK_MATRIX_CYCLIC_BANDS,
      maxFeedbackBound: FEEDBACK_MATRIX_MAX_FEEDBACK,
      usesSidechain: false,
      dependsOnMagnitude: true,
      dependsOnPhase: true,
      dependsOnEnvelope: false,
      needsSmoothing: true,
      scratchReusable: true,
    },
  };
}

export const feedbackMatrixModule = Object.freeze({
  descriptor: feedbackMatrixDescriptor,
  prepare: prepareFeedbackMatrix,
  reset: resetFeedbackMatrix,
  updateParameters: updateFeedbackMatrixParameters,
  process: processFeedbackMatrix,
  processBypass: processFeedbackMatrixBypass,
  estimateResources: estimateFeedbackMatrixResources,
  stepFrameSmoother: stepFeedbackMatrixSmoother,
  onParamChange: onFeedbackMatrixParamChange,
  clearMemory: clearFeedbackMatrixState,
  requiresSidechain: () => false,
});
