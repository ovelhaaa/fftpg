/**
 * Spectral Smear Module (id: 'smear') — M7 Part E
 *
 * Controlled O(K) spectrotemporal smearing distinct from Blur & Diffusion Reverb:
 * - O(K) Frequency Smear kernels:
 *   - 'box': exact prefix-sum windowing
 *   - 'triangle': exact double-pass prefix-sum windowing
 *   - 'gaussian': octave-scaled recursive IIR smoothing approximation
 * - Directional frequency spreading: symmetric, upward, downward, harmonic
 * - Causal 8-tap Temporal Smear (zero lookahead, O(K) per frame)
 * - Spectral Flux Transient Protection: preserves attacks while smearing sustain
 * - Explicit Energy vs Magnitude normalization & well-defined Phase Policies
 *   (preserve, coherentSpread, diffuse)
 *
 * Pure ES module, zero DOM/Web Audio/Node dependencies, zero hot-path allocations.
 */

import { TWO_PI, clamp, wrapPhase, finiteOr } from '../core/math.js';
import { DEFAULT_RNG_SEEDS, stepXorshift32 } from '../core/prng.js';
import { SPECTRAL_REPRESENTATIONS } from '../core/spectral-frame.js';
import { STATE_POLICIES } from '../runtime/state-lifecycle.js';
import { clampSafeMagnitude } from '../core/spectral-normalization.js';

const F32 = Float32Array.BYTES_PER_ELEMENT;
export const SMEAR_TIME_TAPS = 8;

export const SMEAR_DIRECTIONS = Object.freeze(['symmetric', 'upward', 'downward', 'harmonic']);
export const SMEAR_KERNELS = Object.freeze(['box', 'triangle', 'gaussian']);
export const SMEAR_PHASE_MODES = Object.freeze(['preserve', 'coherentSpread', 'diffuse']);
export const SMEAR_ENERGY_MODES = Object.freeze(['energy', 'magnitude']);

export const SMEAR_PARAM_SPECS = Object.freeze({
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
  amount: Object.freeze({
    type: 'number',
    min: 0,
    max: 1,
    default: 0.55,
    unit: 'ratio',
    mutability: 'realtime',
    smoothing: { kind: 'frame-exponential', tauMs: 18 },
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  freqWidth: Object.freeze({
    type: 'number',
    min: 0,
    max: 2.0,
    default: 0.35,
    unit: 'oct',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  lowWidth: Object.freeze({
    type: 'number',
    min: 0,
    max: 2.0,
    default: 1.0,
    unit: 'x',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  highWidth: Object.freeze({
    type: 'number',
    min: 0,
    max: 2.0,
    default: 1.0,
    unit: 'x',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  timeWidth: Object.freeze({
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
  direction: Object.freeze({
    type: 'enum',
    values: SMEAR_DIRECTIONS,
    default: 'symmetric',
    unit: null,
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  kernel: Object.freeze({
    type: 'enum',
    values: SMEAR_KERNELS,
    default: 'gaussian',
    unit: null,
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  transientProtection: Object.freeze({
    type: 'number',
    min: 0,
    max: 1,
    default: 0.4,
    unit: 'ratio',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  phaseMode: Object.freeze({
    type: 'enum',
    values: SMEAR_PHASE_MODES,
    default: 'coherentSpread',
    unit: null,
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  energyMode: Object.freeze({
    type: 'enum',
    values: SMEAR_ENERGY_MODES,
    default: 'energy',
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
    default: 40,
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
    default: 18000,
    unit: 'Hz',
    mutability: 'realtime',
    smoothing: null,
    requiresReset: false,
    isTopological: false,
  }),
  mix: Object.freeze({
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
});

export const smearDescriptor = Object.freeze({
  id: 'smear',
  name: 'Spectral Smear',
  shortName: 'Smear',
  category: 'time-spectral',
  accentColor: '#38bdf8',
  version: '1.0.0',
  inputs: Object.freeze(['mainStereo']),
  outputs: Object.freeze(['mainStereo']),
  domain: SPECTRAL_REPRESENTATIONS.POLAR,
  preferredRepresentation: SPECTRAL_REPRESENTATIONS.POLAR,
  stereoMode: 'independent-per-channel',
  stateful: true,
  stochastic: true,
  usesSidechain: false,
  latencyFrames: 0,
  resetOnBypass: false,
  resetOnReorder: false,
  supportedBackends: Object.freeze(['js-audioworklet', 'js-offline']),
  compilerSuitability: 'direct',
  embeddedClassification: 'embeddedFriendly',
  parameters: SMEAR_PARAM_SPECS,
});

function createChannelState(numBins) {
  return {
    prevMag: new Float32Array(numBins),
    phaseAccum: new Float32Array(numBins),
    ringScalar: new Float32Array(SMEAR_TIME_TAPS * numBins),
    ringRe: new Float32Array(SMEAR_TIME_TAPS * numBins),
    ringIm: new Float32Array(SMEAR_TIME_TAPS * numBins),
    ringPos: 0,
    validTaps: 0,
    complexValidTaps: 0,
    fluxSmooth: 0,
  };
}

export function prepareSmear(config, _shared, parameters) {
  const numBins = (config.fftSize >> 1) + 1;
  return {
    persistent: {
      channels: [createChannelState(numBins), createChannelState(numBins)],
      rngState: DEFAULT_RNG_SEEDS.smear,
      smoothedAmount: parameters ? parameters.amount : SMEAR_PARAM_SPECS.amount.default,
      smoothedMix: parameters ? parameters.mix : SMEAR_PARAM_SPECS.mix.default,
      lastPhaseMode: parameters ? (parameters.phaseMode || 'coherentSpread') : 'coherentSpread',
      energyPolicy: 'bounded', // 'bounded' | 'exact' | 'legacy' (M8.1 audition candidates)
      lastTransientScore: 0,
      lastEffectiveSmear: 0,
    },
    scratch: {
      srcScalar: new Float32Array(numBins),
      srcRe: new Float32Array(numBins),
      srcIm: new Float32Array(numBins),
      prefixA: new Float64Array(numBins + 1),
      prefixB: new Float64Array(numBins + 1),
      freqOutScalar: new Float32Array(numBins),
      freqOutRe: new Float32Array(numBins),
      freqOutIm: new Float32Array(numBins),
      fwdBuf: new Float32Array(numBins),
      bwdBuf: new Float32Array(numBins),
      timeOutScalar: new Float32Array(numBins),
      timeOutRe: new Float32Array(numBins),
      timeOutIm: new Float32Array(numBins),
      radiusBins: new Int32Array(numBins),
      radFloatBins: new Float32Array(numBins),
      alphaBins: new Float32Array(numBins),
      tapWeights: new Float32Array(SMEAR_TIME_TAPS),
    },
    coefficients: {},
    meta: {
      numBins,
      fftSize: config.fftSize,
      hopSize: config.fftSize / config.overlap,
      sampleRate: config.sampleRate,
    },
  };
}

export function resetSmear(state, policy = STATE_POLICIES.RESET, parameters = null) {
  if (policy === STATE_POLICIES.PRESERVE) return;
  for (let c = 0; c < state.persistent.channels.length; c++) {
    const ch = state.persistent.channels[c];
    ch.prevMag.fill(0);
    ch.phaseAccum.fill(0);
    ch.ringScalar.fill(0);
    ch.ringRe.fill(0);
    ch.ringIm.fill(0);
    ch.ringPos = 0;
    ch.validTaps = 0;
    ch.complexValidTaps = 0;
    ch.fluxSmooth = 0;
  }
  state.persistent.rngState = DEFAULT_RNG_SEEDS.smear;
  state.persistent.lastTransientScore = 0;
  state.persistent.lastEffectiveSmear = 0;
  if (parameters) {
    state.persistent.smoothedAmount = parameters.amount;
    state.persistent.smoothedMix = parameters.mix;
    state.persistent.lastPhaseMode = parameters.phaseMode || 'coherentSpread';
  }
}

export function updateSmearParameters() {
  // Computed in O(K) per frame
}

export function stepSmearFrameSmoother(state, parameters, alpha, snap) {
  if (snap) {
    state.persistent.smoothedAmount = parameters.amount;
    state.persistent.smoothedMix = parameters.mix;
    return;
  }
  const b = 1.0 - alpha;
  state.persistent.smoothedAmount = state.persistent.smoothedAmount * alpha + parameters.amount * b;
  state.persistent.smoothedMix = state.persistent.smoothedMix * alpha + parameters.mix * b;
}

function applyBoxPassO1(input, output, prefix, startBin, endBin, radiusBins, direction) {
  prefix[0] = 0;
  for (let k = 0; k <= endBin; k++) {
    prefix[k + 1] = prefix[k] + (k >= startBin ? input[k] : 0);
  }
  for (let k = startBin; k <= endBin; k++) {
    const r = radiusBins[k];
    if (r <= 0) {
      output[k] = input[k];
      continue;
    }
    let lo = k - r;
    let hi = k + r;
    if (direction === 'upward') {
      // Averages [k - r, k]: energy at k0 spreads into higher bins k >= k0
      hi = k;
    } else if (direction === 'downward') {
      // Averages [k, k + r]: energy at k0 spreads into lower bins k <= k0
      lo = k;
    }
    if (lo < startBin) lo = startBin;
    if (hi > endBin) hi = endBin;
    const count = hi - lo + 1;
    output[k] = (prefix[hi + 1] - prefix[lo]) / count;
  }
}

function applyGaussianIirO1(input, output, fwdBuf, bwdBuf, startBin, endBin, alphaBins, direction) {
  if (startBin > endBin) return;

  if (direction === 'upward' || direction === 'symmetric' || direction === 'harmonic') {
    let acc = input[startBin];
    fwdBuf[startBin] = acc;
    for (let k = startBin + 1; k <= endBin; k++) {
      const a = alphaBins[k];
      acc = a * acc + (1.0 - a) * input[k];
      fwdBuf[k] = acc;
    }
  }

  if (direction === 'downward' || direction === 'symmetric' || direction === 'harmonic') {
    let acc = input[endBin];
    bwdBuf[endBin] = acc;
    for (let k = endBin - 1; k >= startBin; k--) {
      const a = alphaBins[k];
      acc = a * acc + (1.0 - a) * input[k];
      bwdBuf[k] = acc;
    }
  }

  if (direction === 'upward') {
    for (let k = startBin; k <= endBin; k++) output[k] = fwdBuf[k];
  } else if (direction === 'downward') {
    for (let k = startBin; k <= endBin; k++) output[k] = bwdBuf[k];
  } else {
    for (let k = startBin; k <= endBin; k++) output[k] = 0.5 * (fwdBuf[k] + bwdBuf[k]);
  }
}

function smearChannel(mag, phase, numBins, chState, state, parameters, effectiveAmt, effectiveMix, omega) {
  const maxBin = numBins - 2;
  if (maxBin < 1) return;

  const binHz = state.meta.sampleRate / state.meta.fftSize;
  const fLo = Math.min(parameters.freqMin, parameters.freqMax);
  const fHi = Math.max(parameters.freqMin, parameters.freqMax);
  const startBin = clamp(Math.floor(fLo / binHz), 1, maxBin);
  const endBin = clamp(Math.ceil(fHi / binHz), startBin, maxBin);

  // 1. Compute Spectral Flux transient score in [0, 1]
  const prevMag = chState.prevMag;
  let fluxNum = 0;
  let totalMag = 0;
  for (let k = 1; k <= maxBin; k++) {
    const m = mag[k];
    const diff = m - prevMag[k];
    if (diff > 0) fluxNum += diff;
    totalMag += m;
    prevMag[k] = m;
  }
  const instFlux = totalMag > 1e-6 ? clamp(fluxNum / (totalMag + 1e-6), 0, 1) : 0;
  chState.fluxSmooth = chState.fluxSmooth * 0.6 + instFlux * 0.4;
  const transientScore = clamp((instFlux - chState.fluxSmooth * 0.35) * 2.2, 0, 1);
  state.persistent.lastTransientScore = transientScore;

  const prot = clamp(parameters.transientProtection, 0, 1);
  const smearAmt = clamp(effectiveAmt * (1.0 - prot * transientScore), 0, 1);
  state.persistent.lastEffectiveSmear = smearAmt;

  const sc = state.scratch;
  const srcScalar = sc.srcScalar;
  const srcRe = sc.srcRe;
  const srcIm = sc.srcIm;
  const useEnergy = parameters.energyMode !== 'magnitude';
  const needComplex = parameters.phaseMode === 'coherentSpread';

  for (let k = 0; k < numBins; k++) {
    const m = mag[k];
    srcScalar[k] = useEnergy ? m * m : m;
    if (needComplex) {
      const ph = phase[k];
      srcRe[k] = m * Math.cos(ph);
      srcIm[k] = m * Math.sin(ph);
    }
  }

  // 2. Frequency Smear (O(K))
  const freqWidth = clamp(parameters.freqWidth, 0, 2.0);
  const lowWidth = clamp(parameters.lowWidth, 0, 2.0);
  const highWidth = clamp(parameters.highWidth, 0, 2.0);
  const direction = parameters.direction || 'symmetric';
  const kernel = parameters.kernel || 'gaussian';

  const freqOutScalar = sc.freqOutScalar;
  const freqOutRe = sc.freqOutRe;
  const freqOutIm = sc.freqOutIm;
  freqOutScalar.set(srcScalar);
  if (needComplex) {
    freqOutRe.set(srcRe);
    freqOutIm.set(srcIm);
  }

  if (freqWidth > 1e-6) {
    const radiusBins = sc.radiusBins;
    const radFloatBins = sc.radFloatBins;
    const alphaBins = sc.alphaBins;
    const logMin = Math.log2(Math.max(20, fLo));
    const logSpan = Math.max(0.5, Math.log2(Math.max(40, fHi)) - logMin);

    for (let k = startBin; k <= endBin; k++) {
      const freq = k * binHz;
      const bandT = clamp((Math.log2(Math.max(20, freq)) - logMin) / logSpan, 0, 1);
      const tilt = lowWidth * (1.0 - bandT) + highWidth * bandT;
      const effOct = freqWidth * tilt;
      const radFloat = Math.min(numBins * 0.25, (freq * (Math.pow(2, effOct * 0.5) - 1.0)) / binHz);
      radFloatBins[k] = effOct > 1e-6 ? radFloat : 0;
      radiusBins[k] = radFloat > 1e-5 ? Math.max(1, Math.round(radFloat)) : 0;
      alphaBins[k] = radFloat > 1e-5 ? Math.exp(-1.0 / Math.max(0.25, radFloat)) : 0;
    }

    if (kernel === 'box') {
      applyBoxPassO1(srcScalar, freqOutScalar, sc.prefixA, startBin, endBin, radiusBins, direction);
      if (needComplex) {
        applyBoxPassO1(srcRe, freqOutRe, sc.prefixA, startBin, endBin, radiusBins, direction);
        applyBoxPassO1(srcIm, freqOutIm, sc.prefixB, startBin, endBin, radiusBins, direction);
      }
    } else if (kernel === 'triangle') {
      // Double box pass with half-radius for exact O(K) triangular kernel
      for (let k = startBin; k <= endBin; k++) {
        radiusBins[k] = radiusBins[k] > 0 ? Math.max(1, Math.ceil(radiusBins[k] * 0.5)) : 0;
      }
      applyBoxPassO1(srcScalar, sc.fwdBuf, sc.prefixA, startBin, endBin, radiusBins, direction);
      applyBoxPassO1(sc.fwdBuf, freqOutScalar, sc.prefixA, startBin, endBin, radiusBins, direction);
      if (needComplex) {
        applyBoxPassO1(srcRe, sc.fwdBuf, sc.prefixA, startBin, endBin, radiusBins, direction);
        applyBoxPassO1(sc.fwdBuf, freqOutRe, sc.prefixA, startBin, endBin, radiusBins, direction);
        applyBoxPassO1(srcIm, sc.bwdBuf, sc.prefixB, startBin, endBin, radiusBins, direction);
        applyBoxPassO1(sc.bwdBuf, freqOutIm, sc.prefixB, startBin, endBin, radiusBins, direction);
      }
    } else {
      // 'gaussian' approximation via octave-scaled O(K) IIR
      applyGaussianIirO1(srcScalar, freqOutScalar, sc.fwdBuf, sc.bwdBuf, startBin, endBin, alphaBins, direction);
      if (needComplex) {
        applyGaussianIirO1(srcRe, freqOutRe, sc.fwdBuf, sc.bwdBuf, startBin, endBin, alphaBins, direction);
        applyGaussianIirO1(srcIm, freqOutIm, sc.fwdBuf, sc.bwdBuf, startBin, endBin, alphaBins, direction);
      }
    }

    // Continuous C0 transition between width = 0 and 1-bin radius (eliminates step jump at small widths)
    for (let k = startBin; k <= endBin; k++) {
      const rf = radFloatBins[k];
      if (rf > 0 && rf < 1.0) {
        const w = useEnergy ? rf * rf : rf;
        freqOutScalar[k] = srcScalar[k] * (1.0 - w) + freqOutScalar[k] * w;
        if (needComplex) {
          freqOutRe[k] = srcRe[k] * (1.0 - rf) + freqOutRe[k] * rf;
          freqOutIm[k] = srcIm[k] * (1.0 - rf) + freqOutIm[k] * rf;
        }
      }
    }

    if (direction === 'harmonic') {
      // Add subtle normalized sub/octave harmonic coupling in O(K)
      sc.fwdBuf.set(freqOutScalar);
      for (let k = startBin; k <= endBin; k++) {
        const sub = k >> 1;
        const oct = k << 1;
        let acc = sc.fwdBuf[k] * 0.7;
        let w = 0.7;
        if (sub >= startBin) {
          acc += sc.fwdBuf[sub] * 0.15;
          w += 0.15;
        }
        if (oct <= endBin) {
          acc += sc.fwdBuf[oct] * 0.15;
          w += 0.15;
        }
        freqOutScalar[k] = acc / w;
      }
    }

    // Energy-bounded / energy-conserving redistribution inside [startBin, endBin]
    if (useEnergy && state.persistent.energyPolicy !== 'legacy') {
      let eIn = 0;
      let eOut = 0;
      for (let k = startBin; k <= endBin; k++) {
        eIn += srcScalar[k];
        eOut += freqOutScalar[k];
      }
      if (eOut > 1e-12 && eIn >= 0) {
        const scale = state.persistent.energyPolicy === 'exact' ? eIn / eOut : Math.min(1.0, eIn / eOut);
        if (scale < 0.999999 || (state.persistent.energyPolicy === 'exact' && Math.abs(scale - 1.0) > 1e-6)) {
          for (let k = startBin; k <= endBin; k++) {
            freqOutScalar[k] *= scale;
          }
        }
      }
    }
  }

  // 3. Causal 8-tap Temporal Smear (with independent complex history valid-tap tracking)
  const ringPos = chState.ringPos;
  const tapOffset = ringPos * numBins;
  chState.ringScalar.set(freqOutScalar, tapOffset);
  if (needComplex) {
    chState.ringRe.set(freqOutRe, tapOffset);
    chState.ringIm.set(freqOutIm, tapOffset);
    if (chState.complexValidTaps < SMEAR_TIME_TAPS) {
      chState.complexValidTaps++;
    }
  } else {
    chState.complexValidTaps = 0;
  }
  if (chState.validTaps < SMEAR_TIME_TAPS) {
    chState.validTaps++;
  }

  const timeOutScalar = sc.timeOutScalar;
  const timeOutRe = sc.timeOutRe;
  const timeOutIm = sc.timeOutIm;
  const timeWidth = clamp(parameters.timeWidth, 0, 1.0);

  if (timeWidth <= 1e-5 || chState.validTaps <= 1) {
    timeOutScalar.set(freqOutScalar);
    if (needComplex) {
      timeOutRe.set(freqOutRe);
      timeOutIm.set(freqOutIm);
    }
  } else {
    const tapWeights = sc.tapWeights;
    const activeTaps = chState.validTaps;
    const decay = 0.25 + 0.68 * timeWidth;
    let wSum = 0;
    for (let t = 0; t < activeTaps; t++) {
      const wt = Math.pow(decay, t);
      tapWeights[t] = wt;
      wSum += wt;
    }
    const invW = 1.0 / wSum;
    for (let t = 0; t < activeTaps; t++) tapWeights[t] *= invW;

    timeOutScalar.fill(0);
    for (let t = 0; t < activeTaps; t++) {
      const slot = (ringPos - t + SMEAR_TIME_TAPS) % SMEAR_TIME_TAPS;
      const base = slot * numBins;
      const wt = tapWeights[t];
      for (let k = startBin; k <= endBin; k++) {
        timeOutScalar[k] += chState.ringScalar[base + k] * wt;
      }
    }

    if (needComplex) {
      timeOutRe.fill(0);
      timeOutIm.fill(0);
      const activeComplex = Math.min(activeTaps, chState.complexValidTaps);
      let cSum = 0;
      for (let t = 0; t < activeComplex; t++) {
        cSum += Math.pow(decay, t);
      }
      const invCW = cSum > 1e-12 ? 1.0 / cSum : 1.0;
      for (let t = 0; t < activeComplex; t++) {
        const slot = (ringPos - t + SMEAR_TIME_TAPS) % SMEAR_TIME_TAPS;
        const base = slot * numBins;
        const cwt = Math.pow(decay, t) * invCW;
        for (let k = startBin; k <= endBin; k++) {
          timeOutRe[k] += chState.ringRe[base + k] * cwt;
          timeOutIm[k] += chState.ringIm[base + k] * cwt;
        }
      }
    }
  }

  chState.ringPos = (ringPos + 1) % SMEAR_TIME_TAPS;

  // Advance coherent phase accumulator for newly energized silent bins inside [startBin, endBin]
  const phaseAccum = chState.phaseAccum;
  for (let k = startBin; k <= endBin; k++) {
    if (mag[k] > 1e-7) {
      phaseAccum[k] = phase[k];
    } else {
      phaseAccum[k] = wrapPhase(phaseAccum[k] + (omega ? omega[k] : 0));
    }
  }

  // 4. Blend Dry -> Smeared inside [startBin, endBin] & apply Phase Policy
  const totalBlend = clamp(smearAmt * effectiveMix, 0, 1);
  if (totalBlend <= 1e-6) return;

  const oneMinusBlend = 1.0 - totalBlend;
  const phaseMode = parameters.phaseMode || 'coherentSpread';

  for (let k = startBin; k <= endBin; k++) {
    const origM = mag[k];
    const targetM = useEnergy ? Math.sqrt(Math.max(0, timeOutScalar[k])) : Math.max(0, timeOutScalar[k]);
    const outM = clampSafeMagnitude(origM * oneMinusBlend + targetM * totalBlend);
    mag[k] = outM;

    if (outM <= 1e-12) {
      phase[k] = 0;
      continue;
    }

    if (phaseMode === 'diffuse') {
      state.persistent.rngState = stepXorshift32(state.persistent.rngState);
      const r = (state.persistent.rngState >>> 0) / 4294967296 - 0.5;
      phase[k] = wrapPhase(phase[k] + r * TWO_PI * totalBlend);
    } else if (phaseMode === 'coherentSpread') {
      const re = timeOutRe[k];
      const im = timeOutIm[k];
      if (re * re + im * im > 1e-18) {
        const spreadPh = Math.atan2(im, re);
        if (origM > 1e-7) {
          phase[k] = wrapPhase(phase[k] + wrapPhase(spreadPh - phase[k]) * totalBlend);
        } else {
          phase[k] = spreadPh;
        }
      } else {
        phase[k] = origM > 1e-7 ? phase[k] : phaseAccum[k];
      }
    } else {
      // 'preserve': keep original phase on active bins; seed newly energized silent bins via phase accumulator
      if (origM <= 1e-7) {
        phase[k] = phaseAccum[k];
      }
    }
  }
}

export function processSmear(frame, state, parameters, context) {
  const phaseMode = parameters.phaseMode || 'coherentSpread';
  if (phaseMode === 'coherentSpread' && state.persistent.lastPhaseMode !== 'coherentSpread') {
    state.persistent.channels[0].complexValidTaps = 0;
    state.persistent.channels[1].complexValidTaps = 0;
  }
  state.persistent.lastPhaseMode = phaseMode;

  const useSmoothed = Boolean(context && context.inStftLoop && context.paramSmoothingEnabled);
  const effAmt = clamp(useSmoothed ? state.persistent.smoothedAmount : parameters.amount, 0, 1);
  const effMix = clamp(useSmoothed ? state.persistent.smoothedMix : parameters.mix, 0, 1);
  const omega = frame.shared ? frame.shared.omega : null;

  smearChannel(frame.magL, frame.phaseL, frame.numBins, state.persistent.channels[0], state, parameters, effAmt, effMix, omega);
  smearChannel(frame.magR, frame.phaseR, frame.numBins, state.persistent.channels[1], state, parameters, effAmt, effMix, omega);
}

export function processSmearBypass() {
  // O(1) when bypassed
}

export function estimateSmearResources(config) {
  const numBins = (config.fftSize >> 1) + 1;
  const channels = 2;
  // prevMag + phaseAccum + 3 * SMEAR_TIME_TAPS per channel
  const perChPersistent = (2 + 3 * SMEAR_TIME_TAPS) * numBins * F32;
  const persistentBytes = channels * perChPersistent;
  // 12 float32 scratch + 2 float64 prefix sums + 1 int32 radius + tapWeights
  const scratchBytes = 12 * numBins * F32 + 2 * (numBins + 1) * 8 + numBins * 4 + SMEAR_TIME_TAPS * F32;
  return {
    moduleId: 'smear',
    persistentBytes,
    scratchBytes,
    coefficientBytes: 0,
    totalBytes: persistentBytes + scratchBytes,
    complexityClass: 'O(K)',
    opsPerFrameEstimate: null,
  };
}

export const smearModule = Object.freeze({
  descriptor: smearDescriptor,
  prepare: prepareSmear,
  reset: resetSmear,
  updateParameters: updateSmearParameters,
  stepFrameSmoother: stepSmearFrameSmoother,
  process: processSmear,
  processBypass: processSmearBypass,
  estimateResources: estimateSmearResources,
});
