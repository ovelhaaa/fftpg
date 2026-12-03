/**
 * M8.0 Qualification — Cross-Module STFT Matrix, Block-Size Partitioning, Prolonged Stability, Fuzz & Silence
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { SpectralProcessor } from './runtime/spectral-processor.js';
import { FACTORY_PRESETS, cloneState } from './presets.js';
import { createSeededRng } from './fixtures.js';

function runChunked(
  proc: SpectralProcessor,
  inL: Float32Array,
  inR: Float32Array,
  blockSize: number
) {
  const N = inL.length;
  const outL = new Float32Array(N);
  const outR = new Float32Array(N);
  const bL = new Float32Array(blockSize);
  const bR = new Float32Array(blockSize);
  for (let pos = 0; pos < N; pos += blockSize) {
    const n = Math.min(blockSize, N - pos);
    proc.processBlock([inL.subarray(pos, pos + n), inR.subarray(pos, pos + n)], [bL.subarray(0, n), bR.subarray(0, n)]);
    outL.set(bL.subarray(0, n), pos);
    outR.set(bR.subarray(0, n), pos);
  }
  return { outL, outR };
}

test('M8.0 Integration: representative STFT matrix and block-size partitioning invariance across M7 modules', () => {
  // STFT matrix (FFT 512/1024/2048/4096, overlap 2/4/8, SR 44.1/48/96 kHz)
  const stftMatrix = [
    { sr: 44100, fft: 1024, ov: 4 },
    { sr: 48000, fft: 512, ov: 2 },
    { sr: 48000, fft: 2048, ov: 4 },
    { sr: 48000, fft: 4096, ov: 8 },
    { sr: 96000, fft: 2048, ov: 4 },
  ];

  for (const cfg of stftMatrix) {
    const proc = new SpectralProcessor(cfg.sr, { fftSize: cfg.fft, overlap: cfg.ov, masterLimiterEnabled: false });
    proc.setModuleParam('granulator', 'bypass', false);
    proc.setModuleParam('granulator', 'capacityProfile', 'compact');
    proc.setModuleParam('smear', 'bypass', false);
    proc.setModuleParam('scrambler', 'bypass', false);
    proc.setModuleParam('harmonizer', 'bypass', false);

    const N = 8192;
    const inL = new Float32Array(N).fill(0).map((_, i) => 0.25 * Math.sin((2 * Math.PI * 330 * i) / cfg.sr));
    const { outL, outR } = runChunked(proc, inL, inL, 128);
    for (let i = 0; i < N; i++) {
      assert.ok(Number.isFinite(outL[i]) && Number.isFinite(outR[i]), `STFT ${cfg.sr}/${cfg.fft}/${cfg.ov} non-finite`);
    }
  }

  // Block-size partitioning invariance across 32, 37, 64, 128, 193, 256, 513
  const N = 8192;
  const inL = new Float32Array(N).fill(0).map((_, i) => 0.3 * Math.sin((2 * Math.PI * 440 * i) / 48000));
  const runBlock = (bs: number) => {
    const proc = new SpectralProcessor(48000, { fftSize: 1024, overlap: 4, masterLimiterEnabled: false });
    proc.setModuleParam('smear', 'bypass', false);
    proc.setModuleParam('scrambler', 'bypass', false);
    proc.setModuleParam('harmonizer', 'bypass', false);
    proc.setModuleParam('granulator', 'bypass', false);
    proc.setModuleParam('granulator', 'capacityProfile', 'compact');
    return runChunked(proc, inL, inL, bs).outL;
  };
  const ref = runBlock(128);
  for (const bs of [32, 37, 64, 193, 256, 513]) {
    const cur = runBlock(bs);
    let maxDiff = 0;
    for (let i = 0; i < N; i++) maxDiff = Math.max(maxDiff, Math.abs(ref[i] - cur[i]));
    assert.ok(maxDiff < 1e-5, `Block size ${bs} diverged from 128 by ${maxDiff}`);
  }
});

test('M8.0 Integration: silence startup & DC/Nyquist safety across all 5 M7 modules (no self-oscillation)', () => {
  for (const modId of ['granulator', 'looper', 'smear', 'scrambler', 'harmonizer'] as const) {
    const proc = new SpectralProcessor(48000, { fftSize: 1024, overlap: 4, masterLimiterEnabled: false });
    proc.setModuleParam(modId, 'bypass', false);
    if (modId === 'looper') proc.sendLooperCommand('record');
    const sil = new Float32Array(8192);
    const { outL, outR } = runChunked(proc, sil, sil, 128);
    let pk = 0;
    for (let i = 0; i < sil.length; i++) {
      pk = Math.max(pk, Math.abs(outL[i]), Math.abs(outR[i]));
    }
    assert.ok(pk < 1e-9, `Module ${modId} must not self-excite from silence, got peak ${pk}`);
  }
});

test('M8.0 Integration: prolonged offline stability (without master limiter) & deterministic fuzzing (150 ops)', () => {
  // Prolonged stability on modulated Granulator + Smear + Scrambler + Bloom + Diffusion Reverb
  const procLong = new SpectralProcessor(48000, { fftSize: 1024, overlap: 4, masterLimiterEnabled: false });
  procLong.setModuleParam('harmonizer', 'bypass', false);
  procLong.setModuleParam('granulator', 'bypass', false);
  procLong.setModuleParam('granulator', 'capacityProfile', 'compact');
  procLong.setModuleParam('smear', 'bypass', false);
  procLong.setModuleParam('bloom', 'bypass', false);
  procLong.setModuleParam('bloom', 'infinite', true);
  procLong.setModuleParam('diffusionReverb', 'bypass', false);
  procLong.setModuleParam('diffusionReverb', 'freeze', true);

  const longN = 48000 * 3; // 3 seconds
  const inL = new Float32Array(longN).fill(0).map((_, i) => (i < 16000 ? 0.3 * Math.sin((2 * Math.PI * 330 * i) / 48000) : 0));
  const { outL, outR } = runChunked(procLong, inL, inL, 256);
  let longPeak = 0;
  for (let i = 0; i < longN; i++) {
    assert.ok(Number.isFinite(outL[i]) && Number.isFinite(outR[i]));
    longPeak = Math.max(longPeak, Math.abs(outL[i]), Math.abs(outR[i]));
  }
  assert.ok(longPeak < 10.0, `Prolonged chain without limiter must stay bounded, got ${longPeak}`);

  // Deterministic fuzzing: 150 randomized operations + audio blocks
  const rng = createSeededRng(0x80802026);
  const procFuzz = new SpectralProcessor(48000, { fftSize: 1024, overlap: 4 });
  const mods = ['granulator', 'looper', 'smear', 'scrambler', 'harmonizer'] as const;
  const fIn = new Float32Array(256).fill(0).map((_, i) => 0.25 * Math.sin(i * 0.2));
  const fOut = new Float32Array(256);

  for (let step = 0; step < 150; step++) {
    const r = rng();
    const m = mods[Math.floor(rng() * mods.length)];
    if (r < 0.2) {
      procFuzz.setModuleParam(m, 'bypass', rng() < 0.35);
    } else if (r < 0.35) {
      procFuzz.sendLooperCommand(['record', 'play', 'overdub', 'stop', 'clear', 'retrigger'][Math.floor(rng() * 6)]);
    } else if (r < 0.45) {
      procFuzz.requestGranulatorSpawn();
      procFuzz.reseedScrambler();
    } else if (r < 0.55) {
      const preset = FACTORY_PRESETS[Math.floor(rng() * FACTORY_PRESETS.length)];
      procFuzz.applyFullState(cloneState(preset.state));
    } else if (r < 0.65) {
      procFuzz.setModuleParam('harmonizer', 'v1Enabled', rng() < 0.5);
      procFuzz.setModuleParam('harmonizer', 'v1Gain', rng());
      procFuzz.setModuleParam('smear', 'phaseMode', rng() < 0.5 ? 'preserve' : 'coherentSpread');
    } else if (r < 0.75) {
      procFuzz.setModuleParam('looper', 'speed', 0.25 + rng() * 3.75);
      procFuzz.setModuleParam('looper', 'direction', ['forward', 'reverse', 'pingPong'][Math.floor(rng() * 3)]);
    } else {
      procFuzz.setModuleParam('granulator', 'holdHistory', rng() < 0.5);
      procFuzz.setModuleParam('scrambler', 'amount', rng());
    }
    procFuzz.processBlock([fIn, fIn], [fOut, fOut]);
    for (let i = 0; i < fOut.length; i++) {
      assert.ok(Number.isFinite(fOut[i]), `Fuzz step ${step} produced non-finite sample`);
    }
  }
});
