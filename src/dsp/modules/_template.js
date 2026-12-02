/**
 * Reusable Spectral Module Template (M2 Sec 30)
 *
 * IMPORTANT: This file is a developer template & contract verification fixture.
 * It MUST NOT be registered in the main rack (VALID_MODULE_IDS / MODULE_REGISTRY)
 * unless explicitly promoted to a product feature in a future milestone.
 *
 * Guidelines:
 * 1. Zero DOM, Web Audio, timer, or Node.js dependencies.
 * 2. Strictly zero heap allocations inside process() and processBypass().
 * 3. Classify all buffers explicitly into persistent / scratch / coefficients.
 * 4. Implement prepare, reset, updateParameters, process, processBypass, estimateResources.
 */

import { clamp } from '../core/math.js';
import { SPECTRAL_REPRESENTATIONS } from '../core/spectral-frame.js';
import { STATE_POLICIES } from '../runtime/state-lifecycle.js';

const F32 = Float32Array.BYTES_PER_ELEMENT;

export const templateParameterSpecs = Object.freeze({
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
    default: 0.5,
    unit: 'ratio',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  tilt: Object.freeze({
    type: 'number',
    min: -1,
    max: 1,
    default: 0.0,
    unit: 'ratio',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
});

export const templateDescriptor = Object.freeze({
  id: '_template',
  name: 'Spectral Module Template',
  shortName: 'Template',
  category: 'experimental',
  accentColor: '#94a3b8',
  version: '1.0.0',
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
  parameters: templateParameterSpecs,
});

/**
 * @param {any} state
 * @param {any} parameters
 * @param {any} [_shared]
 * @param {any} [_ctx]
 */
export function updateTemplateParameters(state, parameters, _shared = null, _ctx = null) {
  const numBins = state.meta.numBins;
  const gains = state.coefficients.binGain;
  const amount = clamp(Number(parameters.amount) || 0, 0, 1);
  const tilt = clamp(Number(parameters.tilt) || 0, -1, 1);
  const invMax = numBins > 1 ? 1 / (numBins - 1) : 1;

  for (let k = 0; k < numBins; k++) {
    const normBin = k * invMax;
    const tiltFactor = 1 + tilt * (normBin - 0.5) * amount;
    gains[k] = clamp(tiltFactor, 0.0, 2.0);
  }
}

/**
 * @param {any} config
 * @param {any} [_shared]
 * @param {any} [parameters]
 */
export function prepareTemplate(config, _shared = null, parameters = null) {
  const numBins = (config.fftSize >> 1) + 1;
  const state = {
    persistent: {},
    scratch: {},
    coefficients: {
      binGain: new Float32Array(numBins),
    },
    meta: { numBins },
  };
  updateTemplateParameters(state, parameters || { amount: 0.5, tilt: 0.0 });
  return state;
}

/**
 * @param {any} _state
 * @param {string} [policy]
 * @param {any} [_shared]
 * @param {any} [_parameters]
 */
export function resetTemplate(_state, policy = STATE_POLICIES.RESET, _shared = null, _parameters = null) {
  if (policy === STATE_POLICIES.PRESERVE) return;
  // Reset any persistent temporal buffers here (in-place .fill(0), zero allocations)
}

/**
 * @param {any} frame
 * @param {any} state
 * @param {any} [_parameters]
 * @param {any} [_ctx]
 */
export function processTemplate(frame, state, _parameters = null, _ctx = null) {
  const numBins = frame.numBins;
  const gains = state.coefficients.binGain;
  const magL = frame.magL;
  const magR = frame.magR;
  for (let k = 0; k < numBins; k++) {
    const g = gains[k];
    magL[k] *= g;
    magR[k] *= g;
  }
}

/**
 * @param {any} [_frame]
 * @param {any} [_state]
 * @param {any} [_parameters]
 * @param {any} [_ctx]
 */
export function processTemplateBypass(_frame = null, _state = null, _parameters = null, _ctx = null) {
  // Optional: track phase or age buffers while bypassed (zero allocations)
}

/**
 * @param {any} config
 * @param {any} [_parameters]
 */
export function estimateTemplateResources(config, _parameters = null) {
  const numBins = (config.fftSize >> 1) + 1;
  const coefficientBytes = numBins * F32;
  return {
    moduleId: '_template',
    persistentBytes: 0,
    scratchBytes: 0,
    coefficientBytes,
    totalBytes: coefficientBytes,
    buffers: [
      { name: 'binGain', classification: 'coefficients', dtype: 'Float32Array', length: numBins, bytes: coefficientBytes },
    ],
    complexityClass: 'O(N)',
    opsPerFrameEstimate: null,
  };
}

export const templateModule = Object.freeze({
  descriptor: templateDescriptor,
  prepare: prepareTemplate,
  reset: resetTemplate,
  updateParameters: updateTemplateParameters,
  process: processTemplate,
  processBypass: processTemplateBypass,
  estimateResources: estimateTemplateResources,
});
