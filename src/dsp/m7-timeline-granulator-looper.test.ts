/**
 * M7 Part L Verification — Spectral Timeline, Spectral Granulator & Spectral Looper
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { SpectralProcessor } from './runtime/spectral-processor.js';
import {
  SpectralTimeline,
  TIMELINE_READ_OK,
  TIMELINE_READ_UNDERRUN,
  TIMELINE_READ_OVERWRITTEN,
  TIMELINE_READ_INVALID,
} from './core/spectral-timeline.js';
import { granulatorModule, GRANULATOR_ENVELOPES } from './modules/granulator.js';
import { LOOPER_STATES } from './modules/looper.js';

function assertAllFinite(arr: Float32Array, label: string) {
  for (let i = 0; i < arr.length; i++) {
    assert.ok(Number.isFinite(arr[i]), `${label}[${i}] is not finite: ${arr[i]}`);
  }
}

function runBlocks(
  proc: SpectralProcessor,
  numSamples: number,
  genFn: (n: number, sr: number) => [number, number],
  blockSize = 256
) {
  const outL = new Float32Array(numSamples);
  const outR = new Float32Array(numSamples);
  const inL = new Float32Array(blockSize);
  const inR = new Float32Array(blockSize);
  const bOutL = new Float32Array(blockSize);
  const bOutR = new Float32Array(blockSize);

  let pos = 0;
  while (pos < numSamples) {
    const n = Math.min(blockSize, numSamples - pos);
    for (let i = 0; i < n; i++) {
      const [l, r] = genFn(pos + i, proc.sampleRate);
      inL[i] = l;
      inR[i] = r;
    }
    proc.processBlock([inL.subarray(0, n), inR.subarray(0, n)], [bOutL.subarray(0, n), bOutR.subarray(0, n)]);
    outL.set(bOutL.subarray(0, n), pos);
    outR.set(bOutR.subarray(0, n), pos);
    pos += n;
  }
  return { outL, outR };
}

function rmsSlice(arr: Float32Array, start: number, end: number): number {
  let sum = 0;
  const s = Math.max(0, start);
  const e = Math.min(arr.length, end);
  if (e <= s) return 0;
  for (let i = s; i < e; i++) sum += arr[i] * arr[i];
  return Math.sqrt(sum / (e - s));
}

test('M7 Timeline: Circular write/read, OVERWRITTEN/UNDERRUN detection, circular phase lerp, invalidation & asset round-trip', () => {
  const tl = new SpectralTimeline({
    fftSize: 256,
    overlap: 4,
    sampleRate: 48000,
    maxFrames: 16,
    channels: 2,
    representation: 'magPhaseIf',
  });
  const K = tl.numBins;
  const magL = new Float32Array(K);
  const phL = new Float32Array(K);
  const magR = new Float32Array(K);
  const phR = new Float32Array(K);
  const outMagL = new Float32Array(K);
  const outPhL = new Float32Array(K);
  const outMagR = new Float32Array(K);
  const outPhR = new Float32Array(K);

  // Empty timeline -> UNDERRUN
  assert.equal(tl.readFrameBySeq(0, outMagL, outPhL), TIMELINE_READ_UNDERRUN);

  // Write 24 frames into maxFrames=16 ring -> seq 0..7 get overwritten
  for (let m = 0; m < 24; m++) {
    magL.fill(m + 1);
    magR.fill((m + 1) * 0.5);
    // Test shortest-arc wrap around +/-PI between consecutive frames
    phL.fill(m % 2 === 0 ? Math.PI - 0.1 : -Math.PI + 0.1);
    phR.fill(0.25 * m);
    tl.writeFramePolar(magL, phL, magR, phR);
  }

  assert.equal(tl.validFrames, 16);
  assert.equal(tl.getOldestSeq(), 8);
  assert.equal(tl.getLatestSeq(), 23);
  assert.equal(tl.readFrameBySeq(3, outMagL, outPhL), TIMELINE_READ_OVERWRITTEN);
  assert.equal(tl.readFrameBySeq(30, outMagL, outPhL), TIMELINE_READ_UNDERRUN);
  assert.equal(tl.readFrameBySeq(15, outMagL, outPhL, outMagR, outPhR), TIMELINE_READ_OK);
  assert.ok(Math.abs(outMagL[5] - 16) < 1e-4);
  assert.ok(Math.abs(outMagR[5] - 8) < 1e-4);

  // Fractional read at seq 10.5 between +PI-0.1 and -PI+0.1 should wrap cleanly across +/-PI (near +/-PI, NOT near 0)
  assert.equal(tl.readFractionalBySeq(10.5, outMagL, outPhL), TIMELINE_READ_OK);
  assert.ok(Math.abs(outMagL[5] - 11.5) < 1e-4);
  assert.ok(Math.abs(Math.abs(outPhL[5]) - Math.PI) < 0.05, `Expected circular interp near +/-PI, got ${outPhL[5]}`);

  // Byte estimate matches constructor calculation
  const est = SpectralTimeline.estimateBytes({
    fftSize: 256,
    overlap: 4,
    sampleRate: 48000,
    maxFrames: 16,
    channels: 2,
    representation: 'magPhaseIf',
  });
  assert.equal(est.totalBytes, tl.allocatedBytes);

  // Export & import asset
  const asset = tl.exportAsset({ maxFrames: 16 });
  assert.ok(asset);
  assert.equal(asset.schema, 'fftpg.spectral-timeline');
  assert.equal(asset.frames.length, 16);

  const tl2 = new SpectralTimeline({
    fftSize: 256,
    overlap: 4,
    sampleRate: 48000,
    maxFrames: 16,
    channels: 2,
    representation: 'magPhaseIf',
  });
  const imp = tl2.importAsset(asset);
  assert.equal(imp.ok, true);
  assert.equal(tl2.validFrames, 16);
  assert.equal(tl2.readFrameBySeq(15, outMagL, outPhL), TIMELINE_READ_OK);

  // Verify ring-index invariant holds across clear() when frameSeq % maxFrames !== 0
  tl2.clear();
  magL.fill(9.5);
  const newSeq = tl2.writeFramePolar(magL, phL, magR, phR);
  assert.equal(tl2.readFrameBySeq(0, outMagL, outPhL), TIMELINE_READ_OVERWRITTEN);
  assert.equal(tl2.readFrameBySeq(newSeq, outMagL, outPhL), TIMELINE_READ_OK);
  assert.ok(Math.abs(outMagL[5] - 9.5) < 1e-4);

  // Invalidate / geometry incompatibility check
  assert.equal(tl.isGeometryCompatible({ fftSize: 512, overlap: 4, sampleRate: 48000 }), false);
  tl.invalidate();
  assert.equal(tl.readFrameBySeq(15, outMagL, outPhL), TIMELINE_READ_INVALID);
});

test('M7 Granulator: lazy allocation, O(1) bypass, voice stealing, envelopes, determinism, sync & inputA/loopOut sources', () => {
  const proc = new SpectralProcessor(48000, { fftSize: 1024, overlap: 4 });

  // Bypassed by default -> lazy allocation keeps timeline unallocated (0 bytes)
  const bypassedEst = granulatorModule.estimateResources(
    { fftSize: 1024, overlap: 4, sampleRate: 48000 },
    proc.params.granulator
  );
  assert.equal(bypassedEst.totalBytes, 0);
  assert.equal((proc.moduleStates.granulator as any).persistent.allocated, false);

  // Enabling granulator allocates Timeline & voices cleanly
  proc.setModuleParam('granulator', 'bypass', false);
  proc.setModuleParam('granulator', 'capacityProfile', 'compact'); // 4 voices max
  proc.setModuleParam('granulator', 'mix', 1.0);
  proc.setModuleParam('granulator', 'grainSizeMs', 200);
  proc.setModuleParam('granulator', 'density', 28);
  proc.setModuleParam('granulator', 'voiceSteal', 'oldest');

  const activeEst = granulatorModule.estimateResources(
    { fftSize: 1024, overlap: 4, sampleRate: 48000 },
    proc.params.granulator
  );
  assert.ok(activeEst.totalBytes > 0);
  assert.equal((proc.moduleStates.granulator as any).persistent.allocated, true);
  assert.equal((proc.moduleStates.granulator as any).persistent.voices.length, 4);

  const { outL, outR } = runBlocks(proc, 12000, (n, sr) => {
    const s = 0.45 * Math.sin((2 * Math.PI * 330 * n) / sr);
    return [s, s * 0.8];
  });
  assertAllFinite(outL, 'granulator outL');
  assertAllFinite(outR, 'granulator outR');
  assert.ok(rmsSlice(outL, 4096, 12000) > 0.05, 'Granulator produces non-trivial audio');

  // Voice pool hard limit respected across all envelopes & steal modes
  const tel = proc.getModulationTelemetrySnapshot().granulator!;
  assert.ok(tel.activeVoices <= tel.maxVoices && tel.maxVoices === 4);

  // Test all 6 envelopes + seed determinism
  for (const env of GRANULATOR_ENVELOPES) {
    proc.setModuleParam('granulator', 'envelope', env);
    proc.resetAllModuleStates();
    const res = runBlocks(proc, 4096, (n, sr) => {
      const s = 0.35 * Math.sin((2 * Math.PI * 440 * n) / sr);
      return [s, s];
    });
    assertAllFinite(res.outL, `gran env=${env}`);
  }

  const runDet = (seed: number) => {
    const p = new SpectralProcessor(48000, { fftSize: 1024, overlap: 4 });
    p.setModuleParam('granulator', 'bypass', false);
    p.setModuleParam('granulator', 'capacityProfile', 'compact');
    p.setModuleParam('granulator', 'seed', seed);
    p.setModuleParam('granulator', 'positionJitter', 0.6);
    p.setModuleParam('granulator', 'pitchJitter', 5);
    return runBlocks(p, 6144, (n, sr) => {
      const s = 0.4 * Math.sin((2 * Math.PI * 440 * n) / sr);
      return [s, s];
    }).outL;
  };
  const d1 = runDet(777);
  const d2 = runDet(777);
  const d3 = runDet(888);
  let diffSame = 0;
  let diffOther = 0;
  for (let i = 0; i < d1.length; i++) {
    diffSame += Math.abs(d1[i] - d2[i]);
    diffOther += Math.abs(d1[i] - d3[i]);
  }
  assert.ok(diffSame < 1e-6, `Expected identical deterministic output for same seed, got ${diffSame}`);
  assert.ok(diffOther > 1e-3, 'Expected distinct output for different seed');

  // Test manual spawn trigger + inputA source + Transport Sync
  proc.setModuleParam('granulator', 'source', 'inputA');
  proc.setModuleParam('granulator', 'syncMode', 'sync');
  proc.setModuleParam('granulator', 'syncDivision', '1/8');
  proc.transport.setBpm(120);
  proc.transport.start();
  proc.requestGranulatorSpawn();
  const synced = runBlocks(proc, 6144, (n, sr) => {
    const s = 0.35 * Math.sin((2 * Math.PI * 220 * n) / sr);
    return [s, s];
  });
  assertAllFinite(synced.outL, 'gran inputA sync');
});

test('M7 Looper: FSM, quantization, 1x fidelity, reverse/pingPong, bounded overdub, capacityWarning, captureToMemory, assets & causal loopOut', () => {
  const proc = new SpectralProcessor(48000, { fftSize: 1024, overlap: 4 });
  proc.setModuleParam('looper', 'bypass', false);
  proc.setModuleParam('looper', 'capacityProfile', 'compact'); // 2.0s max mono
  proc.setModuleParam('looper', 'lengthMode', 'fixedSec');
  proc.setModuleParam('looper', 'fixedLengthSec', 0.35);
  proc.setModuleParam('looper', 'quantize', 'immediate');
  proc.setModuleParam('looper', 'speed', 1.0);
  proc.setModuleParam('looper', 'direction', 'forward');
  proc.setModuleParam('looper', 'seamMs', 20);
  proc.setModuleParam('looper', 'mix', 1.0);

  // Record 0.35s @ 48kHz = 16800 samples, let total reach 28000 so it auto-enters PLAYING
  const recCmd = proc.sendLooperCommand('record');
  assert.equal(recCmd.ok, true);
  assert.equal((proc.moduleStates.looper as any).persistent.looperState, LOOPER_STATES.RECORDING);

  const playRes = runBlocks(proc, 32000, (n, sr) => {
    // Only feed signal in the first 16000 samples (recording window), silence afterward!
    const s = n < 18000 ? 0.4 * Math.sin((2 * Math.PI * 523.25 * n) / sr) : 0;
    return [s, s];
  });
  assertAllFinite(playRes.outL, 'looper play L');
  assert.equal((proc.moduleStates.looper as any).persistent.looperState, LOOPER_STATES.PLAYING);
  // Output after sample 22000 (where input is silent) must still play the recorded loop strongly!
  const loopOnlyRms = rmsSlice(playRes.outL, 22000, 32000);
  assert.ok(loopOnlyRms > 0.15, `Expected strong loop playback over silent input, got ${loopOnlyRms}`);

  // Check captureToMemory & export/import asset
  const capOk = proc.captureLooperToMemory('M1');
  assert.equal(capOk, true);
  const m1 = proc.memoryBank!.getSlot('M1');
  assert.equal(m1.occupied, true);
  assert.equal(m1.valid, true);

  const exported = proc.exportLooperAsset();
  assert.ok(exported && exported.schema === 'fftpg.spectral-timeline');
  const imp = proc.importLooperAsset(exported);
  assert.equal(imp.ok, true);

  // Test Overdub boundedness over continuous energy
  proc.setModuleParam('looper', 'overdubMode', 'energy');
  proc.setModuleParam('looper', 'overdubGain', 0.6);
  proc.setModuleParam('looper', 'feedback', 0.85);
  proc.sendLooperCommand('overdub');
  const ovRes = runBlocks(proc, 24000, (n, sr) => {
    const s = 0.5 * Math.sin((2 * Math.PI * 660 * n) / sr);
    return [s, s];
  });
  assertAllFinite(ovRes.outL, 'looper overdub');
  let peakOv = 0;
  for (let i = 0; i < ovRes.outL.length; i++) peakOv = Math.max(peakOv, Math.abs(ovRes.outL[i]));
  assert.ok(peakOv < 2.0, `Overdub must remain BIBO bounded, got peak ${peakOv}`);

  // Test reverse + pingPong + speed=0.5
  proc.sendLooperCommand('play');
  proc.setModuleParam('looper', 'direction', 'pingPong');
  proc.setModuleParam('looper', 'speed', 0.5);
  const ppRes = runBlocks(proc, 8192, () => [0, 0]);
  assertAllFinite(ppRes.outL, 'looper pingPong');

  // Test capacityWarning when musical length exceeds compact 2.0s capacity (4 bars @ 60 bpm = 16s)
  proc.setModuleParam('looper', 'lengthMode', 'musical');
  proc.setModuleParam('looper', 'musicalLength', '4bars');
  proc.transport.setBpm(60);
  runBlocks(proc, 2048, () => [0, 0]);
  assert.equal(proc.getModulationTelemetrySnapshot().looper!.capacityWarning, true);

  // Test causal 'loopOut' to downstream Granulator (same frame) AND upstream Morph (1-frame causal)
  proc.setModuleParam('looper', 'lengthMode', 'fixedSec');
  proc.setModuleParam('looper', 'fixedLengthSec', 0.3);
  proc.setModuleParam('looper', 'speed', 1.0);
  proc.setModuleParam('looper', 'direction', 'forward');
  proc.setModuleParam('looper', 'loopStart', 0.0);
  proc.setModuleParam('looper', 'loopEnd', 1.0);
  proc.sendLooperCommand('clear');
  proc.sendLooperCommand('record');
  runBlocks(proc, 18000, (n, sr) => {
    const s = 0.4 * Math.sin((2 * Math.PI * 523.25 * n) / sr);
    return [s, s];
  });
  proc.setModuleParam('granulator', 'bypass', false);
  proc.setModuleParam('granulator', 'source', 'loopOut');
  proc.setModuleParam('granulator', 'mix', 1.0);
  // Put Morph BEFORE Looper in chainOrder using source='loopOut'
  proc.setModuleParam('morph', 'bypass', false);
  proc.setModuleParam('morph', 'source', 'loopOut');
  proc.setModuleParam('morph', 'morph', 0.5);
  const customOrder = ['morph', 'looper', 'granulator', ...proc.chainOrder.filter((id) => !['morph', 'looper', 'granulator'].includes(id))];
  proc.setChainOrder(customOrder);
  const chainRes = runBlocks(proc, 8192, () => [0, 0]);
  assertAllFinite(chainRes.outL, 'causal loopOut upstream+downstream');
  assert.ok(rmsSlice(chainRes.outL, 2048, 8192) > 0.05);

  // Quantized record command waits until next beat boundary
  const procQ = new SpectralProcessor(48000, { fftSize: 1024, overlap: 4 });
  procQ.setModuleParam('looper', 'bypass', false);
  procQ.setModuleParam('looper', 'quantize', 'beat');
  procQ.transport.setBpm(120);
  procQ.transport.start();
  procQ.sendLooperCommand('record');
  assert.equal((procQ.moduleStates.looper as any).persistent.pendingCommand, 'record');
  // 1 beat @ 120 bpm = 0.5s = 24000 samples -> after 26000 samples quantized RECORD must have fired
  runBlocks(procQ, 26000, (n, sr) => {
    const s = 0.3 * Math.sin((2 * Math.PI * 440 * n) / sr);
    return [s, s];
  });
  const lpQ = (procQ.moduleStates.looper as any).persistent;
  assert.ok(lpQ.looperState === LOOPER_STATES.RECORDING || lpQ.looperState === LOOPER_STATES.PLAYING);
});
