/**
 * Phase Mangler Module (id: 'phase')
 * Applies zero-phase alignment, stochastic phase jitter (with isolated deterministic
 * per-module PRNG synchronized across L/R to preserve mono imaging), and phase bit-crush.
 * Pure ES module, zero hot-path allocations.
 */

import { clamp, wrapPhase } from '../core/math.js';
import { DEFAULT_RNG_SEEDS, stepXorshift32 } from '../core/prng.js';
import { MODULE_PARAM_SPECS } from '../registry/parameter-schema.js';
import { SPECTRAL_REPRESENTATIONS } from '../core/spectral-frame.js';
import { STATE_POLICIES } from '../runtime/state-lifecycle.js';

export const phaseDescriptor = Object.freeze({
  id: 'phase',
  name: 'Phase Mangler',
  shortName: 'Phase',
  category: 'phase',
  accentColor: '#f472b6',
  version: '2.0.0',
  inputs: Object.freeze(['mainStereo']),
  outputs: Object.freeze(['mainStereo']),
  domain: SPECTRAL_REPRESENTATIONS.POLAR,
  preferredRepresentation: SPECTRAL_REPRESENTATIONS.POLAR,
  stereoMode: 'stereo-linked-prng',
  stateful: false,
  stochastic: true,
  usesSidechain: false,
  latencyFrames: 0,
  resetOnBypass: false,
  resetOnReorder: false,
  supportedBackends: Object.freeze(['js-audioworklet', 'js-offline']),
  compilerSuitability: 'direct',
  parameters: MODULE_PARAM_SPECS.phase,
});

export function preparePhase() {
  return {
    persistent: {
      rngState: DEFAULT_RNG_SEEDS.phase,
    },
    scratch: {},
    coefficients: {},
    meta: {},
  };
}

export function resetPhase(state, policy = STATE_POLICIES.RESET) {
  if (policy === STATE_POLICIES.PRESERVE) return;
  state.persistent.rngState = DEFAULT_RNG_SEEDS.phase;
}

export function updatePhaseParameters() {
  // No derived lookup tables
}

export function applyPhaseManglerChannel(phase, numBins, state, parameters) {
  if (parameters.zeroPhase) {
    for (let k = 0; k < numBins; k++) {
      phase[k] = 0;
    }
    return;
  }

  const jitter = clamp(parameters.jitter, 0, 1);
  const crush = Math.round(clamp(parameters.crush, 0, 16));
  const hasJitter = jitter > 0.0001;
  const hasCrush = crush >= 1;
  if (!hasJitter && !hasCrush) return;

  const step = hasCrush ? Math.PI / crush : 1;
  const invStep = 1 / step;
  let rng = state.persistent.rngState;

  for (let k = 0; k < numBins; k++) {
    let ph = phase[k];
    if (hasJitter) {
      rng = stepXorshift32(rng);
      const u = (rng >>> 0) / 4294967296;
      ph = wrapPhase(ph + (u * 2 - 1) * Math.PI * jitter);
    }
    if (hasCrush) {
      ph = wrapPhase(Math.round(ph * invStep) * step);
    }
    phase[k] = ph;
  }
  state.persistent.rngState = rng;
}

export function processPhase(frame, state, parameters) {
  const numBins = frame.numBins;
  // Synchronize PRNG seed across L and R within each frame so mono signals remain strictly mono
  const savedRng = state.persistent.rngState;
  applyPhaseManglerChannel(frame.phaseL, numBins, state, parameters);
  state.persistent.rngState = savedRng;
  applyPhaseManglerChannel(frame.phaseR, numBins, state, parameters);
}

export function processPhaseBypass() {
  // No bypass state tracking required
}

export function estimatePhaseResources() {
  return {
    moduleId: 'phase',
    persistentBytes: 4, // rngState scalar (32-bit int)
    scratchBytes: 0,
    coefficientBytes: 0,
    totalBytes: 4,
    buffers: [
      { name: 'rngState', classification: 'persistent', dtype: 'Int32Scalar', length: 1, bytes: 4 },
    ],
    complexityClass: 'O(N)',
    opsPerFrameEstimate: null,
  };
}

export const phaseModule = Object.freeze({
  descriptor: phaseDescriptor,
  prepare: preparePhase,
  reset: resetPhase,
  updateParameters: updatePhaseParameters,
  process: processPhase,
  processBypass: processPhaseBypass,
  estimateResources: estimatePhaseResources,
  applyChannel: applyPhaseManglerChannel,
});
