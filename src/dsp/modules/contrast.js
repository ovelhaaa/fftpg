/**
 * Spectral Contrast Module (id: 'contrast') — M3 Creative Spectral Operations
 *
 * Transforms the relative balance between spectral peaks and valleys around an
 * O(K) octave-scaled local spectral reference E[k] (independent of sidechain B):
 *
 * Modes (6):
 *   - enhancePeaks     : Expands peak-to-valley contrast (R^gamma, gamma >= 1)
 *   - flatten          : Compresses contrast toward local envelope (R^(1/gamma))
 *   - excavate         : Deepens spectral valleys below relative threshold
 *   - revealDetails    : Elevates subtle spectral details without boosting silence
 *   - peakIsolation    : Continuous soft extraction of dominant local peaks
 *   - spectralNegative : [Experimental] Regularized local contrast inversion around E[k]
 *
 * Stereo modes:
 *   - linked      : Shared L/R energy reference & gain (zero stereo image drift)
 *   - independent : Independent per-channel local reference
 *
 * Pure ES module, zero DOM/Web Audio/Node dependencies, zero hot-path allocations.
 * Prepared for future C/C++ (CMSIS-DSP) porting.
 */

import { clamp, computeSmoothingAlpha, finiteOr } from '../core/math.js';
import { SPECTRAL_REPRESENTATIONS } from '../core/spectral-frame.js';
import { STATE_POLICIES } from '../runtime/state-lifecycle.js';
import {
  computeSpectralPeak,
  computeStereoSpectralEnergy,
  computeMaskedStereoSpectralEnergy,
  computeOutputCompensationGain,
  clampSafeMagnitude,
} from '../core/spectral-normalization.js';
import {
  buildOctaveSmoothCoeffs,
  extractLocalSpectralReference,
} from '../core/spectral-envelope.js';
import { lerpMag, buildFreqRangeMask } from '../core/spectral-interpolation.js';

const F32 = Float32Array.BYTES_PER_ELEMENT;

export const CONTRAST_MODES = Object.freeze([
  'enhancePeaks',
  'flatten',
  'excavate',
  'revealDetails',
  'peakIsolation',
  'spectralNegative',
]);

export const CONTRAST_STEREO_MODES = Object.freeze(['linked', 'independent']);

export const CONTRAST_PARAM_SPECS = Object.freeze({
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
    values: CONTRAST_MODES,
    default: 'enhancePeaks',
    unit: null,
    mutability: 'topological',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: true,
  }),
  amount: Object.freeze({
    type: 'number',
    min: 0,
    max: 1,
    default: 0.75,
    unit: 'ratio',
    mutability: 'realtime',
    smoothing: { kind: 'frame-exponential', tauMs: 18 },
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  contrast: Object.freeze({
    type: 'number',
    min: 0.1,
    max: 4.0,
    default: 1.8,
    unit: 'gamma',
    mutability: 'realtime',
    smoothing: { kind: 'frame-exponential', tauMs: 18 },
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  width: Object.freeze({
    type: 'number',
    min: 0.1,
    max: 2.0,
    default: 0.5,
    unit: 'octaves',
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
    default: 1.0,
    unit: 'ratio',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  floor: Object.freeze({
    type: 'number',
    min: 0.001,
    max: 0.5,
    default: 0.02,
    unit: 'ratio',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  maxGain: Object.freeze({
    type: 'number',
    min: 1,
    max: 12,
    default: 4.0,
    unit: 'linear',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  response: Object.freeze({
    type: 'number',
    min: 0,
    max: 0.5,
    default: 0.02,
    unit: 's',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  stereoMode: Object.freeze({
    type: 'enum',
    values: CONTRAST_STEREO_MODES,
    default: 'linked',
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
    default: 20,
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
    default: 20000,
    unit: 'Hz',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  outputComp: Object.freeze({
    type: 'boolean',
    default: false,
    unit: null,
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
});

export const contrastDescriptor = Object.freeze({
  id: 'contrast',
  name: 'Spectral Contrast',
  shortName: 'Contrast',
  category: 'spectral-dynamics',
  accentColor: '#f472b6',
  version: '1.0.0',
  inputs: Object.freeze(['mainStereo']),
  outputs: Object.freeze(['mainStereo']),
  domain: SPECTRAL_REPRESENTATIONS.POLAR,
  preferredRepresentation: SPECTRAL_REPRESENTATIONS.POLAR,
  stereoMode: 'selectable-linked-or-independent',
  stateful: true,
  stochastic: false,
  usesSidechain: false,
  latencyFrames: 0,
  resetOnBypass: false,
  resetOnReorder: false,
  supportedBackends: Object.freeze(['js-audioworklet', 'js-offline']),
  compilerSuitability: 'high',
  parameters: CONTRAST_PARAM_SPECS,
});

export function updateContrastParameters(state, parameters) {
  const hopSec = state.meta.hopSize / state.meta.sampleRate;
  const response = clamp(finiteOr(parameters.response, 0), 0, 0.5);
  state.coefficients.responseAlpha = computeSmoothingAlpha(hopSec, response);

  const width = clamp(finiteOr(parameters.width, 0.5), 0.1, 2.0);
  buildOctaveSmoothCoeffs(
    state.meta.numBins,
    state.meta.fftSize,
    state.meta.sampleRate,
    width,
    state.coefficients.smoothAlpha
  );

  state.coefficients.isFullBand = buildFreqRangeMask(
    state.meta.numBins,
    state.meta.fftSize,
    state.meta.sampleRate,
    parameters.freqMin,
    parameters.freqMax,
    state.coefficients.freqMask
  );
}

export function prepareContrast(config, _shared, parameters) {
  const numBins = (config.fftSize >> 1) + 1;
  const hopSize = config.fftSize / config.overlap;
  const p = parameters || {};

  const state = {
    persistent: {
      smoothedAmount: p.amount !== undefined ? p.amount : CONTRAST_PARAM_SPECS.amount.default,
      smoothedContrast: p.contrast !== undefined ? p.contrast : CONTRAST_PARAM_SPECS.contrast.default,
      smoothedOutComp: 1.0,
      refL: new Float32Array(numBins),
      refR: new Float32Array(numBins),
      hasRefHistory: false,
      hasCompHistory: false,
    },
    scratch: {
      linkedMag: new Float32Array(numBins),
      refRaw: new Float32Array(numBins),
      fwdScratch: new Float32Array(numBins),
      gainBuf: new Float32Array(numBins),
    },
    coefficients: {
      smoothAlpha: new Float32Array(numBins),
      freqMask: new Float32Array(numBins).fill(1.0),
      responseAlpha: 0,
      isFullBand: true,
    },
    meta: {
      numBins,
      fftSize: config.fftSize,
      hopSize,
      sampleRate: config.sampleRate,
      coherentGain: config.coherentGain,
    },
  };

  updateContrastParameters(state, {
    response: p.response !== undefined ? p.response : CONTRAST_PARAM_SPECS.response.default,
    width: p.width !== undefined ? p.width : CONTRAST_PARAM_SPECS.width.default,
    freqMin: p.freqMin !== undefined ? p.freqMin : CONTRAST_PARAM_SPECS.freqMin.default,
    freqMax: p.freqMax !== undefined ? p.freqMax : CONTRAST_PARAM_SPECS.freqMax.default,
  });

  return state;
}

export function resetContrast(state, policy = STATE_POLICIES.RESET, parameters = null) {
  if (policy === STATE_POLICIES.PRESERVE) return;
  state.persistent.smoothedOutComp = 1.0;
  state.persistent.refL.fill(0);
  state.persistent.refR.fill(0);
  state.persistent.hasRefHistory = false;
  state.persistent.hasCompHistory = false;
  if (parameters) {
    state.persistent.smoothedAmount = parameters.amount;
    state.persistent.smoothedContrast = parameters.contrast;
  }
}

export function stepContrastSmoother(state, parameters, alpha, snap) {
  if (snap) {
    state.persistent.smoothedAmount = parameters.amount;
    state.persistent.smoothedContrast = parameters.contrast;
    return;
  }
  const oneMinusA = 1.0 - alpha;
  state.persistent.smoothedAmount = state.persistent.smoothedAmount * alpha + parameters.amount * oneMinusA;
  state.persistent.smoothedContrast = state.persistent.smoothedContrast * alpha + parameters.contrast * oneMinusA;
}

export function onContrastParamChange(state, parameters, key) {
  if (key === 'response' || key === 'width' || key === 'freqMin' || key === 'freqMax') {
    updateContrastParameters(state, parameters);
    if (key === 'width') state.persistent.hasRefHistory = false;
    if (key === 'freqMin' || key === 'freqMax') state.persistent.hasCompHistory = false;
  } else if (key === 'bypass' && parameters.bypass) {
    state.persistent.hasRefHistory = false;
    state.persistent.hasCompHistory = false;
    state.persistent.smoothedOutComp = 1.0;
  } else if (key === 'stereoMode' || key === 'mode') {
    state.persistent.hasRefHistory = false;
    state.persistent.hasCompHistory = false;
  } else if (key === 'outputComp') {
    state.persistent.hasCompHistory = false;
    state.persistent.smoothedOutComp = 1.0;
  }
}

/**
 * Computes the target spectral magnitude T[k] from input magnitude `a` and local
 * spectral reference `e`, respecting floor regularization and maxGain cap.
 */
function computeContrastTarget(mode, a, e, contrast, threshold, floorRatio, floorAbs, maxGain) {
  if (a <= 1e-12 && e <= 1e-12) return 0;
  const safeE = e > floorAbs ? e : floorAbs;
  const r = a / safeE;

  switch (mode) {
    case 'enhancePeaks': {
      const gamma = contrast > 1.0 ? contrast : 1.0;
      if (Math.abs(gamma - 1.0) <= 1e-5) return a;
      // T = E * R^gamma = A * R^(gamma - 1), capped by maxGain
      const gain = r > 1e-9 ? Math.pow(r, gamma - 1.0) : 0;
      return a * (gain > maxGain ? maxGain : gain);
    }
    case 'flatten': {
      const gamma = contrast > 1.0 ? 1.0 / contrast : contrast;
      if (Math.abs(gamma - 1.0) <= 1e-5) return a;
      // Smoothly pull bins toward local reference E without lifting silence
      const gate = a / (a + floorAbs);
      const t = safeE * Math.pow(r > 1e-9 ? r : 0, gamma);
      const maxOut = a * maxGain;
      const bounded = t > maxOut ? maxOut : t;
      return a + gate * (bounded - a);
    }
    case 'excavate': {
      if (r >= threshold) return a;
      const norm = r / threshold;
      const exp = contrast > 0.2 ? contrast : 0.2;
      return a * Math.pow(norm > 0 ? norm : 0, exp);
    }
    case 'revealDetails': {
      if (r >= threshold) return a;
      // Energy gate prevents boosting silence into an artificial noise floor
      const gate = (a * a) / (a * a + floorAbs * floorAbs);
      const safeR = r > floorRatio ? r : floorRatio;
      const strength = 0.5 * (contrast > 0.2 ? contrast : 0.2);
      const rawGain = Math.pow(threshold / safeR, strength);
      const boundedGain = rawGain > maxGain ? maxGain : rawGain < 1.0 ? 1.0 : rawGain;
      return a * (1.0 + gate * (boundedGain - 1.0));
    }
    case 'peakIsolation': {
      const excess = r - threshold;
      if (excess <= 0) return 0;
      const exp = contrast > 0.5 ? contrast : 0.5;
      const p = Math.pow(excess, exp);
      const halfP = Math.pow(0.5, exp);
      const mask = p / (p + halfP);
      return a * mask;
    }
    case 'spectralNegative': {
      // Experimental: regularized inversion around local reference E[k]
      const gate = (e * e) / (e * e + floorAbs * floorAbs);
      const rInv = 1.0 / (r + floorRatio);
      const exp = 0.5 * (contrast > 0.2 ? contrast : 0.2);
      const scaled = Math.pow(rInv, exp);
      const boundedScale = scaled > maxGain ? maxGain : scaled;
      return safeE * boundedScale * gate;
    }
    default:
      return a;
  }
}

export function processContrast(frame, state, parameters, context) {
  const useSmoothed = Boolean(context && context.inStftLoop && context.paramSmoothingEnabled);
  const rawAmount = useSmoothed ? state.persistent.smoothedAmount : parameters.amount;
  const amount = clamp(Number.isFinite(rawAmount) ? rawAmount : 0, 0, 1);

  if (amount <= 1e-6) {
    return;
  }

  const rawContrast = useSmoothed ? state.persistent.smoothedContrast : parameters.contrast;
  const contrast = clamp(Number.isFinite(rawContrast) ? rawContrast : 1.0, 0.1, 4.0);
  const mode = parameters.mode || 'enhancePeaks';
  const threshold = clamp(finiteOr(parameters.threshold, 1.0), 0.25, 3.0);
  const floorRatio = clamp(finiteOr(parameters.floor, 0.02), 0.001, 0.5);
  const maxGain = clamp(finiteOr(parameters.maxGain, 4.0), 1.0, 12.0);
  const stereoMode = parameters.stereoMode === 'independent' ? 'independent' : 'linked';
  const outputComp = Boolean(parameters.outputComp);

  const numBins = frame.numBins;
  const fftSize = frame.fftSize;
  const magL = frame.magL;
  const magR = frame.magR;
  const diagnostics = context ? context.diagnostics : null;

  // Silence fast-path: zero energy produces exact zero output
  const peakL = computeSpectralPeak(magL, numBins);
  const peakR = computeSpectralPeak(magR, numBins);
  const peakMax = peakL > peakR ? peakL : peakR;
  if (peakMax <= 1e-12) {
    return;
  }

  const fftRefScale = fftSize * frame.coherentGain * 0.5;
  const floorAbs = Math.max(1e-7, Math.min(peakMax * floorRatio, fftRefScale * floorRatio * 0.1));
  const magKnee = fftSize * 1.1;
  const magCeiling = fftSize * 1.6;
  const smoothAlpha = state.coefficients.smoothAlpha;
  const freqMask = state.coefficients.freqMask;
  const isFullBand = state.coefficients.isFullBand;
  const respAlpha = state.coefficients.responseAlpha;
  const oneMinusResp = 1.0 - respAlpha;

  const refRaw = state.scratch.refRaw;
  const fwdScratch = state.scratch.fwdScratch;
  const inEnergy = outputComp
    ? isFullBand
      ? computeStereoSpectralEnergy(magL, magR, numBins)
      : computeMaskedStereoSpectralEnergy(magL, magR, freqMask, numBins)
    : 0;

  if (stereoMode === 'linked') {
    const linkedMag = state.scratch.linkedMag;
    const refL = state.persistent.refL;

    for (let k = 0; k < numBins; k++) {
      const l = magL[k];
      const r = magR[k];
      linkedMag[k] = Math.sqrt(0.5 * (l * l + r * r));
    }

    extractLocalSpectralReference(linkedMag, numBins, smoothAlpha, fwdScratch, refRaw);

    if (!state.persistent.hasRefHistory || respAlpha <= 0) {
      refL.set(refRaw);
    } else {
      for (let k = 0; k < numBins; k++) {
        refL[k] = refL[k] * respAlpha + refRaw[k] * oneMinusResp;
      }
    }

    const gainBuf = state.scratch.gainBuf;
    for (let k = 0; k < numBins; k++) {
      const effAmt = isFullBand ? amount : amount * freqMask[k];
      if (effAmt <= 1e-6) {
        gainBuf[k] = 1.0;
        continue;
      }
      const m = linkedMag[k];
      const t = computeContrastTarget(mode, m, refL[k], contrast, threshold, floorRatio, floorAbs, maxGain);
      const outM = lerpMag(m, t, effAmt);
      if (m > 1e-12) {
        const g = outM / m;
        gainBuf[k] = g > maxGain ? maxGain : g < 0 ? 0 : g;
      } else {
        gainBuf[k] = 0;
      }
    }

    for (let k = 0; k < numBins; k++) {
      const g = gainBuf[k];
      magL[k] = clampSafeMagnitude(magL[k] * g, magKnee, magCeiling, diagnostics);
      magR[k] = clampSafeMagnitude(magR[k] * g, magKnee, magCeiling, diagnostics);
    }
  } else {
    // Independent L and R local spectral references
    for (let ch = 0; ch < 2; ch++) {
      const mag = ch === 0 ? magL : magR;
      const ref = ch === 0 ? state.persistent.refL : state.persistent.refR;

      extractLocalSpectralReference(mag, numBins, smoothAlpha, fwdScratch, refRaw);

      if (!state.persistent.hasRefHistory || respAlpha <= 0) {
        ref.set(refRaw);
      } else {
        for (let k = 0; k < numBins; k++) {
          ref[k] = ref[k] * respAlpha + refRaw[k] * oneMinusResp;
        }
      }

      for (let k = 0; k < numBins; k++) {
        const effAmt = isFullBand ? amount : amount * freqMask[k];
        if (effAmt <= 1e-6) continue;
        const a = mag[k];
        const t = computeContrastTarget(mode, a, ref[k], contrast, threshold, floorRatio, floorAbs, maxGain);
        const outM = lerpMag(a, t, effAmt);
        mag[k] = clampSafeMagnitude(outM, magKnee, magCeiling, diagnostics);
      }
    }
  }

  state.persistent.hasRefHistory = true;

  // Optional stereo-linked Output Energy Compensation (masked to processed freq range)
  if (outputComp) {
    const outEnergy = isFullBand
      ? computeStereoSpectralEnergy(magL, magR, numBins)
      : computeMaskedStereoSpectralEnergy(magL, magR, freqMask, numBins);
    const floorE = floorAbs * floorAbs;
    const rawComp = computeOutputCompensationGain(inEnergy, outEnergy, floorE, maxGain);
    const comp =
      respAlpha > 0 && state.persistent.hasCompHistory
        ? state.persistent.smoothedOutComp * respAlpha + rawComp * oneMinusResp
        : rawComp;
    state.persistent.smoothedOutComp = comp;
    state.persistent.hasCompHistory = true;

    const deltaComp = (comp - 1.0) * amount;
    if (Math.abs(deltaComp) > 1e-4) {
      for (let k = 0; k < numBins; k++) {
        const effComp = isFullBand ? 1.0 + deltaComp : 1.0 + deltaComp * freqMask[k];
        if (Math.abs(effComp - 1.0) <= 1e-6) continue;
        magL[k] = clampSafeMagnitude(magL[k] * effComp, magKnee, magCeiling, diagnostics);
        magR[k] = clampSafeMagnitude(magR[k] * effComp, magKnee, magCeiling, diagnostics);
      }
    }
  }
}

export function processContrastBypass(_frame, state) {
  state.persistent.hasRefHistory = false;
  state.persistent.hasCompHistory = false;
  state.persistent.smoothedOutComp = 1.0;
}

export function estimateContrastResources(config) {
  const numBins = (config.fftSize >> 1) + 1;
  const f32Buf = numBins * F32;

  const persistentBytes = 2 * f32Buf; // refL, refR
  const scratchBytes = 4 * f32Buf; // linkedMag, refRaw, fwdScratch, gainBuf
  const coefficientBytes = 2 * f32Buf; // smoothAlpha, freqMask

  return {
    moduleId: 'contrast',
    persistentBytes,
    scratchBytes,
    coefficientBytes,
    totalBytes: persistentBytes + scratchBytes + coefficientBytes,
    buffers: [
      { name: 'refL', classification: 'persistent', dtype: 'Float32Array', length: numBins, bytes: f32Buf },
      { name: 'refR', classification: 'persistent', dtype: 'Float32Array', length: numBins, bytes: f32Buf },
      { name: 'linkedMag', classification: 'scratch', dtype: 'Float32Array', length: numBins, bytes: f32Buf },
      { name: 'refRaw', classification: 'scratch', dtype: 'Float32Array', length: numBins, bytes: f32Buf },
      { name: 'fwdScratch', classification: 'scratch', dtype: 'Float32Array', length: numBins, bytes: f32Buf },
      { name: 'gainBuf', classification: 'scratch', dtype: 'Float32Array', length: numBins, bytes: f32Buf },
      { name: 'smoothAlpha', classification: 'coefficients', dtype: 'Float32Array', length: numBins, bytes: f32Buf },
      { name: 'freqMask', classification: 'coefficients', dtype: 'Float32Array', length: numBins, bytes: f32Buf },
    ],
    complexityClass: 'O(K)',
    opsPerFrameEstimate: null,
    details: {
      temporalHistory: '1-frame smoothed local spectral references (refL, refR) + scalar smoothers',
      usesSidechain: false,
      dependsOnMagnitude: true,
      dependsOnPhase: false,
      dependsOnEnvelope: true,
      needsSmoothing: true,
      scratchReusable: true,
    },
  };
}

export const contrastModule = Object.freeze({
  descriptor: contrastDescriptor,
  prepare: prepareContrast,
  reset: resetContrast,
  updateParameters: updateContrastParameters,
  process: processContrast,
  processBypass: processContrastBypass,
  estimateResources: estimateContrastResources,
  stepFrameSmoother: stepContrastSmoother,
  onParamChange: onContrastParamChange,
  requiresSidechain: () => false,
});
