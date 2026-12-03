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
export const REVERB_PREDELAY_RING_FRAMES = 16; // Power of 2 (mask = 15), up to ~160ms at 48k/2048/ov4
export const REVERB_PREDELAY_MASK = REVERB_PREDELAY_RING_FRAMES - 1;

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
    mutability: 'realtime',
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
    smoothing: null,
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
    smoothing: null,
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
  const { numBins, fftSize, sampleRate, hopSize } = state.meta;
  const hopSec = hopSize / sampleRate;
  const coeff = state.coefficients;

  const mode = parameters.mode || 'cloud';
  const arch = parameters.architecture || 'multiLayer';
  const decaySec = clamp(finiteOr(parameters.decay, 4.5), 0.15, 25.0);
  const rawDamping = clamp(finiteOr(parameters.damping, 0.45), 0, 1);
  const size = clamp(finiteOr(parameters.size, 0.65), 0, 1);
  const diffusion = clamp(finiteOr(parameters.diffusion, 0.45), 0, 1);
  const preDelaySec = clamp(finiteOr(parameters.preDelay, 0.02), 0, 0.15);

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

  // Compute integer frame delays for each of the 4 layers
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

  // Per-layer delay-compensated decay: rho_l[k] = binHopDecay[k]^(delay_l)
  // Guarantees consistent T60 across all Size settings!
  for (let l = 0; l < REVERB_NUM_LAYERS; l++) {
    const d = coeff.layerDelays[l];
    const dst = coeff.layerBinDecay[l];
    for (let k = 0; k < numBins; k++) {
      dst[k] = Math.pow(coeff.binHopDecay[k], d);
    }
  }

  // Pre-delay in integer frames
  coeff.preDelayFrames = clamp(Math.round(preDelaySec / hopSec), 0, REVERB_PREDELAY_RING_FRAMES - 1);

  // Time-normalized spectral diffusion step (strictly in [0, 0.45] for smooth non-expansive spread)
  coeff.diffusionStep = clamp(diffusion * (1.0 - Math.exp(-hopSec * 24.0)) * 0.5, 0, 0.45);
}

export function prepareDiffusionReverb(config, _shared, parameters) {
  const numBins = (config.fftSize >> 1) + 1;
  const hopSize = config.fftSize / config.overlap;
  const p = parameters || {};

  const layerRingSize = REVERB_RING_FRAMES * numBins;
  const preDelayRingSize = REVERB_PREDELAY_RING_FRAMES * numBins;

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
      ringWritePos: 0,
      preDelayWritePos: 0,
      lfoPhase: 0,
      rngState: REVERB_PRNG_SEED,
      clearing: false,
      clearFade: 1.0,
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
      layerReadRe: new Float32Array(REVERB_NUM_LAYERS),
      layerReadIm: new Float32Array(REVERB_NUM_LAYERS),
      layerMixRe: new Float32Array(REVERB_NUM_LAYERS),
      layerMixIm: new Float32Array(REVERB_NUM_LAYERS),
    },
    coefficients: {
      binHopDecay: new Float32Array(numBins).fill(0.95),
      layerBinDecay,
      layerDelays: new Int32Array(BASE_LAYER_DELAYS),
      preDelayFrames: 0,
      diffusionStep: 0.1,
    },
    meta: {
      numBins,
      fftSize: config.fftSize,
      hopSize,
      sampleRate: config.sampleRate,
      coherentGain: config.coherentGain || 0.5,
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
  }
}

export function stepDiffusionReverbSmoother(state, parameters, alpha, snap) {
  if (snap) {
    state.persistent.smoothedMix = parameters.mix;
    return;
  }
  state.persistent.smoothedMix = state.persistent.smoothedMix * alpha + parameters.mix * (1.0 - alpha);
}

export function onDiffusionReverbParamChange(state, parameters, key) {
  if (
    key === 'mode' ||
    key === 'architecture' ||
    key === 'decay' ||
    key === 'size' ||
    key === 'diffusion' ||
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

  const mode = parameters.mode || 'cloud';
  const density = clamp(finiteOr(parameters.density, 0.7), 0, 1);
  const attack = clamp(finiteOr(parameters.attack, 0.2), 0, 1);
  const modulation = clamp(finiteOr(parameters.modulation, 0.25), 0, 1);
  const width = clamp(finiteOr(parameters.width, 0.65), 0, 1);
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

  const wPos = state.persistent.ringWritePos;
  const preWPos = state.persistent.preDelayWritePos;
  const preRPos = (preWPos - preDelayFrames + REVERB_PREDELAY_RING_FRAMES) & REVERB_PREDELAY_MASK;
  const preWOff = preWPos * numBins;
  const preROff = preRPos * numBins;
  const wOff = wPos * numBins;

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
  const attackAlpha = attack <= 1e-4 ? 0.0 : clamp(0.15 + attack * 0.72, 0, 0.88);
  const oneMinusAtk = 1.0 - attackAlpha;
  const injGain = freeze || state.persistent.clearing ? 0.0 : 0.5; // 1/sqrt(4) = 0.5 splits input energy evenly across 4 layers

  const ch0 = state.persistent.channels[0];
  const ch1 = state.persistent.channels[1];
  const lastBin = numBins - 1;

  // 1. Convert input polar -> Cartesian and push into Pre-Delay ring
  for (let k = 0; k < numBins; k++) {
    const rL = magL[k] * Math.cos(phaseL[k]);
    const iL = magL[k] * Math.sin(phaseL[k]);
    const rR = magR[k] * Math.cos(phaseR[k]);
    const iR = magR[k] * Math.sin(phaseR[k]);
    inReL[k] = rL;
    inImL[k] = iL;
    inReR[k] = rR;
    inImR[k] = iR;
    ch0.preRe[preWOff + k] = rL;
    ch0.preIm[preWOff + k] = iL;
    ch1.preRe[preWOff + k] = rR;
    ch1.preIm[preWOff + k] = iR;
  }

  // 2. Step 4-layer Unitary Spectral FDN per stereo channel
  const savedRng = state.persistent.rngState;
  let rng = savedRng;
  const yRe = sc.layerReadRe;
  const yIm = sc.layerReadIm;
  const mRe = sc.layerMixRe;
  const mIm = sc.layerMixIm;

  // Precompute read offsets for each of the 4 layers
  const rOff0 = ((wPos - layerDelays[0] + REVERB_RING_FRAMES) & REVERB_RING_MASK) * numBins;
  const rOff1 = ((wPos - layerDelays[1] + REVERB_RING_FRAMES) & REVERB_RING_MASK) * numBins;
  const rOff2 = ((wPos - layerDelays[2] + REVERB_RING_FRAMES) & REVERB_RING_MASK) * numBins;
  const rOff3 = ((wPos - layerDelays[3] + REVERB_RING_FRAMES) & REVERB_RING_MASK) * numBins;

  for (let ch = 0; ch < 2; ch++) {
    // Synchronized PRNG when width === 0 guarantees exact mono centering (L === R)!
    // When width > 0, offset ch1 PRNG deterministically for lush stereo decorrelation.
    rng = ch === 0 ? savedRng : width <= 1e-5 ? savedRng : (savedRng ^ 0x9e3779b9) >>> 0;

    const c = ch === 0 ? ch0 : ch1;
    const L0 = c.layers[0];
    const L1 = c.layers[1];
    const L2 = c.layers[2];
    const L3 = c.layers[3];
    const preRe = c.preRe;
    const preIm = c.preIm;
    const wetRe = ch === 0 ? wetReL : wetReR;
    const wetIm = ch === 0 ? wetImL : wetImR;
    const stereoPhaseSign = ch === 0 ? 1.0 : width <= 1e-5 ? 1.0 : -1.0;

    for (let k = 0; k < numBins; k++) {
      const isRealBin = k === 0 || k === lastBin;

      // Read delayed states from all 4 layers & apply delay-compensated T60 decay + phase dispersion
      const d0 = freeze ? 1.0 : layerBinDecay[0][k];
      const d1 = freeze ? 1.0 : layerBinDecay[1][k];
      const d2 = freeze ? 1.0 : layerBinDecay[2][k];
      const d3 = freeze ? 1.0 : layerBinDecay[3][k];

      if (isRealBin) {
        yRe[0] = L0.ringRe[rOff0 + k] * d0;
        yIm[0] = 0;
        yRe[1] = L1.ringRe[rOff1 + k] * d1;
        yIm[1] = 0;
        yRe[2] = L2.ringRe[rOff2 + k] * d2;
        yIm[2] = 0;
        yRe[3] = L3.ringRe[rOff3 + k] * d3;
        yIm[3] = 0;
      } else {
        // Controlled phase advance + gentle dispersion + deterministic modulation
        rng = stepXorshift32(rng);
        const u0 = ((rng >>> 0) / 4294967296 - 0.5) * randWalkScale;
        const basePhi = omega[k];
        const disp = stereoPhaseSign * glassDispersion * (k * 0.05) + lfoSin * modulation * 0.18;

        for (let l = 0; l < 4; l++) {
          const lay = l === 0 ? L0 : l === 1 ? L1 : l === 2 ? L2 : L3;
          const ro = l === 0 ? rOff0 : l === 1 ? rOff1 : l === 2 ? rOff2 : rOff3;
          const dec = l === 0 ? d0 : l === 1 ? d1 : l === 2 ? d2 : d3;
          const phi = basePhi * layerDelays[l] + disp * (l + 1) + u0 * (l === 0 ? 1 : l === 1 ? -1 : l === 2 ? 0.7 : -0.7);
          const cp = Math.cos(phi) * dec;
          const sp = Math.sin(phi) * dec;
          const re = lay.ringRe[ro + k];
          const im = lay.ringIm[ro + k];
          yRe[l] = re * cp - im * sp;
          yIm[l] = re * sp + im * cp;
        }
      }

      // Exact Unitary 4x4 Hadamard Mixing: h = H_4 * y
      const h0Re = 0.5 * (yRe[0] + yRe[1] + yRe[2] + yRe[3]);
      const h1Re = 0.5 * (yRe[0] - yRe[1] + yRe[2] - yRe[3]);
      const h2Re = 0.5 * (yRe[0] + yRe[1] - yRe[2] - yRe[3]);
      const h3Re = 0.5 * (yRe[0] - yRe[1] - yRe[2] + yRe[3]);

      const h0Im = 0.5 * (yIm[0] + yIm[1] + yIm[2] + yIm[3]);
      const h1Im = 0.5 * (yIm[0] - yIm[1] + yIm[2] - yIm[3]);
      const h2Im = 0.5 * (yIm[0] + yIm[1] - yIm[2] - yIm[3]);
      const h3Im = 0.5 * (yIm[0] - yIm[1] - yIm[2] + yIm[3]);

      // U(theta) = cos(theta)*I + j*sin(theta)*H_4 (exact unitary ||U||_2 = 1 for complex bins).
      // For purely real endpoints (DC & Nyquist), convex blend (1-d)*I + d*H_4 has eigenvalues {1, 1-2d} -> ||M||_2 = 1.
      if (isRealBin) {
        const oneMinusDen = 1.0 - density;
        mRe[0] = oneMinusDen * yRe[0] + density * h0Re;
        mRe[1] = oneMinusDen * yRe[1] + density * h1Re;
        mRe[2] = oneMinusDen * yRe[2] + density * h2Re;
        mRe[3] = oneMinusDen * yRe[3] + density * h3Re;
        mIm[0] = mIm[1] = mIm[2] = mIm[3] = 0;
      } else {
        mRe[0] = cosMix * yRe[0] - sinMix * h0Im;
        mIm[0] = cosMix * yIm[0] + sinMix * h0Re;
        mRe[1] = cosMix * yRe[1] - sinMix * h1Im;
        mIm[1] = cosMix * yIm[1] + sinMix * h1Re;
        mRe[2] = cosMix * yRe[2] - sinMix * h2Im;
        mIm[2] = cosMix * yIm[2] + sinMix * h2Re;
        mRe[3] = cosMix * yRe[3] - sinMix * h3Im;
        mIm[3] = cosMix * yIm[3] + sinMix * h3Re;
      }

      // Inject pre-delayed input into the 4 layers with alternating signs for balanced spatial excitation
      const xRe = preRe[preROff + k] * injGain;
      const xIm = isRealBin ? 0 : preIm[preROff + k] * injGain;

      L0.ringRe[wOff + k] = mRe[0] + xRe;
      L0.ringIm[wOff + k] = mIm[0] + xIm;
      L1.ringRe[wOff + k] = mRe[1] - xRe;
      L1.ringIm[wOff + k] = mIm[1] - xIm;
      L2.ringRe[wOff + k] = mRe[2] + xRe;
      L2.ringIm[wOff + k] = mIm[2] + xIm;
      L3.ringRe[wOff + k] = mRe[3] - xRe;
      L3.ringIm[wOff + k] = mIm[3] - xIm;

      // Tap wet output from the unitary mixed state (0.5 normalization preserves unity RMS energy)
      const tapRe = 0.5 * (mRe[0] + mRe[1] + mRe[2] + mRe[3]);
      const tapIm = 0.5 * (mIm[0] + mIm[1] + mIm[2] + mIm[3]);

      // Attack smoothing softens initial onset into an atmospheric bloom when attack > 0
      if (attackAlpha > 0) {
        c.tailEnvRe[k] = c.tailEnvRe[k] * attackAlpha + tapRe * oneMinusAtk;
        c.tailEnvIm[k] = c.tailEnvIm[k] * attackAlpha + tapIm * oneMinusAtk;
        wetRe[k] = c.tailEnvRe[k];
        wetIm[k] = c.tailEnvIm[k];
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
  state.persistent.preDelayWritePos = (preWPos + 1) & REVERB_PREDELAY_MASK;

  // 4. Orthogonal stereo width blending (energy-preserving: cos^2 + sin^2 = 1)
  //    width = 1.0 -> full independent L/R FDN tails; width = 0 -> centered mono sum (L === R)
  if (width < 0.999) {
    const midGain = Math.cos((1.0 - width) * QUARTER_PI_SAFE);
    const crossGain = Math.sin((1.0 - width) * QUARTER_PI_SAFE);
    for (let k = 0; k < numBins; k++) {
      const rL = wetReL[k];
      const iL = wetImL[k];
      const rR = wetReR[k];
      const iR = wetImR[k];
      wetReL[k] = midGain * rL + crossGain * rR;
      wetImL[k] = midGain * iL + crossGain * iR;
      wetReR[k] = midGain * rR + crossGain * rL;
      wetImR[k] = midGain * iR + crossGain * iL;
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

  // 6. Complex dry/wet blend back to polar frame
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
    const mL = Math.hypot(rL, iL);
    magL[k] = clampSafeMagnitude(mL, magKnee, magCeiling, diagnostics);
    phaseL[k] = mL > 1e-12 && Number.isFinite(rL) && Number.isFinite(iL) ? Math.atan2(iL, rL) : phaseL[k];

    const rR = dry * inReR[k] + mix * wetReR[k];
    const iR = dry * inImR[k] + mix * wetImR[k];
    const mR = Math.hypot(rR, iR);
    magR[k] = clampSafeMagnitude(mR, magKnee, magCeiling, diagnostics);
    phaseR[k] = mR > 1e-12 && Number.isFinite(rR) && Number.isFinite(iR) ? Math.atan2(iR, rR) : phaseR[k];
  }
}

const QUARTER_PI_SAFE = Math.PI * 0.25;

export function processDiffusionReverbBypass(_frame, _state) {
  // No-op in bypass; state lifecycle policy handles reset/preserve cleanly
}

export function estimateDiffusionReverbResources(config, params = null) {
  const numBins = (config.fftSize >> 1) + 1;
  const f32Buf = numBins * F32;
  const arch = params && params.architecture ? params.architecture : 'multiLayer';

  // Persistent: 2ch * (4 layers * 8 frames * 2 F32 + 16 preDelay frames * 2 F32 + 2 tailEnv)
  const fdnRingsBytes = 2 * REVERB_NUM_LAYERS * REVERB_RING_FRAMES * 2 * f32Buf;
  const preDelayBytes = 2 * REVERB_PREDELAY_RING_FRAMES * 2 * f32Buf;
  const tailEnvBytes = 2 * 2 * f32Buf;
  const persistentBytes = fdnRingsBytes + preDelayBytes + tailEnvBytes;

  // Compact specialized estimate: 4 layers * 1 frame * 2ch * 2 F32 = 16 * numBins * F32
  const compactSpecializedStateBytes = 2 * REVERB_NUM_LAYERS * 2 * f32Buf;

  // Scratch: 10 * numBins F32 + 4 * 4 F32
  const scratchBytes = 10 * f32Buf + 16 * F32;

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
      { name: 'channels[2].preRe/Im (16f)', classification: 'persistent', dtype: 'Float32Array', length: 2 * REVERB_PREDELAY_RING_FRAMES * 2 * numBins, bytes: preDelayBytes },
      { name: 'channels[2].tailEnvRe/Im', classification: 'persistent', dtype: 'Float32Array', length: 4 * numBins, bytes: tailEnvBytes },
      { name: 'in/wet/diffScratch L/R', classification: 'scratch', dtype: 'Float32Array', length: 10 * numBins + 16, bytes: scratchBytes },
      { name: 'binHopDecay + layerBinDecay[4] + layerDelays', classification: 'coefficients', dtype: 'Mixed', length: 5 * numBins + 4, bytes: coefficientBytes },
    ],
    complexityClass: 'O(K * L)',
    opsPerFrameEstimate: null,
    details: {
      architecture: arch,
      numLayers: REVERB_NUM_LAYERS,
      maxDelayFrames: REVERB_RING_FRAMES - 1,
      maxPreDelayFrames: REVERB_PREDELAY_RING_FRAMES - 1,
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
