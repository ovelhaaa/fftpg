/**
 * Spectral Pan & Stereo Field Module (id: 'pan')
 * Equal-power per-bin stereo spatializer supporting Curve, Alternate, and LFO Drift
 * modes with 25 ms time-constant angle smoothing (M1.6).
 * Pure ES module, zero hot-path allocations.
 */

import { TWO_PI, HALF_PI, QUARTER_PI, SQRT2, NUM_BANDS, clamp } from '../core/math.js';
import { MODULE_PARAM_SPECS } from '../registry/parameter-schema.js';
import { SPECTRAL_REPRESENTATIONS } from '../core/spectral-frame.js';
import { STATE_POLICIES } from '../runtime/state-lifecycle.js';
import { divisionToBeats } from '../modulation/transport.js';

const F32 = Float32Array.BYTES_PER_ELEMENT;

export const panDescriptor = Object.freeze({
  id: 'pan',
  name: 'Spectral Pan & Stereo',
  shortName: 'Spectral Pan',
  category: 'spatial',
  accentColor: '#60a5fa',
  version: '2.0.0',
  inputs: Object.freeze(['mainStereo']),
  outputs: Object.freeze(['mainStereo']),
  domain: SPECTRAL_REPRESENTATIONS.POLAR,
  preferredRepresentation: SPECTRAL_REPRESENTATIONS.POLAR,
  stereoMode: 'stereo-pan-shared-lfo',
  stateful: true,
  stochastic: false,
  usesSidechain: false,
  latencyFrames: 0,
  resetOnBypass: false,
  resetOnReorder: true,
  supportedBackends: Object.freeze(['js-audioworklet', 'js-offline']),
  compilerSuitability: 'direct',
  parameters: MODULE_PARAM_SPECS.pan,
});

export function updatePanCoefficients(state, parameters, shared) {
  const width = clamp(Number(parameters.width) || 0, 0, 1);
  const mode = parameters.mode;
  const curve = parameters.curvePan;
  const numBins = state.meta.numBins;
  const loArr = shared.binBandLow;
  const hiArr = shared.binBandHigh;
  const fracArr = shared.binBandFrac;
  const out = state.coefficients.binPanAngle;

  out[0] = QUARTER_PI;

  if (mode === 'alternate') {
    for (let k = 1; k < numBins; k++) {
      const pan = (k & 1) === 0 ? -1.0 : 1.0;
      out[k] = (pan * width + 1.0) * QUARTER_PI;
    }
  } else {
    for (let k = 1; k < numBins; k++) {
      const basePan = curve[loArr[k]] * (1 - fracArr[k]) + curve[hiArr[k]] * fracArr[k];
      const eff = clamp(basePan * width, -1.0, 1.0);
      out[k] = (eff + 1.0) * QUARTER_PI;
    }
  }
}

export function preparePan(config, shared, parameters) {
  const numBins = (config.fftSize >> 1) + 1;
  const hopSize = config.fftSize / config.overlap;
  const hopSec = hopSize / config.sampleRate;
  const panSmoothAlpha = Math.exp(-hopSec / 0.025); // 25 ms time constant

  const binPanAngle = new Float32Array(numBins);
  binPanAngle.fill(QUARTER_PI);
  const binDriftOffset = new Float32Array(numBins);
  if (shared) {
    for (let k = 0; k < numBins; k++) {
      const bandPos = (shared.binBandLow[k] + shared.binBandFrac[k]) / (NUM_BANDS - 1);
      binDriftOffset[k] = bandPos * TWO_PI * 2.0;
    }
  }

  const panL = new Float32Array(numBins);
  const panR = new Float32Array(numBins);
  panL.fill(QUARTER_PI);
  panR.fill(QUARTER_PI);

  const state = {
    persistent: {
      channels: [
        { panSmoothedAngle: panL },
        { panSmoothedAngle: panR },
      ],
      panDriftPhase: 0,
    },
    scratch: {},
    coefficients: {
      binPanAngle,
      binDriftOffset,
      panSmoothAlpha,
    },
    meta: {
      numBins,
      hopSize,
      sampleRate: config.sampleRate,
    },
  };

  if (parameters && shared) {
    updatePanCoefficients(state, parameters, shared);
    panL.set(binPanAngle);
    panR.set(binPanAngle);
  }
  return state;
}

export function resetPan(state, policy = STATE_POLICIES.RESET) {
  if (policy === STATE_POLICIES.PRESERVE) return;
  state.persistent.panDriftPhase = 0;
  for (let c = 0; c < state.persistent.channels.length; c++) {
    state.persistent.channels[c].panSmoothedAngle.set(state.coefficients.binPanAngle);
  }
}

export function snapPanSmoothers(state) {
  for (let c = 0; c < state.persistent.channels.length; c++) {
    state.persistent.channels[c].panSmoothedAngle.set(state.coefficients.binPanAngle);
  }
}

export function applyPanChannel(mag, numBins, chState, chIndex, state, parameters, advanceDrift, context) {
  const width = clamp(Number(parameters.width) || 0, 0, 1);
  const smoothed = chState.panSmoothedAngle;
  const smoothEnabled = context ? context.paramSmoothingEnabled !== false : true;
  const smoothPrev = smoothEnabled ? state.coefficients.panSmoothAlpha : 0;
  const smoothCurr = 1 - smoothPrev;
  const isLeft = chIndex === 0;

  if (parameters.mode === 'drift') {
    if (isLeft && advanceDrift) {
      if (parameters.syncMode === 'sync' && context && context.transport) {
        const t = context.transport;
        const divBeats = divisionToBeats(
          parameters.syncDivision || '1/4',
          t.timeSignatureNumerator,
          t.timeSignatureDenominator
        );
        const cyc = divBeats > 0 ? t.beatPosition / divBeats : 0;
        state.persistent.panDriftPhase = (cyc - Math.floor(cyc)) * TWO_PI;
      } else {
        const rateHz = clamp(Number(parameters.rate) || 0.25, 0.05, 2.0);
        state.persistent.panDriftPhase += TWO_PI * rateHz * (state.meta.hopSize / state.meta.sampleRate);
        if (state.persistent.panDriftPhase >= TWO_PI) {
          state.persistent.panDriftPhase -= TWO_PI * Math.floor(state.persistent.panDriftPhase / TWO_PI);
        }
      }

      const basePhase = state.persistent.panDriftPhase;
      const offsets = state.coefficients.binDriftOffset;
      const angles = state.coefficients.binPanAngle;
      angles[0] = QUARTER_PI;
      for (let k = 1; k < numBins; k++) {
        const pan = Math.sin(basePhase + offsets[k]) * width;
        angles[k] = (pan + 1.0) * QUARTER_PI;
      }
    }

    const angles = state.coefficients.binPanAngle;
    for (let k = 0; k < numBins; k++) {
      const ang = clamp(smoothed[k] * smoothPrev + angles[k] * smoothCurr, 0, HALF_PI);
      smoothed[k] = ang;
      const gain = isLeft ? SQRT2 * Math.cos(ang) : SQRT2 * Math.sin(ang);
      mag[k] *= gain;
    }
    return;
  }

  const angles = state.coefficients.binPanAngle;
  for (let k = 0; k < numBins; k++) {
    const ang = clamp(smoothed[k] * smoothPrev + angles[k] * smoothCurr, 0, HALF_PI);
    smoothed[k] = ang;
    const gain = isLeft ? SQRT2 * Math.cos(ang) : SQRT2 * Math.sin(ang);
    mag[k] *= gain;
  }
}

export function processPan(frame, state, parameters, context) {
  const numBins = frame.numBins;
  applyPanChannel(frame.magL, numBins, state.persistent.channels[0], 0, state, parameters, true, context);
  applyPanChannel(frame.magR, numBins, state.persistent.channels[1], 1, state, parameters, false, context);
}

export function processPanBypass(_frame, state) {
  state.persistent.channels[0].panSmoothedAngle.fill(QUARTER_PI);
  state.persistent.channels[1].panSmoothedAngle.fill(QUARTER_PI);
}

export function estimatePanResources(config) {
  const numBins = (config.fftSize >> 1) + 1;
  const channels = 2;
  const f32Buf = numBins * F32;
  const persistentBytes = channels * f32Buf + 4; // panSmoothedAngle[2] + panDriftPhase
  const coefficientBytes = 2 * f32Buf; // binPanAngle + binDriftOffset
  return {
    moduleId: 'pan',
    persistentBytes,
    scratchBytes: 0,
    coefficientBytes,
    totalBytes: persistentBytes + coefficientBytes,
    buffers: [
      { name: 'panSmoothedAngle[2]', classification: 'persistent', dtype: 'Float32Array', length: channels * numBins, bytes: channels * f32Buf },
      { name: 'binPanAngle', classification: 'coefficients', dtype: 'Float32Array', length: numBins, bytes: f32Buf },
      { name: 'binDriftOffset', classification: 'coefficients', dtype: 'Float32Array', length: numBins, bytes: f32Buf },
    ],
    complexityClass: 'O(N)',
    opsPerFrameEstimate: null,
  };
}

export const panModule = Object.freeze({
  descriptor: panDescriptor,
  prepare: preparePan,
  reset: resetPan,
  updateParameters: updatePanCoefficients,
  process: processPan,
  processBypass: processPanBypass,
  estimateResources: estimatePanResources,
  snapSmoothers: snapPanSmoothers,
  applyChannel: applyPanChannel,
});
