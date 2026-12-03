/**
 * Shared Spectral Decay & T60 Primitives (M5 Part E)
 *
 * Canonical mathematical conventions:
 * - Amplitude T60 decay per STFT hop:
 *     rho_amp = exp(-ln(1000) * H / (sampleRate * T60))
 *   After T60 seconds (T60 * sampleRate / H hops), amplitude drops by 1/1000 (-60 dB).
 * - Energy T60 decay per STFT hop:
 *     rho_energy = rho_amp^2 = exp(-2 * ln(1000) * H / (sampleRate * T60))
 * - Frequency-dependent damping smoothly shortens high-frequency T60 using a
 *   log-frequency normalized curve, while optional low-frequency scaling adjusts
 *   bass T60 independently.
 *
 * Pure ES module, zero heap allocations in hot-path helpers.
 * Prepared for future C/C++ (CMSIS-DSP) porting.
 */

import { clamp } from './math.js';

export const LN_1000 = Math.log(1000); // ~6.907755278982137

/**
 * Computes exact per-hop amplitude retention coefficient rho in (0, 1] for target T60 (seconds).
 *
 * @param {number} t60Sec
 * @param {number} hopSec
 * @returns {number}
 */
export function t60ToHopDecay(t60Sec, hopSec) {
  if (!Number.isFinite(t60Sec) || t60Sec <= 0 || !Number.isFinite(hopSec) || hopSec <= 0) {
    return 0;
  }
  const rho = Math.exp((-LN_1000 * hopSec) / t60Sec);
  return rho > 1.0 ? 1.0 : rho < 0.0 ? 0.0 : rho;
}

/**
 * Computes exact per-hop energy retention coefficient rho^2 in (0, 1] for target T60 (seconds).
 *
 * @param {number} t60Sec
 * @param {number} hopSec
 * @returns {number}
 */
export function t60ToHopEnergyDecay(t60Sec, hopSec) {
  const r = t60ToHopDecay(t60Sec, hopSec);
  return r * r;
}

/**
 * Fills per-bin amplitude (and optional energy) decay tables with frequency-dependent
 * high-frequency damping and optional low-frequency decay scaling.
 *
 * @param {number} numBins
 * @param {number} fftSize
 * @param {number} sampleRate
 * @param {number} hopSize
 * @param {number} baseT60        Global T60 in seconds (> 0)
 * @param {number} damping        High-frequency damping in [0, 1] (0 = flat T60 across spectrum)
 * @param {number} lowDecayScale  Low-frequency T60 multiplier (default 1.0, e.g. 0.4..1.5)
 * @param {Float32Array} outAmpDecay
 * @param {Float32Array | null} [outEnergyDecay=null]
 */
export function buildFrequencyDecayTable(
  numBins,
  fftSize,
  sampleRate,
  hopSize,
  baseT60,
  damping,
  lowDecayScale,
  outAmpDecay,
  outEnergyDecay = null
) {
  const hopSec = hopSize / sampleRate;
  const binHz = sampleRate / fftSize;
  const safeT60 = Math.max(0.02, baseT60);
  const safeDamp = clamp(damping, 0, 1);
  const safeLow = clamp(lowDecayScale, 0.25, 2.0);

  const logMin = Math.log2(80);
  const logMax = Math.log2(Math.min(18000, sampleRate * 0.48));
  const logSpan = Math.max(1.0, logMax - logMin);

  for (let k = 0; k < numBins; k++) {
    const freq = Math.max(40, k * binHz);
    const normF = clamp((Math.log2(freq) - logMin) / logSpan, 0, 1);
    // Low-frequency shaping smoothly blends toward 1.0 above ~350 Hz
    const lowWeight = 1.0 - clamp(normF * 3.0, 0, 1);
    const lowMul = 1.0 + (safeLow - 1.0) * lowWeight * lowWeight;
    // High-frequency damping smoothly reduces T60 toward 12% of baseT60 at Nyquist
    const highMul = 1.0 - safeDamp * 0.88 * normF * normF;
    const effT60 = Math.max(0.03, safeT60 * lowMul * highMul);
    const amp = t60ToHopDecay(effT60, hopSec);
    outAmpDecay[k] = amp;
    if (outEnergyDecay) {
      outEnergyDecay[k] = amp * amp;
    }
  }
}

/**
 * Computes unilateral Parseval energy of a single-channel complex spectrum (re, im):
 *   E = |Z[0]|^2 + 2 * sum_{k=1}^{K-2} |Z[k]|^2 + |Z[K-1]|^2
 */
export function computeComplexSpectralEnergy(re, im, numBins, offset = 0) {
  if (numBins <= 0) return 0;
  let sum = re[offset] * re[offset] + im[offset] * im[offset];
  const last = numBins - 1;
  for (let k = 1; k < last; k++) {
    const idx = offset + k;
    sum += 2.0 * (re[idx] * re[idx] + im[idx] * im[idx]);
  }
  if (last > 0) {
    const end = offset + last;
    sum += re[end] * re[end] + im[end] * im[end];
  }
  return sum;
}

/**
 * Computes stereo-linked unilateral Parseval energy across two complex channels.
 */
export function computeStereoComplexEnergy(reL, imL, reR, imR, numBins, offset = 0) {
  return 0.5 * (
    computeComplexSpectralEnergy(reL, imL, numBins, offset) +
    computeComplexSpectralEnergy(reR, imR, numBins, offset)
  );
}

/**
 * Enforces a strict, stereo-linked internal energy ceiling on a stereo complex state,
 * guaranteeing boundedness independent of the master limiter.
 * Returns the applied scale factor (<= 1.0).
 */
export function limitStereoComplexEnergy(reL, imL, reR, imR, numBins, maxEnergy, offset = 0) {
  const energy = computeStereoComplexEnergy(reL, imL, reR, imR, numBins, offset);
  if (energy <= maxEnergy || energy <= 1e-12) return 1.0;
  const scale = Math.sqrt(maxEnergy / energy);
  for (let k = 0; k < numBins; k++) {
    const idx = offset + k;
    reL[idx] *= scale;
    imL[idx] *= scale;
    reR[idx] *= scale;
    imR[idx] *= scale;
  }
  return scale;
}
