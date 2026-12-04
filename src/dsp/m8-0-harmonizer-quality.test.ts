/**
 * M8.0 Qualification — Spectral Harmonizer Low-Register, Polyphonic, Collision, Formant & Lifecycle
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { SpectralProcessor } from './runtime/spectral-processor.js';
import { Radix2FFT } from './core/fft.js';

function runStereo(proc: SpectralProcessor, numSamples: number, genFn: (n: number, sr: number) => [number, number]) {
  const outL = new Float32Array(numSamples);
  const outR = new Float32Array(numSamples);
  const bs = 256;
  const inL = new Float32Array(bs);
  const inR = new Float32Array(bs);
  const bL = new Float32Array(bs);
  const bR = new Float32Array(bs);
  for (let p = 0; p < numSamples; p += bs) {
    const n = Math.min(bs, numSamples - p);
    for (let i = 0; i < n; i++) {
      const [l, r] = genFn(p + i, proc.sampleRate);
      inL[i] = l;
      inR[i] = r;
    }
    proc.processBlock([inL.subarray(0, n), inR.subarray(0, n)], [bL.subarray(0, n), bR.subarray(0, n)]);
    outL.set(bL.subarray(0, n), p);
    outR.set(bR.subarray(0, n), p);
  }
  return { outL, outR };
}

function measurePeakNearHz(signal: Float32Array, sr: number, expectedHz: number, searchRatio = 0.06) {
  const Nwin = 16384;
  const Nzp = 65536;
  const start = Math.max(0, signal.length - Nwin);
  const re = new Float32Array(Nzp);
  const im = new Float32Array(Nzp);
  for (let i = 0; i < Nwin; i++) {
    const w = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (Nwin - 1)));
    re[i] = signal[start + i] * w;
  }
  new Radix2FFT(Nzp).forward(re, im);
  const binHz = sr / Nzp;
  const kLo = Math.max(2, Math.floor((expectedHz * (1 - searchRatio)) / binHz));
  const kHi = Math.min((Nzp >> 1) - 2, Math.ceil((expectedHz * (1 + searchRatio)) / binHz));
  let bestK = kLo;
  let bestM = -1;
  for (let k = kLo; k <= kHi; k++) {
    const m = Math.hypot(re[k], im[k]);
    if (m > bestM) {
      bestM = m;
      bestK = k;
    }
  }
  const y0 = Math.log(Math.max(1e-12, Math.hypot(re[bestK - 1], im[bestK - 1])));
  const y1 = Math.log(Math.max(1e-12, Math.hypot(re[bestK], im[bestK])));
  const y2 = Math.log(Math.max(1e-12, Math.hypot(re[bestK + 1], im[bestK + 1])));
  const denom = y0 - 2 * y1 + y2;
  const delta = Math.abs(denom) > 1e-12 ? Math.max(-0.5, Math.min(0.5, (0.5 * (y0 - y2)) / denom)) : 0;
  const freqHz = (bestK + delta) * binHz;
  const centsErr = 1200 * Math.log2(freqHz / expectedHz);
  return { freqHz, peakMag: bestM, centsErr };
}

test('M8.0 Harmonizer: low-register and full-register tuning qualification across FFT sizes', () => {
  // Low registers require larger FFT for sufficient main-lobe isolation above DC
  const cases = [
    { hz: 41.20, fftSize: 4096, semi: 7, maxCents: 35 },
    { hz: 55.00, fftSize: 4096, semi: 12, maxCents: 25 },
    { hz: 82.41, fftSize: 2048, semi: 7, maxCents: 25 },
    { hz: 110.00, fftSize: 2048, semi: 12, maxCents: 20 },
    { hz: 146.83, fftSize: 2048, semi: -5, maxCents: 20 },
    { hz: 196.00, fftSize: 1024, semi: 7, maxCents: 20 },
    { hz: 261.63, fftSize: 1024, semi: 4, maxCents: 18 },
    { hz: 440.00, fftSize: 512, semi: 7, maxCents: 18 },
    { hz: 659.25, fftSize: 512, semi: -5, maxCents: 18 },
    { hz: 880.00, fftSize: 512, semi: 12, maxCents: 15 },
  ];

  for (const c of cases) {
    const proc = new SpectralProcessor(48000, { fftSize: c.fftSize, overlap: 4, masterLimiterEnabled: false });
    proc.setModuleParam('harmonizer', 'bypass', false);
    proc.setModuleParam('harmonizer', 'mode', 'fixed');
    proc.setModuleParam('harmonizer', 'v1Enabled', true);
    proc.setModuleParam('harmonizer', 'v1Semitones', c.semi);
    proc.setModuleParam('harmonizer', 'v1Gain', 1.0);
    proc.setModuleParam('harmonizer', 'v1Pan', 0);
    proc.setModuleParam('harmonizer', 'v2Enabled', false);
    proc.setModuleParam('harmonizer', 'dryLevel', 0);
    proc.setModuleParam('harmonizer', 'mix', 1.0);
    proc.setModuleParam('harmonizer', 'glideMs', 0);

    const { outL } = runStereo(proc, 49152, (n, sr) => {
      const s = 0.4 * Math.sin((2 * Math.PI * c.hz * n) / sr);
      return [s, s];
    });
    const expHz = c.hz * Math.pow(2, c.semi / 12);
    const meas = measurePeakNearHz(outL, 48000, expHz, 0.08);
    assert.ok(meas.peakMag > 40, `Register ${c.hz}Hz (FFT=${c.fftSize}) peak too weak: ${meas.peakMag}`);
    assert.ok(
      Math.abs(meas.centsErr) < c.maxCents,
      `Register ${c.hz}Hz -> ${expHz.toFixed(2)}Hz (FFT=${c.fftSize}): error ${meas.centsErr.toFixed(1)} cents > ${c.maxCents}`
    );
  }
});

test('M8.0 Harmonizer: polyphonic chord input qualification (triad + fifth + downward collision)', () => {
  const proc = new SpectralProcessor(48000, { fftSize: 4096, overlap: 4, masterLimiterEnabled: false });
  proc.setModuleParam('harmonizer', 'bypass', false);
  proc.setModuleParam('harmonizer', 'mode', 'fixed');
  proc.setModuleParam('harmonizer', 'v1Enabled', true);
  proc.setModuleParam('harmonizer', 'v1Semitones', -12); // downward shift exercises peak collision resolution
  proc.setModuleParam('harmonizer', 'v1Gain', 1.0);
  proc.setModuleParam('harmonizer', 'v1Pan', 0);
  proc.setModuleParam('harmonizer', 'v2Enabled', true);
  proc.setModuleParam('harmonizer', 'v2Semitones', 7);
  proc.setModuleParam('harmonizer', 'v2Gain', 0.8);
  proc.setModuleParam('harmonizer', 'v2Pan', 0);
  proc.setModuleParam('harmonizer', 'dryLevel', 0);
  proc.setModuleParam('harmonizer', 'mix', 1.0);
  proc.setModuleParam('harmonizer', 'phaseLock', 'peak');

  // Polyphonic C4 major triad input (261.63, 329.63, 392.00 Hz)
  const inputNotes = [261.63, 329.63, 392.00];
  const { outL } = runStereo(proc, 49152, (n, sr) => {
    let s = 0;
    for (const f of inputNotes) s += 0.2 * Math.sin((2 * Math.PI * f * n) / sr);
    return [s, s];
  });

  // Verify shifted harmonics for all 3 polyphonic partials in both voices (-12st and +7st)
  for (const f of inputNotes) {
    const fDown = f * 0.5;
    const fUp = f * Math.pow(2, 7 / 12);
    const mDown = measurePeakNearHz(outL, 48000, fDown, 0.04);
    const mUp = measurePeakNearHz(outL, 48000, fUp, 0.04);
    assert.ok(mDown.peakMag > 20 && Math.abs(mDown.centsErr) < 25, `Poly -12st on ${f}Hz: err=${mDown.centsErr.toFixed(1)}c`);
    assert.ok(mUp.peakMag > 20 && Math.abs(mUp.centsErr) < 25, `Poly +7st on ${f}Hz: err=${mUp.centsErr.toFixed(1)}c`);
  }
});

test('M8.0 Harmonizer: gain=0 voice invalidation, zero-interval identity, formant silence guard & linked panning', () => {
  const proc = new SpectralProcessor(48000, { fftSize: 1024, overlap: 4, masterLimiterEnabled: false });
  proc.setModuleParam('harmonizer', 'bypass', false);
  proc.setModuleParam('harmonizer', 'v1Enabled', true);
  proc.setModuleParam('harmonizer', 'v1Semitones', 7);
  proc.setModuleParam('harmonizer', 'v1Gain', 0.8);
  proc.setModuleParam('harmonizer', 'v2Enabled', false);

  runStereo(proc, 4096, (n, sr) => [0.3 * Math.sin((2 * Math.PI * 440 * n) / sr), 0.3 * Math.sin((2 * Math.PI * 440 * n) / sr)]);
  assert.equal((proc.moduleStates.harmonizer as any).persistent.channels[0].voices[0].initialized, true);

  // Drop gain to 0 -> must invalidate voice phase state so it won't resume stale phase later
  proc.setModuleParam('harmonizer', 'v1Gain', 0);
  proc.snapSmoothers();
  runStereo(proc, 2048, (n, sr) => [0.3 * Math.sin((2 * Math.PI * 440 * n) / sr), 0.3 * Math.sin((2 * Math.PI * 440 * n) / sr)]);
  assert.equal((proc.moduleStates.harmonizer as any).persistent.channels[0].voices[0].initialized, false);

  // Zero-interval voice (0 semitones) preserves signal coherently without phase distortion
  proc.setModuleParam('harmonizer', 'v1Semitones', 0);
  proc.setModuleParam('harmonizer', 'v1Fine', 0);
  proc.setModuleParam('harmonizer', 'v1Gain', 1.0);
  proc.setModuleParam('harmonizer', 'v1Pan', 0);
  proc.setModuleParam('harmonizer', 'dryLevel', 0);
  proc.setModuleParam('harmonizer', 'mix', 1.0);
  proc.setModuleParam('harmonizer', 'glideMs', 0);
  const zeroOut = runStereo(proc, 8192, (n, sr) => [0.4 * Math.sin((2 * Math.PI * 440 * n) / sr), 0.4 * Math.sin((2 * Math.PI * 440 * n) / sr)]);
  let rmsZ = 0;
  for (let i = 4096; i < 8192; i++) rmsZ += zeroOut.outL[i] * zeroOut.outL[i];
  rmsZ = Math.sqrt(rmsZ / 4096);
  assert.ok(rmsZ > 0.22, `Zero-interval voice should pass coherent signal, got rms=${rmsZ}`);

  // Stereo linked mode still respects v1Pan panning!
  proc.setModuleParam('harmonizer', 'stereoMode', 'linked');
  proc.setModuleParam('harmonizer', 'v1Pan', -1.0);
  const panOut = runStereo(proc, 8192, (n, sr) => [0.35 * Math.sin((2 * Math.PI * 440 * n) / sr), 0.35 * Math.sin((2 * Math.PI * 440 * n) / sr)]);
  let rmsL = 0, rmsR = 0;
  for (let i = 4096; i < 8192; i++) {
    rmsL += panOut.outL[i] * panOut.outL[i];
    rmsR += panOut.outR[i] * panOut.outR[i];
  }
  assert.ok(rmsL > rmsR * 10, 'Pan = -1 in linked mode must pan wet voice hard left');

  // Formant preserve on pure silence must not produce NaN or gain bursts
  proc.setModuleParam('harmonizer', 'formantPreserve', 1.0);
  proc.setModuleParam('harmonizer', 'v1Semitones', 5);
  runStereo(proc, 2048, () => [0, 0]); // drain previous WOLA ring tail
  const silOut = runStereo(proc, 4096, () => [0, 0]);
  for (let i = 0; i < silOut.outL.length; i++) {
    assert.equal(silOut.outL[i], 0);
    assert.equal(silOut.outR[i], 0);
  }
});
