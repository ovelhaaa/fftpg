/**
 * Spectral Delay Module (id: 'delay')
 * Per-bin circular complex delay line (up to 2.0 s) with 64-band delay time curve,
 * tilt spread, C1 radial soft-limiter on feedback, and O(1) logical epoch invalidation
 * on bypass/reset (M1.4 / M1.5 / M1.1 Sec 5). Pure ES module, zero hot-path allocations.
 */

import { NUM_BANDS, clamp, softLimitMagnitude } from '../core/math.js';
import { MODULE_PARAM_SPECS } from '../registry/parameter-schema.js';
import { SPECTRAL_REPRESENTATIONS } from '../core/spectral-frame.js';
import { STATE_POLICIES } from '../runtime/state-lifecycle.js';
import { divisionToSeconds } from '../modulation/transport.js';

const F32 = Float32Array.BYTES_PER_ELEMENT;
const I32 = Int32Array.BYTES_PER_ELEMENT;
const U32 = Uint32Array.BYTES_PER_ELEMENT;

export const delayDescriptor = Object.freeze({
  id: 'delay',
  name: 'Spectral Delay',
  shortName: 'Delay',
  category: 'temporal',
  accentColor: '#34d399',
  version: '2.0.0',
  inputs: Object.freeze(['mainStereo']),
  outputs: Object.freeze(['mainStereo']),
  domain: SPECTRAL_REPRESENTATIONS.POLAR,
  preferredRepresentation: SPECTRAL_REPRESENTATIONS.CARTESIAN,
  stereoMode: 'independent-per-channel',
  stateful: true,
  stochastic: false,
  usesSidechain: false,
  latencyFrames: 0,
  resetOnBypass: true,
  resetOnReorder: true,
  supportedBackends: Object.freeze(['js-audioworklet', 'js-offline']),
  compilerSuitability: 'heavy-memory',
  parameters: MODULE_PARAM_SPECS.delay,
});

export function computeMaxDelayFrames(sampleRate, fftSize, overlap) {
  const hopSize = fftSize / overlap;
  return Math.max(8, Math.ceil((2.0 * sampleRate) / hopSize) + 2);
}

function createDelayChannelState(maxDelayFrames, numBins) {
  return {
    delayReBuf: new Float32Array(maxDelayFrames * numBins),
    delayImBuf: new Float32Array(maxDelayFrames * numBins),
    delaySlotEpoch: new Uint32Array(maxDelayFrames),
    delayEpoch: 1,
    delayWriteFrame: 0,
  };
}

export function updateDelayCoefficients(state, parameters, shared, transport = null) {
  const curve = parameters.curve;
  const spread = parameters.spread;
  const numBins = state.meta.numBins;
  const loArr = shared.binBandLow;
  const hiArr = shared.binBandHigh;
  const fracArr = shared.binBandFrac;
  const maxUsable = state.meta.maxDelayFrames - 2;
  const framesPerTwoSec = Math.min(maxUsable, Math.floor((2.0 * state.meta.sampleRate) / state.meta.hopSize));

  const out = state.coefficients.binDelayFrames;

  if (parameters.syncMode === 'sync') {
    const bpm = transport ? transport.bpm : 120;
    const tsNum = transport ? transport.timeSignatureNumerator : 4;
    const tsDen = transport ? transport.timeSignatureDenominator : 4;
    const divSec = divisionToSeconds(parameters.syncDivision || '1/8', bpm, tsNum, tsDen);
    const maxSec = (maxUsable * state.meta.hopSize) / state.meta.sampleRate;
    const clampedSec = clamp(divSec, 0, maxSec);
    const baseFrames = clamp(Math.round((clampedSec * state.meta.sampleRate) / state.meta.hopSize), 0, maxUsable);
    state.coefficients.lastSyncBpm = bpm;
    state.coefficients.lastSyncDivision = parameters.syncDivision || '1/8';
    state.coefficients.lastSyncTimeNum = tsNum;
    state.coefficients.lastSyncTimeDen = tsDen;
    state.coefficients.requestedSyncSec = divSec;
    state.coefficients.effectiveSyncSec = (baseFrames * state.meta.hopSize) / state.meta.sampleRate;
    state.coefficients.isClampedByHistory = divSec > maxSec + 1e-6;

    for (let k = 0; k < numBins; k++) {
      const lo = loArr[k];
      const frac = fracArr[k];
      const bandPos = (lo + frac) / (NUM_BANDS - 1);
      // Preserve gentle frequency spread around the transport-synced base delay
      const spreadScale = clamp(1.0 + spread * (bandPos - 0.5), 0.1, 2.0);
      out[k] = clamp(Math.round(baseFrames * spreadScale), 0, maxUsable);
    }
    return;
  }

  for (let k = 0; k < numBins; k++) {
    const lo = loArr[k];
    const hi = hiArr[k];
    const frac = fracArr[k];
    const bandPos = (lo + frac) / (NUM_BANDS - 1);
    const baseNorm = curve[lo] * (1 - frac) + curve[hi] * frac;
    const tilted = clamp(baseNorm + spread * (bandPos - 0.5), 0, 1);
    out[k] = Math.round(tilted * framesPerTwoSec);
  }
}

export function prepareDelay(config, shared, parameters) {
  const numBins = (config.fftSize >> 1) + 1;
  const hopSize = config.fftSize / config.overlap;
  const maxDelayFrames = computeMaxDelayFrames(config.sampleRate, config.fftSize, config.overlap);
  const state = {
    persistent: {
      channels: [
        createDelayChannelState(maxDelayFrames, numBins),
        createDelayChannelState(maxDelayFrames, numBins),
      ],
      smoothedFeedback: parameters ? parameters.feedback : MODULE_PARAM_SPECS.delay.feedback.default,
      smoothedMix: parameters ? parameters.mix : MODULE_PARAM_SPECS.delay.mix.default,
    },
    scratch: {},
    coefficients: {
      binDelayFrames: new Int32Array(numBins),
      lastSyncBpm: 0,
      lastSyncDivision: '',
      lastSyncTimeNum: 4,
      lastSyncTimeDen: 4,
      requestedSyncSec: 0,
      effectiveSyncSec: 0,
      isClampedByHistory: false,
    },
    meta: {
      numBins,
      fftSize: config.fftSize,
      hopSize,
      sampleRate: config.sampleRate,
      maxDelayFrames,
    },
  };
  if (parameters && shared) {
    updateDelayCoefficients(state, parameters, shared);
  }
  return state;
}

export function resetDelay(state, policy = STATE_POLICIES.RESET, parameters = null) {
  if (policy === STATE_POLICIES.PRESERVE) return;
  for (let c = 0; c < state.persistent.channels.length; c++) {
    const ch = state.persistent.channels[c];
    ch.delayEpoch = (ch.delayEpoch + 1) >>> 0;
    if (ch.delayEpoch === 0) {
      ch.delaySlotEpoch.fill(0);
      ch.delayEpoch = 1;
    }
    ch.delayWriteFrame = 0;
  }
  if (parameters) {
    state.persistent.smoothedFeedback = parameters.feedback;
    state.persistent.smoothedMix = parameters.mix;
  }
}

export function stepDelaySmoothers(state, parameters, alpha, snap) {
  if (snap) {
    state.persistent.smoothedFeedback = parameters.feedback;
    state.persistent.smoothedMix = parameters.mix;
    return;
  }
  const b = 1 - alpha;
  state.persistent.smoothedFeedback = state.persistent.smoothedFeedback * alpha + parameters.feedback * b;
  state.persistent.smoothedMix = state.persistent.smoothedMix * alpha + parameters.mix * b;
}

export function applyDelayChannel(mag, phase, numBins, chState, state, parameters, context) {
  const useSmoothed = Boolean(context && context.inStftLoop && context.paramSmoothingEnabled);
  const fbRaw = useSmoothed ? state.persistent.smoothedFeedback : parameters.feedback;
  const mixRaw = useSmoothed ? state.persistent.smoothedMix : parameters.mix;
  const fb = clamp(fbRaw, 0, 0.92);
  const mix = clamp(mixRaw, 0, 1);
  const dryGain = 1 - mix;
  const maxFrames = state.meta.maxDelayFrames;
  const writeFrame = chState.delayWriteFrame;
  const reBuf = chState.delayReBuf;
  const imBuf = chState.delayImBuf;
  const slotEpoch = chState.delaySlotEpoch;
  const curEpoch = chState.delayEpoch;
  const delayFrames = state.coefficients.binDelayFrames;
  const writeOffset = writeFrame * numBins;
  const diagnostics = context ? context.diagnostics : null;

  // C1-continuous radial spectral soft-limiter (M1.5): linear up to 1.4*N, smooth ceiling at 2.0*N
  const magKnee = state.meta.fftSize * 1.4;
  const magCeiling = state.meta.fftSize * 2.0;

  for (let k = 0; k < numBins; k++) {
    const dFrames = delayFrames[k];
    const inM = mag[k];
    const inP = phase[k];
    const inRe = inM * Math.cos(inP);
    const inIm = inM * Math.sin(inP);

    let readFrame = writeFrame - dFrames;
    if (readFrame < 0) readFrame += maxFrames;

    let delRe;
    let delIm;
    if (dFrames === 0) {
      delRe = inRe;
      delIm = inIm;
    } else if (slotEpoch[readFrame] === curEpoch) {
      const readIdx = readFrame * numBins + k;
      delRe = reBuf[readIdx];
      delIm = imBuf[readIdx];
    } else {
      delRe = 0;
      delIm = 0;
    }

    let storeRe = inRe + fb * delRe;
    let storeIm = inIm + fb * delIm;
    const storeMag = Math.hypot(storeRe, storeIm);
    if (storeMag > magKnee) {
      const limited = softLimitMagnitude(storeMag, magKnee, magCeiling);
      const scale = limited / storeMag;
      storeRe *= scale;
      storeIm *= scale;
      if (diagnostics) diagnostics.spectralLimitingEvents++;
    }
    reBuf[writeOffset + k] = storeRe;
    imBuf[writeOffset + k] = storeIm;

    if (dFrames > 0 && mix > 0.0001) {
      const outRe = dryGain * inRe + mix * delRe;
      const outIm = dryGain * inIm + mix * delIm;
      mag[k] = Math.hypot(outRe, outIm);
      phase[k] = Math.atan2(outIm, outRe);
    }
  }

  slotEpoch[writeFrame] = curEpoch;
  chState.delayWriteFrame = (writeFrame + 1) % maxFrames;
}

export function processDelay(frame, state, parameters, context) {
  if (parameters.syncMode === 'sync' && context && context.transport) {
    const t = context.transport;
    const coeff = state.coefficients;
    if (
      coeff.lastSyncBpm !== t.bpm ||
      coeff.lastSyncDivision !== (parameters.syncDivision || '1/8') ||
      coeff.lastSyncTimeNum !== t.timeSignatureNumerator ||
      coeff.lastSyncTimeDen !== t.timeSignatureDenominator
    ) {
      updateDelayCoefficients(state, parameters, frame.shared, t);
    }
  }
  const numBins = frame.numBins;
  applyDelayChannel(frame.magL, frame.phaseL, numBins, state.persistent.channels[0], state, parameters, context);
  applyDelayChannel(frame.magR, frame.phaseR, numBins, state.persistent.channels[1], state, parameters, context);
}

export function processDelayBypass(_frame, state) {
  // Advance ring & invalidate current slot in O(1) so bypassing ages out stale echoes (M1.4)
  const maxFrames = state.meta.maxDelayFrames;
  for (let c = 0; c < 2; c++) {
    const ch = state.persistent.channels[c];
    ch.delaySlotEpoch[ch.delayWriteFrame] = 0;
    ch.delayWriteFrame = (ch.delayWriteFrame + 1) % maxFrames;
  }
}

export function estimateDelayResources(config) {
  const numBins = (config.fftSize >> 1) + 1;
  const maxDelayFrames = computeMaxDelayFrames(config.sampleRate, config.fftSize, config.overlap);
  const channels = 2;
  const reImPerChannel = maxDelayFrames * numBins * F32;
  const epochPerChannel = maxDelayFrames * U32;
  const persistentBytes = channels * (2 * reImPerChannel + epochPerChannel);
  const coefficientBytes = numBins * I32;
  return {
    moduleId: 'delay',
    persistentBytes,
    scratchBytes: 0,
    coefficientBytes,
    totalBytes: persistentBytes + coefficientBytes,
    maxDelayFrames,
    buffers: [
      { name: 'delayReBuf[2]', classification: 'persistent', dtype: 'Float32Array', length: channels * maxDelayFrames * numBins, bytes: channels * reImPerChannel },
      { name: 'delayImBuf[2]', classification: 'persistent', dtype: 'Float32Array', length: channels * maxDelayFrames * numBins, bytes: channels * reImPerChannel },
      { name: 'delaySlotEpoch[2]', classification: 'persistent', dtype: 'Uint32Array', length: channels * maxDelayFrames, bytes: channels * epochPerChannel },
      { name: 'binDelayFrames', classification: 'coefficients', dtype: 'Int32Array', length: numBins, bytes: coefficientBytes },
    ],
    complexityClass: 'O(N)',
    opsPerFrameEstimate: null,
  };
}

export const delayModule = Object.freeze({
  descriptor: delayDescriptor,
  prepare: prepareDelay,
  reset: resetDelay,
  updateParameters: updateDelayCoefficients,
  process: processDelay,
  processBypass: processDelayBypass,
  estimateResources: estimateDelayResources,
  stepSmoothers: stepDelaySmoothers,
  applyChannel: applyDelayChannel,
  computeMaxDelayFrames,
});
