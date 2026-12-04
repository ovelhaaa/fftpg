/**
 * Spectral Morph Module (id: 'morph') — M3 Creative Spectral Operations
 *
 * Performs gradual spectral hybridization and timbral interpolation between the
 * current chain spectrum A (stereo L/R) and read-only Sidechain B (mono):
 *
 * Modes (6):
 *   - linear   : Linear magnitude interpolation
 *   - log      : Logarithmic (geometric) magnitude interpolation
 *   - power    : Spectral power-domain interpolation
 *   - complex  : Complex linear interpolation (reference time-domain mix equivalent)
 *   - envelope : Transfers smoothed spectral envelope of B onto fine structure of A
 *   - detail   : Preserves spectral envelope of A while morphing fine residual details toward B
 *
 * Pure ES module, zero DOM/Web Audio/Node dependencies, zero hot-path allocations.
 * Prepared for future C/C++ (CMSIS-DSP) porting and Spectral Memory Bank sources.
 */

import { clamp, computeSmoothingAlpha, finiteOr } from '../core/math.js';
import { SPECTRAL_REPRESENTATIONS } from '../core/spectral-frame.js';
import { STATE_POLICIES } from '../runtime/state-lifecycle.js';
import {
  computeStereoSpectralEnergy,
  computeMaskedStereoSpectralEnergy,
  computeSourceAlignmentGain,
  computeOutputCompensationGain,
  clampSafeMagnitude,
} from '../core/spectral-normalization.js';
import {
  MAX_ENV_BANDS,
  createEnvelopeBandTable,
  updateEnvelopeBandTable,
  extractLogBandEnvelope,
  computeSpectralResidual,
} from '../core/spectral-envelope.js';
import {
  lerpMag,
  logLerpMag,
  powerLerpMag,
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

export const MORPH_MODES = Object.freeze([
  'linear',
  'log',
  'power',
  'complex',
  'envelope',
  'detail',
]);

export const MORPH_PHASE_MODES = Object.freeze([
  'phaseA',
  'phaseB',
  'circularBlend',
  'energyWeighted',
  'complex',
]);

export const MORPH_PARAM_SPECS = Object.freeze({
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
  mode: Object.freeze({
    type: 'enum',
    values: MORPH_MODES,
    default: 'envelope',
    unit: null,
    mutability: 'topological',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: true,
  }),
  morph: Object.freeze({
    type: 'number',
    min: 0,
    max: 1,
    default: 0.5,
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
    values: Object.freeze(['raw', 'peakMatch', 'energyMatch']),
    default: 'energyMatch',
    unit: null,
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  phaseMode: Object.freeze({
    type: 'enum',
    values: MORPH_PHASE_MODES,
    default: 'phaseA',
    unit: null,
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  envResolution: Object.freeze({
    type: 'enum',
    values: Object.freeze([8, 16, 24, 32, 48]),
    default: 24,
    unit: 'bands',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  envSmooth: Object.freeze({
    type: 'int',
    min: 0,
    max: 6,
    default: 2,
    unit: 'passes',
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
    default: 0.025,
    unit: 's',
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

export const morphDescriptor = Object.freeze({
  id: 'morph',
  name: 'Spectral Morph',
  shortName: 'Spectral Morph',
  category: 'spectral-morphing',
  accentColor: '#c084fc',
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
  parameters: MORPH_PARAM_SPECS,
});

export function updateMorphParameters(state, parameters) {
  const hopSec = state.meta.hopSize / state.meta.sampleRate;
  const response = clamp(finiteOr(parameters.response, 0), 0, 0.5);
  state.coefficients.responseAlpha = computeSmoothingAlpha(hopSec, response);

  const bands = clamp(Math.round(finiteOr(parameters.envResolution, 24)), 8, MAX_ENV_BANDS);
  if (state.coefficients.envTable.numBands !== bands) {
    updateEnvelopeBandTable(
      state.coefficients.envTable,
      state.meta.numBins,
      state.meta.fftSize,
      state.meta.sampleRate,
      bands
    );
  }

  state.coefficients.isFullBand = buildFreqRangeMask(
    state.meta.numBins,
    state.meta.fftSize,
    state.meta.sampleRate,
    parameters.freqMin,
    parameters.freqMax,
    state.coefficients.freqMask
  );
}

export function prepareMorph(config, _shared, parameters) {
  const numBins = (config.fftSize >> 1) + 1;
  const hopSize = config.fftSize / config.overlap;
  const p = parameters || {};
  const initBands = p.envResolution !== undefined ? p.envResolution : MORPH_PARAM_SPECS.envResolution.default;

  const envTable = createEnvelopeBandTable(numBins);
  updateEnvelopeBandTable(envTable, numBins, config.fftSize, config.sampleRate, initBands);

  const state = {
    persistent: {
      smoothedMorph: p.morph !== undefined ? p.morph : MORPH_PARAM_SPECS.morph.default,
      smoothedBGain: p.bGain !== undefined ? p.bGain : MORPH_PARAM_SPECS.bGain.default,
      smoothedScaleB: 1.0,
      smoothedOutComp: 1.0,
      envAL: new Float32Array(numBins),
      envAR: new Float32Array(numBins),
      envB: new Float32Array(numBins),
      hasEnvHistory: false,
      hasScaleHistory: false,
      hasCompHistory: false,
      lastSourceValid: false,
      lastSourceId: 'liveB',
      lastSourceRevision: -1,
    },
    scratch: {
      bScaled: new Float32Array(numBins),
      envRaw: new Float32Array(numBins),
      resA: new Float32Array(numBins),
      resB: new Float32Array(numBins),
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

  updateMorphParameters(state, {
    response: p.response !== undefined ? p.response : MORPH_PARAM_SPECS.response.default,
    envResolution: initBands,
    freqMin: p.freqMin !== undefined ? p.freqMin : MORPH_PARAM_SPECS.freqMin.default,
    freqMax: p.freqMax !== undefined ? p.freqMax : MORPH_PARAM_SPECS.freqMax.default,
  });

  return state;
}

export function resetMorph(state, policy = STATE_POLICIES.RESET, parameters = null) {
  if (policy === STATE_POLICIES.PRESERVE) return;
  state.persistent.smoothedScaleB = 1.0;
  state.persistent.smoothedOutComp = 1.0;
  state.persistent.envAL.fill(0);
  state.persistent.envAR.fill(0);
  state.persistent.envB.fill(0);
  state.persistent.hasEnvHistory = false;
  state.persistent.hasScaleHistory = false;
  state.persistent.hasCompHistory = false;
  state.persistent.lastSourceValid = false;
  if (parameters) {
    state.persistent.smoothedMorph = parameters.morph;
    state.persistent.smoothedBGain = parameters.bGain;
  }
}

export function stepMorphSmoother(state, parameters, alpha, snap) {
  if (snap) {
    state.persistent.smoothedMorph = parameters.morph;
    state.persistent.smoothedBGain = parameters.bGain;
    return;
  }
  const oneMinusA = 1.0 - alpha;
  state.persistent.smoothedMorph = state.persistent.smoothedMorph * alpha + parameters.morph * oneMinusA;
  state.persistent.smoothedBGain = state.persistent.smoothedBGain * alpha + parameters.bGain * oneMinusA;
}

export function onMorphParamChange(state, parameters, key) {
  if (key === 'response' || key === 'envResolution' || key === 'freqMin' || key === 'freqMax') {
    updateMorphParameters(state, parameters);
    if (key === 'envResolution') {
      state.persistent.hasEnvHistory = false;
    }
    if (key === 'freqMin' || key === 'freqMax') {
      state.persistent.hasCompHistory = false;
    }
  } else if (key === 'normalization' || key === 'source') {
    state.persistent.hasScaleHistory = false;
    state.persistent.hasEnvHistory = false;
    state.persistent.hasCompHistory = false;
  } else if (key === 'outputComp') {
    state.persistent.hasCompHistory = false;
    state.persistent.smoothedOutComp = 1.0;
  } else if (key === 'bypass' && parameters.bypass) {
    state.persistent.hasEnvHistory = false;
    state.persistent.hasScaleHistory = false;
    state.persistent.hasCompHistory = false;
    state.persistent.smoothedOutComp = 1.0;
  } else if (key === 'mode') {
    state.persistent.hasEnvHistory = false;
    state.persistent.hasCompHistory = false;
  }
}

function snapRealEndpointPhase(re) {
  return re < 0 ? Math.PI : 0;
}

function selectMorphedPhase(phaseMode, pA, pB, mA, mB, effMorph, floorAbs) {
  if (phaseMode === 'phaseB' || phaseMode === 'circularBlend') {
    // Continuous circular transition from pA at effMorph=0 toward pB at effMorph=1 (M4 Part A Sec 7)
    return mB > floorAbs ? blendPhaseCircular(pA, pB, effMorph) : pA;
  }
  if (phaseMode === 'energyWeighted' || phaseMode === 'complex') {
    return blendPhaseEnergyWeighted(pA, pB, mA, mB, effMorph, floorAbs);
  }
  // 'phaseA'
  return pA;
}

export function processMorph(frame, state, parameters, context) {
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
  const rawMorph = useSmoothed ? state.persistent.smoothedMorph : parameters.morph;
  const morph = clamp(Number.isFinite(rawMorph) ? rawMorph : 0, 0, 1);

  // Exact identity of A at Morph = 0 (M3 Sec 23)
  if (morph <= 1e-6) {
    return;
  }

  const rawBGain = useSmoothed ? state.persistent.smoothedBGain : parameters.bGain;
  const bGain = clamp(Number.isFinite(rawBGain) ? rawBGain : 1.0, 0, 4.0);
  let mode = parameters.mode || 'envelope';
  const hasPhase = isSourcePhaseCompatible(src);

  // Compatibility matrix (M4 Sec 23 / M6.1 Sec 23):
  // Never fabricate phase for magnitude/envelope-only memory; degrade gracefully during transient crossfades
  if (mode === 'complex' && !hasPhase) {
    if (src.transitioning) {
      mode = 'linear';
    } else {
      return;
    }
  }

  const normMode = parameters.normalization || 'energyMatch';
  const rawPhaseMode = parameters.phaseMode || 'phaseA';
  const phaseMode = hasPhase ? rawPhaseMode : 'phaseA';
  const envSmooth = clamp(Math.round(finiteOr(parameters.envSmooth, 0)), 0, 6);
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
  const floorAbs = Math.max(1e-7, fftRefScale * 1e-4);
  const magKnee = fftSize * 1.1;
  const magCeiling = fftSize * 1.6;
  const freqMask = state.coefficients.freqMask;
  const isFullBand = state.coefficients.isFullBand;
  const respAlpha = state.coefficients.responseAlpha;
  const oneMinusResp = 1.0 - respAlpha;

  const bScaled = state.scratch.bScaled;
  const inEnergy = outputComp
    ? isFullBand
      ? computeStereoSpectralEnergy(magL, magR, numBins)
      : computeMaskedStereoSpectralEnergy(magL, magR, freqMask, numBins)
    : 0;

  // 1. Scale read-only source B (channel L first; R recomputed if stereo source)
  const rawScale = computeSourceAlignmentGain(
    normMode,
    magL,
    magR,
    scMagL,
    numBins,
    bGain,
    floorAbs,
    maxGain
  );
  const effScale =
    respAlpha > 0 && state.persistent.hasScaleHistory
      ? state.persistent.smoothedScaleB * respAlpha + rawScale * oneMinusResp
      : rawScale;
  state.persistent.smoothedScaleB = effScale;
  state.persistent.hasScaleHistory = true;

  for (let k = 0; k < numBins; k++) {
    bScaled[k] = scMagL[k] * effScale;
  }

  // 2. If Envelope or Detail mode, extract smoothed O(K) envelopes (zero extra FFTs)
  const isEnvelopeMode = mode === 'envelope' || mode === 'detail';
  const envTable = state.coefficients.envTable;
  const bandA = state.scratch.bandScratchA;
  const bandB = state.scratch.bandScratchB;
  const envRaw = state.scratch.envRaw;
  const envB = state.persistent.envB;
  const resA = state.scratch.resA;
  const resB = state.scratch.resB;

  if (isEnvelopeMode) {
    extractLogBandEnvelope(bScaled, numBins, envTable, bandA, bandB, envRaw, envSmooth);
    if (!state.persistent.hasEnvHistory || respAlpha <= 0) {
      envB.set(envRaw);
    } else {
      for (let k = 0; k < numBins; k++) {
        envB[k] = envB[k] * respAlpha + envRaw[k] * oneMinusResp;
      }
    }
    if (mode === 'detail') {
      computeSpectralResidual(bScaled, envB, resB, numBins, floorAbs, maxGain);
    }
  }

  // 3. Process stereo channels (A-L + B-L -> L, A-R + B-R -> R)
  const pair = state.scratch.complexPair;
  const lastBin = numBins - 1;
  const useComplex = mode === 'complex' || phaseMode === 'complex';

  for (let ch = 0; ch < 2; ch++) {
    const mag = ch === 0 ? magL : magR;
    const phase = ch === 0 ? phaseL : phaseR;
    const scPhase = ch === 0 ? scPhaseL : scPhaseR;
    let activeEnvB = envB;

    if (ch === 1 && isStereoSource) {
      const rawScaleR = computeSourceAlignmentGain(
        normMode,
        magL,
        magR,
        scMagR,
        numBins,
        bGain,
        floorAbs,
        maxGain
      );
      for (let k = 0; k < numBins; k++) {
        bScaled[k] = scMagR[k] * rawScaleR;
      }
      if (isEnvelopeMode) {
        if (mode === 'detail') {
          extractLogBandEnvelope(bScaled, numBins, envTable, bandA, bandB, envRaw, envSmooth);
          computeSpectralResidual(bScaled, envRaw, resB, numBins, floorAbs, maxGain);
        } else {
          // Reuse resB scratch buffer for R's envelope so L's persistent envB and envRaw remain intact
          extractLogBandEnvelope(bScaled, numBins, envTable, bandA, bandB, resB, envSmooth);
          activeEnvB = resB;
        }
      }
    }

    if (isEnvelopeMode) {
      const envA = ch === 0 ? state.persistent.envAL : state.persistent.envAR;
      extractLogBandEnvelope(mag, numBins, envTable, bandA, bandB, envRaw, envSmooth);
      if (!state.persistent.hasEnvHistory || respAlpha <= 0) {
        envA.set(envRaw);
      } else {
        for (let k = 0; k < numBins; k++) {
          envA[k] = envA[k] * respAlpha + envRaw[k] * oneMinusResp;
        }
      }
      computeSpectralResidual(mag, envA, resA, numBins, floorAbs, maxGain);

      if (mode === 'envelope') {
        for (let k = 0; k < numBins; k++) {
          const effMorph = isFullBand ? morph : morph * freqMask[k];
          if (effMorph <= 1e-6) continue;

          const mA = mag[k];
          // Target at morph=1 is activeEnvB * resA (bounded); interpolating from mA guarantees C0 continuity at morph->0
          const maxAllowed = Math.max(mA * maxGain, activeEnvB[k] * maxGain);
          const rawTarget = activeEnvB[k] * resA[k];
          const boundedTarget = rawTarget > maxAllowed ? maxAllowed : rawTarget;
          const outM = lerpMag(mA, boundedTarget, effMorph);

          mag[k] = clampSafeMagnitude(outM, magKnee, magCeiling, diagnostics);
          if (k === 0 || k === lastBin) {
            phase[k] = snapRealEndpointPhase(Math.cos(phase[k]));
          } else {
            phase[k] = selectMorphedPhase(phaseMode, phase[k], scPhase[k], mA, bScaled[k], effMorph, floorAbs);
          }
        }
      } else {
        // Detail Morph: target at morph=1 is envA * resB (bounded); interpolating from mA guarantees C0 continuity at morph->0
        for (let k = 0; k < numBins; k++) {
          const effMorph = isFullBand ? morph : morph * freqMask[k];
          if (effMorph <= 1e-6) continue;

          const mA = mag[k];
          const eA = envA[k];
          if (eA <= floorAbs) {
            continue;
          }
          const targetM = eA * (resB[k] > maxGain ? maxGain : resB[k]);
          const outM = lerpMag(mA, targetM, effMorph);

          mag[k] = clampSafeMagnitude(outM, magKnee, magCeiling, diagnostics);
          if (k === 0 || k === lastBin) {
            phase[k] = snapRealEndpointPhase(Math.cos(phase[k]));
          } else {
            phase[k] = selectMorphedPhase(phaseMode, phase[k], scPhase[k], mA, bScaled[k], effMorph, floorAbs);
          }
        }
      }
    } else if (useComplex && mode === 'complex') {
      // Exact Complex Morph: Zout = (1 - morph)*ZA + morph*ZB
      for (let k = 0; k < numBins; k++) {
        const effMorph = isFullBand ? morph : morph * freqMask[k];
        if (effMorph <= 1e-6) continue;

        const mA = mag[k];
        const pA = phase[k];
        const mB = bScaled[k];
        const pB = scPhase[k];

        if (k === 0 || k === lastBin) {
          const reOut = (1.0 - effMorph) * mA * Math.cos(pA) + effMorph * mB * Math.cos(pB);
          mag[k] = clampSafeMagnitude(Math.abs(reOut), magKnee, magCeiling, diagnostics);
          phase[k] = snapRealEndpointPhase(reOut);
          continue;
        }

        complexLerpPolar(mA, pA, mB, pB, effMorph, pair);
        mag[k] = clampSafeMagnitude(pair[0], magKnee, magCeiling, diagnostics);
        phase[k] = Number.isFinite(pair[1]) ? pair[1] : pA;
      }
    } else {
      // Linear, Log, or Power Magnitude Morph
      for (let k = 0; k < numBins; k++) {
        const effMorph = isFullBand ? morph : morph * freqMask[k];
        if (effMorph <= 1e-6) continue;

        const mA = mag[k];
        const mB = bScaled[k];
        let outM;
        if (mode === 'log') {
          outM = logLerpMag(mA, mB, effMorph, floorAbs);
        } else if (mode === 'power') {
          outM = powerLerpMag(mA, mB, effMorph);
        } else {
          outM = lerpMag(mA, mB, effMorph);
        }

        mag[k] = clampSafeMagnitude(outM, magKnee, magCeiling, diagnostics);
        if (k === 0 || k === lastBin) {
          phase[k] = snapRealEndpointPhase(Math.cos(phase[k]));
        } else {
          phase[k] = selectMorphedPhase(phaseMode, phase[k], scPhase[k], mA, mB, effMorph, floorAbs);
        }
      }
    }
  }

  state.persistent.hasEnvHistory = true;

  // 4. Optional Output Energy Compensation (masked to processed freq range, stereo-linked, bounded)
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

    const deltaComp = (comp - 1.0) * morph;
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

export function processMorphBypass(_frame, state) {
  state.persistent.hasEnvHistory = false;
  state.persistent.hasScaleHistory = false;
  state.persistent.hasCompHistory = false;
  state.persistent.smoothedOutComp = 1.0;
}

export function estimateMorphResources(config) {
  const numBins = (config.fftSize >> 1) + 1;
  const f32Buf = numBins * F32;
  const i32Buf = numBins * I32;
  const bandF32 = MAX_ENV_BANDS * F32;
  const bandI32 = MAX_ENV_BANDS * I32;

  const persistentBytes = 3 * f32Buf; // envAL, envAR, envB
  const scratchBytes = 4 * f32Buf + 2 * bandF32 + 2 * F32; // bScaled, envRaw, resA, resB, bandScratchA/B, complexPair
  const coefficientBytes = 2 * f32Buf + i32Buf + bandI32; // freqMask, envTable.binPos, envTable.binToBand, envTable.bandCounts

  return {
    moduleId: 'morph',
    persistentBytes,
    scratchBytes,
    coefficientBytes,
    totalBytes: persistentBytes + scratchBytes + coefficientBytes,
    buffers: [
      { name: 'envAL', classification: 'persistent', dtype: 'Float32Array', length: numBins, bytes: f32Buf },
      { name: 'envAR', classification: 'persistent', dtype: 'Float32Array', length: numBins, bytes: f32Buf },
      { name: 'envB', classification: 'persistent', dtype: 'Float32Array', length: numBins, bytes: f32Buf },
      { name: 'bScaled', classification: 'scratch', dtype: 'Float32Array', length: numBins, bytes: f32Buf },
      { name: 'envRaw', classification: 'scratch', dtype: 'Float32Array', length: numBins, bytes: f32Buf },
      { name: 'resA', classification: 'scratch', dtype: 'Float32Array', length: numBins, bytes: f32Buf },
      { name: 'resB', classification: 'scratch', dtype: 'Float32Array', length: numBins, bytes: f32Buf },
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
      temporalHistory: '1-frame smoothed envelopes (envAL, envAR, envB) + scalar smoothers',
      usesSidechain: true,
      dependsOnMagnitude: true,
      dependsOnPhase: true,
      dependsOnEnvelope: true,
      needsSmoothing: true,
      scratchReusable: true,
    },
  };
}

export const morphModule = Object.freeze({
  descriptor: morphDescriptor,
  prepare: prepareMorph,
  reset: resetMorph,
  updateParameters: updateMorphParameters,
  process: processMorph,
  processBypass: processMorphBypass,
  estimateResources: estimateMorphResources,
  stepFrameSmoother: stepMorphSmoother,
  onParamChange: onMorphParamChange,
  requiresSidechain: (params) => !params || !params.source || params.source === 'liveB',
});
