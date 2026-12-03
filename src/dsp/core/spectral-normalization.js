/**
 * Shared Spectral Normalization & Numeric Safety Primitives (M3)
 *
 * Pure ES module, zero DOM/Web Audio/Node dependencies, zero hot-path allocations.
 * Designed for direct 1:1 translation to C/C++ (CMSIS-DSP).
 */

import { clamp, softLimitMagnitude } from './math.js';

/**
 * Returns the peak finite non-negative magnitude across bins [0 .. numBins-1].
 */
export function computeSpectralPeak(mag, numBins) {
  let peak = 0;
  for (let k = 0; k < numBins; k++) {
    const m = mag[k];
    if (m > peak) peak = m;
  }
  return Number.isFinite(peak) ? peak : 0;
}

/**
 * Computes unilateral Parseval-consistent spectral energy:
 *   E = mag[0]^2 + 2 * sum_{k=1}^{K-2} mag[k]^2 + mag[K-1]^2
 * Proper DC (k=0) and Nyquist (k=numBins-1) weighting for real-signal half-spectra.
 */
export function computeSpectralEnergy(mag, numBins) {
  if (numBins <= 0) return 0;
  const m0 = mag[0];
  let sum = m0 * m0;
  const last = numBins - 1;
  for (let k = 1; k < last; k++) {
    const m = mag[k];
    sum += 2.0 * m * m;
  }
  if (last > 0) {
    const mN = mag[last];
    sum += mN * mN;
  }
  return Number.isFinite(sum) ? sum : 0;
}

/**
 * Stereo-linked mean unilateral spectral energy across L and R channels.
 */
export function computeStereoSpectralEnergy(magL, magR, numBins) {
  return 0.5 * (computeSpectralEnergy(magL, numBins) + computeSpectralEnergy(magR, numBins));
}

/**
 * Stereo-linked unilateral spectral energy weighted by a frequency-range mask w[k] in [0, 1].
 * Ensures Output Energy Compensation measures only the processed frequency region.
 */
export function computeMaskedStereoSpectralEnergy(magL, magR, mask, numBins) {
  if (numBins <= 0) return 0;
  const w0 = mask[0];
  let sumL = w0 * magL[0] * magL[0];
  let sumR = w0 * magR[0] * magR[0];
  const last = numBins - 1;
  for (let k = 1; k < last; k++) {
    const w = mask[k];
    if (w <= 0) continue;
    const mL = magL[k];
    const mR = magR[k];
    sumL += 2.0 * w * mL * mL;
    sumR += 2.0 * w * mR * mR;
  }
  if (last > 0) {
    const wN = mask[last];
    sumL += wN * magL[last] * magL[last];
    sumR += wN * magR[last] * magR[last];
  }
  const mean = 0.5 * (sumL + sumR);
  return Number.isFinite(mean) ? mean : 0;
}

/**
 * Unilateral spectral RMS derived from Parseval-consistent energy.
 */
export function computeSpectralRms(mag, numBins) {
  if (numBins <= 1) return numBins === 1 ? Math.abs(mag[0]) : 0;
  const fftN = (numBins - 1) * 2;
  const energy = computeSpectralEnergy(mag, numBins);
  return Math.sqrt(energy / fftN);
}

/**
 * Computes a bounded scalar gain factor to align source B to reference A
 * without amplifying silence or exceeding maxGain.
 *
 * Modes:
 * - 'raw'        : returns bGain directly
 * - 'peakMatch'  : aligns peak(B) to peak(A) * bGain
 * - 'energyMatch': aligns sqrt(energy(B)) to sqrt(energy(A)) * bGain
 *
 * When B is below floorAbs, returns 0 so silence is never boosted into noise.
 */
export function computeSourceAlignmentGain(
  mode,
  magAL,
  magAR,
  magB,
  numBins,
  bGain,
  floorAbs,
  maxGain
) {
  if (mode === 'raw') {
    return bGain;
  }

  const safeFloor = floorAbs > 1e-12 ? floorAbs : 1e-12;
  const cap = maxGain > 0 ? maxGain : 8.0;

  if (mode === 'peakMatch') {
    const peakAL = computeSpectralPeak(magAL, numBins);
    const peakAR = magAR ? computeSpectralPeak(magAR, numBins) : peakAL;
    const peakA = peakAL > peakAR ? peakAL : peakAR;
    const peakB = computeSpectralPeak(magB, numBins);
    if (peakB <= safeFloor || peakA <= safeFloor) {
      return 0;
    }
    return clamp((peakA / peakB) * bGain, 0, cap);
  }

  if (mode === 'energyMatch') {
    const energyA = magAR
      ? computeStereoSpectralEnergy(magAL, magAR, numBins)
      : computeSpectralEnergy(magAL, numBins);
    const energyB = computeSpectralEnergy(magB, numBins);
    const floorE = safeFloor * safeFloor;
    if (energyB <= floorE || energyA <= floorE) {
      return 0;
    }
    return clamp(Math.sqrt(energyA / energyB) * bGain, 0, cap);
  }

  return bGain;
}

/**
 * Normalizes magnitude array `mag` into a bounded [0, 1] spectral mask in `outMask`.
 * - If `envOrNull` is provided, uses envelope-relative normalization:
 *     mask[k] = clamp(mag[k] * bGain / max(env[k], peakFloor), 0, 1)
 * - Otherwise uses peak-relative normalization:
 *     mask[k] = clamp(mag[k] * bGain / max(peak, floorAbs), 0, 1)
 * When peak <= floorAbs (silent source), produces an all-zero mask cleanly.
 */
export function normalizeToMask01(mag, outMask, numBins, bGain, floorAbs, envOrNull = null) {
  const safeFloor = floorAbs > 1e-12 ? floorAbs : 1e-12;
  const peak = computeSpectralPeak(mag, numBins);
  if (peak <= safeFloor) {
    for (let k = 0; k < numBins; k++) outMask[k] = 0;
    return 0;
  }

  if (envOrNull) {
    const envFloor = Math.max(safeFloor, peak * 0.02);
    for (let k = 0; k < numBins; k++) {
      const denom = envOrNull[k] > envFloor ? envOrNull[k] : envFloor;
      outMask[k] = clamp((mag[k] * bGain) / (denom * 2.0), 0, 1);
    }
  } else {
    const invPeak = bGain / peak;
    for (let k = 0; k < numBins; k++) {
      outMask[k] = clamp(mag[k] * invPeak, 0, 1);
    }
  }
  return peak;
}

/**
 * Computes optional bounded Output Energy Compensation gain.
 * - Never amplifies silence (returns 1.0 when input or output energy is below floor).
 * - Clamps gain to [1/maxGain, maxGain].
 */
export function computeOutputCompensationGain(inEnergy, outEnergy, floorEnergy, maxGain) {
  const safeFloor = floorEnergy > 1e-18 ? floorEnergy : 1e-18;
  if (inEnergy <= safeFloor || outEnergy <= safeFloor) {
    return 1.0;
  }
  const cap = maxGain > 1.0 ? maxGain : 4.0;
  const raw = Math.sqrt(inEnergy / outEnergy);
  return clamp(raw, 1.0 / cap, cap);
}

/**
 * Sanitizes and radially soft-limits a spectral magnitude bin.
 */
export function clampSafeMagnitude(val, knee, ceiling, diagnostics = null) {
  if (!Number.isFinite(val) || val <= 0) {
    if (!Number.isFinite(val) && diagnostics) diagnostics.nonFiniteSpectral++;
    return 0;
  }
  if (val > knee) {
    if (diagnostics) diagnostics.spectralLimitingEvents++;
    return softLimitMagnitude(val, knee, ceiling);
  }
  return val;
}
