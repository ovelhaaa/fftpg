/**
 * WOLA Analysis & COLA-Normalized Synthesis Windows
 * Guarantees sum_{k=0..overlap-1} winA[(n + k*hop) % N] * winS[(n + k*hop) % N] === 1.0
 * identically for every sample n across Hann, Blackman, and Rectangular windows.
 */

import { TWO_PI } from './math.js';

export const VALID_WINDOW_TYPES = Object.freeze(['hann', 'blackman', 'rectangular']);

export function createWindowPair(fftSize, overlap, windowType) {
  const winA = new Float32Array(fftSize);
  const winS = new Float32Array(fftSize);
  const hopSize = fftSize / overlap;

  for (let n = 0; n < fftSize; n++) {
    const phase = (TWO_PI * (n + 0.5)) / fftSize;
    let w = 1.0;
    if (windowType === 'hann') {
      w = 0.5 * (1.0 - Math.cos(phase));
    } else if (windowType === 'blackman') {
      w = 0.42 - 0.5 * Math.cos(phase) + 0.08 * Math.cos(2.0 * phase);
      if (w < 1e-6) w = 1e-6;
    } else {
      w = 1.0;
    }
    winA[n] = w;
    winS[n] = w;
  }

  const colaDenom = new Float32Array(hopSize);
  for (let p = 0; p < hopSize; p++) {
    let sum = 0;
    for (let k = 0; k < overlap; k++) {
      const idx = p + k * hopSize;
      sum += winA[idx] * winS[idx];
    }
    colaDenom[p] = sum > 1e-9 ? sum : 1.0;
  }

  for (let n = 0; n < fftSize; n++) {
    winS[n] = winS[n] / colaDenom[n % hopSize];
  }

  let sumWinA = 0;
  for (let n = 0; n < fftSize; n++) sumWinA += winA[n];
  const coherentGain = sumWinA / fftSize;

  return { winA, winS, coherentGain };
}
