/**
 * Core DSP Mathematical Primitives & Constants
 * Pure ES module with zero DOM, Web Audio, timer, or Node.js dependencies.
 * Strict zero heap allocations inside frame/sample hot-path helpers.
 */

export const TWO_PI = Math.PI * 2;
export const HALF_PI = Math.PI * 0.5;
export const QUARTER_PI = Math.PI * 0.25;
export const SQRT2 = Math.SQRT2;
export const NUM_BANDS = 64;
export const MIN_FREQ = 20;
export const MAX_FREQ = 20000;

export function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

/**
 * Returns `Number(val)` when explicitly provided and finite (preserving 0),
 * otherwise returns `fallback`. Eliminates `Number(x) || default` bugs on 0.
 */
export function finiteOr(val, fallback) {
  if (val === undefined || val === null || val === '') return fallback;
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * Checks whether a JS number remains finite after IEEE-754 Float32 rounding.
 */
export function isFiniteFloat32(val) {
  return typeof val === 'number' && Number.isFinite(val) && Number.isFinite(Math.fround(val));
}

export function wrapPhase(p) {
  if (!Number.isFinite(p)) return 0;
  let x = p;
  if (x > Math.PI || x <= -Math.PI) {
    x = x - TWO_PI * Math.round(x / TWO_PI);
  }
  return x;
}

/**
 * Converts instantaneous frequency from radians/hop (Timeline convention)
 * to radians/sample (Memory Bank convention).
 */
export function radPerHopToRadPerSample(omegaHop, hopSize) {
  if (!Number.isFinite(omegaHop) || !Number.isFinite(hopSize) || hopSize <= 0) return 0;
  return omegaHop / hopSize;
}

/**
 * Converts instantaneous frequency from radians/sample (Memory Bank convention)
 * to radians/hop (Timeline convention).
 */
export function radPerSampleToRadPerHop(omegaSample, hopSize) {
  if (!Number.isFinite(omegaSample) || !Number.isFinite(hopSize) || hopSize <= 0) return 0;
  return omegaSample * hopSize;
}

/**
 * Resolves a finite instantaneous frequency value without treating 0 as falsy.
 */
export function resolveValidIf(val, fallback = 0) {
  return Number.isFinite(val) ? val : fallback;
}

/**
 * Enforces real-valued bin phase (0 or PI) for DC (k = 0) and Nyquist (k = N/2).
 */
export function enforceRealBinPhase(phase) {
  if (!Number.isFinite(phase)) return 0;
  const wrapped = wrapPhase(phase);
  return Math.abs(wrapped) > HALF_PI ? Math.PI : 0;
}

/**
 * C1-continuous, strictly monotonic radial spectral magnitude soft-limiter (M1.5).
 * - Linear unity (f(m) = m, f'(m) = 1) for 0 <= m <= knee.
 * - Smooth hyperbolic saturation f(m) = knee + (ceiling - knee) * tanh((m - knee) / (ceiling - knee))
 *   for m > knee, preserving f(knee) = knee and f'(knee+) = f'(knee-) = 1.
 * - Strictly bounded < ceiling for all finite inputs; returns 0 for <= 0 or non-finite inputs.
 */
export function softLimitMagnitude(magnitude, knee, ceiling) {
  if (!Number.isFinite(magnitude) || magnitude <= 0) return 0;
  if (!Number.isFinite(knee) || !Number.isFinite(ceiling) || ceiling <= 0) return 0;
  const safeKnee = knee < 0 ? 0 : knee >= ceiling ? ceiling * 0.85 : knee;
  if (magnitude <= safeKnee) return magnitude;
  const headroom = ceiling - safeKnee;
  if (headroom <= 1e-12) return safeKnee;
  const limited = safeKnee + headroom * Math.tanh((magnitude - safeKnee) / headroom);
  // Guard IEEE-754 float saturation where tanh(x >= 19) rounds to exactly 1.0
  const strictMax = ceiling - headroom * 1e-7;
  return limited < strictMax ? limited : strictMax;
}

/**
 * Soft output clipper (linear up to +/-0.85, smooth tanh knee approaching +/-0.995).
 */
export function softClip(x) {
  if (!Number.isFinite(x)) return 0;
  const knee = 0.85;
  const ceiling = 0.995;
  const headroom = ceiling - knee;
  if (x > knee) {
    return knee + headroom * Math.tanh((x - knee) / headroom);
  }
  if (x < -knee) {
    return -knee + headroom * Math.tanh((x + knee) / headroom);
  }
  return x;
}

/**
 * Computes exponential smoothing coefficient for a given step duration and time constant (seconds).
 */
export function computeSmoothingAlpha(stepSec, timeConstantSec) {
  if (!Number.isFinite(timeConstantSec) || timeConstantSec <= 0.0005) return 0.0;
  return Math.exp(-stepSec / timeConstantSec);
}

/**
 * Maps each FFT bin (0 .. fftSize/2) to 64 logarithmic bands (20 Hz - 20 kHz).
 */
export function buildLogBandMap(fftSize, sampleRate, numBands = NUM_BANDS) {
  const numBins = (fftSize >> 1) + 1;
  const binBandLow = new Int32Array(numBins);
  const binBandHigh = new Int32Array(numBins);
  const binBandFrac = new Float32Array(numBins);

  const logMin = Math.log10(MIN_FREQ);
  const logMax = Math.log10(MAX_FREQ);
  const logSpan = logMax - logMin;
  const binHz = sampleRate / fftSize;

  for (let k = 0; k < numBins; k++) {
    const freq = Math.max(MIN_FREQ, Math.min(MAX_FREQ, k * binHz));
    const pos = ((Math.log10(freq) - logMin) / logSpan) * (numBands - 1);
    const lo = clamp(Math.floor(pos), 0, numBands - 1);
    const hi = clamp(lo + 1, 0, numBands - 1);
    binBandLow[k] = lo;
    binBandHigh[k] = hi;
    binBandFrac[k] = pos - lo;
  }

  return { binBandLow, binBandHigh, binBandFrac };
}
