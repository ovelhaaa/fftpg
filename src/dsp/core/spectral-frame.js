/**
 * Spectral Frame Context — Reusable Zero-Allocation Frame Representation (M2 Sec 12)
 *
 * Pre-allocated once during prepare/configure and mutated in-place per STFT hop.
 * Supports polar (mag/phase) and cartesian (re/im) descriptors without forcing
 * redundant conversions per module, and carries synchronized stereo + sidechain data.
 */

import { TWO_PI, NUM_BANDS, buildLogBandMap } from './math.js';

export const SPECTRAL_REPRESENTATIONS = Object.freeze({
  POLAR: 'polar',
  CARTESIAN: 'cartesian',
  EITHER: 'either',
});

/**
 * Allocates a single reusable stereo + sidechain SpectralFrameContext for the given STFT config.
 * Zero allocations happen during per-frame execution; only mutable scalar fields (frameIndex,
 * sidechain.valid, sidechain.connected) are updated in place.
 */
export function createSpectralFrameContext(config) {
  const sampleRate = config.sampleRate;
  const fftSize = config.fftSize;
  const overlap = config.overlap;
  const hopSize = fftSize / overlap;
  const numBins = (fftSize >> 1) + 1;
  const coherentGain = config.coherentGain;

  const omega = new Float32Array(numBins);
  for (let k = 0; k < numBins; k++) {
    omega[k] = (TWO_PI * k * hopSize) / fftSize;
  }

  const bandMap = buildLogBandMap(fftSize, sampleRate, NUM_BANDS);

  const magL = new Float32Array(numBins);
  const phaseL = new Float32Array(numBins);
  const magR = new Float32Array(numBins);
  const phaseR = new Float32Array(numBins);
  const scMag = new Float32Array(numBins);
  const scPhase = new Float32Array(numBins);

  return {
    sampleRate,
    fftSize,
    hopSize,
    overlap,
    windowType: config.windowType,
    numBins,
    coherentGain,
    frameIndex: 0,
    representation: SPECTRAL_REPRESENTATIONS.POLAR,
    channels: [
      { index: 0, mag: magL, phase: phaseL },
      { index: 1, mag: magR, phase: phaseR },
    ],
    // Direct flat aliases for hot-path access without extra indirection
    magL,
    phaseL,
    magR,
    phaseR,
    sidechain: {
      required: false,
      connected: false,
      valid: false,
      silent: true,
      frameIndex: -1,
      mag: scMag,
      phase: scPhase,
    },
    // Shared immutable per-configuration analysis tables (deduplicated in Resource Model)
    shared: {
      omega,
      binBandLow: bandMap.binBandLow,
      binBandHigh: bandMap.binBandHigh,
      binBandFrac: bandMap.binBandFrac,
    },
  };
}

export function resetSpectralFrameBuffers(frame) {
  frame.frameIndex = 0;
  frame.magL.fill(0);
  frame.phaseL.fill(0);
  frame.magR.fill(0);
  frame.phaseR.fill(0);
  frame.sidechain.mag.fill(0);
  frame.sidechain.phase.fill(0);
  frame.sidechain.required = false;
  frame.sidechain.connected = false;
  frame.sidechain.valid = false;
  frame.sidechain.silent = true;
  frame.sidechain.frameIndex = -1;
}
