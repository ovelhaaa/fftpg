/**
 * Pitch & Frequency Shifter Module (id: 'pitch')
 * Phase Vocoder supporting both Laroche & Dolson Rigid Region-of-Influence Identity
 * Phase Locking (phaseLock: true) and Standard Pull Mapping (phaseLock: false),
 * with cold-start continuity guards and frame-level smoothing (M1.6).
 * Pure ES module, zero hot-path allocations.
 */

import { TWO_PI, wrapPhase } from '../core/math.js';
import { MODULE_PARAM_SPECS } from '../registry/parameter-schema.js';
import { SPECTRAL_REPRESENTATIONS } from '../core/spectral-frame.js';
import { STATE_POLICIES } from '../runtime/state-lifecycle.js';

const F32 = Float32Array.BYTES_PER_ELEMENT;
const I32 = Int32Array.BYTES_PER_ELEMENT;
const U8 = Uint8Array.BYTES_PER_ELEMENT;

export const pitchDescriptor = Object.freeze({
  id: 'pitch',
  name: 'Pitch & Freq Shifter',
  shortName: 'Pitch / Freq',
  category: 'pitch-frequency',
  accentColor: '#fb923c',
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
  compilerSuitability: 'needs-care',
  parameters: MODULE_PARAM_SPECS.pitch,
});

function createPitchChannelState(numBins, initialPhaseLock) {
  return {
    prevInPhase: new Float32Array(numBins),
    synthPhase: new Float32Array(numBins),
    hasPrevPitchPhase: false,
    lastPitchPhaseLock: initialPhaseLock,
  };
}

export function preparePitch(config, _shared, parameters) {
  const numBins = (config.fftSize >> 1) + 1;
  const hopSize = config.fftSize / config.overlap;
  const initialPhaseLock = parameters ? Boolean(parameters.phaseLock) : MODULE_PARAM_SPECS.pitch.phaseLock.default;
  return {
    persistent: {
      channels: [
        createPitchChannelState(numBins, initialPhaseLock),
        createPitchChannelState(numBins, initialPhaseLock),
      ],
      smoothedPitchSemitones: parameters ? parameters.pitchSemitones : MODULE_PARAM_SPECS.pitch.pitchSemitones.default,
      smoothedFreqShiftHz: parameters ? parameters.freqShiftHz : MODULE_PARAM_SPECS.pitch.freqShiftHz.default,
    },
    scratch: {
      pvTrueFreq: new Float32Array(numBins),
      pvInPhaseCopy: new Float32Array(numBins),
      pvInMagCopy: new Float32Array(numBins),
      pvOutRe: new Float32Array(numBins),
      pvOutIm: new Float32Array(numBins),
      pvPeakList: new Int32Array(numBins),
      pvPeakAdvanced: new Uint8Array(numBins),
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

export function resetPitch(state, policy = STATE_POLICIES.RESET, parameters = null) {
  if (policy === STATE_POLICIES.PRESERVE) return;
  const phaseLock = parameters ? Boolean(parameters.phaseLock) : true;
  for (let c = 0; c < state.persistent.channels.length; c++) {
    const ch = state.persistent.channels[c];
    ch.prevInPhase.fill(0);
    ch.synthPhase.fill(0);
    ch.hasPrevPitchPhase = false;
    ch.lastPitchPhaseLock = phaseLock;
  }
  if (parameters) {
    state.persistent.smoothedPitchSemitones = parameters.pitchSemitones;
    state.persistent.smoothedFreqShiftHz = parameters.freqShiftHz;
  }
}

export function updatePitchParameters() {
  // No precomputed lookup tables
}

export function stepPitchSmoothers(state, parameters, alpha, snap) {
  if (snap) {
    state.persistent.smoothedPitchSemitones = parameters.pitchSemitones;
    state.persistent.smoothedFreqShiftHz = parameters.freqShiftHz;
    return;
  }
  const b = 1 - alpha;
  state.persistent.smoothedPitchSemitones = state.persistent.smoothedPitchSemitones * alpha + parameters.pitchSemitones * b;
  state.persistent.smoothedFreqShiftHz = state.persistent.smoothedFreqShiftHz * alpha + parameters.freqShiftHz * b;
}

export function applyPitchChannel(mag, phase, numBins, chState, state, parameters, omega, context) {
  const useSmoothed = Boolean(context && context.inStftLoop && context.paramSmoothingEnabled);
  const semi = useSmoothed ? state.persistent.smoothedPitchSemitones : parameters.pitchSemitones;
  const fShiftHz = useSmoothed ? state.persistent.smoothedFreqShiftHz : parameters.freqShiftHz;
  const prevInPhase = chState.prevInPhase;
  const synthPhase = chState.synthPhase;

  // Explicit mode transition handling when phaseLock toggles (M1.6)
  if (chState.lastPitchPhaseLock !== parameters.phaseLock) {
    for (let k = 0; k < numBins; k++) {
      synthPhase[k] = phase[k];
    }
    chState.lastPitchPhaseLock = parameters.phaseLock;
  }

  if (Math.abs(semi) < 0.001 && Math.abs(fShiftHz) < 0.1) {
    for (let k = 0; k < numBins; k++) {
      prevInPhase[k] = phase[k];
      synthPhase[k] = phase[k];
    }
    chState.hasPrevPitchPhase = true;
    return;
  }

  const fftSize = state.meta.fftSize;
  const hopSize = state.meta.hopSize;
  const pitchRatio = Math.pow(2, semi / 12);
  const binShift = fShiftHz / (state.meta.sampleRate / fftSize);
  const invTwoPiHop = fftSize / (TWO_PI * hopSize);
  const twoPiHopOverN = (TWO_PI * hopSize) / fftSize;

  const trueFreq = state.scratch.pvTrueFreq;
  const inPhaseCopy = state.scratch.pvInPhaseCopy;
  const hasPrev = chState.hasPrevPitchPhase;

  if (!hasPrev) {
    // Cold-start safe initialization: avoid invalid phase diff against zero buffer (M1.6)
    for (let k = 0; k < numBins; k++) {
      const ph = phase[k];
      inPhaseCopy[k] = ph;
      prevInPhase[k] = ph;
      synthPhase[k] = ph;
      trueFreq[k] = k;
    }
    chState.hasPrevPitchPhase = true;
  } else {
    for (let k = 0; k < numBins; k++) {
      const ph = phase[k];
      inPhaseCopy[k] = ph;
      let dp = ph - prevInPhase[k];
      prevInPhase[k] = ph;
      dp -= omega[k];
      dp = wrapPhase(dp);
      trueFreq[k] = k + dp * invTwoPiHop;
    }
  }

  const maxBin = numBins - 2;

  if (parameters.phaseLock) {
    // Mode A: Laroche & Dolson Rigid Region-of-Influence Shifting
    const outRe = state.scratch.pvOutRe;
    const outIm = state.scratch.pvOutIm;
    const peakList = state.scratch.pvPeakList;
    const peakAdvanced = state.scratch.pvPeakAdvanced;

    outRe.fill(0);
    outIm.fill(0);
    peakAdvanced.fill(0);

    let peakCount = 0;
    for (let k = 1; k <= maxBin; k++) {
      const m = mag[k];
      if (m > mag[k - 1] && m >= mag[k + 1] && m > 1e-7) {
        peakList[peakCount++] = k;
      }
    }

    for (let pIdx = 0; pIdx < peakCount; pIdx++) {
      const srcPeak = peakList[pIdx];
      const rStart = pIdx === 0 ? 1 : ((peakList[pIdx - 1] + srcPeak) >> 1) + 1;
      const rEnd = pIdx === peakCount - 1 ? maxBin : ((srcPeak + peakList[pIdx + 1]) >> 1);
      const destPeak = Math.round(srcPeak * pitchRatio + binShift);

      if (destPeak < 1 || destPeak > maxBin) continue;

      if (peakAdvanced[destPeak] === 0) {
        if (!hasPrev) {
          synthPhase[destPeak] = inPhaseCopy[srcPeak];
        } else {
          const shiftedPeakFreq = trueFreq[srcPeak] * pitchRatio + binShift;
          synthPhase[destPeak] = wrapPhase(
            synthPhase[destPeak] + shiftedPeakFreq * twoPiHopOverN
          );
        }
        peakAdvanced[destPeak] = 1;
      }

      const theta = synthPhase[destPeak] - inPhaseCopy[srcPeak];
      const shiftOffset = destPeak - srcPeak;

      for (let k = rStart; k <= rEnd; k++) {
        const dest = k + shiftOffset;
        if (dest >= 1 && dest <= maxBin) {
          const m = mag[k];
          if (m > 0) {
            const rotPh = inPhaseCopy[k] + theta;
            outRe[dest] += m * Math.cos(rotPh);
            outIm[dest] += m * Math.sin(rotPh);
          }
        }
      }
    }

    mag[0] = 0;
    phase[0] = 0;
    mag[numBins - 1] = 0;
    phase[numBins - 1] = 0;

    for (let k = 1; k <= maxBin; k++) {
      const r = outRe[k];
      const im = outIm[k];
      const m = Math.hypot(r, im);
      mag[k] = m;
      if (m > 1e-12) {
        const outP = Math.atan2(im, r);
        phase[k] = outP;
        if (peakAdvanced[k] === 0) {
          synthPhase[k] = outP;
        }
      } else {
        phase[k] = 0;
      }
    }
  } else {
    // Mode B: Standard Phase Vocoder with Pull Mapping
    const inMagCopy = state.scratch.pvInMagCopy;
    inMagCopy.set(mag);

    mag[0] = 0;
    phase[0] = 0;
    mag[numBins - 1] = 0;
    phase[numBins - 1] = 0;

    const invPitchRatio = 1 / pitchRatio;

    for (let dest = 1; dest <= maxBin; dest++) {
      const srcPos = (dest - binShift) * invPitchRatio;
      if (srcPos >= 1 && srcPos <= maxBin) {
        const lo = Math.floor(srcPos);
        const hi = lo < maxBin ? lo + 1 : lo;
        const frac = srcPos - lo;
        const oneMinusFrac = 1 - frac;

        const interpMag = inMagCopy[lo] * oneMinusFrac + inMagCopy[hi] * frac;
        if (!hasPrev) {
          synthPhase[dest] = inPhaseCopy[lo];
        } else {
          const interpTrueFreq = trueFreq[lo] * oneMinusFrac + trueFreq[hi] * frac;
          const targetFreq = interpTrueFreq * pitchRatio + binShift;
          synthPhase[dest] = wrapPhase(synthPhase[dest] + targetFreq * twoPiHopOverN);
        }
        mag[dest] = interpMag;
        phase[dest] = synthPhase[dest];
      } else {
        mag[dest] = 0;
        phase[dest] = 0;
      }
    }
  }
}

export function processPitch(frame, state, parameters, context) {
  const numBins = frame.numBins;
  const omega = frame.shared.omega;
  applyPitchChannel(frame.magL, frame.phaseL, numBins, state.persistent.channels[0], state, parameters, omega, context);
  applyPitchChannel(frame.magR, frame.phaseR, numBins, state.persistent.channels[1], state, parameters, omega, context);
}

export function processPitchBypass(frame, state, parameters) {
  const numBins = frame.numBins;
  const pArrs = [frame.phaseL, frame.phaseR];
  for (let c = 0; c < 2; c++) {
    const ch = state.persistent.channels[c];
    const pArr = pArrs[c];
    const prevIn = ch.prevInPhase;
    const synth = ch.synthPhase;
    for (let k = 0; k < numBins; k++) {
      const ph = pArr[k];
      prevIn[k] = ph;
      synth[k] = ph;
    }
    ch.hasPrevPitchPhase = true;
    ch.lastPitchPhaseLock = parameters.phaseLock;
  }
}

export function estimatePitchResources(config) {
  const numBins = (config.fftSize >> 1) + 1;
  const channels = 2;
  const f32Buf = numBins * F32;
  const i32Buf = numBins * I32;
  const u8Buf = numBins * U8;
  const persistentBytes = channels * 2 * f32Buf; // prevInPhase + synthPhase per channel
  const scratchBytes = 5 * f32Buf + i32Buf + u8Buf; // pvTrueFreq, pvInPhaseCopy, pvInMagCopy, pvOutRe, pvOutIm, pvPeakList, pvPeakAdvanced
  return {
    moduleId: 'pitch',
    persistentBytes,
    scratchBytes,
    coefficientBytes: 0,
    totalBytes: persistentBytes + scratchBytes,
    buffers: [
      { name: 'prevInPhase[2]', classification: 'persistent', dtype: 'Float32Array', length: channels * numBins, bytes: channels * f32Buf },
      { name: 'synthPhase[2]', classification: 'persistent', dtype: 'Float32Array', length: channels * numBins, bytes: channels * f32Buf },
      { name: 'pvTrueFreq', classification: 'scratch', dtype: 'Float32Array', length: numBins, bytes: f32Buf },
      { name: 'pvInPhaseCopy', classification: 'scratch', dtype: 'Float32Array', length: numBins, bytes: f32Buf },
      { name: 'pvInMagCopy', classification: 'scratch', dtype: 'Float32Array', length: numBins, bytes: f32Buf },
      { name: 'pvOutRe', classification: 'scratch', dtype: 'Float32Array', length: numBins, bytes: f32Buf },
      { name: 'pvOutIm', classification: 'scratch', dtype: 'Float32Array', length: numBins, bytes: f32Buf },
      { name: 'pvPeakList', classification: 'scratch', dtype: 'Int32Array', length: numBins, bytes: i32Buf },
      { name: 'pvPeakAdvanced', classification: 'scratch', dtype: 'Uint8Array', length: numBins, bytes: u8Buf },
    ],
    complexityClass: 'O(N)',
    opsPerFrameEstimate: null,
  };
}

export const pitchModule = Object.freeze({
  descriptor: pitchDescriptor,
  prepare: preparePitch,
  reset: resetPitch,
  updateParameters: updatePitchParameters,
  process: processPitch,
  processBypass: processPitchBypass,
  estimateResources: estimatePitchResources,
  stepSmoothers: stepPitchSmoothers,
  applyChannel: applyPitchChannel,
});
