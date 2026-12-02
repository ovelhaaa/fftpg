/**
 * Synchronized Stereo WOLA STFT Engine Core (M1.2 / M1.3 / M2)
 *
 * Owns ring buffers, analysis/synthesis windows, Radix-2 FFT instance,
 * dry delay compensation rings, and on-demand mono sidechain analysis.
 * Strictly zero heap allocations during analysis/synthesis frame execution.
 */

import { Radix2FFT } from './fft.js';
import { createWindowPair } from './windows.js';

export function createStftCore(sampleRate, fftSize, overlap, windowType) {
  const hopSize = fftSize / overlap;
  const numBins = (fftSize >> 1) + 1;
  const latencySamples = fftSize - 1;
  const ringSize = fftSize * 2;
  const ringMask = ringSize - 1;

  const fft = new Radix2FFT(fftSize);
  const { winA, winS, coherentGain } = createWindowPair(fftSize, overlap, windowType);

  return {
    sampleRate,
    fftSize,
    overlap,
    windowType,
    hopSize,
    numBins,
    latencySamples,
    ringSize,
    ringMask,
    fft,
    winA,
    winS,
    coherentGain,

    // Synchronized stereo ring buffers (persistent)
    rings: [
      {
        inputRing: new Float32Array(ringSize),
        outputRing: new Float32Array(ringSize),
        dryDelayRing: new Float32Array(ringSize),
      },
      {
        inputRing: new Float32Array(ringSize),
        outputRing: new Float32Array(ringSize),
        dryDelayRing: new Float32Array(ringSize),
      },
    ],

    // Sidechain B mono ring buffer (persistent)
    scInputRing: new Float32Array(ringSize),

    // Shared FFT/IFFT scratch buffers (zero alloc per frame)
    fftRe: new Float32Array(fftSize),
    fftIm: new Float32Array(fftSize),
    scFftRe: new Float32Array(fftSize),
    scFftIm: new Float32Array(fftSize),
  };
}

export function resetStftRings(stft) {
  for (let c = 0; c < stft.rings.length; c++) {
    stft.rings[c].inputRing.fill(0);
    stft.rings[c].outputRing.fill(0);
    stft.rings[c].dryDelayRing.fill(0);
  }
  stft.scInputRing.fill(0);
}

export function analyzeRingToPolar(stft, inputRing, frameStart, dstMag, dstPhase) {
  const N = stft.fftSize;
  const numBins = stft.numBins;
  const mask = stft.ringMask;
  const winA = stft.winA;
  const re = stft.fftRe;
  const im = stft.fftIm;

  for (let n = 0; n < N; n++) {
    re[n] = inputRing[(frameStart + n) & mask] * winA[n];
    im[n] = 0;
  }

  stft.fft.forward(re, im);

  for (let k = 0; k < numBins; k++) {
    const r = re[k];
    const i = im[k];
    dstMag[k] = Math.hypot(r, i);
    dstPhase[k] = Math.atan2(i, r);
  }
}

export function analyzeSidechainToPolar(stft, frameStart, dstMag, dstPhase) {
  const N = stft.fftSize;
  const numBins = stft.numBins;
  const mask = stft.ringMask;
  const scRing = stft.scInputRing;
  const scRe = stft.scFftRe;
  const scIm = stft.scFftIm;
  const winA = stft.winA;

  for (let n = 0; n < N; n++) {
    scRe[n] = scRing[(frameStart + n) & mask] * winA[n];
    scIm[n] = 0;
  }

  stft.fft.forward(scRe, scIm);

  for (let k = 0; k < numBins; k++) {
    const sr = scRe[k];
    const si = scIm[k];
    dstMag[k] = Math.hypot(sr, si);
    dstPhase[k] = Math.atan2(si, sr);
  }
}

export function synthesizePolarToRing(stft, srcMag, srcPhase, outputRing, frameStart, diagnostics) {
  const N = stft.fftSize;
  const half = N >> 1;
  const mask = stft.ringMask;
  const winS = stft.winS;
  const re = stft.fftRe;
  const im = stft.fftIm;

  // Sanitize spectral bins before IFFT and track diagnostics (M1.5)
  let m0 = srcMag[0];
  let p0 = srcPhase[0];
  if (!Number.isFinite(m0) || !Number.isFinite(p0)) {
    if (diagnostics) diagnostics.nonFiniteSpectral++;
    m0 = 0;
    p0 = 0;
  }
  re[0] = m0 * Math.cos(p0);
  im[0] = 0;

  let mH = srcMag[half];
  let pH = srcPhase[half];
  if (!Number.isFinite(mH) || !Number.isFinite(pH)) {
    if (diagnostics) diagnostics.nonFiniteSpectral++;
    mH = 0;
    pH = 0;
  }
  re[half] = mH * Math.cos(pH);
  im[half] = 0;

  for (let k = 1; k < half; k++) {
    let m = srcMag[k];
    let p = srcPhase[k];
    if (!Number.isFinite(m) || !Number.isFinite(p)) {
      if (diagnostics) diagnostics.nonFiniteSpectral++;
      m = 0;
      p = 0;
    }
    const r = m * Math.cos(p);
    const i = m * Math.sin(p);
    re[k] = r;
    im[k] = i;
    re[N - k] = r;
    im[N - k] = -i;
  }

  stft.fft.inverse(re, im);

  for (let n = 0; n < N; n++) {
    const idx = (frameStart + n) & mask;
    outputRing[idx] += re[n] * winS[n];
  }
}
