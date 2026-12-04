/**
 * Infinite Bloom Module (id: 'bloom') — M4
 *
 * O(K) spectral accumulation & infinite harmonic cloud generator:
 * - Modes (4):
 *     - max      : Peak-hold spectral accumulation S[k] = max(decay*S, gain*M)
 *     - energy   : Saturating energy-domain accumulation with internal ceiling
 *     - soft     : Gradual attack-controlled positive-difference accumulation
 *     - harmonic : Fixed-scale harmonic mask accumulation (not an auto pitch tracker)
 * - Frequency-dependent T60 decay + damping + explicit Infinite toggle
 * - Order-independent O(K) conservative spectral diffusion (zero heap allocations)
 * - Coherent propagated / diffuse / dominant phase resynthesis
 * - Strict internal energy ceiling (stable for multi-minute infinite runs without master limiter)
 *
 * Pure ES module, zero DOM/Web Audio/Node dependencies, zero hot-path allocations.
 * Prepared for future C/C++ (CMSIS-DSP) porting.
 */

import { clamp, wrapPhase, computeSmoothingAlpha, finiteOr } from '../core/math.js';
import { stepXorshift32 } from '../core/prng.js';
import { SPECTRAL_REPRESENTATIONS } from '../core/spectral-frame.js';
import { STATE_POLICIES } from '../runtime/state-lifecycle.js';
import {
  computeStereoSpectralEnergy,
  clampSafeMagnitude,
} from '../core/spectral-normalization.js';
import {
  diffuseMagnitudeEnergyConservative,
  diffuseScalarConservative,
} from '../core/spectral-diffusion.js';
import {
  blendPhaseCircular,
  complexLerpPolar,
} from '../core/spectral-interpolation.js';

const F32 = Float32Array.BYTES_PER_ELEMENT;
const BLOOM_PRNG_SEED = 0x7b3d91e5;
const LN_1000 = Math.log(1000); // ~6.907755 for exact T60 (-60 dB) amplitude decay

export const BLOOM_MODES = Object.freeze(['max', 'energy', 'soft', 'harmonic']);
export const BLOOM_PHASE_MODES = Object.freeze(['propagated', 'diffuse', 'dominant']);

const BLOOM_HARMONIC_SCALES = Object.freeze({
  minorPentatonic: Object.freeze([0, 3, 5, 7, 10]),
  majorPentatonic: Object.freeze([0, 2, 4, 7, 9]),
  naturalMinor: Object.freeze([0, 2, 3, 5, 7, 8, 10]),
  major: Object.freeze([0, 2, 4, 5, 7, 9, 11]),
  dorian: Object.freeze([0, 2, 3, 5, 7, 9, 10]),
  minor9: Object.freeze([0, 2, 3, 7, 10]),
  wholeTone: Object.freeze([0, 2, 4, 6, 8, 10]),
  fifthOctave: Object.freeze([0, 7]),
});

export const BLOOM_PARAM_SPECS = Object.freeze({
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
    values: BLOOM_MODES,
    default: 'energy',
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
    max: 1,
    default: 0.75,
    unit: 'ratio',
    mutability: 'realtime',
    smoothing: { kind: 'frame-exponential', tauMs: 18 },
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  captureGain: Object.freeze({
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
  attack: Object.freeze({
    type: 'number',
    min: 0.01,
    max: 2.0,
    default: 0.18,
    unit: 's',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  decay: Object.freeze({
    type: 'number',
    min: 0.2,
    max: 30.0,
    default: 6.0,
    unit: 's',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  infinite: Object.freeze({
    type: 'boolean',
    default: false,
    unit: null,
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
    default: 0.25,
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
  threshold: Object.freeze({
    type: 'number',
    min: 0,
    max: 0.5,
    default: 0.02,
    unit: 'ratio',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  maxEnergy: Object.freeze({
    type: 'number',
    min: 0.2,
    max: 4.0,
    default: 1.2,
    unit: 'norm',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  phaseMode: Object.freeze({
    type: 'enum',
    values: BLOOM_PHASE_MODES,
    default: 'propagated',
    unit: null,
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  hold: Object.freeze({
    type: 'boolean',
    default: false,
    unit: null,
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  root: Object.freeze({
    type: 'int',
    min: 0,
    max: 11,
    default: 0,
    unit: 'semitones',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  scale: Object.freeze({
    type: 'enum',
    values: Object.freeze(Object.keys(BLOOM_HARMONIC_SCALES)),
    default: 'minor9',
    unit: null,
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
});

export const bloomDescriptor = Object.freeze({
  id: 'bloom',
  name: 'Infinite Bloom',
  shortName: 'Inf. Bloom',
  category: 'spectral-accumulation',
  accentColor: '#14b8a6',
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
  parameters: BLOOM_PARAM_SPECS,
});

function buildHarmonicBloomMask(numBins, fftSize, sampleRate, root, scaleName, outMask) {
  const intervals = BLOOM_HARMONIC_SCALES[scaleName] || BLOOM_HARMONIC_SCALES.minor9;
  const binHz = sampleRate / fftSize;
  const sigma = 0.28; // semitones Gaussian width around scale pitches
  const inv2Sig2 = 1.0 / (2.0 * sigma * sigma);

  outMask[0] = 0.0;
  for (let k = 1; k < numBins; k++) {
    const freq = k * binHz;
    if (freq < 35) {
      outMask[k] = 0.2;
      continue;
    }
    const midi = 69 + 12 * Math.log2(freq / 440);
    const pc = ((midi - root) % 12 + 12) % 12;
    let minDist = 12;
    for (let i = 0; i < intervals.length; i++) {
      let d = Math.abs(pc - intervals[i]);
      if (d > 6) d = 12 - d;
      if (d < minDist) minDist = d;
    }
    outMask[k] = Math.exp(-minDist * minDist * inv2Sig2);
  }
}

export function updateBloomDecayParameters(state, parameters) {
  const numBins = state.meta.numBins;
  const hopSec = state.meta.hopSize / state.meta.sampleRate;
  const binHz = state.meta.sampleRate / state.meta.fftSize;

  const attack = clamp(finiteOr(parameters.attack, 0.18), 0.01, 2.0);
  state.coefficients.attackCoeff = 1.0 - computeSmoothingAlpha(hopSec, attack);

  const decaySec = clamp(finiteOr(parameters.decay, 6.0), 0.2, 30.0);
  const damping = clamp(finiteOr(parameters.damping, 0.45), 0, 1);
  const binDecay = state.coefficients.binDecay;
  const binDecayEnergy = state.coefficients.binDecayEnergy;

  const logMin = Math.log2(80);
  const logMax = Math.log2(Math.min(18000, state.meta.sampleRate * 0.48));
  const logSpan = Math.max(1.0, logMax - logMin);

  for (let k = 0; k < numBins; k++) {
    const freq = Math.max(80, k * binHz);
    const normF = clamp((Math.log2(freq) - logMin) / logSpan, 0, 1);
    const effT60 = Math.max(0.08, decaySec * (1.0 - damping * 0.85 * normF * normF));
    const ampDec = Math.exp((-LN_1000 * hopSec) / effT60);
    binDecay[k] = ampDec;
    binDecayEnergy[k] = ampDec * ampDec;
  }

  const diffParam = clamp(finiteOr(parameters.diffusion, 0), 0, 1);
  state.coefficients.diffusionStep = clamp(diffParam * (1.0 - Math.exp(-hopSec * 28.0)) * 0.48, 0, 0.42);
}

export function updateBloomParameters(state, parameters) {
  updateBloomDecayParameters(state, parameters);

  buildHarmonicBloomMask(
    state.meta.numBins,
    state.meta.fftSize,
    state.meta.sampleRate,
    clamp(Math.round(finiteOr(parameters.root, 0)), 0, 11),
    parameters.scale || 'minor9',
    state.coefficients.harmonicMask
  );
}

export function prepareBloom(config, _shared, parameters) {
  const numBins = (config.fftSize >> 1) + 1;
  const hopSize = config.fftSize / config.overlap;
  const p = parameters || {};

  const state = {
    persistent: {
      smoothedMix: p.mix !== undefined ? p.mix : BLOOM_PARAM_SPECS.mix.default,
      smoothedCaptureGain: p.captureGain !== undefined ? p.captureGain : BLOOM_PARAM_SPECS.captureGain.default,
      hasPrevPhase: false,
      clearing: false,
      clearFade: 1.0,
      rngState: BLOOM_PRNG_SEED,
      channels: [
        {
          bloomMag: new Float32Array(numBins),
          bloomPhase: new Float32Array(numBins),
          bloomPhaseDelta: new Float32Array(numBins),
          prevInMag: new Float32Array(numBins),
          prevInPhase: new Float32Array(numBins),
        },
        {
          bloomMag: new Float32Array(numBins),
          bloomPhase: new Float32Array(numBins),
          bloomPhaseDelta: new Float32Array(numBins),
          prevInMag: new Float32Array(numBins),
          prevInPhase: new Float32Array(numBins),
        },
      ],
    },
    scratch: {
      diffScratch: new Float32Array(numBins),
      preDiffMag: new Float32Array(numBins),
      complexPair: new Float32Array(2),
    },
    coefficients: {
      binDecay: new Float32Array(numBins).fill(0.99),
      binDecayEnergy: new Float32Array(numBins).fill(0.98),
      harmonicMask: new Float32Array(numBins).fill(1.0),
      attackCoeff: 0.15,
      diffusionStep: 0.0,
    },
    meta: {
      numBins,
      fftSize: config.fftSize,
      hopSize,
      sampleRate: config.sampleRate,
      coherentGain: config.coherentGain,
    },
  };

  updateBloomParameters(state, {
    attack: p.attack !== undefined ? p.attack : BLOOM_PARAM_SPECS.attack.default,
    decay: p.decay !== undefined ? p.decay : BLOOM_PARAM_SPECS.decay.default,
    damping: p.damping !== undefined ? p.damping : BLOOM_PARAM_SPECS.damping.default,
    diffusion: p.diffusion !== undefined ? p.diffusion : BLOOM_PARAM_SPECS.diffusion.default,
    root: p.root !== undefined ? p.root : BLOOM_PARAM_SPECS.root.default,
    scale: p.scale !== undefined ? p.scale : BLOOM_PARAM_SPECS.scale.default,
  });

  return state;
}

/**
 * Clears Bloom memory.
 * - immediate = true  : instant zeroing for internal reset / transport clear
 * - immediate = false : musical short fade-out (~20 ms) avoiding audible clicks, then zeroing
 */
export function clearBloomMemory(state, options = {}) {
  if (!state || !state.persistent) return false;
  if (options && options.immediate) {
    state.persistent.clearing = false;
    state.persistent.clearFade = 1.0;
    for (let ch = 0; ch < 2; ch++) {
      const c = state.persistent.channels[ch];
      c.bloomMag.fill(0);
      c.bloomPhase.fill(0);
      c.bloomPhaseDelta.fill(0);
    }
    return true;
  }
  state.persistent.clearing = true;
  state.persistent.clearFade = 1.0;
  return true;
}

export function resetBloom(state, policy = STATE_POLICIES.RESET, parameters = null) {
  if (policy === STATE_POLICIES.PRESERVE) return;
  clearBloomMemory(state, { immediate: true });
  state.persistent.hasPrevPhase = false;
  state.persistent.rngState = BLOOM_PRNG_SEED;
  for (let ch = 0; ch < 2; ch++) {
    state.persistent.channels[ch].prevInMag.fill(0);
    state.persistent.channels[ch].prevInPhase.fill(0);
  }
  if (parameters) {
    state.persistent.smoothedMix = parameters.mix;
    state.persistent.smoothedCaptureGain = parameters.captureGain;
  }
}

export function stepBloomSmoother(state, parameters, alpha, snap) {
  if (snap) {
    state.persistent.smoothedMix = parameters.mix;
    state.persistent.smoothedCaptureGain = parameters.captureGain;
    return;
  }
  const oneMinusA = 1.0 - alpha;
  state.persistent.smoothedMix = state.persistent.smoothedMix * alpha + parameters.mix * oneMinusA;
  state.persistent.smoothedCaptureGain =
    state.persistent.smoothedCaptureGain * alpha + parameters.captureGain * oneMinusA;
}

export function onBloomParamChange(state, parameters, key) {
  if (key === 'attack' || key === 'decay' || key === 'damping' || key === 'diffusion') {
    updateBloomDecayParameters(state, parameters);
  } else if (key === 'root' || key === 'scale') {
    updateBloomParameters(state, parameters);
  } else if (key === 'bypass' && parameters.bypass) {
    state.persistent.hasPrevPhase = false;
  }
}

function snapRealEndpointPhase(re) {
  return re < 0 ? Math.PI : 0;
}

export function processBloom(frame, state, parameters, context) {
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
  const rawCapGain = useSmoothed ? state.persistent.smoothedCaptureGain : parameters.captureGain;
  const captureGain = clamp(Number.isFinite(rawCapGain) ? rawCapGain : 0.85, 0, 2.0);

  const mode = parameters.mode || 'energy';
  const infinite = Boolean(parameters.infinite);
  const hold = Boolean(parameters.hold);
  const phaseMode = parameters.phaseMode || 'propagated';
  const threshold = clamp(finiteOr(parameters.threshold, 0.02), 0, 0.5);
  const maxEnergy = clamp(finiteOr(parameters.maxEnergy, 1.2), 0.2, 4.0);

  const fftRefScale = fftSize * frame.coherentGain * 0.5;
  const threshAbs = threshold * fftRefScale * 0.25;
  const binCap = maxEnergy * fftRefScale * 0.85;
  const binCapSq = binCap * binCap;
  const magKnee = fftSize * 1.1;
  const magCeiling = fftSize * 1.6;
  const lastBin = numBins - 1;
  const reliableFloor = Math.max(1e-7, fftSize * frame.coherentGain * 1e-6);

  // Musical short fade-out clear (~20 ms) avoiding abrupt clicks
  if (state.persistent.clearing) {
    const hopSec = state.meta.hopSize / state.meta.sampleRate;
    const step = hopSec / 0.018;
    state.persistent.clearFade -= step;
    if (state.persistent.clearFade <= 0.001) {
      clearBloomMemory(state, { immediate: true });
    } else {
      const f = state.persistent.clearFade;
      for (let ch = 0; ch < 2; ch++) {
        const bm = state.persistent.channels[ch].bloomMag;
        for (let k = 0; k < numBins; k++) bm[k] *= f;
      }
    }
  }

  const binDecay = state.coefficients.binDecay;
  const binDecayEnergy = state.coefficients.binDecayEnergy;
  const harmonicMask = state.coefficients.harmonicMask;
  const attackCoeff = state.coefficients.attackCoeff;
  const diffStep = state.coefficients.diffusionStep;
  const diffScratch = state.scratch.diffScratch;
  const preDiffMag = state.scratch.preDiffMag;
  const pair = state.scratch.complexPair;

  const ch0 = state.persistent.channels[0];
  const ch1 = state.persistent.channels[1];
  const hasPrev = state.persistent.hasPrevPhase;
  const savedRng = state.persistent.rngState;
  let rng = savedRng;

  // 1. Update O(K) accumulation memory per channel
  for (let ch = 0; ch < 2; ch++) {
    rng = savedRng; // Synchronized L/R PRNG keeps mono centered
    const c = ch === 0 ? ch0 : ch1;
    const mag = ch === 0 ? magL : magR;
    const phase = ch === 0 ? phaseL : phaseR;
    const bMag = c.bloomMag;
    const bPhase = c.bloomPhase;
    const bDelta = c.bloomPhaseDelta;
    const prevM = c.prevInMag;
    const prevP = c.prevInPhase;

    for (let k = 0; k < numBins; k++) {
      const mIn = mag[k];
      const pIn = phase[k];
      const isRealBin = k === 0 || k === lastBin;

      // Instantaneous frequency estimate requires both current & previous frames above reliableFloor
      let inDelta = omega[k];
      if (!isRealBin && hasPrev && mIn > reliableFloor && prevM[k] > reliableFloor) {
        inDelta = omega[k] + wrapPhase(pIn - prevP[k] - omega[k]);
      }
      prevM[k] = mIn;
      prevP[k] = pIn;

      // Thresholded & mode-masked injection (disabled while clearing or holding)
      let inj = 0;
      if (!hold && !state.persistent.clearing && mIn > threshAbs) {
        const effIn = (mIn - threshAbs) * captureGain;
        inj = mode === 'harmonic' ? effIn * harmonicMask[k] : effIn;
      }

      const prevS = bMag[k];
      const decAmp = infinite ? 1.0 : binDecay[k];
      const decEng = infinite ? 1.0 : binDecayEnergy[k];
      let nextS = prevS;

      if (mode === 'max') {
        const decayed = prevS * decAmp;
        nextS = inj > decayed ? inj : decayed;
        if (nextS > binCap) nextS = binCap;
      } else if (mode === 'energy') {
        // Saturating energy accumulation: injection tapers smoothly to 0 at binCapSq
        const prevE = prevS * prevS * decEng;
        const headroom = binCapSq > prevE ? (binCapSq - prevE) / binCapSq : 0;
        const nextE = prevE + attackCoeff * headroom * inj * inj;
        nextS = Math.sqrt(nextE > binCapSq ? binCapSq : nextE > 0 ? nextE : 0);
      } else {
        // 'soft' or 'harmonic': gradual positive-difference accumulation + independent T60 decay
        const decayed = prevS * decAmp;
        const posDiff = inj > decayed ? inj - decayed : 0;
        const headroom = binCap > decayed ? (binCap - decayed) / binCap : 0;
        nextS = decayed + attackCoeff * headroom * posDiff;
        if (nextS > binCap) nextS = binCap;
      }

      // Denormal / numerical noise flush
      if (nextS < 1e-9 || !Number.isFinite(nextS)) {
        nextS = 0;
      }
      bMag[k] = nextS;

      // Coherent / Diffuse / Dominant phase update
      if (isRealBin) {
        bPhase[k] = snapRealEndpointPhase(Math.cos(pIn));
        bDelta[k] = 0;
      } else {
        // Initialize or gently update phase delta when strong new energy enters
        if (prevS <= 1e-7 && inj > 1e-7) {
          bPhase[k] = pIn;
          bDelta[k] = inDelta;
        } else {
          if (inj > prevS * 0.25 && nextS > 1e-7) {
            const blendW = clamp((inj / (nextS + 1e-7)) * (phaseMode === 'dominant' ? 0.55 : 0.22), 0, 0.6);
            bDelta[k] = bDelta[k] * (1.0 - blendW) + inDelta * blendW;
            bPhase[k] = blendPhaseCircular(wrapPhase(bPhase[k] + bDelta[k]), pIn, blendW * 0.35);
          } else {
            let jitter = 0;
            if (phaseMode === 'diffuse') {
              rng = stepXorshift32(rng);
              jitter = (((rng >>> 0) / 4294967296) - 0.5) * 0.45 * Math.PI;
            }
            const step = bDelta[k] !== 0 ? bDelta[k] : omega[k];
            bPhase[k] = wrapPhase(bPhase[k] + step + jitter);
          }
        }
      }
    }

    // 2. Exact unilateral-energy-conserving O(K) spectral diffusion (M5 Part A Sec 9.2 & 9.3)
    if (diffStep > 1e-5) {
      preDiffMag.set(bMag);
      if (mode === 'energy') {
        diffuseMagnitudeEnergyConservative(bMag, diffScratch, numBins, diffStep);
      } else {
        // Magnitude-conserving unilateral stencil (strictly non-expansive in unilateral energy)
        diffuseScalarConservative(bMag, diffScratch, numBins, diffStep);
      }

      // Ensure bins newly energized by diffusion receive well-defined phase evolution
      for (let k = 1; k < lastBin; k++) {
        if (preDiffMag[k] <= 1e-7 && bMag[k] > 1e-7) {
          // Initialize from stronger neighbor phase with bin-center natural frequency evolution
          const leftM = preDiffMag[k - 1];
          const rightM = preDiffMag[k + 1];
          bDelta[k] = omega[k];
          bPhase[k] = wrapPhase((leftM >= rightM ? bPhase[k - 1] : bPhase[k + 1]) + omega[k]);
        }
      }
    }
  }

  state.persistent.hasPrevPhase = true;
  state.persistent.rngState = rng;

  // 3. Global internal stereo-linked energy ceiling (guarantees bounded infinite state independent of master limiter)
  const totalBloomEnergy = computeStereoSpectralEnergy(ch0.bloomMag, ch1.bloomMag, numBins);
  const globalEnergyCap = (maxEnergy * fftRefScale) * (maxEnergy * fftRefScale) * 1.6;
  if (totalBloomEnergy > globalEnergyCap && totalBloomEnergy > 1e-12) {
    const scaleDown = Math.sqrt(globalEnergyCap / totalBloomEnergy);
    for (let k = 0; k < numBins; k++) {
      ch0.bloomMag[k] *= scaleDown;
      ch1.bloomMag[k] *= scaleDown;
    }
  }

  if (mix <= 1e-6) {
    return;
  }

  // 4. Complex dry/wet blend of live spectrum with Bloom cloud
  for (let ch = 0; ch < 2; ch++) {
    const c = ch === 0 ? ch0 : ch1;
    const mag = ch === 0 ? magL : magR;
    const phase = ch === 0 ? phaseL : phaseR;
    const bMag = c.bloomMag;
    const bPhase = c.bloomPhase;

    for (let k = 0; k < numBins; k++) {
      if (k === 0 || k === lastBin) {
        const reOut = (1.0 - mix) * mag[k] * Math.cos(phase[k]) + mix * bMag[k] * Math.cos(bPhase[k]);
        mag[k] = clampSafeMagnitude(Math.abs(reOut), magKnee, magCeiling, diagnostics);
        phase[k] = snapRealEndpointPhase(reOut);
      } else {
        complexLerpPolar(mag[k], phase[k], bMag[k], bPhase[k], mix, pair);
        mag[k] = clampSafeMagnitude(pair[0], magKnee, magCeiling, diagnostics);
        phase[k] = Number.isFinite(pair[1]) ? pair[1] : phase[k];
      }
    }
  }
}

export function processBloomBypass(frame, state) {
  state.persistent.channels[0].prevInMag.set(frame.magL);
  state.persistent.channels[1].prevInMag.set(frame.magR);
  state.persistent.channels[0].prevInPhase.set(frame.phaseL);
  state.persistent.channels[1].prevInPhase.set(frame.phaseR);
  state.persistent.hasPrevPhase = true;
}

export function estimateBloomResources(config) {
  const numBins = (config.fftSize >> 1) + 1;
  const f32Buf = numBins * F32;

  const persistentBytes = 2 * 5 * f32Buf; // 2ch * (bloomMag, bloomPhase, bloomPhaseDelta, prevInMag, prevInPhase)
  const scratchBytes = 2 * f32Buf + 2 * F32; // diffScratch, preDiffMag, complexPair
  const coefficientBytes = 3 * f32Buf; // binDecay, binDecayEnergy, harmonicMask

  return {
    moduleId: 'bloom',
    persistentBytes,
    scratchBytes,
    coefficientBytes,
    totalBytes: persistentBytes + scratchBytes + coefficientBytes,
    buffers: [
      { name: 'channels[2].bloomMag', classification: 'persistent', dtype: 'Float32Array', length: 2 * numBins, bytes: 2 * f32Buf },
      { name: 'channels[2].bloomPhase', classification: 'persistent', dtype: 'Float32Array', length: 2 * numBins, bytes: 2 * f32Buf },
      { name: 'channels[2].bloomPhaseDelta', classification: 'persistent', dtype: 'Float32Array', length: 2 * numBins, bytes: 2 * f32Buf },
      { name: 'channels[2].prevInMag', classification: 'persistent', dtype: 'Float32Array', length: 2 * numBins, bytes: 2 * f32Buf },
      { name: 'channels[2].prevInPhase', classification: 'persistent', dtype: 'Float32Array', length: 2 * numBins, bytes: 2 * f32Buf },
      { name: 'diffScratch', classification: 'scratch', dtype: 'Float32Array', length: numBins, bytes: f32Buf },
      { name: 'preDiffMag', classification: 'scratch', dtype: 'Float32Array', length: numBins, bytes: f32Buf },
      { name: 'complexPair', classification: 'scratch', dtype: 'Float32Array', length: 2, bytes: 2 * F32 },
      { name: 'binDecay', classification: 'coefficients', dtype: 'Float32Array', length: numBins, bytes: f32Buf },
      { name: 'binDecayEnergy', classification: 'coefficients', dtype: 'Float32Array', length: numBins, bytes: f32Buf },
      { name: 'harmonicMask', classification: 'coefficients', dtype: 'Float32Array', length: numBins, bytes: f32Buf },
    ],
    complexityClass: 'O(K)',
    opsPerFrameEstimate: null,
    details: {
      temporalHistory: '2-ch O(K) bloom accumulation state (8*numBins F32, zero multi-frame ring)',
      usesSidechain: false,
      dependsOnMagnitude: true,
      dependsOnPhase: true,
      dependsOnEnvelope: false,
      needsSmoothing: true,
      scratchReusable: true,
    },
  };
}

export const bloomModule = Object.freeze({
  descriptor: bloomDescriptor,
  prepare: prepareBloom,
  reset: resetBloom,
  updateParameters: updateBloomParameters,
  updateDecayParameters: updateBloomDecayParameters,
  process: processBloom,
  processBypass: processBloomBypass,
  estimateResources: estimateBloomResources,
  stepFrameSmoother: stepBloomSmoother,
  onParamChange: onBloomParamChange,
  clearMemory: clearBloomMemory,
  requiresSidechain: () => false,
});
