/**
 * Spectral Math Module (id: 'math') — M3 Creative Spectral Operations
 *
 * Performs mathematical operations between the current chain spectrum A (stereo L/R)
 * and the synchronized read-only Sidechain B spectrum (mono):
 *
 * Magnitude domain (10 operations):
 *   add, subtract, difference, multiply, divide, min, max, geometricMean, xor, inverseMask
 *
 * Complex domain (4 operations):
 *   complexAdd, complexSubtract, complexMultiply, complexConjMultiply
 *
 * Pure ES module, zero DOM/Web Audio/Node dependencies, zero hot-path allocations.
 * Prepared for future C/C++ (CMSIS-DSP) porting and Spectral Memory Bank sources.
 */

import { clamp, wrapPhase, computeSmoothingAlpha, finiteOr } from '../core/math.js';
import { SPECTRAL_REPRESENTATIONS } from '../core/spectral-frame.js';
import { STATE_POLICIES } from '../runtime/state-lifecycle.js';
import {
  computeSpectralPeak,
  computeStereoSpectralEnergy,
  computeMaskedStereoSpectralEnergy,
  computeSourceAlignmentGain,
  normalizeToMask01,
  computeOutputCompensationGain,
  clampSafeMagnitude,
} from '../core/spectral-normalization.js';
import {
  MAX_ENV_BANDS,
  createEnvelopeBandTable,
  updateEnvelopeBandTable,
  extractLogBandEnvelope,
} from '../core/spectral-envelope.js';
import {
  lerpMag,
  complexLerpPolar,
  blendPhaseCircular,
  blendPhaseEnergyWeighted,
  buildFreqRangeMask,
} from '../core/spectral-interpolation.js';
import {
  SPECTRAL_SOURCE_IDS,
  createSpectralSourceDescriptor,
  resolveSpectralSource,
  isSourcePhaseCompatible,
} from '../core/spectral-source-provider.js';

const F32 = Float32Array.BYTES_PER_ELEMENT;
const I32 = Int32Array.BYTES_PER_ELEMENT;

export const MATH_OPERATIONS = Object.freeze([
  'add',
  'subtract',
  'difference',
  'multiply',
  'divide',
  'min',
  'max',
  'geometricMean',
  'xor',
  'inverseMask',
  'complexAdd',
  'complexSubtract',
  'complexMultiply',
  'complexConjMultiply',
]);

export const COMPLEX_MATH_OPERATIONS = Object.freeze(
  new Set(['complexAdd', 'complexSubtract', 'complexMultiply', 'complexConjMultiply'])
);

export const MASK_MATH_OPERATIONS = Object.freeze(
  new Set(['multiply', 'divide', 'inverseMask', 'complexMultiply', 'complexConjMultiply'])
);

export const MATH_PARAM_SPECS = Object.freeze({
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
  source: Object.freeze({
    type: 'enum',
    values: SPECTRAL_SOURCE_IDS,
    default: 'liveB',
    unit: null,
    mutability: 'topological',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: true,
  }),
  operation: Object.freeze({
    type: 'enum',
    values: MATH_OPERATIONS,
    default: 'multiply',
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
    default: 1.0,
    unit: 'ratio',
    mutability: 'realtime',
    smoothing: { kind: 'frame-exponential', tauMs: 18 },
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  bGain: Object.freeze({
    type: 'number',
    min: 0,
    max: 4,
    default: 1.0,
    unit: 'linear',
    mutability: 'realtime',
    smoothing: { kind: 'frame-exponential', tauMs: 18 },
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  normalization: Object.freeze({
    type: 'enum',
    values: Object.freeze(['raw', 'peakMatch', 'energyMatch', 'envelopeNorm', 'mask01']),
    default: 'mask01',
    unit: null,
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  phaseMode: Object.freeze({
    type: 'enum',
    values: Object.freeze(['phaseA', 'phaseB', 'phaseBlend', 'complex']),
    default: 'phaseA',
    unit: null,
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
    default: 0.05,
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
    max: 16,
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

export const mathDescriptor = Object.freeze({
  id: 'math',
  name: 'Spectral Math',
  shortName: 'Spectral Math',
  category: 'spectral-algebra',
  accentColor: '#38bdf8',
  version: '1.0.0',
  inputs: Object.freeze(['mainStereo', 'sidechainMono']),
  outputs: Object.freeze(['mainStereo']),
  domain: SPECTRAL_REPRESENTATIONS.POLAR,
  preferredRepresentation: SPECTRAL_REPRESENTATIONS.POLAR,
  stereoMode: 'stereo-linked-source',
  stateful: true,
  stochastic: false,
  usesSidechain: true,
  latencyFrames: 0,
  resetOnBypass: false,
  resetOnReorder: false,
  supportedBackends: Object.freeze(['js-audioworklet', 'js-offline']),
  compilerSuitability: 'high',
  parameters: MATH_PARAM_SPECS,
});

export function updateMathParameters(state, parameters) {
  const hopSec = state.meta.hopSize / state.meta.sampleRate;
  const response = clamp(finiteOr(parameters.response, 0), 0, 0.5);
  state.coefficients.responseAlpha = computeSmoothingAlpha(hopSec, response);
  state.coefficients.isFullBand = buildFreqRangeMask(
    state.meta.numBins,
    state.meta.fftSize,
    state.meta.sampleRate,
    parameters.freqMin,
    parameters.freqMax,
    state.coefficients.freqMask
  );
}

export function prepareMath(config, _shared, parameters) {
  const numBins = (config.fftSize >> 1) + 1;
  const hopSize = config.fftSize / config.overlap;
  const envTable = createEnvelopeBandTable(numBins);
  updateEnvelopeBandTable(envTable, numBins, config.fftSize, config.sampleRate, 24);

  const p = parameters || {};
  const state = {
    persistent: {
      smoothedAmount: p.amount !== undefined ? p.amount : MATH_PARAM_SPECS.amount.default,
      smoothedBGain: p.bGain !== undefined ? p.bGain : MATH_PARAM_SPECS.bGain.default,
      smoothedScaleB: 1.0,
      smoothedOutComp: 1.0,
      smoothedEnvB: new Float32Array(numBins),
      hasEnvHistory: false,
      hasScaleHistory: false,
      hasCompHistory: false,
      lastSourceValid: false,
      lastSourceId: 'liveB',
      lastSourceRevision: -1,
    },
    scratch: {
      bScaled: new Float32Array(numBins),
      bMask: new Float32Array(numBins),
      bEnvRaw: new Float32Array(numBins),
      bandScratchA: new Float32Array(MAX_ENV_BANDS),
      bandScratchB: new Float32Array(MAX_ENV_BANDS),
      complexPair: new Float32Array(2),
      sourceDesc: createSpectralSourceDescriptor(),
    },
    coefficients: {
      freqMask: new Float32Array(numBins).fill(1.0),
      envTable,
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

  updateMathParameters(state, {
    response: p.response !== undefined ? p.response : MATH_PARAM_SPECS.response.default,
    freqMin: p.freqMin !== undefined ? p.freqMin : MATH_PARAM_SPECS.freqMin.default,
    freqMax: p.freqMax !== undefined ? p.freqMax : MATH_PARAM_SPECS.freqMax.default,
  });

  return state;
}

export function resetMath(state, policy = STATE_POLICIES.RESET, parameters = null) {
  if (policy === STATE_POLICIES.PRESERVE) return;
  state.persistent.smoothedScaleB = 1.0;
  state.persistent.smoothedOutComp = 1.0;
  state.persistent.smoothedEnvB.fill(0);
  state.persistent.hasEnvHistory = false;
  state.persistent.hasScaleHistory = false;
  state.persistent.hasCompHistory = false;
  state.persistent.lastSourceValid = false;
  if (parameters) {
    state.persistent.smoothedAmount = parameters.amount;
    state.persistent.smoothedBGain = parameters.bGain;
  }
}

export function stepMathSmoother(state, parameters, alpha, snap) {
  if (snap) {
    state.persistent.smoothedAmount = parameters.amount;
    state.persistent.smoothedBGain = parameters.bGain;
    return;
  }
  const oneMinusA = 1.0 - alpha;
  state.persistent.smoothedAmount = state.persistent.smoothedAmount * alpha + parameters.amount * oneMinusA;
  state.persistent.smoothedBGain = state.persistent.smoothedBGain * alpha + parameters.bGain * oneMinusA;
}

export function onMathParamChange(state, parameters, key) {
  if (key === 'response' || key === 'freqMin' || key === 'freqMax') {
    updateMathParameters(state, parameters);
    if (key === 'freqMin' || key === 'freqMax') {
      state.persistent.hasCompHistory = false;
    }
  } else if (key === 'normalization' || key === 'operation' || key === 'source') {
    state.persistent.hasEnvHistory = false;
    state.persistent.hasScaleHistory = false;
    state.persistent.hasCompHistory = false;
  } else if (key === 'outputComp') {
    state.persistent.hasCompHistory = false;
    state.persistent.smoothedOutComp = 1.0;
  } else if (key === 'bypass' && parameters.bypass) {
    state.persistent.hasEnvHistory = false;
    state.persistent.hasScaleHistory = false;
    state.persistent.hasCompHistory = false;
    state.persistent.smoothedOutComp = 1.0;
  }
}

function snapRealEndpointPhase(re) {
  return re < 0 ? Math.PI : 0;
}

function computeMagnitudeOp(op, a, bVal, bMask, floor, maxGain) {
  switch (op) {
    case 'add':
      return a + bVal;
    case 'subtract': {
      const d = a - bVal;
      return d > 0 ? d : 0;
    }
    case 'difference':
      return Math.abs(a - bVal);
    case 'multiply':
      return a * bMask;
    case 'divide': {
      // Smooth regularized inverse: A / sqrt(Bnorm^2 + floor^2), capped by maxGain
      const denom = Math.sqrt(bMask * bMask + floor * floor);
      const gain = denom > 1e-12 ? 1.0 / denom : maxGain;
      return a * (gain > maxGain ? maxGain : gain);
    }
    case 'min':
      return a < bVal ? a : bVal;
    case 'max':
      return a > bVal ? a : bVal;
    case 'geometricMean':
      return Math.sqrt(a * bVal > 0 ? a * bVal : 0);
    case 'xor': {
      // Continuous smooth spectral XOR: favors regions where one spectrum dominates
      const sumSq = a * a + bVal * bVal + 1e-12;
      const overlapRatio = (2.0 * a * bVal) / sumSq; // 1 when a == bVal, 0 when orthogonal
      return Math.abs(a - bVal) * (1.0 - overlapRatio);
    }
    case 'inverseMask': {
      // Attenuation mask strictly bounded to [0, 1] regardless of normalization (M4 Part A Sec 5)
      const atten = bMask > 1.0 ? 1.0 : bMask < 0.0 ? 0.0 : bMask;
      return a * (1.0 - atten);
    }
    default:
      return a;
  }
}

function prepareMathChannelB(
  chScMag,
  isSecondStereoCh,
  state,
  magL,
  magR,
  numBins,
  fftRefScale,
  floorAbs,
  bGain,
  maxGain,
  normMode,
  isMaskOp,
  needsEnvelope,
  respAlpha,
  oneMinusResp
) {
  const bScaled = state.scratch.bScaled;
  const bMask = state.scratch.bMask;
  const bEnvRaw = state.scratch.bEnvRaw;
  const smoothedEnvB = state.persistent.smoothedEnvB;

  if (needsEnvelope) {
    extractLogBandEnvelope(
      chScMag,
      numBins,
      state.coefficients.envTable,
      state.scratch.bandScratchA,
      state.scratch.bandScratchB,
      bEnvRaw,
      2
    );
    if (!isSecondStereoCh) {
      if (!state.persistent.hasEnvHistory || respAlpha <= 0) {
        smoothedEnvB.set(bEnvRaw);
        state.persistent.hasEnvHistory = true;
      } else {
        for (let k = 0; k < numBins; k++) {
          smoothedEnvB[k] = smoothedEnvB[k] * respAlpha + bEnvRaw[k] * oneMinusResp;
        }
      }
    }
  }
  const activeEnvB = isSecondStereoCh ? bEnvRaw : smoothedEnvB;

  if (isMaskOp || normMode === 'mask01') {
    if (normMode === 'raw') {
      const invRef = fftRefScale > 1e-9 ? bGain / fftRefScale : 0;
      for (let k = 0; k < numBins; k++) {
        bMask[k] = clamp(chScMag[k] * invRef, 0, maxGain);
      }
    } else if (needsEnvelope) {
      normalizeToMask01(chScMag, bMask, numBins, bGain, floorAbs, activeEnvB);
    } else {
      normalizeToMask01(chScMag, bMask, numBins, bGain, floorAbs, null);
    }
  }

  if (!isMaskOp || normMode !== 'mask01') {
    if (needsEnvelope) {
      const peakA = Math.max(computeSpectralPeak(magL, numBins), computeSpectralPeak(magR, numBins));
      const peakB = computeSpectralPeak(chScMag, numBins);
      if (peakB <= floorAbs) {
        bScaled.fill(0);
      } else {
        const refScale = peakA > floorAbs ? peakA : fftRefScale * 0.1;
        const envFloor = Math.max(floorAbs, peakB * 0.02);
        for (let k = 0; k < numBins; k++) {
          const denom = activeEnvB[k] > envFloor ? activeEnvB[k] : envFloor;
          const normVal = clamp(chScMag[k] / denom, 0, maxGain);
          bScaled[k] = normVal * refScale * 0.25 * bGain;
        }
      }
    } else if (normMode === 'mask01') {
      const peakA = Math.max(computeSpectralPeak(magL, numBins), computeSpectralPeak(magR, numBins));
      const scaleA = peakA > floorAbs ? peakA : 0;
      for (let k = 0; k < numBins; k++) {
        bScaled[k] = bMask[k] * scaleA;
      }
    } else {
      const rawScale = computeSourceAlignmentGain(
        normMode,
        magL,
        magR,
        chScMag,
        numBins,
        bGain,
        floorAbs,
        maxGain
      );
      const effScale =
        !isSecondStereoCh && respAlpha > 0 && state.persistent.hasScaleHistory
          ? state.persistent.smoothedScaleB * respAlpha + rawScale * oneMinusResp
          : rawScale;
      if (!isSecondStereoCh) {
        state.persistent.smoothedScaleB = effScale;
        state.persistent.hasScaleHistory = true;
      }
      for (let k = 0; k < numBins; k++) {
        bScaled[k] = chScMag[k] * effScale;
      }
    }
  }
}

export function processMath(frame, state, parameters, context) {
  const sourceId = parameters.source || 'liveB';
  const src = resolveSpectralSource(
    sourceId,
    frame,
    context && context.memoryBank,
    state.scratch.sourceDesc,
    context && context.memorySequencer
  );

  // Absent / empty source policy (M3 Sec 35 / M4 Sec 23): safe passthrough of A + reset incompatible histories
  if (!src.valid || !src.magnitude) {
    if (state.persistent.lastSourceValid) {
      state.persistent.hasEnvHistory = false;
      state.persistent.hasScaleHistory = false;
      state.persistent.hasCompHistory = false;
      state.persistent.lastSourceValid = false;
    }
    return;
  }

  if (
    state.persistent.lastSourceId !== src.sourceId ||
    (!src.isLiveSidechain && state.persistent.lastSourceRevision !== src.revision)
  ) {
    state.persistent.hasEnvHistory = false;
    state.persistent.hasScaleHistory = false;
    state.persistent.hasCompHistory = false;
    state.persistent.lastSourceId = src.sourceId;
    state.persistent.lastSourceRevision = src.revision;
  }
  state.persistent.lastSourceValid = true;

  const useSmoothed = Boolean(context && context.inStftLoop && context.paramSmoothingEnabled);
  const rawAmount = useSmoothed ? state.persistent.smoothedAmount : parameters.amount;
  const amount = clamp(Number.isFinite(rawAmount) ? rawAmount : 0, 0, 1);

  // Amount = 0 produces exact identity of A
  if (amount <= 1e-6) {
    return;
  }

  const rawBGain = useSmoothed ? state.persistent.smoothedBGain : parameters.bGain;
  const bGain = clamp(Number.isFinite(rawBGain) ? rawBGain : 1.0, 0, 4.0);
  const rawOp = parameters.operation || 'multiply';
  const rawIsComplexOp = COMPLEX_MATH_OPERATIONS.has(rawOp);
  const hasPhase = isSourcePhaseCompatible(src);

  // Compatibility matrix (M4 Sec 23 / M6.1 Sec 23):
  // - Never fabricate phase for magnitude/envelope-only slots in complex ops.
  // - During transient Memory Sequencer crossfades, degrade complex ops smoothly to magnitude equivalent with phaseA.
  let op = rawOp;
  let isComplexOp = rawIsComplexOp;
  if (rawIsComplexOp && !hasPhase) {
    if (src.transitioning) {
      op = rawOp === 'complexAdd' ? 'add' : rawOp === 'complexSubtract' ? 'subtract' : 'multiply';
      isComplexOp = false;
    } else {
      return;
    }
  }

  const normMode = parameters.normalization || 'mask01';
  const rawPhaseMode = parameters.phaseMode || 'phaseA';
  const phaseMode = hasPhase ? rawPhaseMode : 'phaseA';
  const floor = clamp(finiteOr(parameters.floor, 0.05), 0.001, 0.5);
  const maxGain = clamp(finiteOr(parameters.maxGain, 4.0), 1.0, 16.0);
  const outputComp = Boolean(parameters.outputComp);

  const numBins = frame.numBins;
  const fftSize = frame.fftSize;
  const magL = frame.magL;
  const phaseL = frame.phaseL;
  const magR = frame.magR;
  const phaseR = frame.phaseR;
  const isStereoSource = src.channels === 2 && Boolean(src.magnitudeR);
  const scMagL = src.magnitude;
  const scMagR = isStereoSource ? src.magnitudeR : src.magnitude;
  const scPhaseL = hasPhase ? src.phase : phaseL;
  const scPhaseR = hasPhase ? (isStereoSource && src.phaseR ? src.phaseR : src.phase) : phaseR;
  const diagnostics = context ? context.diagnostics : null;

  const fftRefScale = fftSize * frame.coherentGain * 0.5;
  const floorAbs = floor * fftRefScale * 0.01;
  const magKnee = fftSize * 1.1;
  const magCeiling = fftSize * 1.6;
  const freqMask = state.coefficients.freqMask;
  const isFullBand = state.coefficients.isFullBand;
  const respAlpha = state.coefficients.responseAlpha;
  const oneMinusResp = 1.0 - respAlpha;

  const bScaled = state.scratch.bScaled;
  const bMask = state.scratch.bMask;
  const bEnvRaw = state.scratch.bEnvRaw;
  const smoothedEnvB = state.persistent.smoothedEnvB;

  const inEnergy = outputComp
    ? isFullBand
      ? computeStereoSpectralEnergy(magL, magR, numBins)
      : computeMaskedStereoSpectralEnergy(magL, magR, freqMask, numBins)
    : 0;

  const isMaskOp = MASK_MATH_OPERATIONS.has(op);
  const needsEnvelope = normMode === 'envelopeNorm';

  prepareMathChannelB(
    scMagL, false, state, magL, magR, numBins, fftRefScale, floorAbs, bGain, maxGain,
    normMode, isMaskOp, needsEnvelope, respAlpha, oneMinusResp
  );

  // 2. Process stereo channels (A-L + B-L -> L, A-R + B-R -> R)
  const pair = state.scratch.complexPair;
  const lastBin = numBins - 1;

  for (let ch = 0; ch < 2; ch++) {
    if (ch === 1 && isStereoSource) {
      prepareMathChannelB(
        scMagR, true, state, magL, magR, numBins, fftRefScale, floorAbs, bGain, maxGain,
        normMode, isMaskOp, needsEnvelope, respAlpha, oneMinusResp
      );
    }
    const mag = ch === 0 ? magL : magR;
    const phase = ch === 0 ? phaseL : phaseR;
    const scMag = ch === 0 ? scMagL : scMagR;
    const scPhase = ch === 0 ? scPhaseL : scPhaseR;

    if (isComplexOp) {
      for (let k = 0; k < numBins; k++) {
        const effAmt = isFullBand ? amount : amount * freqMask[k];
        if (effAmt <= 1e-6) continue;

        const mA = mag[k];
        const pA = phase[k];
        const isRealBin = k === 0 || k === lastBin;

        let tMag = mA;
        let tPhase = pA;

        if (op === 'complexAdd' || op === 'complexSubtract') {
          const mB = bScaled[k];
          const pB = scPhase[k];
          const sign = op === 'complexAdd' ? 1.0 : -1.0;
          if (isRealBin) {
            const reA = mA * Math.cos(pA);
            const reB = mB * Math.cos(pB);
            const reT = reA + sign * reB;
            const reOut = (1.0 - effAmt) * reA + effAmt * reT;
            mag[k] = clampSafeMagnitude(Math.abs(reOut), magKnee, magCeiling, diagnostics);
            phase[k] = snapRealEndpointPhase(reOut);
            continue;
          }
          const reA = mA * Math.cos(pA);
          const imA = mA * Math.sin(pA);
          const reB = mB * Math.cos(pB);
          const imB = mB * Math.sin(pB);
          const reT = reA + sign * reB;
          const imT = imA + sign * imB;
          const reOut = (1.0 - effAmt) * reA + effAmt * reT;
          const imOut = (1.0 - effAmt) * imA + effAmt * imT;
          const outM = Math.hypot(reOut, imOut);
          mag[k] = clampSafeMagnitude(outM, magKnee, magCeiling, diagnostics);
          phase[k] = outM > 1e-12 && Number.isFinite(reOut) && Number.isFinite(imOut) ? Math.atan2(imOut, reOut) : pA;
          continue;
        } else {
          // complexMultiply or complexConjMultiply in polar coordinates (zero redundant Cartesian conversions)
          const mB = bMask[k];
          const pB = scPhase[k];
          tMag = mA * mB;
          tPhase = op === 'complexMultiply' ? wrapPhase(pA + pB) : wrapPhase(pA - pB);

          if (isRealBin) {
            const reA = mA * Math.cos(pA);
            const reT = tMag * Math.cos(tPhase);
            const reOut = (1.0 - effAmt) * reA + effAmt * reT;
            mag[k] = clampSafeMagnitude(Math.abs(reOut), magKnee, magCeiling, diagnostics);
            phase[k] = snapRealEndpointPhase(reOut);
            continue;
          }

          complexLerpPolar(mA, pA, tMag, tPhase, effAmt, pair);
          mag[k] = clampSafeMagnitude(pair[0], magKnee, magCeiling, diagnostics);
          phase[k] = Number.isFinite(pair[1]) ? pair[1] : pA;
        }
      }
    } else {
      // Magnitude-domain operations
      for (let k = 0; k < numBins; k++) {
        const effAmt = isFullBand ? amount : amount * freqMask[k];
        if (effAmt <= 1e-6) continue;

        const mA = mag[k];
        const pA = phase[k];
        const tMag = computeMagnitudeOp(op, mA, bScaled[k], bMask[k], floor, maxGain);
        const outMag = lerpMag(mA, tMag, effAmt);

        mag[k] = clampSafeMagnitude(outMag, magKnee, magCeiling, diagnostics);

        if (k === 0 || k === lastBin) {
          // Real-signal DC / Nyquist phase preservation
          phase[k] = snapRealEndpointPhase(Math.cos(pA));
        } else if (phaseMode === 'phaseB' || phaseMode === 'phaseBlend') {
          // Continuous circular transition from pA at effAmt=0 toward pB at effAmt=1 (M4 Part A Sec 7)
          if (scMag[k] > floorAbs) {
            phase[k] = blendPhaseCircular(pA, scPhase[k], effAmt);
          }
        } else if (phaseMode === 'complex') {
          // Energy-weighted phase blend so 'complex' never silently falls back to phaseA
          phase[k] = blendPhaseEnergyWeighted(pA, scPhase[k], mA, bScaled[k], effAmt, floorAbs);
        }
        // 'phaseA': keep phase[k] untouched
      }
    }
  }

  // 3. Optional Output Energy Compensation (masked to processed freq range, stereo-linked, bounded)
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

export function processMathBypass(_frame, state) {
  state.persistent.hasEnvHistory = false;
  state.persistent.hasScaleHistory = false;
  state.persistent.hasCompHistory = false;
  state.persistent.smoothedOutComp = 1.0;
}

export function estimateMathResources(config) {
  const numBins = (config.fftSize >> 1) + 1;
  const f32Buf = numBins * F32;
  const i32Buf = numBins * I32;
  const bandF32 = MAX_ENV_BANDS * F32;
  const bandI32 = MAX_ENV_BANDS * I32;

  const persistentBytes = f32Buf; // smoothedEnvB
  const scratchBytes = 3 * f32Buf + 2 * bandF32 + 2 * F32; // bScaled, bMask, bEnvRaw, bandScratchA/B, complexPair
  const coefficientBytes = 2 * f32Buf + i32Buf + bandI32; // freqMask, envTable.binPos, envTable.binToBand, envTable.bandCounts

  return {
    moduleId: 'math',
    persistentBytes,
    scratchBytes,
    coefficientBytes,
    totalBytes: persistentBytes + scratchBytes + coefficientBytes,
    buffers: [
      { name: 'smoothedEnvB', classification: 'persistent', dtype: 'Float32Array', length: numBins, bytes: f32Buf },
      { name: 'bScaled', classification: 'scratch', dtype: 'Float32Array', length: numBins, bytes: f32Buf },
      { name: 'bMask', classification: 'scratch', dtype: 'Float32Array', length: numBins, bytes: f32Buf },
      { name: 'bEnvRaw', classification: 'scratch', dtype: 'Float32Array', length: numBins, bytes: f32Buf },
      { name: 'bandScratchA/B', classification: 'scratch', dtype: 'Float32Array', length: 2 * MAX_ENV_BANDS, bytes: 2 * bandF32 },
      { name: 'complexPair', classification: 'scratch', dtype: 'Float32Array', length: 2, bytes: 2 * F32 },
      { name: 'freqMask', classification: 'coefficients', dtype: 'Float32Array', length: numBins, bytes: f32Buf },
      { name: 'envTable.binPos', classification: 'coefficients', dtype: 'Float32Array', length: numBins, bytes: f32Buf },
      { name: 'envTable.binToBand', classification: 'coefficients', dtype: 'Int32Array', length: numBins, bytes: i32Buf },
      { name: 'envTable.bandCounts', classification: 'coefficients', dtype: 'Int32Array', length: MAX_ENV_BANDS, bytes: bandI32 },
    ],
    complexityClass: 'O(K)',
    opsPerFrameEstimate: null,
    details: {
      temporalHistory: '1-frame smoothed envelope (numBins) + scalar smoothers',
      usesSidechain: true,
      dependsOnMagnitude: true,
      dependsOnPhase: true,
      dependsOnEnvelope: true,
      needsSmoothing: true,
      scratchReusable: true,
    },
  };
}

export const mathModule = Object.freeze({
  descriptor: mathDescriptor,
  prepare: prepareMath,
  reset: resetMath,
  updateParameters: updateMathParameters,
  process: processMath,
  processBypass: processMathBypass,
  estimateResources: estimateMathResources,
  stepFrameSmoother: stepMathSmoother,
  onParamChange: onMathParamChange,
  requiresSidechain: (params) => !params || !params.source || params.source === 'liveB',
});
