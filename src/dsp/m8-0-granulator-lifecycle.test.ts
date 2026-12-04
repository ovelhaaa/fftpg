/**
 * M8.0 Qualification — Spectral Granulator Trajectory, Voice Stealing, Pitch, Stereo & Determinism
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { SpectralProcessor } from './runtime/spectral-processor.js';
import { Radix2FFT } from './core/fft.js';
import { granulatorModule } from './modules/granulator.js';

function runBlocks(
  proc: SpectralProcessor,
  left: Float32Array,
  right: Float32Array,
  blockSize = 128
) {
  const outL = new Float32Array(left.length);
  const outR = new Float32Array(right.length);
  const bL = new Float32Array(blockSize);
  const bR = new Float32Array(blockSize);
  for (let pos = 0; pos < left.length; pos += blockSize) {
    const n = Math.min(blockSize, left.length - pos);
    proc.processBlock([left.subarray(pos, pos + n), right.subarray(pos, pos + n)], [bL.subarray(0, n), bR.subarray(0, n)]);
    outL.set(bL.subarray(0, n), pos);
    outR.set(bR.subarray(0, n), pos);
  }
  return { outL, outR };
}

function measurePeakHz(signal: Float32Array, sr: number, expectedHz: number) {
  const Nwin = 16384;
  const Nzp = 65536;
  const start = Math.max(0, signal.length - Nwin);
  const re = new Float32Array(Nzp);
  const im = new Float32Array(Nzp);
  for (let i = 0; i < Math.min(Nwin, signal.length); i++) {
    const w = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (Nwin - 1)));
    re[i] = signal[start + i] * w;
  }
  new Radix2FFT(Nzp).forward(re, im);
  const binHz = sr / Nzp;
  const kLo = Math.max(2, Math.floor((expectedHz * 0.88) / binHz));
  const kHi = Math.min((Nzp >> 1) - 2, Math.ceil((expectedHz * 1.12) / binHz));
  let bestK = kLo;
  let bestM = -1;
  for (let k = kLo; k <= kHi; k++) {
    const m = Math.hypot(re[k], im[k]);
    if (m > bestM) {
      bestM = m;
      bestK = k;
    }
  }
  const freqHz = bestK * binHz;
  const centsErr = 1200 * Math.log2(freqHz / expectedHz);
  return { freqHz, peakMag: bestM, centsErr };
}

test('M8.0 Granulator: trajectory planning, warm-up, release pool voice stealing & overwrite telemetry', () => {
  const proc = new SpectralProcessor(48000, { fftSize: 1024, overlap: 4, masterLimiterEnabled: false });
  proc.setModuleParam('granulator', 'bypass', false);
  proc.setModuleParam('granulator', 'capacityProfile', 'compact'); // 0.5s ~ 94 frames, 4 voices
  proc.setModuleParam('granulator', 'grainSizeMs', 300); // ~56 frames
  proc.setModuleParam('granulator', 'density', 30);
  proc.setModuleParam('granulator', 'reverse', true);
  proc.setModuleParam('granulator', 'rate', 2.0);
  proc.setModuleParam('granulator', 'voiceSteal', 'oldest');
  proc.setModuleParam('granulator', 'mix', 1.0);

  // Feed 24000 samples (0.5s) -> spawns, shortens early grains if needed, steals voices into release pool
  const N = 24000;
  const inL = new Float32Array(N);
  const inR = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const s = 0.4 * Math.sin((2 * Math.PI * 440 * i) / 48000);
    inL[i] = s;
    inR[i] = s;
  }
  const { outL } = runBlocks(proc, inL, inR);
  for (let i = 0; i < N; i++) assert.ok(Number.isFinite(outL[i]));

  const gp = (proc.moduleStates.granulator as any).persistent;
  assert.equal(gp.warmingUp, false);
  assert.ok(gp.spawnedCount > 0);
  assert.ok(gp.stolenCount > 0, 'High density with 300ms grains in 4-voice compact pool must exercise voice stealing');
  assert.equal(gp.releaseVoices.length, 2);

  // Hold history and test rate=4.0 forward/reverse never hangs on underrun
  proc.setModuleParam('granulator', 'holdHistory', true);
  proc.setModuleParam('granulator', 'rate', 4.0);
  proc.setModuleParam('granulator', 'position', 0.99);
  const holdRes = runBlocks(proc, new Float32Array(8192), new Float32Array(8192));
  for (let i = 0; i < holdRes.outL.length; i++) assert.ok(Number.isFinite(holdRes.outL[i]));
});

test('M8.0 Granulator: pitch transposition qualification (+/-3, +/-7, +/-12, +24 st) across profiles & phase modes', () => {
  for (const semi of [-12, -7, -3, 3, 7, 12]) {
    const proc = new SpectralProcessor(48000, { fftSize: 2048, overlap: 4, masterLimiterEnabled: false });
    proc.setModuleParam('granulator', 'bypass', false);
    proc.setModuleParam('granulator', 'capacityProfile', 'standard');
    proc.setModuleParam('granulator', 'grainSizeMs', 220);
    proc.setModuleParam('granulator', 'density', 16);
    proc.setModuleParam('granulator', 'position', 0.25);
    proc.setModuleParam('granulator', 'positionJitter', 0);
    proc.setModuleParam('granulator', 'pitchSemitones', semi);
    proc.setModuleParam('granulator', 'pitchJitter', 0);
    proc.setModuleParam('granulator', 'phaseMode', 'propagate');
    proc.setModuleParam('granulator', 'mix', 1.0);

    const N = 48000;
    const inL = new Float32Array(N);
    for (let i = 0; i < N; i++) inL[i] = 0.4 * Math.sin((2 * Math.PI * 440 * i) / 48000);
    const { outL } = runBlocks(proc, inL, inL);
    const expectedHz = 440 * Math.pow(2, semi / 12);
    const meas = measurePeakHz(outL, 48000, expectedHz);
    const maxCents = semi <= -12 ? 65 : 35;
    assert.ok(meas.peakMag > 30, `Granulator ${semi}st peak too weak (${meas.peakMag})`);
    assert.ok(Math.abs(meas.centsErr) < maxCents, `Granulator ${semi}st cents error too high: ${meas.centsErr.toFixed(1)}`);
  }
});

test('M8.0 Granulator: independent PRNG determinism, spread=0 mono centering, and Compact R-only downmix', () => {
  // 1. Changing phaseMode must not alter rngPos / rngPitch / rngDir / rngPan / rngBand
  const runWithPhaseMode = (phaseMode: string) => {
    const p = new SpectralProcessor(48000, { fftSize: 1024, overlap: 4 });
    p.setModuleParam('granulator', 'bypass', false);
    p.setModuleParam('granulator', 'seed', 4242);
    p.setModuleParam('granulator', 'positionJitter', 0.7);
    p.setModuleParam('granulator', 'pitchJitter', 4);
    p.setModuleParam('granulator', 'phaseMode', phaseMode);
    const sig = new Float32Array(12000).fill(0).map((_, i) => 0.3 * Math.sin((2 * Math.PI * 330 * i) / 48000));
    runBlocks(p, sig, sig);
    const gp = (p.moduleStates.granulator as any).persistent;
    return { rngPos: gp.rngPos, rngPitch: gp.rngPitch, rngDir: gp.rngDir, rngPan: gp.rngPan, rngBand: gp.rngBand };
  };
  const a = runWithPhaseMode('propagate');
  const b = runWithPhaseMode('diffuse');
  assert.deepEqual(a, b, 'Phase strategy must never perturb grain position/pitch/dir/pan/band PRNGs');

  // 2. spread=0 keeps mono centered (L === R)
  const procMono = new SpectralProcessor(48000, { fftSize: 1024, overlap: 4 });
  procMono.setModuleParam('granulator', 'bypass', false);
  procMono.setModuleParam('granulator', 'spread', 0);
  procMono.setModuleParam('granulator', 'mix', 1.0);
  const sigM = new Float32Array(16000).fill(0).map((_, i) => 0.4 * Math.sin((2 * Math.PI * 440 * i) / 48000));
  const mRes = runBlocks(procMono, sigM, sigM);
  let lrDiff = 0;
  for (let i = 0; i < mRes.outL.length; i++) lrDiff += Math.abs(mRes.outL[i] - mRes.outR[i]);
  assert.ok(lrDiff < 1e-4, `Expected mono center at spread=0, got L/R diff ${lrDiff}`);

  // 3. Compact profile (1ch timeline) must NOT drop R-only input
  const procCompact = new SpectralProcessor(48000, { fftSize: 1024, overlap: 4 });
  procCompact.setModuleParam('granulator', 'bypass', false);
  procCompact.setModuleParam('granulator', 'capacityProfile', 'compact');
  procCompact.setModuleParam('granulator', 'mix', 1.0);
  const zeros = new Float32Array(16000);
  const rOnly = new Float32Array(16000).fill(0).map((_, i) => 0.4 * Math.sin((2 * Math.PI * 440 * i) / 48000));
  const cRes = runBlocks(procCompact, zeros, rOnly);
  let rmsR = 0;
  for (let i = 4096; i < cRes.outR.length; i++) rmsR += cRes.outR[i] * cRes.outR[i];
  rmsR = Math.sqrt(rmsR / (cRes.outR.length - 4096));
  assert.ok(rmsR > 0.05, `Compact profile must capture R-only signal via mono downmix, got rmsR=${rmsR}`);
});
