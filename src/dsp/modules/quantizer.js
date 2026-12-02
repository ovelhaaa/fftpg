/**
 * Spectral Quantizer Module (id: 'quantizer')
 * Harmonic scale sieve multiplying each FFT bin by a Gaussian resonance curve
 * around the nearest musical pitch class. Pure ES module, zero hot-path allocations.
 */

import { clamp } from '../core/math.js';
import { MODULE_PARAM_SPECS, QUANTIZER_SCALES } from '../registry/parameter-schema.js';
import { SPECTRAL_REPRESENTATIONS } from '../core/spectral-frame.js';

const F32 = Float32Array.BYTES_PER_ELEMENT;

export const quantizerDescriptor = Object.freeze({
  id: 'quantizer',
  name: 'Spectral Quantizer',
  shortName: 'Quantizer',
  category: 'harmonic',
  accentColor: '#2dd4bf',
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
  parameters: MODULE_PARAM_SPECS.quantizer,
});

export function updateQuantizerCoefficients(state, parameters) {
  const root = ((Math.round(parameters.root) % 12) + 12) % 12;
  const intervals = QUANTIZER_SCALES[parameters.scale] || QUANTIZER_SCALES.minor9;
  const depth = clamp(Number(parameters.depth) || 0, 0, 1);
  const sharp = clamp(Number(parameters.sharpness) || 0.5, 0.1, 1.0);
  const sharpNorm = (sharp - 0.1) / 0.9;
  const sigma = 0.45 - sharpNorm * (0.45 - 0.06);
  const invTwoSigmaSq = 0.5 / (sigma * sigma);

  const numBins = state.meta.numBins;
  const binHz = state.meta.sampleRate / state.meta.fftSize;
  const out = state.coefficients.binQuantizerGain;
  const numNotes = intervals.length;

  out[0] = 1 - depth;

  for (let k = 1; k < numBins; k++) {
    const freq = k * binHz;
    const midi = 69 + 12 * Math.log2(freq / 440);
    let pc = (midi - root) % 12;
    if (pc < 0) pc += 12;

    let minDist = 6.0;
    for (let i = 0; i < numNotes; i++) {
      let d = pc - intervals[i];
      if (d < 0) d = -d;
      if (d > 6.0) d = 12.0 - d;
      if (d < minDist) minDist = d;
    }

    const g = Math.exp(-minDist * minDist * invTwoSigmaSq);
    out[k] = (1 - depth) + depth * g;
  }
}

export function prepareQuantizer(config, _shared, parameters) {
  const numBins = (config.fftSize >> 1) + 1;
  const state = {
    persistent: {},
    scratch: {},
    coefficients: {
      binQuantizerGain: new Float32Array(numBins),
    },
    meta: {
      numBins,
      fftSize: config.fftSize,
      sampleRate: config.sampleRate,
    },
  };
  if (parameters) {
    updateQuantizerCoefficients(state, parameters);
  } else {
    state.coefficients.binQuantizerGain.fill(1.0);
  }
  return state;
}

export function resetQuantizer() {
  // Stateless module (lookup coefficients persist across resets)
}

export function applyQuantizerChannel(mag, numBins, state) {
  const gains = state.coefficients.binQuantizerGain;
  for (let k = 0; k < numBins; k++) {
    mag[k] *= gains[k];
  }
}

export function processQuantizer(frame, state) {
  const numBins = frame.numBins;
  applyQuantizerChannel(frame.magL, numBins, state);
  applyQuantizerChannel(frame.magR, numBins, state);
}

export function processQuantizerBypass() {
  // Stateless
}

export function estimateQuantizerResources(config) {
  const numBins = (config.fftSize >> 1) + 1;
  const coefficientBytes = numBins * F32;
  return {
    moduleId: 'quantizer',
    persistentBytes: 0,
    scratchBytes: 0,
    coefficientBytes,
    totalBytes: coefficientBytes,
    buffers: [
      { name: 'binQuantizerGain', classification: 'coefficients', dtype: 'Float32Array', length: numBins, bytes: coefficientBytes },
    ],
    complexityClass: 'O(N)',
    opsPerFrameEstimate: null,
  };
}

export const quantizerModule = Object.freeze({
  descriptor: quantizerDescriptor,
  prepare: prepareQuantizer,
  reset: resetQuantizer,
  updateParameters: updateQuantizerCoefficients,
  process: processQuantizer,
  processBypass: processQuantizerBypass,
  estimateResources: estimateQuantizerResources,
  applyChannel: applyQuantizerChannel,
});
