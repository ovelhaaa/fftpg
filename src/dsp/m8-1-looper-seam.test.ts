/**
 * M8.1 Qualification — Spectral Looper Seam Crossfade Candidates (Candidate A: fixedDuration, Candidate B: overlappingHeads)
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { SpectralProcessor } from './runtime/spectral-processor.js';
import { generateReferenceSignal } from './fixtures.js';
import { LOOPER_SEAM_MODES, LOOPER_STATES } from './modules/looper.js';

function runWithSignal(
  proc: SpectralProcessor,
  left: Float32Array,
  right: Float32Array,
  blockSize = 128
) {
  const N = left.length;
  const outL = new Float32Array(N);
  const outR = new Float32Array(N);
  const bOutL = new Float32Array(blockSize);
  const bOutR = new Float32Array(blockSize);
  for (let pos = 0; pos < N; pos += blockSize) {
    const n = Math.min(blockSize, N - pos);
    proc.processBlock(
      [left.subarray(pos, pos + n), right.subarray(pos, pos + n)],
      [bOutL.subarray(0, n), bOutR.subarray(0, n)]
    );
    outL.set(bOutL.subarray(0, n), pos);
    outR.set(bOutR.subarray(0, n), pos);
  }
  return { outL, outR };
}

function recordLoop(
  seamMode: 'fixedDuration' | 'overlappingHeads' | 'legacy',
  opts: {
    fftSize?: number;
    loopSec?: number;
    seamMs?: number;
    direction?: 'forward' | 'reverse' | 'pingPong';
    speed?: number;
    lengthMode?: 'fixedSec' | 'musical';
    musicalLength?: string;
    bpm?: number;
  } = {}
) {
  const sr = 48000;
  const fftSize = opts.fftSize ?? 1024;
  const overlap = 4;
  const hopSize = fftSize / overlap;
  const loopSec = opts.loopSec ?? 0.35;
  const proc = new SpectralProcessor(sr, { fftSize, overlap, masterLimiterEnabled: false });
  proc.setModuleParam('looper', 'bypass', false);
  proc.setModuleParam('looper', 'capacityProfile', 'standard');
  proc.setModuleParam('looper', 'lengthMode', opts.lengthMode ?? 'fixedSec');
  proc.setModuleParam('looper', 'fixedLengthSec', loopSec);
  if (opts.musicalLength) proc.setModuleParam('looper', 'musicalLength', opts.musicalLength);
  proc.setModuleParam('looper', 'quantize', 'immediate');
  proc.setModuleParam('looper', 'seamMode', seamMode);
  proc.setModuleParam('looper', 'seamMs', opts.seamMs ?? 45);
  proc.setModuleParam('looper', 'direction', opts.direction ?? 'forward');
  proc.setModuleParam('looper', 'speed', opts.speed ?? 1.0);
  proc.setModuleParam('looper', 'mix', 1.0);
  if (opts.bpm) {
    proc.transport.setBpm(opts.bpm);
    proc.transport.start();
  }

  // Create a signal with an abrupt jump in amplitude/frequency between start and end so seams are stressed
  const recSec = opts.lengthMode === 'musical' ? (60 / (opts.bpm ?? 120)) + 0.1 : loopSec + 0.05;
  const totalRec = Math.ceil((recSec * sr) / hopSize) * hopSize;
  const inL = new Float32Array(totalRec);
  const inR = new Float32Array(totalRec);
  for (let i = 0; i < totalRec; i++) {
    const t = i / sr;
    const progress = i / totalRec;
    // Smooth chirp + amplitude ramp from 0.25 to 0.75 so end != start
    const freq = 220 + 440 * progress;
    const amp = 0.25 + 0.5 * progress;
    inL[i] = amp * Math.sin(2 * Math.PI * freq * t);
    inR[i] = amp * Math.cos(2 * Math.PI * (freq * 1.01) * t);
  }
  proc.sendLooperCommand('record');
  runWithSignal(proc, inL, inR);
  return { proc, sr, fftSize, hopSize };
}

test('M8.1 Looper Seam: Candidate A (fixedDuration) and Candidate B (overlappingHeads) eliminate legacy post-wrap jump', () => {
  assert.deepEqual(LOOPER_SEAM_MODES, ['fixedDuration', 'overlappingHeads', 'legacy']);

  // Measure steady-state primed 440 Hz loop with amplitude ramp (0.2 -> 0.8), where floor RMS is ~0.20 * 0.707 = 0.141
  const measurePrimedSeam = (seamMode: 'fixedDuration' | 'overlappingHeads' | 'legacy') => {
    const sr = 48000;
    const fftSize = 1024;
    const overlap = 4;
    const hopSize = fftSize / overlap;
    const loopHops = 60;
    const loopSec = (loopHops * hopSize) / sr; // 0.32s exact integer hops
    const proc = new SpectralProcessor(sr, { fftSize, overlap, masterLimiterEnabled: false });
    proc.setModuleParam('looper', 'bypass', false);
    proc.setModuleParam('looper', 'capacityProfile', 'standard');
    proc.setModuleParam('looper', 'lengthMode', 'fixedSec');
    proc.setModuleParam('looper', 'fixedLengthSec', loopSec);
    proc.setModuleParam('looper', 'quantize', 'immediate');
    proc.setModuleParam('looper', 'seamMode', seamMode);
    proc.setModuleParam('looper', 'seamMs', 50);
    proc.setModuleParam('looper', 'mix', 1.0);

    // Prime STFT input ring before recording so frame 0 has full window energy
    const preLen = 2048;
    const preL = new Float32Array(preLen);
    for (let i = 0; i < preLen; i++) preL[i] = 0.2 * Math.sin((2 * Math.PI * 440 * i) / sr);
    runWithSignal(proc, preL, preL);

    const recLen = loopHops * hopSize;
    const recL = new Float32Array(recLen);
    for (let i = 0; i < recLen; i++) {
      const p = i / recLen;
      recL[i] = (0.2 + 0.6 * p) * Math.sin((2 * Math.PI * 440 * (i + preLen)) / sr);
    }
    proc.sendLooperCommand('record');
    runWithSignal(proc, recL, recL);
    const lp = (proc.moduleStates.looper as any).persistent;
    assert.equal(lp.looperState, LOOPER_STATES.PLAYING);

    const sil = new Float32Array(130 * hopSize);
    const { outL } = runWithSignal(proc, sil, sil);
    let minHopRms = Infinity;
    let minWrapRms = Infinity;
    for (let h = 6; h < 125; h++) {
      let sq = 0;
      const base = h * hopSize;
      for (let j = 0; j < hopSize; j++) sq += outL[base + j] * outL[base + j];
      const rms = Math.sqrt(sq / hopSize);
      if (rms < minHopRms) minHopRms = rms;
      if (h >= 30 && rms < minWrapRms) minWrapRms = rms;
    }
    return {
      minHopRms,
      minWrapRms,
      effectiveLoopFrames: lp.effectiveLoopFrames,
      exactLoopFramesFloat: lp.exactLoopFramesFloat,
    };
  };

  const leg = measurePrimedSeam('legacy');
  const fix = measurePrimedSeam('fixedDuration');
  const ov = measurePrimedSeam('overlappingHeads');

  // Candidate A preserves exact musical loop length
  assert.ok(
    Math.abs(fix.effectiveLoopFrames - fix.exactLoopFramesFloat) < 1e-4,
    `fixedDuration must preserve exact loop frames (${fix.effectiveLoopFrames} vs ${fix.exactLoopFramesFloat})`
  );
  // Candidate B documents reduced effective loop length due to dual-head overlap
  assert.ok(
    ov.effectiveLoopFrames < ov.exactLoopFramesFloat,
    `overlappingHeads must document shorter effectiveLoopFrames (${ov.effectiveLoopFrames} < ${ov.exactLoopFramesFloat})`
  );
  // Legacy dips below the loop floor (0.1377) at the wrap, whereas both candidates stay cleanly above it (>= 0.19 in wrap window)
  assert.ok(leg.minWrapRms < 0.145, `legacy expected post-wrap dip (< 0.145), got ${leg.minWrapRms.toFixed(4)}`);
  assert.ok(fix.minHopRms >= 0.158 && fix.minWrapRms >= 0.19, `fixedDuration must avoid post-wrap dip, got min=${fix.minHopRms.toFixed(4)}, wrap=${fix.minWrapRms.toFixed(4)}`);
  assert.ok(ov.minHopRms >= 0.158 && ov.minWrapRms >= 0.19, `overlappingHeads must avoid post-wrap dip, got min=${ov.minHopRms.toFixed(4)}, wrap=${ov.minWrapRms.toFixed(4)}`);
});

test('M8.1 Looper Seam: Candidate A & B qualify across Forward, Reverse, Ping-Pong, fractional speeds, short/sync loops, and live edits', () => {
  const directions = ['forward', 'reverse', 'pingPong'] as const;
  const speeds = [0.33, 0.5, 1.0, 1.5, 2.0] as const;

  for (const seamMode of ['fixedDuration', 'overlappingHeads'] as const) {
    for (const dir of directions) {
      for (const speed of speeds) {
        const { proc, sr } = recordLoop(seamMode, {
          fftSize: 512,
          loopSec: 0.25,
          seamMs: 35,
          direction: dir,
          speed,
        });
        const lp = (proc.moduleStates.looper as any).persistent;
        assert.equal(lp.looperState, LOOPER_STATES.PLAYING);

        const sil = new Float32Array(Math.round(0.6 * sr));
        const { outL, outR } = runWithSignal(proc, sil, sil);
        let peak = 0;
        for (let i = 0; i < outL.length; i++) {
          assert.ok(Number.isFinite(outL[i]) && Number.isFinite(outR[i]), `${seamMode}/${dir}/${speed} non-finite`);
          peak = Math.max(peak, Math.abs(outL[i]), Math.abs(outR[i]));
        }
        assert.ok(peak > 0.05 && peak < 2.0, `${seamMode}/${dir}/${speed} unexpected peak ${peak}`);
      }
    }

    // Short loop + live speed change + live region change
    {
      const { proc, sr } = recordLoop(seamMode, {
        fftSize: 512,
        loopSec: 0.25,
        seamMs: 60,
        direction: 'forward',
        speed: 1.0,
      });
      const sil = new Float32Array(Math.round(0.25 * sr));
      for (const [sp, lStart, lEnd] of [
        [0.5, 0.0, 1.0],
        [1.75, 0.15, 0.65],
        [0.75, 0.3, 0.9],
      ] as const) {
        proc.setModuleParam('looper', 'speed', sp);
        proc.setModuleParam('looper', 'loopStart', lStart);
        proc.setModuleParam('looper', 'loopEnd', lEnd);
        const res = runWithSignal(proc, sil, sil);
        let peak = 0;
        for (let i = 0; i < res.outL.length; i++) {
          assert.ok(Number.isFinite(res.outL[i]));
          peak = Math.max(peak, Math.abs(res.outL[i]));
        }
        assert.ok(peak > 0.02, `${seamMode} live speed/region change produced silence`);
      }
    }

    // Synchronized musical loop (1 beat @ 120 BPM = 0.5s)
    {
      const { proc, sr } = recordLoop(seamMode, {
        fftSize: 1024,
        lengthMode: 'musical',
        musicalLength: '1beat',
        bpm: 120,
        seamMs: 40,
      });
      const lp = (proc.moduleStates.looper as any).persistent;
      assert.equal(lp.looperState, LOOPER_STATES.PLAYING);
      const chord = generateReferenceSignal('harmonicChords', sr, 1.0);
      const sil = new Float32Array(chord.left.length);
      const res = runWithSignal(proc, sil, sil);
      let rms = 0;
      for (let i = 0; i < res.outL.length; i++) {
        assert.ok(Number.isFinite(res.outL[i]));
        rms += res.outL[i] * res.outL[i];
      }
      rms = Math.sqrt(rms / res.outL.length);
      assert.ok(rms > 0.02, `${seamMode} musical sync loop RMS too low: ${rms}`);
    }
  }
});
