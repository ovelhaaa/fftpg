/**
 * Spectral Gate & Decimator Module (id: 'decimator')
 * Combines frame sample-and-hold, spectral bin grouping (pixelization), and
 * temporally smoothed peak-relative spectral gating. Pure ES module, zero hot-path allocations.
 */

import { clamp } from '../core/math.js';
import { MODULE_PARAM_SPECS } from '../registry/parameter-schema.js';
import { SPECTRAL_REPRESENTATIONS } from '../core/spectral-frame.js';
import { STATE_POLICIES } from '../runtime/state-lifecycle.js';

const F32 = Float32Array.BYTES_PER_ELEMENT;

export const decimatorDescriptor = Object.freeze({
  id: 'decimator',
  name: 'Spectral Gate & Decimator',
  shortName: 'Decimator',
  category: 'dynamics-lofi',
  accentColor: '#fb7185',
  version: '2.0.0',
  inputs: Object.freeze(['mainStereo']),
  outputs: Object.freeze(['mainStereo']),
  domain: SPECTRAL_REPRESENTATIONS.POLAR,
  preferredRepresentation: SPECTRAL_REPRESENTATIONS.POLAR,
  stereoMode: 'independent-per-channel',
  stateful: true,
  stochastic: false,
  usesSidechain: false,
  latencyFrames: 0,
  resetOnBypass: false,
  resetOnReorder: true,
  supportedBackends: Object.freeze(['js-audioworklet', 'js-offline']),
  compilerSuitability: 'direct',
  parameters: MODULE_PARAM_SPECS.decimator,
});

function createDecimatorChannelState(numBins) {
  const decimatorGateEnv = new Float32Array(numBins);
  decimatorGateEnv.fill(1.0);
  return {
    decimatorHoldMag: new Float32Array(numBins),
    decimatorGateEnv,
    decimatorCounter: 0,
  };
}

export function prepareDecimator(config) {
  const numBins = (config.fftSize >> 1) + 1;
  return {
    persistent: {
      channels: [
        createDecimatorChannelState(numBins),
        createDecimatorChannelState(numBins),
      ],
    },
    scratch: {},
    coefficients: {},
    meta: { numBins },
  };
}

export function resetDecimator(state, policy = STATE_POLICIES.RESET) {
  if (policy === STATE_POLICIES.PRESERVE) return;
  for (let c = 0; c < state.persistent.channels.length; c++) {
    const ch = state.persistent.channels[c];
    ch.decimatorHoldMag.fill(0);
    ch.decimatorGateEnv.fill(1.0);
    ch.decimatorCounter = 0;
  }
}

export function updateDecimatorParameters() {
  // No derived lookup tables
}

export function applyDecimatorChannel(mag, numBins, chState, parameters) {
  const hold = clamp(Math.round(parameters.frameHold), 1, 32);
  const group = clamp(Math.round(parameters.binGroup), 1, 16);
  const threshNorm = clamp(Number(parameters.gateThresh) || 0, 0, 1);
  const smooth = clamp(Number(parameters.gateSmooth) || 0, 0, 1);

  const holdMag = chState.decimatorHoldMag;
  const gateEnv = chState.decimatorGateEnv;

  // 1. Frame Sample & Hold
  if (hold > 1) {
    if (chState.decimatorCounter === 0) {
      for (let k = 0; k < numBins; k++) {
        holdMag[k] = mag[k];
      }
    } else {
      for (let k = 0; k < numBins; k++) {
        mag[k] = holdMag[k];
      }
    }
    chState.decimatorCounter++;
    if (chState.decimatorCounter >= hold) {
      chState.decimatorCounter = 0;
    }
  } else {
    chState.decimatorCounter = 0;
  }

  // 2. Spectral Bin Grouping (Pixelization)
  if (group > 1) {
    for (let k = 1; k < numBins; k += group) {
      const end = k + group < numBins ? k + group : numBins;
      let sum = 0;
      for (let j = k; j < end; j++) {
        sum += mag[j];
      }
      const avg = sum / (end - k);
      for (let j = k; j < end; j++) {
        mag[j] = avg;
      }
    }
  }

  // 3. Dynamic Spectral Gate with temporal smoothing
  if (threshNorm > 0.001) {
    let framePeak = 0;
    for (let k = 1; k < numBins; k++) {
      if (mag[k] > framePeak) framePeak = mag[k];
    }
    const threshMag = framePeak * Math.pow(threshNorm, 1.8) * 0.65;
    const gateFloor = 0.015;
    const coeff = smooth * 0.88;
    const oneMinusCoeff = 1 - coeff;

    for (let k = 0; k < numBins; k++) {
      const open = framePeak > 1e-7 && mag[k] >= threshMag;
      const target = open ? 1.0 : gateFloor;
      const g = gateEnv[k] * coeff + target * oneMinusCoeff;
      gateEnv[k] = g;
      mag[k] *= g;
    }
  } else {
    for (let k = 0; k < numBins; k++) {
      gateEnv[k] = 1.0;
    }
  }
}

export function processDecimator(frame, state, parameters) {
  const numBins = frame.numBins;
  applyDecimatorChannel(frame.magL, numBins, state.persistent.channels[0], parameters);
  applyDecimatorChannel(frame.magR, numBins, state.persistent.channels[1], parameters);
}

export function processDecimatorBypass(_frame, state) {
  const ch0 = state.persistent.channels[0];
  const ch1 = state.persistent.channels[1];
  ch0.decimatorCounter = 0;
  ch1.decimatorCounter = 0;
  ch0.decimatorGateEnv.fill(1.0);
  ch1.decimatorGateEnv.fill(1.0);
}

export function estimateDecimatorResources(config) {
  const numBins = (config.fftSize >> 1) + 1;
  const channels = 2;
  const perBinBuf = numBins * F32;
  const persistentBytes = channels * 2 * perBinBuf;
  return {
    moduleId: 'decimator',
    persistentBytes,
    scratchBytes: 0,
    coefficientBytes: 0,
    totalBytes: persistentBytes,
    buffers: [
      { name: 'decimatorHoldMag[2]', classification: 'persistent', dtype: 'Float32Array', length: channels * numBins, bytes: channels * perBinBuf },
      { name: 'decimatorGateEnv[2]', classification: 'persistent', dtype: 'Float32Array', length: channels * numBins, bytes: channels * perBinBuf },
    ],
    complexityClass: 'O(N)',
    opsPerFrameEstimate: null,
  };
}

export const decimatorModule = Object.freeze({
  descriptor: decimatorDescriptor,
  prepare: prepareDecimator,
  reset: resetDecimator,
  updateParameters: updateDecimatorParameters,
  process: processDecimator,
  processBypass: processDecimatorBypass,
  estimateResources: estimateDecimatorResources,
  applyChannel: applyDecimatorChannel,
});
