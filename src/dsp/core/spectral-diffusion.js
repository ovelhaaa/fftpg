/**
 * Shared Spectral Diffusion Primitives (M5 Part A & E)
 *
 * Implements exact unilateral Parseval energy-conserving and magnitude-conserving
 * 3-point stencil diffusion operators with proper DC (k=0) and Nyquist (k=K-1)
 * boundary flux balance.
 *
 * Unilateral real-signal energy:
 *   E = E[0] + 2 * sum_{k=1}^{K-2} E[k] + E[K-1]
 *
 * For diffusion coefficient d in [0, 1]:
 *   E_new[0]     = (1 - d) * E[0] + d * E[1]
 *   E_new[k]     = (1 - d) * E[k] + (d / 2) * (E[k - 1] + E[k + 1])   for 1 <= k <= K-2
 *   E_new[K - 1] = (1 - d) * E[K - 1] + d * E[K - 2]
 *
 * Exact conservation proof:
 *   Column sums weighted by w = [1, 2, ..., 2, 1]:
 *   - col 0:   1*(1-d) + 2*(d/2) = 1 = w[0]
 *   - col 1:   1*d + 2*(1-d) + 2*(d/2) = 2 = w[1]
 *   - col k:   2*(d/2) + 2*(1-d) + 2*(d/2) = 2 = w[k]
 *   - col K-2: 2*(d/2) + 2*(1-d) + 1*d = 2 = w[K-2]
 *   - col K-1: 2*(d/2) + 1*(1-d) = 1 = w[K-1]
 *   Furthermore, a constant spectrum E[k] = C is an exact fixed point.
 *
 * Pure ES module, zero heap allocations. Prepared for future C/C++ (CMSIS-DSP) porting.
 */

/**
 * Applies order-independent, exact unilateral-energy-conserving diffusion in-place
 * to a magnitude array `mag` using pre-allocated `scratch` (length >= numBins).
 *
 * @param {Float32Array} mag
 * @param {Float32Array} scratch
 * @param {number} numBins
 * @param {number} diffStep  Diffusion coefficient in [0, 1]
 */
export function diffuseMagnitudeEnergyConservative(mag, scratch, numBins, diffStep) {
  if (numBins < 3 || diffStep <= 0) return;
  const d = diffStep > 1.0 ? 1.0 : diffStep;
  const keep = 1.0 - d;
  const halfD = 0.5 * d;
  const last = numBins - 1;

  // Boundary k = 0 (weight 1 <-> bin 1 weight 2)
  const e0 = mag[0] * mag[0];
  const e1 = mag[1] * mag[1];
  scratch[0] = keep * e0 + d * e1;

  // Interior bins 1 .. K-2
  for (let k = 1; k < last; k++) {
    const eC = mag[k] * mag[k];
    const eL = mag[k - 1] * mag[k - 1];
    const eR = mag[k + 1] * mag[k + 1];
    scratch[k] = keep * eC + halfD * (eL + eR);
  }

  // Boundary k = K-1 (weight 1 <-> bin K-2 weight 2)
  const eLast = mag[last] * mag[last];
  const ePrev = mag[last - 1] * mag[last - 1];
  scratch[last] = keep * eLast + d * ePrev;

  for (let k = 0; k < numBins; k++) {
    const e = scratch[k];
    mag[k] = e > 0 ? Math.sqrt(e) : 0;
  }
}

/**
 * Applies order-independent, exact unilateral-sum-conserving diffusion in-place
 * to a non-negative scalar array (e.g. energy or magnitude) using `scratch`.
 *
 * Note: For magnitudes, unilateral magnitude sum is conserved, which by Jensen's
 * inequality (convexity of x^2) guarantees unilateral energy is strictly non-increasing
 * (dissipative or equal).
 *
 * @param {Float32Array} arr
 * @param {Float32Array} scratch
 * @param {number} numBins
 * @param {number} diffStep  Diffusion coefficient in [0, 1]
 */
export function diffuseScalarConservative(arr, scratch, numBins, diffStep) {
  if (numBins < 3 || diffStep <= 0) return;
  const d = diffStep > 1.0 ? 1.0 : diffStep;
  const keep = 1.0 - d;
  const halfD = 0.5 * d;
  const last = numBins - 1;

  scratch[0] = keep * arr[0] + d * arr[1];
  for (let k = 1; k < last; k++) {
    scratch[k] = keep * arr[k] + halfD * (arr[k - 1] + arr[k + 1]);
  }
  scratch[last] = keep * arr[last] + d * arr[last - 1];

  for (let k = 0; k < numBins; k++) {
    arr[k] = scratch[k];
  }
}

/**
 * Applies exact unilateral-energy-conserving diffusion directly to a complex spectrum
 * represented as separate (re, im) arrays by diffusing energy symmetrically while
 * blending complex vectors with unit-norm conservation, or pure complex stencil diffusion.
 *
 * Pure complex 3-point stencil:
 *   Z_new[0]   = (1 - d) * Z[0]   + d * Z[1]
 *   Z_new[k]   = (1 - d) * Z[k]   + (d/2) * (Z[k-1] + Z[k+1])
 *   Z_new[K-1] = (1 - d) * Z[K-1] + d * Z[K-2]
 * By triangle inequality / convexity of |z|^2, unilateral energy is ALWAYS <= initial energy
 * (strictly non-expansive: ||D_complex||_2 <= 1).
 *
 * @param {Float32Array} re
 * @param {Float32Array} im
 * @param {Float32Array} scratchRe
 * @param {Float32Array} scratchIm
 * @param {number} numBins
 * @param {number} diffStep
 */
export function diffuseComplexNonExpansive(re, im, scratchRe, scratchIm, numBins, diffStep, offset = 0) {
  if (numBins < 3 || diffStep <= 0) return;
  const d = diffStep > 1.0 ? 1.0 : diffStep;
  const keep = 1.0 - d;
  const halfD = 0.5 * d;
  const last = numBins - 1;

  // DC and Nyquist remain purely real
  scratchRe[0] = keep * re[offset] + d * re[offset + 1];
  scratchIm[0] = 0;

  for (let k = 1; k < last; k++) {
    const idx = offset + k;
    scratchRe[k] = keep * re[idx] + halfD * (re[idx - 1] + re[idx + 1]);
    scratchIm[k] = keep * im[idx] + halfD * (im[idx - 1] + im[idx + 1]);
  }

  scratchRe[last] = keep * re[offset + last] + d * re[offset + last - 1];
  scratchIm[last] = 0;

  for (let k = 0; k < numBins; k++) {
    re[offset + k] = scratchRe[k];
    im[offset + k] = scratchIm[k];
  }
}
