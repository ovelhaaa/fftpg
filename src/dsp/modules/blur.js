/**
 * Spectral Blur & Freeze Module (id: 'blur')
 * Independent attack/release magnitude envelope follower per bin with 3-frame
 * complex freeze crossfade and isolated deterministic PRNG for random phase mode.
 * Pure ES module, zero hot-path allocations.
 */

import { wrapPhase } from '../core/math.js';
import { DEFAULT_RNG_SEEDS, stepXorshift32 } from '../core/prng.js';
import { MODULE_PARAM_SPECS } from '../registry/parameter-schema.js';
import { SPECTRAL_REPRESENTATIONS } from '../core/spectral-frame.js';
import { STATE_POLICIES } from '../runtime/state-lifecycle.js';

const F32 = Float32Array.BYTES_PER_ELEMENT;

export const blurDescriptor = Object.freeze({
  id: 'blur',
  name: 'Spectral Blur & Freeze',
  shortName: 'Blur',
  category: 'temporal',
  accentColor: '#a78bfa',
  version: '2.0.0',
  inputs: Object.freeze(['mainStereo']),
  outputs: Object.freeze(['mainStereo']),
  domain: SPECTRAL_REPRESENTATIONS.POLAR,
  preferredRepresentation: SPECTRAL_REPRESENTATIONS.POLAR,
  stereoMode: 'stereo-linked-prng',
  stateful: true,
  stochastic: true,
  usesSidechain: false,
  latencyFrames: 0,
  resetOnBypass: false,
  resetOnReorder: true,
  supportedBackends: Object.freeze(['js-audioworklet', 'js-offline']),
  compilerSuitability: 'needs-care',
  parameters: MODULE_PARAM_SPECS.blur,
});

function createBlurChannelState(numBins) {
  return {
    envMag: new Float32Array(numBins),
    frozenMag: new Float32Array(numBins),
    frozenPhase: new Float32Array(numBins),
    frozenPhaseDelta: new Float32Array(numBins),
    prevBlurPhase: new Float32Array(numBins),
    hasPrevBlurPhase: false,
    wasFrozen: false,
    freezeMix: 0,
  };
}

export function updateBlurCoefficients(state, parameters) {
  const hopSec = state.meta.hopSize / state.meta.sampleRate;
  const atk = parameters.attack;
  const rel = parameters.release;
  state.coefficients.attackCoeff = atk <= 0.0005 ? 0.0 : Math.exp(-hopSec / atk);
  state.coefficients.releaseCoeff = rel <= 0.0005 ? 0.0 : Math.exp(-hopSec / rel);
}

export function prepareBlur(config, _shared, parameters) {
  const numBins = (config.fftSize >> 1) + 1;
  const hopSize = config.fftSize / config.overlap;
  const state = {
    persistent: {
      channels: [createBlurChannelState(numBins), createBlurChannelState(numBins)],
      rngState: DEFAULT_RNG_SEEDS.blur,
    },
    scratch: {},
    coefficients: {
      attackCoeff: 0,
      releaseCoeff: 0,
    },
    meta: {
      numBins,
      hopSize,
      sampleRate: config.sampleRate,
    },
  };
  if (parameters) {
    updateBlurCoefficients(state, parameters);
  }
  return state;
}

export function resetBlur(state, policy = STATE_POLICIES.RESET) {
  if (policy === STATE_POLICIES.PRESERVE) return;
  state.persistent.rngState = DEFAULT_RNG_SEEDS.blur;
  for (let c = 0; c < state.persistent.channels.length; c++) {
    const ch = state.persistent.channels[c];
    ch.envMag.fill(0);
    ch.frozenMag.fill(0);
    ch.frozenPhase.fill(0);
    ch.frozenPhaseDelta.fill(0);
    ch.prevBlurPhase.fill(0);
    ch.hasPrevBlurPhase = false;
    ch.wasFrozen = false;
    ch.freezeMix = 0;
  }
}

export function applyBlurChannel(mag, phase, numBins, chState, state, parameters, omega) {
  const env = chState.envMag;
  const prevPhase = chState.prevBlurPhase;
  const fMag = chState.frozenMag;
  const fPhase = chState.frozenPhase;
  const fDelta = chState.frozenPhaseDelta;
  const atk = state.coefficients.attackCoeff;
  const rel = state.coefficients.releaseCoeff;
  const oneMinusAtk = 1 - atk;
  const oneMinusRel = 1 - rel;
  const crossfadeStep = 1 / 3;

  if (parameters.freeze) {
    if (!chState.wasFrozen) {
      const hasPrev = chState.hasPrevBlurPhase;
      for (let k = 0; k < numBins; k++) {
        const m = mag[k];
        const prevE = env[k];
        const liveE = m > prevE
          ? atk * prevE + oneMinusAtk * m
          : rel * prevE + oneMinusRel * m;
        env[k] = liveE;
        fMag[k] = liveE > 0 ? liveE : m;
        fPhase[k] = phase[k];
        fDelta[k] = hasPrev ? wrapPhase(phase[k] - prevPhase[k]) : omega[k];
      }
      chState.wasFrozen = true;
    } else {
      for (let k = 0; k < numBins; k++) {
        const m = mag[k];
        const prevE = env[k];
        env[k] = m > prevE
          ? atk * prevE + oneMinusAtk * m
          : rel * prevE + oneMinusRel * m;
      }
    }
    chState.freezeMix = chState.freezeMix + crossfadeStep >= 1
      ? 1
      : chState.freezeMix + crossfadeStep;
  } else {
    chState.wasFrozen = false;
    for (let k = 0; k < numBins; k++) {
      const m = mag[k];
      const prevE = env[k];
      env[k] = m > prevE
        ? atk * prevE + oneMinusAtk * m
        : rel * prevE + oneMinusRel * m;
    }
    if (chState.freezeMix > 0) {
      chState.freezeMix = chState.freezeMix - crossfadeStep <= 0
        ? 0
        : chState.freezeMix - crossfadeStep;
    }
  }

  const fMix = chState.freezeMix;
  const isRandom = parameters.phaseMode === 'random';
  let rng = state.persistent.rngState;

  if (fMix <= 0) {
    for (let k = 0; k < numBins; k++) {
      prevPhase[k] = phase[k];
      mag[k] = env[k];
    }
  } else if (fMix >= 1) {
    for (let k = 0; k < numBins; k++) {
      prevPhase[k] = phase[k];
      mag[k] = fMag[k];
      if (isRandom) {
        rng = stepXorshift32(rng);
        phase[k] = (((rng >>> 0) / 4294967296) * 2 - 1) * Math.PI;
      } else {
        const nextP = wrapPhase(fPhase[k] + fDelta[k]);
        fPhase[k] = nextP;
        phase[k] = nextP;
      }
    }
  } else {
    const liveGain = 1 - fMix;
    for (let k = 0; k < numBins; k++) {
      const inP = phase[k];
      prevPhase[k] = inP;

      let frzP;
      if (isRandom) {
        rng = stepXorshift32(rng);
        frzP = (((rng >>> 0) / 4294967296) * 2 - 1) * Math.PI;
      } else {
        frzP = wrapPhase(fPhase[k] + fDelta[k]);
        fPhase[k] = frzP;
      }

      const liveM = env[k];
      const frzM = fMag[k];
      const outRe = liveGain * liveM * Math.cos(inP) + fMix * frzM * Math.cos(frzP);
      const outIm = liveGain * liveM * Math.sin(inP) + fMix * frzM * Math.sin(frzP);
      mag[k] = Math.hypot(outRe, outIm);
      phase[k] = Math.atan2(outIm, outRe);
    }
  }

  state.persistent.rngState = rng;
  chState.hasPrevBlurPhase = true;
}

export function processBlur(frame, state, parameters) {
  const numBins = frame.numBins;
  const omega = frame.shared.omega;
  const savedRng = state.persistent.rngState;
  applyBlurChannel(frame.magL, frame.phaseL, numBins, state.persistent.channels[0], state, parameters, omega);
  state.persistent.rngState = savedRng;
  applyBlurChannel(frame.magR, frame.phaseR, numBins, state.persistent.channels[1], state, parameters, omega);
}

export function processBlurBypass(frame, state) {
  const numBins = frame.numBins;
  const chans = state.persistent.channels;
  const mArrs = [frame.magL, frame.magR];
  const pArrs = [frame.phaseL, frame.phaseR];
  for (let c = 0; c < 2; c++) {
    const ch = chans[c];
    const mArr = mArrs[c];
    const pArr = pArrs[c];
    const prevBlurPhase = ch.prevBlurPhase;
    const envMag = ch.envMag;
    for (let k = 0; k < numBins; k++) {
      prevBlurPhase[k] = pArr[k];
      envMag[k] = mArr[k];
    }
    ch.hasPrevBlurPhase = true;
    ch.wasFrozen = false;
    ch.freezeMix = 0;
  }
}

export function estimateBlurResources(config) {
  const numBins = (config.fftSize >> 1) + 1;
  const channels = 2;
  const perBinBuf = numBins * F32;
  // 5 Float32Arrays per channel (envMag, frozenMag, frozenPhase, frozenPhaseDelta, prevBlurPhase) + rngState
  const persistentBytes = channels * 5 * perBinBuf + 4;
  return {
    moduleId: 'blur',
    persistentBytes,
    scratchBytes: 0,
    coefficientBytes: 8, // attackCoeff, releaseCoeff scalars
    totalBytes: persistentBytes + 8,
    buffers: [
      { name: 'envMag[2]', classification: 'persistent', dtype: 'Float32Array', length: channels * numBins, bytes: channels * perBinBuf },
      { name: 'frozenMag[2]', classification: 'persistent', dtype: 'Float32Array', length: channels * numBins, bytes: channels * perBinBuf },
      { name: 'frozenPhase[2]', classification: 'persistent', dtype: 'Float32Array', length: channels * numBins, bytes: channels * perBinBuf },
      { name: 'frozenPhaseDelta[2]', classification: 'persistent', dtype: 'Float32Array', length: channels * numBins, bytes: channels * perBinBuf },
      { name: 'prevBlurPhase[2]', classification: 'persistent', dtype: 'Float32Array', length: channels * numBins, bytes: channels * perBinBuf },
    ],
    complexityClass: 'O(N)',
    opsPerFrameEstimate: null,
  };
}

export const blurModule = Object.freeze({
  descriptor: blurDescriptor,
  prepare: prepareBlur,
  reset: resetBlur,
  updateParameters: updateBlurCoefficients,
  process: processBlur,
  processBypass: processBlurBypass,
  estimateResources: estimateBlurResources,
  applyChannel: applyBlurChannel,
});
