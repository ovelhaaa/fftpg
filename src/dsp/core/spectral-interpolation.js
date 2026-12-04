/**
 * Shared Spectral Interpolation, Phase Blending & Frequency-Range Primitives (M3)
 *
 * Pure ES module, zero DOM/Web Audio/Node dependencies, zero hot-path allocations.
 * Designed for direct 1:1 translation to C/C++ (CMSIS-DSP).
 */

import { clamp, wrapPhase } from './math.js';

/**
 * Linear magnitude interpolation with exact endpoint preservation.
 */
export function lerpMag(a, b, t) {
  if (t <= 0) return a;
  if (t >= 1) return b;
  return (1.0 - t) * a + t * b;
}

/**
 * Logarithmic (geometric) magnitude interpolation:
 *   exp((1 - t) * log(max(a, eps)) + t * log(max(b, eps)))
 *
 * Safeguards:
 * - Exact endpoints at t <= 0 (returns a) and t >= 1 (returns b).
 * - When both a and b are below floorAbs, returns 0 (zero artificial epsilon floor noise).
 */
export function logLerpMag(a, b, t, floorAbs) {
  if (t <= 0) return a;
  if (t >= 1) return b;
  const eps = floorAbs > 1e-12 ? floorAbs : 1e-12;
  if (a <= eps && b <= eps) return 0;
  const sa = a > eps ? a : eps;
  const sb = b > eps ? b : eps;
  const res = Math.exp((1.0 - t) * Math.log(sa) + t * Math.log(sb));
  // Smoothly suppress floor leakage when interpolating toward a silent bin
  if (res <= eps * 1.0001) return 0;
  return res;
}

/**
 * Power-domain magnitude interpolation:
 *   sqrt((1 - t) * a^2 + t * b^2)
 */
export function powerLerpMag(a, b, t) {
  if (t <= 0) return a;
  if (t >= 1) return b;
  return Math.sqrt((1.0 - t) * a * a + t * b * b);
}

/**
 * Complex linear interpolation from polar inputs (mA, pA) and (mB, pB).
 * Writes [magOut, phaseOut] into caller-provided pre-allocated 2-element Float32Array `outPair`.
 */
export function complexLerpPolar(mA, pA, mB, pB, t, outPair) {
  if (t <= 0) {
    outPair[0] = mA;
    outPair[1] = pA;
    return;
  }
  if (t >= 1) {
    outPair[0] = mB;
    outPair[1] = pB;
    return;
  }
  const oneMinusT = 1.0 - t;
  const re = oneMinusT * mA * Math.cos(pA) + t * mB * Math.cos(pB);
  const im = oneMinusT * mA * Math.sin(pA) + t * mB * Math.sin(pB);
  const m = Math.hypot(re, im);
  outPair[0] = Number.isFinite(m) ? m : 0;
  outPair[1] = m > 1e-12 && Number.isFinite(re) && Number.isFinite(im) ? Math.atan2(im, re) : pA;
}

/**
 * Shortest-arc circular phase interpolation across +/-pi boundary.
 */
export function blendPhaseCircular(pA, pB, t) {
  if (t <= 0) return pA;
  if (t >= 1) return pB;
  const diff = wrapPhase(pB - pA);
  return wrapPhase(pA + t * diff);
}

/**
 * Energy-weighted circular phase blend (M3 Sec 22).
 *
 * Weights each source's angular contribution by (1-t)*mA vs t*mB so a near-silent
 * source with undefined phase never corrupts the active source's phase.
 * Uses unit-phasor vector sum weighted by effective magnitudes:
 *   z = (1 - t) * mA * exp(j*pA) + t * mB * exp(j*pB)
 *   phaseOut = atan2(Im(z), Re(z))
 * Falls back cleanly to pA if total weighted energy is below floorAbs.
 */
export function blendPhaseEnergyWeighted(pA, pB, mA, mB, t, floorAbs) {
  if (t <= 0) return pA;
  if (t >= 1) return pB;
  const eps = floorAbs > 1e-12 ? floorAbs : 1e-12;
  const wA = (1.0 - t) * (mA > eps ? mA : 0);
  const wB = t * (mB > eps ? mB : 0);
  const total = wA + wB;
  if (total <= eps) return pA;
  if (wA <= eps) return pB;
  if (wB <= eps) return pA;

  const re = wA * Math.cos(pA) + wB * Math.cos(pB);
  const im = wA * Math.sin(pA) + wB * Math.sin(pB);
  const norm = Math.hypot(re, im);
  if (norm <= eps * 0.5) {
    // Exact antipodal cancellation: fall back to circular blend
    return blendPhaseCircular(pA, pB, t);
  }
  return Math.atan2(im, re);
}

/**
 * Precomputes a smooth [0, 1] raised-cosine frequency-range mask in `outMask`.
 * - Bins strictly inside [freqMin, freqMax] have weight 1.0.
 * - Smooth raised-cosine skirts of `transitionOctaves` octaves outside the bounds.
 * - Full-band shortcut (freqMin <= 20 && freqMax >= 20000) fills 1.0 directly.
 *
 * Zero hot-path conditionals when applied as:
 *   effAmount = amount * freqMask[k]
 */
export function buildFreqRangeMask(
  numBins,
  fftSize,
  sampleRate,
  freqMin,
  freqMax,
  outMask,
  transitionOctaves = 0.25
) {
  const fMin = clamp(Number(freqMin) || 20, 20, 20000);
  const fMax = clamp(Number(freqMax) || 20000, fMin, 20000);

  if (fMin <= 20.5 && fMax >= 19999.5) {
    outMask.fill(1.0);
    return true; // full-band
  }

  const binHz = sampleRate / fftSize;
  const trans = clamp(transitionOctaves, 0.05, 1.0);
  const logMin = Math.log2(fMin);
  const logMax = Math.log2(Math.max(fMin + 1, fMax));

  outMask[0] = fMin <= 20.5 ? 1.0 : 0.0;
  for (let k = 1; k < numBins; k++) {
    const freq = k * binHz;
    if (freq >= fMin && freq <= fMax) {
      outMask[k] = 1.0;
    } else if (freq < fMin) {
      const logF = Math.log2(Math.max(1, freq));
      const d = (logMin - logF) / trans;
      if (d >= 1.0) {
        outMask[k] = 0.0;
      } else {
        outMask[k] = 0.5 * (1.0 + Math.cos(Math.PI * d));
      }
    } else {
      const logF = Math.log2(freq);
      const d = (logF - logMax) / trans;
      if (d >= 1.0) {
        outMask[k] = 0.0;
      } else {
        outMask[k] = 0.5 * (1.0 + Math.cos(Math.PI * d));
      }
    }
  }
  return false;
}
