/**
 * Spectral Diffusion Reverb Module (id: 'diffusionReverb') — M5 Part C
 *
 * True spectral-domain reverberator built on a 4-layer Unitary Hadamard Spectral FDN:
 * - Supports both 'multiLayer' (coprime frame delays [2, 3, 5, 7] scaled by Size)
 *   and 'compact' (1-frame O(K) delay per layer) architectures.
 * - Unitary layer mixing U(theta) = cos(theta)*I + j*sin(theta)*H_4 controlled by Density:
 *   exact norm ||U(theta)||_2 = 1 for ALL Density in [0, 1] (zero runaway modes).
 * - Order-independent non-expansive complex spectral diffusion (||D||_2 <= 1) across bins.
 * - Frequency-dependent T60 decay corrected for per-layer delay length (rho[k]^d_l).
 * - Mode-specific phase dispersion: cloud, glass, darkSpace, harmonicSpace.
 * - Stereo Width: exact mono centering at width=0, energy-preserving orthogonal decorrelation > 0.
 * - Pre-delay ring, Attack tail shaping, Freeze, musical Clear, and strict internal energy bound.
 *
 * Pure ES module, zero DOM/Web Audio/Node dependencies, zero hot-path allocations.
 * Prepared for future C/C++ (CMSIS-DSP) porting.
 */

import { clamp, finiteOr, HALF_PI, TWO_PI } from '../core/math.js';
import { stepXorshift32 } from '../core/prng.js';
import { SPECTRAL_REPRESENTATIONS } from '../core/spectral-frame.js';
import { STATE_POLICIES } from '../runtime/state-lifecycle.js';
import { clampSafeMagnitude } from '../core/spectral-normalization.js';
import {
  buildFrequencyDecayTable,
  limitStereoComplexEnergy,
} from '../core/spectral-decay.js';
import { diffuseComplexNonExpansive } from '../core/spectral-diffusion.js';

const F32 = Float32Array.BYTES_PER_ELEMENT;
const REVERB_PRNG_SEED = 0x3c91a5e7;

export const REVERB_NUM_LAYERS = 4;
export const REVERB_RING_FRAMES = 8; // Power of 2 (mask = 7), supports delays 1..7 frames
export const REVERB_RING_MASK = REVERB_RING_FRAMES - 1;
export const REVERB_MAX_PREDELAY_SEC = 0.15;
export const REVERB_PREDELAY_RING_FRAMES = 16; // Minimum power-of-2 ring frames (legacy default)
export const REVERB_PREDELAY_MASK = REVERB_PREDELAY_RING_FRAMES - 1;

// Shared 4096-entry sine LUT for fast FDN phase rotations (0.00077 rad max error, zero per-instance RAM)
const TRIG_LUT_SIZE = 4096;
const TRIG_LUT_MASK = TRIG_LUT_SIZE - 1;
const TRIG_LUT_QUARTER = TRIG_LUT_SIZE >> 2;
const TRIG_LUT_SCALE = TRIG_LUT_SIZE / TWO_PI;
const SIN_LUT = new Float32Array(TRIG_LUT_SIZE);
for (let i = 0; i < TRIG_LUT_SIZE; i++) {
  SIN_LUT[i] = Math.sin((i * TWO_PI) / TRIG_LUT_SIZE);
}

/**
 * Computes power-of-2 pre-delay ring capacity sufficient for the full 150 ms
 * parameter range at any (sampleRate, fftSize, overlap) configuration.
 */
export function computePreDelayRingFrames(sampleRate, fftSize, overlap) {
  const sr = Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 48000;
  const n = Number.isFinite(fftSize) && fftSize > 0 ? fftSize : 2048;
  const ov = Number.isFinite(overlap) && overlap > 0 ? overlap : 4;
  const hopSize = n / ov;
  const needed = Math.ceil((REVERB_MAX_PREDELAY_SEC * sr) / hopSize) + 2;
  let cap = REVERB_PREDELAY_RING_FRAMES;
  while (cap < needed && cap < 256) {
    cap <<= 1;
  }
  return cap;
}

export const REVERB_MODES = Object.freeze([
  'cloud',
  'glass',
  'darkSpace',
  'harmonicSpace',
]);

export const REVERB_ARCHITECTURES = Object.freeze([
  'multiLayer',
  'compact',
]);

export const DIFFUSION_REVERB_PARAM_SPECS = Object.freeze({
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
    values: REVERB_MODES,
    default: 'cloud',
    unit: null,
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  architecture: Object.freeze({
    type: 'enum',
    values: REVERB_ARCHITECTURES,
    default: 'multiLayer',
    unit: null,
    mutability: 'structural',
    smoothing: null,
    affectsResources: true,
    requiresReset: false,
    isTopological: false,
  }),
  mix: Object.freeze({
    type: 'number',
    min: 0,
    max: 1.0,
    default: 0.45,
    unit: 'ratio',
    mutability: 'realtime',
    smoothing: { kind: 'frame-exponential', tauMs: 18 },
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  decay: Object.freeze({
    type: 'number',
    min: 0.15,
    max: 25.0,
    default: 4.5,
    unit: 's',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  size: Object.freeze({
    type: 'number',
    min: 0,
    max: 1.0,
    default: 0.65,
    unit: 'ratio',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  density: Object.freeze({
    type: 'number',
    min: 0,
    max: 1.0,
    default: 0.7,
    unit: 'ratio',
    mutability: 'realtime',
    smoothing: { kind: 'frame-exponential', tauMs: 18 },
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  diffusion: Object.freeze({
    type: 'number',
    min: 0,
    max: 1.0,
    default: 0.45,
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
    default: 0.45,
    unit: 'ratio',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  attack: Object.freeze({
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
  preDelay: Object.freeze({
    type: 'number',
    min: 0,
    max: 0.15,
    default: 0.02,
    unit: 's',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  modulation: Object.freeze({
    type: 'number',
    min: 0,
    max: 1.0,
    default: 0.25,
    unit: 'ratio',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  width: Object.freeze({
    type: 'number',
    min: 0,
    max: 1.0,
    default: 0.65,
    unit: 'ratio',
    mutability: 'realtime',
    smoothing: { kind: 'frame-exponential', tauMs: 18 },
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  freeze: Object.freeze({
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

export const diffusionReverbDescriptor = Object.freeze({
  id: 'diffusionReverb',
  name: 'Spectral Diffusion Reverb',
  shortName: 'Diff. Reverb',
  category: 'spectral-space',
  accentColor: '#6366f1',
  version: '1.0.0',
  inputs: Object.freeze(['mainStereo']),
  outputs: Object.freeze(['mainStereo']),
  domain: SPECTRAL_REPRESENTATIONS.POLAR,
  preferredRepresentation: SPECTRAL_REPRESENTATIONS.POLAR,
  stereoMode: 'stereo-decorrelated-fdn',
  stateful: true,
  stochastic: true,
  usesSidechain: false,
  latencyFrames: 0,
  resetOnBypass: false,
  resetOnReorder: true,
  supportedBackends: Object.freeze(['js-audioworklet', 'js-offline']),
  compilerSuitability: 'high',
  parameters: DIFFUSION_REVERB_PARAM_SPECS,
});

// Coprime base delays (in STFT frames) for rich non-periodic temporal scattering
const BASE_LAYER_DELAYS = [2, 3, 5, 7];

export function updateDiffusionReverbParameters(state, parameters) {
  const { numBins, fftSize, sampleRate, hopSize, preDelayRingFrames } = state.meta;
  const hopSec = hopSize / sampleRate;
  const coeff = state.coefficients;

  const mode = parameters.mode || 'cloud';
  const arch = parameters.architecture || 'multiLayer';
  const decaySec = clamp(finiteOr(parameters.decay, 4.5), 0.15, 25.0);
  const rawDamping = clamp(finiteOr(parameters.damping, 0.45), 0, 1);
  const size = clamp(finiteOr(parameters.size, 0.65), 0, 1);
  const diffusion = clamp(finiteOr(parameters.diffusion, 0.45), 0, 1);
  const preDelaySec = clamp(finiteOr(parameters.preDelay, 0.02), 0, REVERB_MAX_PREDELAY_SEC);

  // Mode-specific tonal shaping of damping & low-end retention
  let effDamping = rawDamping;
  let lowDecayScale = 1.0;
  if (mode === 'glass') {
    effDamping = rawDamping * 0.45;
    lowDecayScale = 0.72;
  } else if (mode === 'darkSpace') {
    effDamping = clamp(rawDamping * 0.7 + 0.3, 0, 1);
    lowDecayScale = 1.28;
  } else if (mode === 'harmonicSpace') {
    effDamping = rawDamping * 0.75;
    lowDecayScale = 1.05;
  }

  const decayChanged =
    !coeff.initialized ||
    coeff._lastMode !== mode ||
    coeff._lastDecay !== decaySec ||
    coeff._lastDamping !== rawDamping;

  if (decayChanged) {
    // Per-hop base decay table
    buildFrequencyDecayTable(
      numBins,
      fftSize,
      sampleRate,
      hopSize,
      decaySec,
      effDamping,
      lowDecayScale,
      coeff.binHopDecay,
      null
    );
  }

  // Compute integer frame delays for each of the 4 layers and detect discrete tap changes
  let delaysChanged = false;
  const prevD0 = coeff.layerDelays[0];
  const prevD1 = coeff.layerDelays[1];
  const prevD2 = coeff.layerDelays[2];
  const prevD3 = coeff.layerDelays[3];

  if (arch === 'compact') {
    coeff.layerDelays[0] = 1;
    coeff.layerDelays[1] = 1;
    coeff.layerDelays[2] = 1;
    coeff.layerDelays[3] = 1;
  } else {
    for (let l = 0; l < REVERB_NUM_LAYERS; l++) {
      const d = Math.round(1 + (BASE_LAYER_DELAYS[l] - 1) * (0.25 + 0.75 * size));
      coeff.layerDelays[l] = clamp(d, 1, REVERB_RING_FRAMES - 1);
    }
  }

  if (
    coeff.initialized &&
    (prevD0 !== coeff.layerDelays[0] ||
      prevD1 !== coeff.layerDelays[1] ||
      prevD2 !== coeff.layerDelays[2] ||
      prevD3 !== coeff.layerDelays[3])
  ) {
    delaysChanged = true;
    state.persistent.prevLayerDelays[0] = prevD0;
    state.persistent.prevLayerDelays[1] = prevD1;
    state.persistent.prevLayerDelays[2] = prevD2;
    state.persistent.prevLayerDelays[3] = prevD3;
    state.persistent.delayXfadeFrames = 4;
    state.persistent.delayXfadeTotal = 4;
  }

  // Per-layer delay-compensated decay: rho_l[k] = binHopDecay[k]^(delay_l)
  // Only recomputed when decay curve or layer delays actually changed!
  if (decayChanged || delaysChanged || coeff._lastArch !== arch) {
    if (arch === 'compact') {
      coeff.layerBinDecay[0].set(coeff.binHopDecay);
      coeff.layerBinDecay[1].set(coeff.binHopDecay);
      coeff.layerBinDecay[2].set(coeff.binHopDecay);
      coeff.layerBinDecay[3].set(coeff.binHopDecay);
    } else {
      for (let l = 0; l < REVERB_NUM_LAYERS; l++) {
        const d = coeff.layerDelays[l];
        const dst = coeff.layerBinDecay[l];
        if (d === 1) {
          dst.set(coeff.binHopDecay);
        } else {
          for (let k = 0; k < numBins; k++) {
            dst[k] = Math.pow(coeff.binHopDecay[k], d);
          }
        }
      }
    }
  }

  coeff._lastMode = mode;
  coeff._lastDecay = decaySec;
  coeff._lastDamping = rawDamping;
  coeff._lastArch = arch;

  // Pre-delay in integer frames (sized dynamically to support full 150 ms across all FFT/overlap)
  const nextPreDelayFrames = clamp(Math.round(preDelaySec / hopSec), 0, preDelayRingFrames - 1);
  if (coeff.initialized && nextPreDelayFrames !== coeff.preDelayFrames) {
    state.persistent.prevPreDelayFrames = coeff.preDelayFrames;
    state.persistent.preDelayXfadeFrames = 4;
    state.persistent.preDelayXfadeTotal = 4;
  }
  coeff.preDelayFrames = nextPreDelayFrames;

  // Time-normalized spectral diffusion step (strictly in [0, 0.45] for smooth non-expansive spread)
  coeff.diffusionStep = clamp(diffusion * (1.0 - Math.exp(-hopSec * 24.0)) * 0.5, 0, 0.45);
  coeff.isCompact = arch === 'compact';
  coeff.initialized = true;
  if (delaysChanged && state.persistent.lastArchitecture && state.persistent.lastArchitecture !== arch) {
    // Structural architecture change: smooth fade clear prevents reading unpopulated multi-frame taps
    clearDiffusionReverbState(state, { immediate: false });
  }
  state.persistent.lastArchitecture = arch;
}

export function prepareDiffusionReverb(config, _shared, parameters) {
  const numBins = (config.fftSize >> 1) + 1;
  const hopSize = config.fftSize / config.overlap;
  const p = parameters || {};

  const preDelayRingFrames = computePreDelayRingFrames(config.sampleRate, config.fftSize, config.overlap);
  const preDelayMask = preDelayRingFrames - 1;
  const layerRingSize = REVERB_RING_FRAMES * numBins;
  const preDelayRingSize = preDelayRingFrames * numBins;

  const makeChannelState = () => {
    const layers = [];
    for (let l = 0; l < REVERB_NUM_LAYERS; l++) {
      layers.push({
        ringRe: new Float32Array(layerRingSize),
        ringIm: new Float32Array(layerRingSize),
      });
    }
    return {
      layers,
      preRe: new Float32Array(preDelayRingSize),
      preIm: new Float32Array(preDelayRingSize),
      tailEnvRe: new Float32Array(numBins),
      tailEnvIm: new Float32Array(numBins),
    };
  };

  const layerBinDecay = [];
  for (let l = 0; l < REVERB_NUM_LAYERS; l++) {
    layerBinDecay.push(new Float32Array(numBins).fill(0.95));
  }

  const state = {
    persistent: {
      smoothedMix: p.mix !== undefined ? p.mix : DIFFUSION_REVERB_PARAM_SPECS.mix.default,
      smoothedDensity: p.density !== undefined ? p.density : DIFFUSION_REVERB_PARAM_SPECS.density.default,
      smoothedWidth: p.width !== undefined ? p.width : DIFFUSION_REVERB_PARAM_SPECS.width.default,
      ringWritePos: 0,
      preDelayWritePos: 0,
      lfoPhase: 0,
      rngState: REVERB_PRNG_SEED,
      clearing: false,
      clearFade: 1.0,
      prevLayerDelays: new Int32Array(BASE_LAYER_DELAYS),
      delayXfadeFrames: 0,
      delayXfadeTotal: 4,
      prevPreDelayFrames: 0,
      preDelayXfadeFrames: 0,
      preDelayXfadeTotal: 4,
      lastArchitecture: p.architecture || DIFFUSION_REVERB_PARAM_SPECS.architecture.default,
      channels: [makeChannelState(), makeChannelState()],
    },
    scratch: {
      inReL: new Float32Array(numBins),
      inImL: new Float32Array(numBins),
      inReR: new Float32Array(numBins),
      inImR: new Float32Array(numBins),
      wetReL: new Float32Array(numBins),
      wetImL: new Float32Array(numBins),
      wetReR: new Float32Array(numBins),
      wetImR: new Float32Array(numBins),
      diffScratchRe: new Float32Array(numBins),
      diffScratchIm: new Float32Array(numBins),
    },
    coefficients: {
      binHopDecay: new Float32Array(numBins).fill(0.95),
      layerBinDecay,
      layerDelays: new Int32Array(BASE_LAYER_DELAYS),
      preDelayFrames: 0,
      diffusionStep: 0.1,
      isCompact: (p.architecture || DIFFUSION_REVERB_PARAM_SPECS.architecture.default) === 'compact',
      initialized: false,
    },
    meta: {
      numBins,
      fftSize: config.fftSize,
      hopSize,
      sampleRate: config.sampleRate,
      coherentGain: config.coherentGain || 0.5,
      preDelayRingFrames,
      preDelayMask,
      maxPreDelaySec: ((preDelayRingFrames - 1) * hopSize) / config.sampleRate,
    },
  };

  updateDiffusionReverbParameters(state, {
    mode: p.mode !== undefined ? p.mode : DIFFUSION_REVERB_PARAM_SPECS.mode.default,
    architecture: p.architecture !== undefined ? p.architecture : DIFFUSION_REVERB_PARAM_SPECS.architecture.default,
    decay: p.decay !== undefined ? p.decay : DIFFUSION_REVERB_PARAM_SPECS.decay.default,
    size: p.size !== undefined ? p.size : DIFFUSION_REVERB_PARAM_SPECS.size.default,
    diffusion: p.diffusion !== undefined ? p.diffusion : DIFFUSION_REVERB_PARAM_SPECS.diffusion.default,
    damping: p.damping !== undefined ? p.damping : DIFFUSION_REVERB_PARAM_SPECS.damping.default,
    preDelay: p.preDelay !== undefined ? p.preDelay : DIFFUSION_REVERB_PARAM_SPECS.preDelay.default,
  });

  return state;
}

export function clearDiffusionReverbState(state, options = {}) {
  if (!state || !state.persistent) return false;
  if (options && options.immediate) {
    state.persistent.clearing = false;
    state.persistent.clearFade = 1.0;
    state.persistent.delayXfadeFrames = 0;
    state.persistent.preDelayXfadeFrames = 0;
    for (let ch = 0; ch < 2; ch++) {
      const c = state.persistent.channels[ch];
      for (let l = 0; l < REVERB_NUM_LAYERS; l++) {
        c.layers[l].ringRe.fill(0);
        c.layers[l].ringIm.fill(0);
      }
      c.preRe.fill(0);
      c.preIm.fill(0);
      c.tailEnvRe.fill(0);
      c.tailEnvIm.fill(0);
    }
    return true;
  }
  state.persistent.clearing = true;
  state.persistent.clearFade = 1.0;
  return true;
}

export function resetDiffusionReverb(state, policy = STATE_POLICIES.RESET, parameters = null) {
  if (policy === STATE_POLICIES.PRESERVE) return;
  clearDiffusionReverbState(state, { immediate: true });
  state.persistent.ringWritePos = 0;
  state.persistent.preDelayWritePos = 0;
  state.persistent.lfoPhase = 0;
  state.persistent.rngState = REVERB_PRNG_SEED;
  if (parameters) {
    state.persistent.smoothedMix = parameters.mix;
    state.persistent.smoothedDensity = parameters.density;
    state.persistent.smoothedWidth = parameters.width;
  }
}

export function stepDiffusionReverbSmoother(state, parameters, alpha, snap) {
  if (snap) {
    state.persistent.smoothedMix = parameters.mix;
    state.persistent.smoothedDensity = parameters.density;
    state.persistent.smoothedWidth = parameters.width;
    return;
  }
  const b = 1.0 - alpha;
  state.persistent.smoothedMix = state.persistent.smoothedMix * alpha + parameters.mix * b;
  state.persistent.smoothedDensity = state.persistent.smoothedDensity * alpha + parameters.density * b;
  state.persistent.smoothedWidth = state.persistent.smoothedWidth * alpha + parameters.width * b;
}

export function onDiffusionReverbParamChange(state, parameters, key) {
  if (key === 'diffusion') {
    const hopSec = state.meta.hopSize / state.meta.sampleRate;
    const diffusion = clamp(finiteOr(parameters.diffusion, 0.45), 0, 1);
    state.coefficients.diffusionStep = clamp(diffusion * (1.0 - Math.exp(-hopSec * 24.0)) * 0.5, 0, 0.45);
    return;
  }
  if (
    key === 'mode' ||
    key === 'architecture' ||
    key === 'decay' ||
    key === 'size' ||
    key === 'damping' ||
    key === 'preDelay'
  ) {
    updateDiffusionReverbParameters(state, parameters);
  }
}

export function processDiffusionReverb(frame, state, parameters, context) {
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
  const rawDensity = useSmoothed ? state.persistent.smoothedDensity : parameters.density;
  const density = clamp(Number.isFinite(rawDensity) ? rawDensity : 0.7, 0, 1);
  const rawWidth = useSmoothed ? state.persistent.smoothedWidth : parameters.width;
  const width = clamp(Number.isFinite(rawWidth) ? rawWidth : 0.65, 0, 1);

  const mode = parameters.mode || 'cloud';
  const attack = clamp(finiteOr(parameters.attack, 0.2), 0, 1);
  const modulation = clamp(finiteOr(parameters.modulation, 0.25), 0, 1);
  const freeze = Boolean(parameters.freeze);

  // Musical short fade-out clear (~20 ms)
  if (state.persistent.clearing) {
    const hopSec = state.meta.hopSize / state.meta.sampleRate;
    state.persistent.clearFade -= hopSec / 0.02;
    if (state.persistent.clearFade <= 0.001) {
      clearDiffusionReverbState(state, { immediate: true });
    } else {
      const cf = state.persistent.clearFade;
      for (let ch = 0; ch < 2; ch++) {
        const c = state.persistent.channels[ch];
        for (let l = 0; l < REVERB_NUM_LAYERS; l++) {
          const rRe = c.layers[l].ringRe;
          const rIm = c.layers[l].ringIm;
          for (let i = 0; i < rRe.length; i++) {
            rRe[i] *= cf;
            rIm[i] *= cf;
          }
        }
      }
    }
  }

  const sc = state.scratch;
  const inReL = sc.inReL;
  const inImL = sc.inImL;
  const inReR = sc.inReR;
  const inImR = sc.inImR;
  const wetReL = sc.wetReL;
  const wetImL = sc.wetImL;
  const wetReR = sc.wetReR;
  const wetImR = sc.wetImR;

  const coeff = state.coefficients;
  const layerDelays = coeff.layerDelays;
  const layerBinDecay = coeff.layerBinDecay;
  const preDelayFrames = coeff.preDelayFrames;
  const diffStep = coeff.diffusionStep;
  const preDelayCap = state.meta.preDelayRingFrames;
  const preDelayMask = state.meta.preDelayMask;

  const wPos = state.persistent.ringWritePos;
  const preWPos = state.persistent.preDelayWritePos;
  const preRPos = (preWPos - preDelayFrames + preDelayCap) & preDelayMask;
  const preWOff = preWPos * numBins;
  const preROff = preRPos * numBins;
  const wOff = wPos * numBins;

  // Dual-read crossfade state for discrete Pre-delay changes
  let preXfadeActive = false;
  let preXfadeNew = 1.0;
  let preXfadeOld = 0.0;
  let preROffOld = preROff;
  if (state.persistent.preDelayXfadeFrames > 0) {
    const rem = state.persistent.preDelayXfadeFrames;
    const tot = Math.max(1, state.persistent.preDelayXfadeTotal);
    preXfadeOld = rem / (tot + 1);
    preXfadeNew = 1.0 - preXfadeOld;
    const prevPreRPos = (preWPos - state.persistent.prevPreDelayFrames + preDelayCap) & preDelayMask;
    preROffOld = prevPreRPos * numBins;
    preXfadeActive = true;
    state.persistent.preDelayXfadeFrames = rem - 1;
  }

  // Dual-read crossfade state for discrete Size / Layer delay changes
  let delayXfadeActive = false;
  let delayXfadeNew = 1.0;
  let delayXfadeOld = 0.0;
  let prevROff0 = 0;
  let prevROff1 = 0;
  let prevROff2 = 0;
  let prevROff3 = 0;
  if (state.persistent.delayXfadeFrames > 0) {
    const rem = state.persistent.delayXfadeFrames;
    const tot = Math.max(1, state.persistent.delayXfadeTotal);
    delayXfadeOld = rem / (tot + 1);
    delayXfadeNew = 1.0 - delayXfadeOld;
    const prevD = state.persistent.prevLayerDelays;
    prevROff0 = ((wPos - prevD[0] + REVERB_RING_FRAMES) & REVERB_RING_MASK) * numBins;
    prevROff1 = ((wPos - prevD[1] + REVERB_RING_FRAMES) & REVERB_RING_MASK) * numBins;
    prevROff2 = ((wPos - prevD[2] + REVERB_RING_FRAMES) & REVERB_RING_MASK) * numBins;
    prevROff3 = ((wPos - prevD[3] + REVERB_RING_FRAMES) & REVERB_RING_MASK) * numBins;
    delayXfadeActive = true;
    state.persistent.delayXfadeFrames = rem - 1;
  }

  // Unitary mixing angle: U(theta) = cos(theta)*I + j*sin(theta)*H_4 (exact ||U||_2 = 1 for all density!)
  const mixTheta = density * HALF_PI;
  const cosMix = Math.cos(mixTheta);
  const sinMix = Math.sin(mixTheta);

  // Slow deterministic LFO for organic phase modulation
  const hopSec = state.meta.hopSize / state.meta.sampleRate;
  state.persistent.lfoPhase = (state.persistent.lfoPhase + TWO_PI * 0.42 * hopSec) % TWO_PI;
  const lfoSin = Math.sin(state.persistent.lfoPhase);

  // Mode-specific phase dispersion parameters
  const randWalkScale =
    mode === 'cloud'
      ? 0.28 + 0.35 * modulation
      : mode === 'glass'
      ? 0.08 + 0.18 * modulation
      : mode === 'darkSpace'
      ? 0.22 + 0.28 * modulation
      : 0.06 + 0.14 * modulation; // harmonicSpace: cleaner phase coherence

  const glassDispersion = mode === 'glass' ? 0.018 : mode === 'harmonicSpace' ? 0.004 : 0.009;
  const lfoModTerm = lfoSin * modulation * 0.18;
  const attackAlpha = attack <= 1e-4 ? 0.0 : clamp(0.15 + attack * 0.72, 0, 0.88);
  const oneMinusAtk = 1.0 - attackAlpha;
  const injGain = freeze || state.persistent.clearing ? 0.0 : 0.5; // 1/sqrt(4) = 0.5 splits input energy evenly across 4 layers

  const ch0 = state.persistent.channels[0];
  const ch1 = state.persistent.channels[1];
  const lastBin = numBins - 1;

  // 1. Convert input polar -> Cartesian and push into Pre-Delay ring
  const ch0PreRe = ch0.preRe;
  const ch0PreIm = ch0.preIm;
  const ch1PreRe = ch1.preRe;
  const ch1PreIm = ch1.preIm;
  for (let k = 0; k < numBins; k++) {
    const mL = magL[k];
    const pL = phaseL[k];
    const mR = magR[k];
    const pR = phaseR[k];
    const rL = mL * Math.cos(pL);
    const iL = mL * Math.sin(pL);
    const rR = mR * Math.cos(pR);
    const iR = mR * Math.sin(pR);
    inReL[k] = rL;
    inImL[k] = iL;
    inReR[k] = rR;
    inImR[k] = iR;
    ch0PreRe[preWOff + k] = rL;
    ch0PreIm[preWOff + k] = iL;
    ch1PreRe[preWOff + k] = rR;
    ch1PreIm[preWOff + k] = iR;
  }

  // 2. Step 4-layer Unitary Spectral FDN per stereo channel
  const savedRng = state.persistent.rngState;
  let rng = savedRng;

  const dL0 = layerDelays[0];
  const dL1 = layerDelays[1];
  const dL2 = layerDelays[2];
  const dL3 = layerDelays[3];
  const rOff0 = ((wPos - dL0 + REVERB_RING_FRAMES) & REVERB_RING_MASK) * numBins;
  const rOff1 = ((wPos - dL1 + REVERB_RING_FRAMES) & REVERB_RING_MASK) * numBins;
  const rOff2 = ((wPos - dL2 + REVERB_RING_FRAMES) & REVERB_RING_MASK) * numBins;
  const rOff3 = ((wPos - dL3 + REVERB_RING_FRAMES) & REVERB_RING_MASK) * numBins;

  const decArr0 = layerBinDecay[0];
  const decArr1 = layerBinDecay[1];
  const decArr2 = layerBinDecay[2];
  const decArr3 = layerBinDecay[3];
  const isCompactFast = coeff.isCompact && !delayXfadeActive;
  const oneMinusDen = 1.0 - density;
  const inv2Pow32 = 1.0 / 4294967296;
  const lut = SIN_LUT;

  for (let ch = 0; ch < 2; ch++) {
    // Synchronized PRNG only when both target & smoothed width are 0 (exact mono-in -> mono-out).
    // Mid/Side width blending below guarantees exact mono centering (L === R) at width === 0 smoothly.
    const pureMono = width <= 1e-5 && parameters.width <= 1e-5;
    rng = ch === 0 ? savedRng : pureMono ? savedRng : (savedRng ^ 0x9e3779b9) >>> 0;

    const c = ch === 0 ? ch0 : ch1;
    const L0Re = c.layers[0].ringRe;
    const L0Im = c.layers[0].ringIm;
    const L1Re = c.layers[1].ringRe;
    const L1Im = c.layers[1].ringIm;
    const L2Re = c.layers[2].ringRe;
    const L2Im = c.layers[2].ringIm;
    const L3Re = c.layers[3].ringRe;
    const L3Im = c.layers[3].ringIm;
    const preRe = c.preRe;
    const preIm = c.preIm;
    const tailRe = c.tailEnvRe;
    const tailIm = c.tailEnvIm;
    const wetRe = ch === 0 ? wetReL : wetReR;
    const wetIm = ch === 0 ? wetImL : wetImR;
    const dispSlope = (ch === 0 ? 1.0 : pureMono ? 1.0 : -1.0) * glassDispersion * 0.05;

    for (let k = 0; k < numBins; k++) {
      const isRealBin = k === 0 || k === lastBin;
      let y0Re, y0Im, y1Re, y1Im, y2Re, y2Im, y3Re, y3Im;

      if (isRealBin) {
        const d0 = freeze ? 1.0 : decArr0[k];
        const d1 = freeze ? 1.0 : decArr1[k];
        const d2 = freeze ? 1.0 : decArr2[k];
        const d3 = freeze ? 1.0 : decArr3[k];
        y0Re = L0Re[rOff0 + k] * d0;
        y1Re = L1Re[rOff1 + k] * d1;
        y2Re = L2Re[rOff2 + k] * d2;
        y3Re = L3Re[rOff3 + k] * d3;
        y0Im = y1Im = y2Im = y3Im = 0;

        const h0Re = 0.5 * (y0Re + y1Re + y2Re + y3Re);
        const h1Re = 0.5 * (y0Re - y1Re + y2Re - y3Re);
        const h2Re = 0.5 * (y0Re + y1Re - y2Re - y3Re);
        const h3Re = 0.5 * (y0Re - y1Re - y2Re + y3Re);

        const m0Re = oneMinusDen * y0Re + density * h0Re;
        const m1Re = oneMinusDen * y1Re + density * h1Re;
        const m2Re = oneMinusDen * y2Re + density * h2Re;
        const m3Re = oneMinusDen * y3Re + density * h3Re;

        const xReRaw = preXfadeActive
          ? preRe[preROff + k] * preXfadeNew + preRe[preROffOld + k] * preXfadeOld
          : preRe[preROff + k];
        const xRe = xReRaw * injGain;

        const wk = wOff + k;
        L0Re[wk] = m0Re + xRe;
        L0Im[wk] = 0;
        L1Re[wk] = m1Re - xRe;
        L1Im[wk] = 0;
        L2Re[wk] = m2Re + xRe;
        L2Im[wk] = 0;
        L3Re[wk] = m3Re - xRe;
        L3Im[wk] = 0;

        const tapRe = 0.5 * (m0Re + m1Re + m2Re + m3Re);
        if (attackAlpha > 0) {
          tailRe[k] = tailRe[k] * attackAlpha + tapRe * oneMinusAtk;
          tailIm[k] = 0;
          wetRe[k] = tailRe[k];
          wetIm[k] = 0;
        } else {
          wetRe[k] = tapRe;
          wetIm[k] = 0;
        }
        continue;
      }

      // Interior complex bin: fast LUT phase rotation + scalar register Hadamard
      rng = stepXorshift32(rng);
      const u0 = ((rng >>> 0) * inv2Pow32 - 0.5) * randWalkScale;
      const basePhi = omega[k];
      const disp = dispSlope * k + lfoModTerm;

      if (isCompactFast) {
        // Specialized compact 1-frame path: shared read offset & decay across all 4 layers
        const dec = freeze ? 1.0 : decArr0[k];
        const rk = rOff0 + k;

        let f0 = (basePhi + disp + u0) * TRIG_LUT_SCALE;
        let idx = (f0 < 0 ? (f0 | 0) - 1 : (f0 | 0)) & TRIG_LUT_MASK;
        let cp = lut[(idx + TRIG_LUT_QUARTER) & TRIG_LUT_MASK] * dec;
        let sp = lut[idx] * dec;
        let re = L0Re[rk];
        let im = L0Im[rk];
        y0Re = re * cp - im * sp;
        y0Im = re * sp + im * cp;

        f0 = (basePhi + disp * 2.0 - u0) * TRIG_LUT_SCALE;
        idx = (f0 < 0 ? (f0 | 0) - 1 : (f0 | 0)) & TRIG_LUT_MASK;
        cp = lut[(idx + TRIG_LUT_QUARTER) & TRIG_LUT_MASK] * dec;
        sp = lut[idx] * dec;
        re = L1Re[rk];
        im = L1Im[rk];
        y1Re = re * cp - im * sp;
        y1Im = re * sp + im * cp;

        f0 = (basePhi + disp * 3.0 + u0 * 0.7) * TRIG_LUT_SCALE;
        idx = (f0 < 0 ? (f0 | 0) - 1 : (f0 | 0)) & TRIG_LUT_MASK;
        cp = lut[(idx + TRIG_LUT_QUARTER) & TRIG_LUT_MASK] * dec;
        sp = lut[idx] * dec;
        re = L2Re[rk];
        im = L2Im[rk];
        y2Re = re * cp - im * sp;
        y2Im = re * sp + im * cp;

        f0 = (basePhi + disp * 4.0 - u0 * 0.7) * TRIG_LUT_SCALE;
        idx = (f0 < 0 ? (f0 | 0) - 1 : (f0 | 0)) & TRIG_LUT_MASK;
        cp = lut[(idx + TRIG_LUT_QUARTER) & TRIG_LUT_MASK] * dec;
        sp = lut[idx] * dec;
        re = L3Re[rk];
        im = L3Im[rk];
        y3Re = re * cp - im * sp;
        y3Im = re * sp + im * cp;
      } else {
        const d0 = freeze ? 1.0 : decArr0[k];
        const d1 = freeze ? 1.0 : decArr1[k];
        const d2 = freeze ? 1.0 : decArr2[k];
        const d3 = freeze ? 1.0 : decArr3[k];

        let f0 = (basePhi * dL0 + disp + u0) * TRIG_LUT_SCALE;
        let idx = (f0 < 0 ? (f0 | 0) - 1 : (f0 | 0)) & TRIG_LUT_MASK;
        let cp = lut[(idx + TRIG_LUT_QUARTER) & TRIG_LUT_MASK] * d0;
        let sp = lut[idx] * d0;
        let re = delayXfadeActive
          ? L0Re[rOff0 + k] * delayXfadeNew + L0Re[prevROff0 + k] * delayXfadeOld
          : L0Re[rOff0 + k];
        let im = delayXfadeActive
          ? L0Im[rOff0 + k] * delayXfadeNew + L0Im[prevROff0 + k] * delayXfadeOld
          : L0Im[rOff0 + k];
        y0Re = re * cp - im * sp;
        y0Im = re * sp + im * cp;

        f0 = (basePhi * dL1 + disp * 2.0 - u0) * TRIG_LUT_SCALE;
        idx = (f0 < 0 ? (f0 | 0) - 1 : (f0 | 0)) & TRIG_LUT_MASK;
        cp = lut[(idx + TRIG_LUT_QUARTER) & TRIG_LUT_MASK] * d1;
        sp = lut[idx] * d1;
        re = delayXfadeActive
          ? L1Re[rOff1 + k] * delayXfadeNew + L1Re[prevROff1 + k] * delayXfadeOld
          : L1Re[rOff1 + k];
        im = delayXfadeActive
          ? L1Im[rOff1 + k] * delayXfadeNew + L1Im[prevROff1 + k] * delayXfadeOld
          : L1Im[rOff1 + k];
        y1Re = re * cp - im * sp;
        y1Im = re * sp + im * cp;

        f0 = (basePhi * dL2 + disp * 3.0 + u0 * 0.7) * TRIG_LUT_SCALE;
        idx = (f0 < 0 ? (f0 | 0) - 1 : (f0 | 0)) & TRIG_LUT_MASK;
        cp = lut[(idx + TRIG_LUT_QUARTER) & TRIG_LUT_MASK] * d2;
        sp = lut[idx] * d2;
        re = delayXfadeActive
          ? L2Re[rOff2 + k] * delayXfadeNew + L2Re[prevROff2 + k] * delayXfadeOld
          : L2Re[rOff2 + k];
        im = delayXfadeActive
          ? L2Im[rOff2 + k] * delayXfadeNew + L2Im[prevROff2 + k] * delayXfadeOld
          : L2Im[rOff2 + k];
        y2Re = re * cp - im * sp;
        y2Im = re * sp + im * cp;

        f0 = (basePhi * dL3 + disp * 4.0 - u0 * 0.7) * TRIG_LUT_SCALE;
        idx = (f0 < 0 ? (f0 | 0) - 1 : (f0 | 0)) & TRIG_LUT_MASK;
        cp = lut[(idx + TRIG_LUT_QUARTER) & TRIG_LUT_MASK] * d3;
        sp = lut[idx] * d3;
        re = delayXfadeActive
          ? L3Re[rOff3 + k] * delayXfadeNew + L3Re[prevROff3 + k] * delayXfadeOld
          : L3Re[rOff3 + k];
        im = delayXfadeActive
          ? L3Im[rOff3 + k] * delayXfadeNew + L3Im[prevROff3 + k] * delayXfadeOld
          : L3Im[rOff3 + k];
        y3Re = re * cp - im * sp;
        y3Im = re * sp + im * cp;
      }

      // Exact Unitary 4x4 Hadamard Mixing: h = H_4 * y
      const s01Re = y0Re + y1Re;
      const d01Re = y0Re - y1Re;
      const s23Re = y2Re + y3Re;
      const d23Re = y2Re - y3Re;
      const h0Re = 0.5 * (s01Re + s23Re);
      const h1Re = 0.5 * (d01Re + d23Re);
      const h2Re = 0.5 * (s01Re - s23Re);
      const h3Re = 0.5 * (d01Re - d23Re);

      const s01Im = y0Im + y1Im;
      const d01Im = y0Im - y1Im;
      const s23Im = y2Im + y3Im;
      const d23Im = y2Im - y3Im;
      const h0Im = 0.5 * (s01Im + s23Im);
      const h1Im = 0.5 * (d01Im + d23Im);
      const h2Im = 0.5 * (s01Im - s23Im);
      const h3Im = 0.5 * (d01Im - d23Im);

      // U(theta) = cos(theta)*I + j*sin(theta)*H_4 (exact unitary ||U||_2 = 1)
      const m0Re = cosMix * y0Re - sinMix * h0Im;
      const m0Im = cosMix * y0Im + sinMix * h0Re;
      const m1Re = cosMix * y1Re - sinMix * h1Im;
      const m1Im = cosMix * y1Im + sinMix * h1Re;
      const m2Re = cosMix * y2Re - sinMix * h2Im;
      const m2Im = cosMix * y2Im + sinMix * h2Re;
      const m3Re = cosMix * y3Re - sinMix * h3Im;
      const m3Im = cosMix * y3Im + sinMix * h3Re;

      // Inject pre-delayed input into the 4 layers with alternating signs for balanced spatial excitation
      const xRe = (preXfadeActive
        ? preRe[preROff + k] * preXfadeNew + preRe[preROffOld + k] * preXfadeOld
        : preRe[preROff + k]) * injGain;
      const xIm = (preXfadeActive
        ? preIm[preROff + k] * preXfadeNew + preIm[preROffOld + k] * preXfadeOld
        : preIm[preROff + k]) * injGain;

      const wk = wOff + k;
      L0Re[wk] = m0Re + xRe;
      L0Im[wk] = m0Im + xIm;
      L1Re[wk] = m1Re - xRe;
      L1Im[wk] = m1Im - xIm;
      L2Re[wk] = m2Re + xRe;
      L2Im[wk] = m2Im + xIm;
      L3Re[wk] = m3Re - xRe;
      L3Im[wk] = m3Im - xIm;

      // Tap wet output from the unitary mixed state (0.5 normalization preserves unity RMS energy)
      const tapRe = 0.5 * (m0Re + m1Re + m2Re + m3Re);
      const tapIm = 0.5 * (m0Im + m1Im + m2Im + m3Im);

      // Attack smoothing softens initial onset into an atmospheric bloom when attack > 0
      if (attackAlpha > 0) {
        const tRe = tailRe[k] * attackAlpha + tapRe * oneMinusAtk;
        const tIm = tailIm[k] * attackAlpha + tapIm * oneMinusAtk;
        tailRe[k] = tRe;
        tailIm[k] = tIm;
        wetRe[k] = tRe;
        wetIm[k] = tIm;
      } else {
        wetRe[k] = tapRe;
        wetIm[k] = tapIm;
      }
    }

    // 3. Apply non-expansive spectral diffusion across bins on the newly written ring slice (zero alloc via offset)
    if (diffStep > 1e-5) {
      for (let l = 0; l < REVERB_NUM_LAYERS; l++) {
        diffuseComplexNonExpansive(
          c.layers[l].ringRe,
          c.layers[l].ringIm,
          sc.diffScratchRe,
          sc.diffScratchIm,
          numBins,
          diffStep,
          wOff
        );
      }
    }
  }

  state.persistent.rngState = rng;
  state.persistent.ringWritePos = (wPos + 1) & REVERB_RING_MASK;
  state.persistent.preDelayWritePos = (preWPos + 1) & preDelayMask;

  // 4. Coherent Mid/Side stereo width blending (M6.0 Sec 5):
  //    M = (L + R) / sqrt(2), S = (L - R) / sqrt(2), Sout = width * S
  //    Lout = (M + Sout) / sqrt(2) = 0.5 * ((1 + width) * L + (1 - width) * R)
  //    Rout = (M - Sout) / sqrt(2) = 0.5 * ((1 - width) * L + (1 + width) * R)
  //    Exact unity gain on identical mono signals (0 dB boost), strictly non-expansive for width in [0, 1].
  if (width < 0.9999) {
    const keepGain = 0.5 * (1.0 + width);
    const crossGain = 0.5 * (1.0 - width);
    for (let k = 0; k < numBins; k++) {
      const rL = wetReL[k];
      const iL = wetImL[k];
      const rR = wetReR[k];
      const iR = wetImR[k];
      wetReL[k] = keepGain * rL + crossGain * rR;
      wetImL[k] = keepGain * iL + crossGain * iR;
      wetReR[k] = keepGain * rR + crossGain * rL;
      wetImR[k] = keepGain * iR + crossGain * iL;
    }
  }

  // 5. Strict stereo-linked internal energy bound (guarantees stability without master limiter)
  const fftRefScale = fftSize * frame.coherentGain * 0.5;
  const maxReverbEnergy = fftRefScale * fftRefScale * 2.5;
  limitStereoComplexEnergy(wetReL, wetImL, wetReR, wetImR, numBins, maxReverbEnergy);

  // Also cap the newly written ring slice energy so internal FDN state never grows unbounded
  const maxSliceEnergy = fftRefScale * fftRefScale * 3.0;
  for (let l = 0; l < REVERB_NUM_LAYERS; l++) {
    limitStereoComplexEnergy(
      ch0.layers[l].ringRe,
      ch0.layers[l].ringIm,
      ch1.layers[l].ringRe,
      ch1.layers[l].ringIm,
      numBins,
      maxSliceEnergy,
      wOff
    );
  }

  if (mix <= 1e-6) {
    return;
  }

  // 6. Complex dry/wet blend back to polar frame (using Math.sqrt for fast bounded norm)
  const dry = 1.0 - mix;
  const magKnee = fftSize * 1.1;
  const magCeiling = fftSize * 1.6;

  for (let k = 0; k < numBins; k++) {
    if (k === 0 || k === lastBin) {
      const rL = dry * inReL[k] + mix * wetReL[k];
      const rR = dry * inReR[k] + mix * wetReR[k];
      magL[k] = clampSafeMagnitude(Math.abs(rL), magKnee, magCeiling, diagnostics);
      phaseL[k] = rL < 0 ? Math.PI : 0;
      magR[k] = clampSafeMagnitude(Math.abs(rR), magKnee, magCeiling, diagnostics);
      phaseR[k] = rR < 0 ? Math.PI : 0;
      continue;
    }

    const rL = dry * inReL[k] + mix * wetReL[k];
    const iL = dry * inImL[k] + mix * wetImL[k];
    const mL = Math.sqrt(rL * rL + iL * iL);
    magL[k] = clampSafeMagnitude(mL, magKnee, magCeiling, diagnostics);
    phaseL[k] = mL > 1e-12 && Number.isFinite(mL) ? Math.atan2(iL, rL) : phaseL[k];

    const rR = dry * inReR[k] + mix * wetReR[k];
    const iR = dry * inImR[k] + mix * wetImR[k];
    const mR = Math.sqrt(rR * rR + iR * iR);
    magR[k] = clampSafeMagnitude(mR, magKnee, magCeiling, diagnostics);
    phaseR[k] = mR > 1e-12 && Number.isFinite(mR) ? Math.atan2(iR, rR) : phaseR[k];
  }
}

export function processDiffusionReverbBypass(_frame, _state) {
  // No-op in bypass; state lifecycle policy handles reset/preserve cleanly
}

export function estimateDiffusionReverbResources(config, params = null) {
  const numBins = (config.fftSize >> 1) + 1;
  const hopSize = config.fftSize / config.overlap;
  const f32Buf = numBins * F32;
  const arch = params && params.architecture ? params.architecture : 'multiLayer';
  const preDelayRingFrames = computePreDelayRingFrames(config.sampleRate, config.fftSize, config.overlap);
  const maxPreDelayFrames = preDelayRingFrames - 1;
  const maxPreDelayMs = ((maxPreDelayFrames * hopSize) / config.sampleRate) * 1000;

  // Persistent: 2ch * (4 layers * 8 frames * 2 F32 + preDelayRingFrames * 2 F32 + 2 tailEnv) + prevLayerDelays(4 I32)
  const fdnRingsBytes = 2 * REVERB_NUM_LAYERS * REVERB_RING_FRAMES * 2 * f32Buf;
  const preDelayBytes = 2 * preDelayRingFrames * 2 * f32Buf;
  const tailEnvBytes = 2 * 2 * f32Buf;
  const persistentBytes = fdnRingsBytes + preDelayBytes + tailEnvBytes + REVERB_NUM_LAYERS * Int32Array.BYTES_PER_ELEMENT;

  // Compact specialized estimate: 4 layers * 1 frame * 2ch * 2 F32 = 16 * numBins * F32
  const compactSpecializedStateBytes = 2 * REVERB_NUM_LAYERS * 2 * f32Buf;

  // Scratch: 10 * numBins F32
  const scratchBytes = 10 * f32Buf;

  // Coefficients: (1 + 4) * numBins F32 + 4 I32
  const coefficientBytes = (1 + REVERB_NUM_LAYERS) * f32Buf + REVERB_NUM_LAYERS * Int32Array.BYTES_PER_ELEMENT;

  return {
    moduleId: 'diffusionReverb',
    persistentBytes,
    scratchBytes,
    coefficientBytes,
    totalBytes: persistentBytes + scratchBytes + coefficientBytes,
    buffers: [
      { name: 'channels[2].layers[4].ringRe/Im (8f)', classification: 'persistent', dtype: 'Float32Array', length: 2 * REVERB_NUM_LAYERS * REVERB_RING_FRAMES * 2 * numBins, bytes: fdnRingsBytes },
      { name: `channels[2].preRe/Im (${preDelayRingFrames}f)`, classification: 'persistent', dtype: 'Float32Array', length: 2 * preDelayRingFrames * 2 * numBins, bytes: preDelayBytes },
      { name: 'channels[2].tailEnvRe/Im', classification: 'persistent', dtype: 'Float32Array', length: 4 * numBins, bytes: tailEnvBytes },
      { name: 'in/wet/diffScratch L/R', classification: 'scratch', dtype: 'Float32Array', length: 10 * numBins, bytes: scratchBytes },
      { name: 'binHopDecay + layerBinDecay[4] + layerDelays', classification: 'coefficients', dtype: 'Mixed', length: 5 * numBins + 4, bytes: coefficientBytes },
    ],
    complexityClass: 'O(K * L)',
    opsPerFrameEstimate: null,
    details: {
      architecture: arch,
      numLayers: REVERB_NUM_LAYERS,
      maxDelayFrames: REVERB_RING_FRAMES - 1,
      preDelayRingFrames,
      maxPreDelayFrames,
      maxPreDelayMs,
      compactSpecializedStateBytes,
      usesSidechain: false,
      dependsOnMagnitude: true,
      dependsOnPhase: true,
      dependsOnEnvelope: false,
      needsSmoothing: true,
      scratchReusable: true,
    },
  };
}

export const diffusionReverbModule = Object.freeze({
  descriptor: diffusionReverbDescriptor,
  prepare: prepareDiffusionReverb,
  reset: resetDiffusionReverb,
  updateParameters: updateDiffusionReverbParameters,
  process: processDiffusionReverb,
  processBypass: processDiffusionReverbBypass,
  estimateResources: estimateDiffusionReverbResources,
  stepFrameSmoother: stepDiffusionReverbSmoother,
  onParamChange: onDiffusionReverbParamChange,
  clearMemory: clearDiffusionReverbState,
  requiresSidechain: () => false,
});
