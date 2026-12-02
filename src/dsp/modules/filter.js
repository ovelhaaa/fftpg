/**
 * Spectral Filter EQ Module (id: 'filter')
 * 64-band logarithmic spectral magnitude curve (-60 dB to +6 dB) with 18 ms
 * frame-level exponential smoothing. Pure ES module, zero hot-path allocations.
 */

import { MODULE_PARAM_SPECS } from '../registry/parameter-schema.js';
import { SPECTRAL_REPRESENTATIONS } from '../core/spectral-frame.js';
import { STATE_POLICIES } from '../runtime/state-lifecycle.js';

const F32 = Float32Array.BYTES_PER_ELEMENT;

export const filterDescriptor = Object.freeze({
  id: 'filter',
  name: 'Spectral Filter EQ',
  shortName: 'Filter EQ',
  category: 'filtering',
  accentColor: '#38bdf8',
  version: '2.0.0',
  inputs: Object.freeze(['mainStereo']),
  outputs: Object.freeze(['mainStereo']),
  domain: SPECTRAL_REPRESENTATIONS.POLAR,
  preferredRepresentation: SPECTRAL_REPRESENTATIONS.POLAR,
  stereoMode: 'independent-per-channel',
  stateful: false,
  stochastic: false,
  usesSidechain: false,
  latencyFrames: 0,
  resetOnBypass: false,
  resetOnReorder: false,
  supportedBackends: Object.freeze(['js-audioworklet', 'js-offline']),
  compilerSuitability: 'direct',
  parameters: MODULE_PARAM_SPECS.filter,
});

export function updateFilterCoefficients(state, parameters, shared) {
  const curve = parameters.curveDb;
  const numBins = state.meta.numBins;
  const loArr = shared.binBandLow;
  const hiArr = shared.binBandHigh;
  const fracArr = shared.binBandFrac;
  const out = state.coefficients.binFilterGain;

  for (let k = 0; k < numBins; k++) {
    const db = curve[loArr[k]] * (1 - fracArr[k]) + curve[hiArr[k]] * fracArr[k];
    out[k] = db <= -59.5 ? 0.0 : Math.pow(10, db / 20);
  }
}

export function prepareFilter(config, shared, parameters) {
  const numBins = (config.fftSize >> 1) + 1;
  const state = {
    persistent: {
      binFilterGainCurrent: new Float32Array(numBins),
    },
    scratch: {},
    coefficients: {
      binFilterGain: new Float32Array(numBins),
    },
    meta: { numBins },
  };
  if (parameters && shared) {
    updateFilterCoefficients(state, parameters, shared);
    state.persistent.binFilterGainCurrent.set(state.coefficients.binFilterGain);
  } else {
    state.coefficients.binFilterGain.fill(1.0);
    state.persistent.binFilterGainCurrent.fill(1.0);
  }
  return state;
}

export function resetFilter(state, policy = STATE_POLICIES.RESET) {
  if (policy === STATE_POLICIES.PRESERVE) return;
  state.persistent.binFilterGainCurrent.set(state.coefficients.binFilterGain);
}

export function stepFilterSmoother(state, bypass, frameSmoothAlpha, snap) {
  const cur = state.persistent.binFilterGainCurrent;
  const tgt = state.coefficients.binFilterGain;
  if (snap || bypass) {
    cur.set(tgt);
    return;
  }
  const a = frameSmoothAlpha;
  const b = 1 - a;
  const n = state.meta.numBins;
  for (let k = 0; k < n; k++) {
    cur[k] = cur[k] * a + tgt[k] * b;
  }
}

export function applyFilterChannel(mag, numBins, state, useSmoothed) {
  const gains = useSmoothed
    ? state.persistent.binFilterGainCurrent
    : state.coefficients.binFilterGain;
  for (let k = 0; k < numBins; k++) {
    mag[k] *= gains[k];
  }
}

export function processFilter(frame, state, _parameters, context) {
  const useSmoothed = Boolean(context && context.inStftLoop && context.paramSmoothingEnabled);
  const numBins = frame.numBins;
  applyFilterChannel(frame.magL, numBins, state, useSmoothed);
  applyFilterChannel(frame.magR, numBins, state, useSmoothed);
}

export function processFilterBypass() {
  // Stateless spectral magnitude filter; smoother snap handled per-frame
}

export function estimateFilterResources(config) {
  const numBins = (config.fftSize >> 1) + 1;
  const persistentBytes = numBins * F32; // binFilterGainCurrent
  const scratchBytes = 0;
  const coefficientBytes = numBins * F32; // binFilterGain
  return {
    moduleId: 'filter',
    persistentBytes,
    scratchBytes,
    coefficientBytes,
    totalBytes: persistentBytes + scratchBytes + coefficientBytes,
    buffers: [
      { name: 'binFilterGainCurrent', classification: 'persistent', dtype: 'Float32Array', length: numBins, bytes: persistentBytes },
      { name: 'binFilterGain', classification: 'coefficients', dtype: 'Float32Array', length: numBins, bytes: coefficientBytes },
    ],
    complexityClass: 'O(N)',
    opsPerFrameEstimate: null,
  };
}

export const filterModule = Object.freeze({
  descriptor: filterDescriptor,
  prepare: prepareFilter,
  reset: resetFilter,
  updateParameters: updateFilterCoefficients,
  process: processFilter,
  processBypass: processFilterBypass,
  estimateResources: estimateFilterResources,
  stepSmoother: stepFilterSmoother,
  applyChannel: applyFilterChannel,
});
