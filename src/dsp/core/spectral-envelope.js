/**
 * Shared O(K) Spectral Envelope & Local Reference Primitives (M3)
 *
 * Provides:
 * - Logarithmic band spectral envelope extraction (zero extra FFTs, O(K))
 * - Bidirectional exponential local spectral reference (O(K), octave-scaled across FFT sizes)
 * - Regularized residual separation (A[k] = E[k] * R[k])
 *
 * Pure ES module, zero DOM/Web Audio/Node dependencies, zero hot-path allocations.
 */

import { clamp } from './math.js';

export const MAX_ENV_BANDS = 64;

/**
 * Precomputes logarithmic band mapping tables for envelope extraction.
 * All returned arrays are allocated during prepare/updateParameters, never in process().
 */
export function createEnvelopeBandTable(numBins) {
  return {
    numBands: 24,
    binToBand: new Int32Array(numBins),
    binPos: new Float32Array(numBins),
    bandCounts: new Int32Array(MAX_ENV_BANDS),
  };
}

/**
 * Updates pre-allocated logarithmic band mapping table for a given band count (8..64).
 */
export function updateEnvelopeBandTable(table, numBins, fftSize, sampleRate, numBands) {
  const bands = clamp(Math.round(numBands) || 24, 6, MAX_ENV_BANDS);
  table.numBands = bands;

  const binToBand = table.binToBand;
  const binPos = table.binPos;
  const bandCounts = table.bandCounts;
  bandCounts.fill(0);

  const binHz = sampleRate / fftSize;
  const minHz = 40;
  const maxHz = Math.min(18000, sampleRate * 0.48);
  const logMin = Math.log2(minHz);
  const logMax = Math.log2(Math.max(minHz * 2, maxHz));
  const logSpan = logMax - logMin;
  const maxBand = bands - 1;

  binToBand[0] = 0;
  binPos[0] = 0;
  bandCounts[0] = 1;

  for (let k = 1; k < numBins; k++) {
    const freq = clamp(k * binHz, minHz, maxHz);
    const norm = (Math.log2(freq) - logMin) / logSpan;
    const pos = clamp(norm * maxBand, 0, maxBand);
    const b = clamp(Math.round(pos), 0, maxBand);
    binPos[k] = pos;
    binToBand[k] = b;
    bandCounts[b]++;
  }
}

/**
 * Extracts a smooth O(K) spectral envelope using RMS energy per log-spaced band,
 * fills sparse low-frequency bands via nearest neighbor, applies optional 3-tap
 * binomial smoothing passes across bands, and linearly interpolates back to bins.
 *
 * Zero heap allocations.
 */
export function extractLogBandEnvelope(
  mag,
  numBins,
  table,
  bandScratchA,
  bandScratchB,
  outEnv,
  smoothPasses = 1
) {
  const bands = table.numBands;
  const binToBand = table.binToBand;
  const binPos = table.binPos;
  const bandCounts = table.bandCounts;

  for (let b = 0; b < bands; b++) {
    bandScratchA[b] = 0;
  }

  for (let k = 0; k < numBins; k++) {
    const m = mag[k];
    bandScratchA[binToBand[k]] += m * m;
  }

  for (let b = 0; b < bands; b++) {
    const cnt = bandCounts[b];
    if (cnt > 0) {
      bandScratchA[b] = Math.sqrt(bandScratchA[b] / cnt);
    }
  }

  // Fill empty low-frequency bands from nearest populated neighbor
  let lastVal = 0;
  for (let b = 0; b < bands; b++) {
    if (bandCounts[b] > 0) {
      lastVal = bandScratchA[b];
    } else {
      bandScratchA[b] = lastVal;
    }
  }
  let nextVal = lastVal;
  for (let b = bands - 1; b >= 0; b--) {
    if (bandCounts[b] > 0) {
      nextVal = bandScratchA[b];
    } else if (bandScratchA[b] === 0) {
      bandScratchA[b] = nextVal;
    }
  }

  // Optional 3-tap binomial smoothing passes across bands
  let src = bandScratchA;
  let dst = bandScratchB;
  const passes = clamp(Math.round(smoothPasses) || 0, 0, 6);
  for (let p = 0; p < passes; p++) {
    dst[0] = 0.75 * src[0] + 0.25 * src[bands > 1 ? 1 : 0];
    for (let b = 1; b < bands - 1; b++) {
      dst[b] = 0.25 * src[b - 1] + 0.5 * src[b] + 0.25 * src[b + 1];
    }
    dst[bands - 1] = 0.25 * src[bands > 1 ? bands - 2 : 0] + 0.75 * src[bands - 1];
    const tmp = src;
    src = dst;
    dst = tmp;
  }

  // Interpolate smoothly back to per-bin envelope
  const maxBand = bands - 1;
  for (let k = 0; k < numBins; k++) {
    const pos = binPos[k];
    const lo = Math.floor(pos);
    const hi = lo < maxBand ? lo + 1 : maxBand;
    const frac = pos - lo;
    outEnv[k] = src[lo] * (1.0 - frac) + src[hi] * frac;
  }
}

/**
 * Precomputes per-bin exponential smoothing coefficients for an O(K) bidirectional
 * local spectral reference whose smoothing radius scales naturally in octaves
 * across different FFT sizes (512..4096) and sample rates (44.1..96 kHz).
 */
export function buildOctaveSmoothCoeffs(numBins, fftSize, sampleRate, widthOctaves, outAlpha) {
  const wOct = clamp(widthOctaves, 0.08, 2.5);
  const binHz = sampleRate / fftSize;
  const ratioMinusOne = Math.pow(2.0, wOct * 0.5) - 1.0;

  outAlpha[0] = 0.5;
  for (let k = 1; k < numBins; k++) {
    const freq = k * binHz;
    // Radius in bins corresponding to half-octave width around freq, minimum 1.5 bins
    const radiusBins = Math.max(1.5, (freq * ratioMinusOne) / binHz);
    outAlpha[k] = Math.exp(-1.0 / radiusBins);
  }
}

/**
 * O(K) zero-phase bidirectional exponential smoothing in frequency.
 * Computes E[k] = 0.5 * (forward[k] + backward[k]) in log-power or linear magnitude space.
 * Zero heap allocations.
 */
export function extractLocalSpectralReference(mag, numBins, alphaTable, scratchFwd, outRef) {
  if (numBins <= 0) return;

  // Forward pass
  let acc = mag[0];
  scratchFwd[0] = acc;
  for (let k = 1; k < numBins; k++) {
    const a = alphaTable[k];
    acc = a * acc + (1.0 - a) * mag[k];
    scratchFwd[k] = acc;
  }

  // Backward pass + symmetric average
  acc = mag[numBins - 1];
  outRef[numBins - 1] = 0.5 * (scratchFwd[numBins - 1] + acc);
  for (let k = numBins - 2; k >= 0; k--) {
    const a = alphaTable[k];
    acc = a * acc + (1.0 - a) * mag[k];
    outRef[k] = 0.5 * (scratchFwd[k] + acc);
  }
}

/**
 * Computes regularized spectral residual R[k] = mag[k] / max(env[k], floorAbs)
 * clamped to [0, maxResidual].
 */
export function computeSpectralResidual(mag, env, outResidual, numBins, floorAbs, maxResidual = 8.0) {
  const safeFloor = floorAbs > 1e-12 ? floorAbs : 1e-12;
  const cap = maxResidual > 0 ? maxResidual : 8.0;
  for (let k = 0; k < numBins; k++) {
    const e = env[k];
    if (e <= safeFloor && mag[k] <= safeFloor) {
      outResidual[k] = 1.0;
    } else {
      const denom = e > safeFloor ? e : safeFloor;
      const r = mag[k] / denom;
      outResidual[k] = r > cap ? cap : r < 0 ? 0 : r;
    }
  }
}
