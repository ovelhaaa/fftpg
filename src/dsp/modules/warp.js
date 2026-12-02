/**
 * Spectral Stretch & Warp Module (id: 'warp')
 * Non-linear frequency axis remapping (stretch, wave, mirror) via inverse pull-mapping
 * with coherent phase vocoder synthesis or raw complex phase interpolation, internal LFO,
 * complex dry/wet blend, and cold-start phase tracking (M1.6).
 * Pure ES module, zero hot-path allocations.
 */

import { TWO_PI, clamp, wrapPhase } from '../core/math.js';
import { MODULE_PARAM_SPECS } from '../registry/parameter-schema.js';
import { SPECTRAL_REPRESENTATIONS } from '../core/spectral-frame.js';
import { STATE_POLICIES } from '../runtime/state-lifecycle.js';

const F32 = Float32Array.BYTES_PER_ELEMENT;

export const warpDescriptor = Object.freeze({
  id: 'warp',
  name: 'Spectral Stretch & Warp',
  shortName: 'Stretch & Warp',
  category: 'frequency-warp',
  accentColor: '#c084fc',
  version: '2.0.0',
  inputs: Object.freeze(['mainStereo']),
  outputs: Object.freeze(['mainStereo']),
  domain: SPECTRAL_REPRESENTATIONS.POLAR,
  preferredRepresentation: SPECTRAL_REPRESENTATIONS.POLAR,
  stereoMode: 'shared-lfo-per-channel',
  stateful: true,
  stochastic: false,
  usesSidechain: false,
  latencyFrames: 0,
  resetOnBypass: false,
  resetOnReorder: true,
  supportedBackends: Object.freeze(['js-audioworklet', 'js-offline']),
  compilerSuitability: 'needs-care',
  parameters: MODULE_PARAM_SPECS.warp,
});

function createWarpChannelState(numBins) {
  return {
    warpPrevInPhase: new Float32Array(numBins),
    warpSynthPhase: new Float32Array(numBins),
    hasPrevWarpPhase: false,
    warpLfoPhase: 0,
  };
}

export function prepareWarp(config, _shared, parameters) {
  const numBins = (config.fftSize >> 1) + 1;
  const hopSize = config.fftSize / config.overlap;
  return {
    persistent: {
      channels: [
        createWarpChannelState(numBins),
        createWarpChannelState(numBins),
      ],
      warpLfoPhase: 0,
      smoothedAmount: parameters ? parameters.amount : MODULE_PARAM_SPECS.warp.amount.default,
    },
    scratch: {
      warpTrueFreq: new Float32Array(numBins),
      warpOutMag: new Float32Array(numBins),
      warpOutPhase: new Float32Array(numBins),
      warpInMagCopy: new Float32Array(numBins),
      warpInPhaseCopy: new Float32Array(numBins),
    },
    coefficients: {},
    meta: {
      numBins,
      fftSize: config.fftSize,
      hopSize,
      sampleRate: config.sampleRate,
    },
  };
}

export function resetWarp(state, policy = STATE_POLICIES.RESET, parameters = null) {
  if (policy === STATE_POLICIES.PRESERVE) return;
  state.persistent.warpLfoPhase = 0;
  for (let c = 0; c < state.persistent.channels.length; c++) {
    const ch = state.persistent.channels[c];
    ch.warpPrevInPhase.fill(0);
    ch.warpSynthPhase.fill(0);
    ch.hasPrevWarpPhase = false;
    ch.warpLfoPhase = 0;
  }
  if (parameters) {
    state.persistent.smoothedAmount = parameters.amount;
  }
}

export function updateWarpParameters() {
  // No derived lookup tables
}

export function stepWarpSmoother(state, parameters, alpha, snap) {
  if (snap) {
    state.persistent.smoothedAmount = parameters.amount;
    return;
  }
  state.persistent.smoothedAmount = state.persistent.smoothedAmount * alpha + parameters.amount * (1 - alpha);
}

export function applyWarpChannel(mag, phase, numBins, chState, state, parameters, omega, advanceLfo, context) {
  const mode = parameters.mode === 'wave' || parameters.mode === 'mirror' ? parameters.mode : 'stretch';
  const useSmoothed = Boolean(context && context.inStftLoop && context.paramSmoothingEnabled);
  const rawAmount = useSmoothed ? state.persistent.smoothedAmount : parameters.amount;
  const amount = clamp(Number(rawAmount) || 0, -1.0, 1.0);
  const pivotHz = clamp(Number(parameters.pivotHz) || 440, 80, 4000);
  const lfoRate = clamp(Number(parameters.lfoRate) || 0, 0.0, 2.0);
  const rawMix = Number(parameters.mix);
  const mix = Number.isFinite(rawMix) ? clamp(rawMix, 0.0, 1.0) : 1.0;
  const isVocoder = parameters.phaseMode !== 'raw';

  const prevInPhase = chState.warpPrevInPhase;
  const synthPhase = chState.warpSynthPhase;

  // 1. Continuous phase tracking when neutral (no phase jump when later engaged)
  if (Math.abs(amount) < 0.002 || mix < 0.001) {
    for (let k = 0; k < numBins; k++) {
      const ph = phase[k];
      prevInPhase[k] = ph;
      synthPhase[k] = ph;
    }
    chState.hasPrevWarpPhase = true;
    return;
  }

  const inMagCopy = state.scratch.warpInMagCopy;
  const inPhaseCopy = state.scratch.warpInPhaseCopy;
  const trueFreq = state.scratch.warpTrueFreq;
  const outMag = state.scratch.warpOutMag;
  const outPhase = state.scratch.warpOutPhase;

  const fftSize = state.meta.fftSize;
  const hopSize = state.meta.hopSize;
  const sampleRate = state.meta.sampleRate;
  const invTwoPiHop = fftSize / (TWO_PI * hopSize);
  const twoPiHopOverN = (TWO_PI * hopSize) / fftSize;

  // 2. Copy input polar frame & analyze true instantaneous frequency per bin (with cold-start guard M1.6)
  const hasPrevWarp = chState.hasPrevWarpPhase;
  if (!hasPrevWarp) {
    for (let k = 0; k < numBins; k++) {
      const m = mag[k];
      const ph = phase[k];
      inMagCopy[k] = m;
      inPhaseCopy[k] = ph;
      prevInPhase[k] = ph;
      synthPhase[k] = ph;
      trueFreq[k] = k;
    }
    chState.hasPrevWarpPhase = true;
  } else {
    for (let k = 0; k < numBins; k++) {
      const m = mag[k];
      const ph = phase[k];
      inMagCopy[k] = m;
      inPhaseCopy[k] = ph;
      const dp = wrapPhase(ph - prevInPhase[k] - omega[k]);
      prevInPhase[k] = ph;
      trueFreq[k] = k + dp * invTwoPiHop;
    }
  }

  // 3. Advance shared LFO phase once per stereo frame and mirror to channel state
  if (advanceLfo && lfoRate > 0.001) {
    state.persistent.warpLfoPhase =
      (state.persistent.warpLfoPhase + TWO_PI * lfoRate * (hopSize / sampleRate)) % TWO_PI;
  }
  chState.warpLfoPhase = state.persistent.warpLfoPhase;

  const binHz = sampleRate / fftSize;
  const maxPivot = numBins - 3;
  const basePivotBin = clamp(pivotHz / binHz, 1.5, maxPivot);
  let pivotBin = basePivotBin;
  if ((mode === 'stretch' || mode === 'mirror') && lfoRate > 0.001) {
    pivotBin = clamp(
      basePivotBin * Math.pow(2, 0.25 * Math.sin(state.persistent.warpLfoPhase)),
      1.5,
      maxPivot
    );
  }

  // 4. Inverse Pull Mapping across active frequency bins (zero spectral holes)
  const maxBin = numBins - 2;
  outMag[0] = 0;
  outPhase[0] = 0;
  outMag[numBins - 1] = 0;
  outPhase[numBins - 1] = 0;

  const invPivotBin = 1.0 / pivotBin;
  const invAlpha = mode === 'stretch' ? 1.0 / Math.pow(2, amount) : 1.0;
  const waveCoeff = 0.45 * amount;
  const waveFreq = TWO_PI * 1.5;
  const wavePhase = state.persistent.warpLfoPhase;
  const mirrorT = Math.abs(amount);
  const mirrorOneMinusT = 1.0 - mirrorT;
  const isLogMirror = amount >= 0;
  const pivotSq = pivotBin * pivotBin;
  const twoPivot = 2.0 * pivotBin;

  for (let dest = 1; dest <= maxBin; dest++) {
    let srcPos;
    if (mode === 'stretch') {
      srcPos = pivotBin * Math.pow(dest * invPivotBin, invAlpha);
    } else if (mode === 'wave') {
      const logPos = Math.log2(dest * invPivotBin);
      const modOctaves = waveCoeff * Math.sin(waveFreq * logPos + wavePhase);
      srcPos = dest * Math.pow(2, -modOctaves);
    } else {
      if (isLogMirror) {
        const mirrorPos = pivotSq / dest;
        srcPos = Math.pow(dest, mirrorOneMinusT) * Math.pow(mirrorPos, mirrorT);
      } else {
        const mirrorPos = twoPivot - dest;
        srcPos = dest * mirrorOneMinusT + mirrorPos * mirrorT;
      }
    }

    if (!Number.isFinite(srcPos) || srcPos < 1 || srcPos > maxBin) {
      outMag[dest] = 0;
      outPhase[dest] = 0;
      continue;
    }

    const lo = Math.floor(srcPos);
    const hi = lo + 1 < numBins ? lo + 1 : numBins - 1;
    const frac = srcPos - lo;
    const oneMinusFrac = 1.0 - frac;

    const wMag = inMagCopy[lo] * oneMinusFrac + inMagCopy[hi] * frac;
    let wPhase;

    if (isVocoder) {
      if (!hasPrevWarp) {
        wPhase = inPhaseCopy[lo];
        synthPhase[dest] = wPhase;
      } else {
        const interpTrueFreq = trueFreq[lo] * oneMinusFrac + trueFreq[hi] * frac;
        let targetFreq;
        if (mode === 'mirror') {
          targetFreq = Math.max(0.5, dest - (interpTrueFreq - srcPos));
        } else {
          targetFreq = interpTrueFreq * (dest / srcPos);
        }
        wPhase = wrapPhase(synthPhase[dest] + targetFreq * twoPiHopOverN);
        synthPhase[dest] = wPhase;
      }
    } else {
      const pLo = inPhaseCopy[lo];
      const pHi = inPhaseCopy[hi];
      const reP = oneMinusFrac * Math.cos(pLo) + frac * Math.cos(pHi);
      const imP = oneMinusFrac * Math.sin(pLo) + frac * Math.sin(pHi);
      wPhase = Math.atan2(imP, reP);
      synthPhase[dest] = wPhase;
    }

    outMag[dest] = wMag;
    outPhase[dest] = wPhase;
  }

  // 5. Complex Dry/Wet Blend (Cartesian domain)
  if (mix >= 0.999) {
    mag[0] = 0;
    phase[0] = 0;
    mag[numBins - 1] = 0;
    phase[numBins - 1] = 0;
    for (let k = 1; k <= maxBin; k++) {
      const m = outMag[k];
      const ph = outPhase[k];
      mag[k] = Number.isFinite(m) ? m : 0;
      phase[k] = Number.isFinite(ph) ? ph : 0;
    }
  } else {
    const dryGain = 1.0 - mix;
    for (let k = 0; k < numBins; k++) {
      const dM = inMagCopy[k];
      const dP = inPhaseCopy[k];
      const wM = outMag[k];
      const wP = outPhase[k];
      const reOut = dryGain * dM * Math.cos(dP) + mix * wM * Math.cos(wP);
      const imOut = dryGain * dM * Math.sin(dP) + mix * wM * Math.sin(wP);
      const resM = Math.hypot(reOut, imOut);
      mag[k] = Number.isFinite(resM) ? resM : 0;
      phase[k] = resM > 1e-12 && Number.isFinite(reOut) && Number.isFinite(imOut)
        ? Math.atan2(imOut, reOut)
        : 0;
    }
    if (!Number.isFinite(mag[0])) mag[0] = 0;
    if (!Number.isFinite(phase[0])) phase[0] = 0;
    if (!Number.isFinite(mag[numBins - 1])) mag[numBins - 1] = 0;
    if (!Number.isFinite(phase[numBins - 1])) phase[numBins - 1] = 0;
  }
}

export function processWarp(frame, state, parameters, context) {
  const numBins = frame.numBins;
  const omega = frame.shared.omega;
  applyWarpChannel(frame.magL, frame.phaseL, numBins, state.persistent.channels[0], state, parameters, omega, true, context);
  applyWarpChannel(frame.magR, frame.phaseR, numBins, state.persistent.channels[1], state, parameters, omega, false, context);
}

export function processWarpBypass(frame, state) {
  const numBins = frame.numBins;
  const pArrs = [frame.phaseL, frame.phaseR];
  for (let c = 0; c < 2; c++) {
    const ch = state.persistent.channels[c];
    const pArr = pArrs[c];
    const prevIn = ch.warpPrevInPhase;
    const synth = ch.warpSynthPhase;
    for (let k = 0; k < numBins; k++) {
      const ph = pArr[k];
      prevIn[k] = ph;
      synth[k] = ph;
    }
    ch.hasPrevWarpPhase = true;
  }
}

export function estimateWarpResources(config) {
  const numBins = (config.fftSize >> 1) + 1;
  const channels = 2;
  const f32Buf = numBins * F32;
  const persistentBytes = channels * 2 * f32Buf + 4; // warpPrevInPhase[2] + warpSynthPhase[2] + warpLfoPhase
  const scratchBytes = 5 * f32Buf; // warpTrueFreq, warpOutMag, warpOutPhase, warpInMagCopy, warpInPhaseCopy
  return {
    moduleId: 'warp',
    persistentBytes,
    scratchBytes,
    coefficientBytes: 0,
    totalBytes: persistentBytes + scratchBytes,
    buffers: [
      { name: 'warpPrevInPhase[2]', classification: 'persistent', dtype: 'Float32Array', length: channels * numBins, bytes: channels * f32Buf },
      { name: 'warpSynthPhase[2]', classification: 'persistent', dtype: 'Float32Array', length: channels * numBins, bytes: channels * f32Buf },
      { name: 'warpTrueFreq', classification: 'scratch', dtype: 'Float32Array', length: numBins, bytes: f32Buf },
      { name: 'warpOutMag', classification: 'scratch', dtype: 'Float32Array', length: numBins, bytes: f32Buf },
      { name: 'warpOutPhase', classification: 'scratch', dtype: 'Float32Array', length: numBins, bytes: f32Buf },
      { name: 'warpInMagCopy', classification: 'scratch', dtype: 'Float32Array', length: numBins, bytes: f32Buf },
      { name: 'warpInPhaseCopy', classification: 'scratch', dtype: 'Float32Array', length: numBins, bytes: f32Buf },
    ],
    complexityClass: 'O(N)',
    opsPerFrameEstimate: null,
  };
}

export const warpModule = Object.freeze({
  descriptor: warpDescriptor,
  prepare: prepareWarp,
  reset: resetWarp,
  updateParameters: updateWarpParameters,
  process: processWarp,
  processBypass: processWarpBypass,
  estimateResources: estimateWarpResources,
  stepSmoother: stepWarpSmoother,
  applyChannel: applyWarpChannel,
});
