/**
 * Spectral Tracer Module (id: 'tracer')
 * Selects the Top-N loudest spectral bins using a pre-allocated binary min-heap
 * (up to 128 bins) with optional inversion and normalized gamma contrast shaping.
 * Pure ES module, zero hot-path allocations.
 */

import { clamp } from '../core/math.js';
import { MODULE_PARAM_SPECS } from '../registry/parameter-schema.js';
import { SPECTRAL_REPRESENTATIONS } from '../core/spectral-frame.js';

const F32 = Float32Array.BYTES_PER_ELEMENT;
const I32 = Int32Array.BYTES_PER_ELEMENT;
const U8 = Uint8Array.BYTES_PER_ELEMENT;
const HEAP_CAP = 130;

export const tracerDescriptor = Object.freeze({
  id: 'tracer',
  name: 'Spectral Tracer',
  shortName: 'Tracer',
  category: 'selection',
  accentColor: '#fbbf24',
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
  parameters: MODULE_PARAM_SPECS.tracer,
});

export function prepareTracer(config) {
  const numBins = (config.fftSize >> 1) + 1;
  return {
    persistent: {},
    scratch: {
      heapMag: new Float32Array(HEAP_CAP),
      heapIdx: new Int32Array(HEAP_CAP),
      keepMask: new Uint8Array(numBins),
    },
    coefficients: {},
    meta: { numBins },
  };
}

export function resetTracer() {
  // Stateless module (scratch buffers overwritten every frame)
}

export function updateTracerParameters() {
  // No derived lookup tables
}

export function applyTracerChannel(mag, numBins, state, parameters) {
  const topN = clamp(Math.round(parameters.topN), 1, 128);
  const invert = !!parameters.invert;
  const contrast = clamp(parameters.contrast, -1, 1);

  const heapMag = state.scratch.heapMag;
  const heapIdx = state.scratch.heapIdx;
  const keepMask = state.scratch.keepMask;
  keepMask.fill(0);

  let heapSize = 0;
  let maxMag = 0;

  for (let k = 0; k < numBins; k++) {
    const m = mag[k];
    if (m > maxMag) maxMag = m;

    if (heapSize < topN) {
      let i = heapSize++;
      heapMag[i] = m;
      heapIdx[i] = k;
      while (i > 0) {
        const parent = (i - 1) >> 1;
        if (heapMag[parent] <= heapMag[i]) break;
        const tm = heapMag[parent];
        const ti = heapIdx[parent];
        heapMag[parent] = heapMag[i];
        heapIdx[parent] = heapIdx[i];
        heapMag[i] = tm;
        heapIdx[i] = ti;
        i = parent;
      }
    } else if (m > heapMag[0]) {
      heapMag[0] = m;
      heapIdx[0] = k;
      let i = 0;
      while (true) {
        const left = (i << 1) + 1;
        const right = left + 1;
        let smallest = i;
        if (left < heapSize && heapMag[left] < heapMag[smallest]) smallest = left;
        if (right < heapSize && heapMag[right] < heapMag[smallest]) smallest = right;
        if (smallest === i) break;
        const tm = heapMag[i];
        const ti = heapIdx[i];
        heapMag[i] = heapMag[smallest];
        heapIdx[i] = heapIdx[smallest];
        heapMag[smallest] = tm;
        heapIdx[smallest] = ti;
        i = smallest;
      }
    }
  }

  for (let i = 0; i < heapSize; i++) {
    keepMask[heapIdx[i]] = 1;
  }

  const gamma = contrast >= 0 ? 1.0 + contrast * 1.8 : 1.0 / (1.0 - contrast * 1.85);
  const applyGamma = Math.abs(contrast) > 0.005 && maxMag > 1e-9;
  const invMax = maxMag > 1e-9 ? 1.0 / maxMag : 0;

  for (let k = 0; k < numBins; k++) {
    const keep = invert ? keepMask[k] === 0 : keepMask[k] === 1;
    if (!keep) {
      mag[k] = 0;
    } else if (applyGamma && mag[k] > 0) {
      mag[k] = Math.pow(mag[k] * invMax, gamma) * maxMag;
    }
  }
}

export function processTracer(frame, state, parameters) {
  const numBins = frame.numBins;
  applyTracerChannel(frame.magL, numBins, state, parameters);
  applyTracerChannel(frame.magR, numBins, state, parameters);
}

export function processTracerBypass() {
  // Stateless
}

export function estimateTracerResources(config) {
  const numBins = (config.fftSize >> 1) + 1;
  const heapMagBytes = HEAP_CAP * F32;
  const heapIdxBytes = HEAP_CAP * I32;
  const keepMaskBytes = numBins * U8;
  const scratchBytes = heapMagBytes + heapIdxBytes + keepMaskBytes;
  return {
    moduleId: 'tracer',
    persistentBytes: 0,
    scratchBytes,
    coefficientBytes: 0,
    totalBytes: scratchBytes,
    buffers: [
      { name: 'heapMag', classification: 'scratch', dtype: 'Float32Array', length: HEAP_CAP, bytes: heapMagBytes },
      { name: 'heapIdx', classification: 'scratch', dtype: 'Int32Array', length: HEAP_CAP, bytes: heapIdxBytes },
      { name: 'keepMask', classification: 'scratch', dtype: 'Uint8Array', length: numBins, bytes: keepMaskBytes },
    ],
    complexityClass: 'O(N log K)',
    opsPerFrameEstimate: null,
  };
}

export const tracerModule = Object.freeze({
  descriptor: tracerDescriptor,
  prepare: prepareTracer,
  reset: resetTracer,
  updateParameters: updateTracerParameters,
  process: processTracer,
  processBypass: processTracerBypass,
  estimateResources: estimateTracerResources,
  applyChannel: applyTracerChannel,
});
