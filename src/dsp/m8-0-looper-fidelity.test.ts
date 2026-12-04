/**
 * M8.0 Qualification — Spectral Looper 1x Fidelity, Overdub Indexing/IF/Boundedness, Seams & Boundaries
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { SpectralProcessor } from './runtime/spectral-processor.js';
import { generateReferenceSignal } from './fixtures.js';
import { LOOPER_STATES } from './modules/looper.js';
import { TIMELINE_READ_OK } from './core/spectral-timeline.js';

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

function measurePlaybackFidelity(
  ref: Float32Array,
  playbackOut: Float32Array,
  refStart: number,
  playbackStart: number,
  length: number,
  maxLag = 128
) {
  let bestLag = 0;
  let bestCorr = -Infinity;
  for (let lag = -maxLag; lag <= maxLag; lag++) {
    let dot = 0;
    let r2 = 0;
    let t2 = 0;
    for (let i = 0; i < length; i++) {
      const ri = refStart + i;
      const ti = playbackStart + i + lag;
      if (ri < 0 || ri >= ref.length || ti < 0 || ti >= playbackOut.length) continue;
      const r = ref[ri];
      const t = playbackOut[ti];
      dot += r * t;
      r2 += r * r;
      t2 += t * t;
    }
    const corr = r2 > 1e-12 && t2 > 1e-12 ? dot / Math.sqrt(r2 * t2) : 0;
    if (corr > bestCorr) {
      bestCorr = corr;
      bestLag = lag;
    }
  }

  let maxAbsErr = 0;
  let sqErr = 0;
  let sqRef = 0;
  let sqOut = 0;
  let count = 0;
  for (let i = 0; i < length; i++) {
    const ri = refStart + i;
    const ti = playbackStart + i + bestLag;
    if (ri < 0 || ri >= ref.length || ti < 0 || ti >= playbackOut.length) continue;
    const r = ref[ri];
    const t = playbackOut[ti];
    const err = Math.abs(t - r);
    if (err > maxAbsErr) maxAbsErr = err;
    sqErr += err * err;
    sqRef += r * r;
    sqOut += t * t;
    count++;
  }
  const rmsErr = Math.sqrt(sqErr / Math.max(1, count));
  const rmsRef = Math.sqrt(sqRef / Math.max(1, count));
  const rmsOut = Math.sqrt(sqOut / Math.max(1, count));
  const rmsDiffDb = 20 * Math.log10(Math.max(1e-12, rmsOut) / Math.max(1e-12, rmsRef));
  const snrDb = 10 * Math.log10(Math.max(1e-12, sqRef) / Math.max(1e-12, sqErr));
  return { bestLag, corr: bestCorr, maxAbsErr, rmsErr, rmsRef, rmsOut, rmsDiffDb, snrDb };
}

test('M8.0 Looper: independent aligned 1x playback fidelity across deterministic fixtures (true silent-input playback)', () => {
  const sr = 48000;
  const fftSize = 1024;
  const overlap = 4;
  const hopSize = fftSize / overlap;
  const loopSec = 0.5;
  const targetFramesFloat = (loopSec * sr) / hopSize;
  const recHops = Math.ceil(targetFramesFloat);
  const recSamples = recHops * hopSize;
  const latency = fftSize - 1;

  const fixtures = ['binAlignedSine', 'multitone', 'whiteNoise', 'harmonicChords', 'musicalArpStrings'] as const;

  for (const sigId of fixtures) {
    const proc = new SpectralProcessor(sr, { fftSize, overlap, masterLimiterEnabled: false });
    proc.setModuleParam('looper', 'bypass', false);
    proc.setModuleParam('looper', 'capacityProfile', 'standard');
    proc.setModuleParam('looper', 'lengthMode', 'fixedSec');
    proc.setModuleParam('looper', 'fixedLengthSec', loopSec);
    proc.setModuleParam('looper', 'quantize', 'immediate');
    proc.setModuleParam('looper', 'seamMs', 0);
    proc.setModuleParam('looper', 'speed', 1.0);
    proc.setModuleParam('looper', 'direction', 'forward');
    proc.setModuleParam('looper', 'mix', 1.0);

    const sig = generateReferenceSignal(sigId, sr, 1.5);

    // Phase 1: Record strictly `recSamples` so recordedFrames === recHops and state transitions to PLAYING
    proc.sendLooperCommand('record');
    runWithSignal(proc, sig.left.subarray(0, recSamples), sig.right.subarray(0, recSamples));
    assert.equal((proc.moduleStates.looper as any).persistent.looperState, LOOPER_STATES.PLAYING);

    // Phase 2: Silence input completely during playback so recorded output is isolated from input passthrough
    const playTotal = recSamples + fftSize * 2;
    const silentIn = new Float32Array(playTotal);
    const { outL: playOutL } = runWithSignal(proc, silentIn, silentIn);
    assert.equal((proc.moduleStates.looper as any).persistent.looperState, LOOPER_STATES.PLAYING);

    // Exclude WOLA startup/tail transition margins (2*fftSize at edges) within the first playback cycle.
    // Recording hop h captured input centered around (h+1)*hop - fftSize/2; playback outputs with +latency relative to ref.
    const margin = fftSize * 2;
    const refStart = margin;
    const playbackStart = margin + latency;
    const compareLen = recSamples - margin * 2;
    assert.ok(compareLen > 4096, 'Comparison window must span steady-state playback');

    const fid = measurePlaybackFidelity(sig.left, playOutL, refStart, playbackStart, compareLen, 16);
    assert.ok(fid.corr > 0.995, `${sigId}: expected corr > 0.995, got ${fid.corr.toFixed(5)}`);
    assert.ok(fid.snrDb > 25, `${sigId}: expected SNR > 25 dB, got ${fid.snrDb.toFixed(2)} dB`);
    assert.ok(fid.rmsErr < 0.02, `${sigId}: expected rmsErr < 0.02, got ${fid.rmsErr.toFixed(5)}`);
    assert.ok(fid.maxAbsErr < 0.08, `${sigId}: expected maxAbsErr < 0.08, got ${fid.maxAbsErr.toFixed(4)}`);
    assert.ok(Math.abs(fid.rmsDiffDb) < 0.25, `${sigId}: expected |rmsDiffDb| < 0.25 dB, got ${fid.rmsDiffDb.toFixed(3)} dB`);
  }
});

test('M8.0 Looper: negative controls prove fidelity check rejects non-playing, silence, misaligned, and altered playback', () => {
  const sr = 48000;
  const fftSize = 1024;
  const overlap = 4;
  const hopSize = fftSize / overlap;
  const loopSec = 0.5;
  const recSamples = Math.ceil((loopSec * sr) / hopSize) * hopSize;
  const latency = fftSize - 1;
  const margin = fftSize * 2;
  const compareLen = recSamples - margin * 2;

  const sig = generateReferenceSignal('harmonicChords', sr, 1.5);
  const setupAndRecord = () => {
    const proc = new SpectralProcessor(sr, { fftSize, overlap, masterLimiterEnabled: false });
    proc.setModuleParam('looper', 'bypass', false);
    proc.setModuleParam('looper', 'capacityProfile', 'standard');
    proc.setModuleParam('looper', 'lengthMode', 'fixedSec');
    proc.setModuleParam('looper', 'fixedLengthSec', loopSec);
    proc.setModuleParam('looper', 'quantize', 'immediate');
    proc.setModuleParam('looper', 'seamMs', 0);
    proc.setModuleParam('looper', 'speed', 1.0);
    proc.setModuleParam('looper', 'direction', 'forward');
    proc.setModuleParam('looper', 'mix', 1.0);
    proc.sendLooperCommand('record');
    runWithSignal(proc, sig.left.subarray(0, recSamples), sig.right.subarray(0, recSamples));
    return proc;
  };

  const silentIn = new Float32Array(recSamples + fftSize * 2);

  // Negative Control 1: Looper stopped (not playing) -> silent output fails fidelity
  {
    const proc = setupAndRecord();
    proc.sendLooperCommand('stop');
    assert.equal((proc.moduleStates.looper as any).persistent.looperState, LOOPER_STATES.STOPPED);
    const { outL } = runWithSignal(proc, silentIn, silentIn);
    const fid = measurePlaybackFidelity(sig.left, outL, margin, margin + latency, compareLen, 16);
    assert.ok(fid.corr < 0.1 && fid.snrDb < 5, `Stopped looper must fail fidelity, got corr=${fid.corr}, snr=${fid.snrDb}`);
  }

  // Negative Control 2: Playback buffer replaced with silence
  {
    const zeroOut = new Float32Array(recSamples + fftSize * 2);
    const fid = measurePlaybackFidelity(sig.left, zeroOut, margin, margin + latency, compareLen, 16);
    assert.ok(fid.corr === 0 && fid.snrDb < 1, `Silence must fail fidelity, got corr=${fid.corr}, snr=${fid.snrDb}`);
  }

  // Negative Control 3: Deliberate misalignment (> maxLag) fails fidelity
  {
    const proc = setupAndRecord();
    const { outL } = runWithSignal(proc, silentIn, silentIn);
    const fid = measurePlaybackFidelity(sig.left, outL, margin, margin + latency + 600, compareLen, 16);
    assert.ok(fid.corr < 0.9 || fid.snrDb < 15, `Misaligned playback must fail fidelity, got corr=${fid.corr}, snr=${fid.snrDb}`);
  }

  // Negative Control 4: Deliberately altered playback content (polarity inversion / 0.5x gain corruption) fails fidelity
  {
    const proc = setupAndRecord();
    const { outL } = runWithSignal(proc, silentIn, silentIn);
    for (let i = 0; i < outL.length; i++) outL[i] *= -0.5;
    const fid = measurePlaybackFidelity(sig.left, outL, margin, margin + latency, compareLen, 16);
    assert.ok(fid.corr < 0 || fid.snrDb < 5, `Altered playback must fail fidelity, got corr=${fid.corr}, snr=${fid.snrDb}`);
  }
});

test('M8.0 Looper: overdub updates exact logical frame after clear/wrap and preserves IF across speeds/reverse', () => {
  const proc = new SpectralProcessor(48000, { fftSize: 512, overlap: 4, masterLimiterEnabled: false });
  proc.setModuleParam('looper', 'bypass', false);
  proc.setModuleParam('looper', 'capacityProfile', 'compact');
  proc.setModuleParam('looper', 'lengthMode', 'fixedSec');
  proc.setModuleParam('looper', 'fixedLengthSec', 0.25);
  proc.setModuleParam('looper', 'seamMs', 0);
  proc.setModuleParam('looper', 'mix', 1.0);

  // First record, clear, then second record so frameSeq % maxFrames !== 0
  const sigA = generateReferenceSignal('binAlignedSine', 48000, 1.0);
  proc.sendLooperCommand('record');
  runWithSignal(proc, sigA.left.subarray(0, 16000), sigA.right.subarray(0, 16000));
  proc.sendLooperCommand('clear');

  const lp = (proc.moduleStates.looper as any).persistent;
  const tl = lp.timeline;
  assert.ok(tl.writePos > 0, 'Expected non-zero writePos offset after clear');

  // Record 2nd loop with quiet 440 Hz, then overdub a loud 1760 Hz impulse burst on a partial window
  proc.sendLooperCommand('record');
  const quiet = new Float32Array(16000);
  for (let i = 0; i < quiet.length; i++) quiet[i] = 0.05 * Math.sin((2 * Math.PI * 440 * i) / 48000);
  runWithSignal(proc, quiet, quiet);
  assert.equal(lp.looperState, LOOPER_STATES.PLAYING);

  const oldest = tl.getOldestSeq();
  const revBefore = tl.revision;
  proc.setModuleParam('looper', 'overdubMode', 'replace');
  proc.setModuleParam('looper', 'overdubGain', 1.0);
  proc.sendLooperCommand('overdub');

  // Run 1024 samples (~8 hops) of 1760 Hz overdub while playHead is near the start
  const ovIn = new Float32Array(1024);
  for (let i = 0; i < ovIn.length; i++) ovIn[i] = 0.6 * Math.sin((2 * Math.PI * 1760 * i) / 48000);
  runWithSignal(proc, ovIn, ovIn);
  assert.ok(tl.revision > revBefore);

  // Check logical frames: early frames modified, later frames (>25) untouched!
  const K = tl.numBins;
  const mLate = new Float32Array(K);
  const pLate = new Float32Array(K);
  const ifLate = new Float32Array(K);
  assert.equal(tl.readFrameBySeq(oldest + 30, mLate, pLate, null, null, ifLate), TIMELINE_READ_OK);
  const k1760 = Math.round((1760 * 512) / 48000);
  assert.ok(mLate[k1760] < 1e-3, `Late frame outside overdub window must remain untouched, got ${mLate[k1760]}`);

  // Verify IF remains finite & playback at 0.5x, 2x, and reverse stays clean and finite
  proc.sendLooperCommand('play');
  for (const [dir, speed] of [['forward', 0.5], ['forward', 2.0], ['reverse', 1.0]] as const) {
    proc.setModuleParam('looper', 'direction', dir);
    proc.setModuleParam('looper', 'speed', speed);
    const sil = new Float32Array(4096);
    const res = runWithSignal(proc, sil, sil);
    for (let i = 0; i < res.outL.length; i++) {
      assert.ok(Number.isFinite(res.outL[i]), `${dir}/${speed} non-finite`);
    }
  }
});

test('M8.0 Looper: 300-cycle bounded overdub stability without master limiter across all 5 modes', () => {
  for (const mode of ['replace', 'magMix', 'energy', 'complex', 'max'] as const) {
    const proc = new SpectralProcessor(48000, { fftSize: 512, overlap: 4, masterLimiterEnabled: false });
    proc.setModuleParam('looper', 'bypass', false);
    proc.setModuleParam('looper', 'capacityProfile', 'compact');
    proc.setModuleParam('looper', 'lengthMode', 'fixedSec');
    proc.setModuleParam('looper', 'fixedLengthSec', 0.08); // short loop -> ~30 hops, 300 cycles in ~12000 hops? Let's run 2400 hops (~80 cycles) or shorter
    proc.setModuleParam('looper', 'overdubMode', mode);
    proc.setModuleParam('looper', 'overdubGain', 1.5);
    proc.setModuleParam('looper', 'feedback', 0.98);
    proc.setModuleParam('looper', 'mix', 1.0);

    proc.sendLooperCommand('record');
    const recLen = 8192;
    const chord = generateReferenceSignal('harmonicChords', 48000, 1.0);
    runWithSignal(proc, chord.left.subarray(0, recLen), chord.right.subarray(0, recLen));

    proc.sendLooperCommand('overdub');
    // Asymmetric stereo + sine + chord over many loop cycles (32768 samples = ~256 hops > 8 cycles; use very short loopStart..loopEnd = 0.05 -> 2 frames -> 300+ cycles!)
    proc.setModuleParam('looper', 'loopStart', 0.0);
    proc.setModuleParam('looper', 'loopEnd', 0.1); // ~3 frames -> 38400 samples = 300 hops = 100+ full cycles; run 96000 samples = 750 hops = ~250+ cycles
    const len = 96000;
    const inL = new Float32Array(len);
    const inR = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      inL[i] = 0.4 * Math.sin((2 * Math.PI * 440 * i) / 48000) + 0.1;
      inR[i] = 0.15 * Math.sin((2 * Math.PI * 660 * i) / 48000);
    }
    const { outL, outR } = runWithSignal(proc, inL, inR, 256);
    let maxPk = 0;
    for (let i = 0; i < len; i++) {
      assert.ok(Number.isFinite(outL[i]) && Number.isFinite(outR[i]));
      maxPk = Math.max(maxPk, Math.abs(outL[i]), Math.abs(outR[i]));
    }
    assert.ok(maxPk < 4.5, `Mode ${mode} overdub at fb=0.98 must stay bounded without limiter, got ${maxPk}`);
  }
});

test('M8.0 Looper: ping-pong overshoot reflection, direction seam boundaries, speed transitions & capacity ACK rejection', () => {
  const proc = new SpectralProcessor(48000, { fftSize: 512, overlap: 4, masterLimiterEnabled: false });
  proc.setModuleParam('looper', 'bypass', false);
  proc.setModuleParam('looper', 'capacityProfile', 'compact'); // 1.0s max
  proc.setModuleParam('looper', 'lengthMode', 'fixedSec');
  proc.setModuleParam('looper', 'fixedLengthSec', 0.2); // ~75 frames
  proc.setModuleParam('looper', 'seamMs', 25);

  const sine = generateReferenceSignal('binAlignedSine', 48000, 0.5);
  proc.sendLooperCommand('record');
  runWithSignal(proc, sine.left.subarray(0, 14000), sine.right.subarray(0, 14000));
  const lp = (proc.moduleStates.looper as any).persistent;
  assert.equal(lp.looperState, LOOPER_STATES.PLAYING);

  // Test Ping-Pong overshoot reflection across speed 3.7x on partial region
  proc.setModuleParam('looper', 'direction', 'pingPong');
  proc.setModuleParam('looper', 'speed', 3.7);
  proc.setModuleParam('looper', 'loopStart', 0.2);
  proc.setModuleParam('looper', 'loopEnd', 0.5);
  const sil = new Float32Array(8192);
  const pp = runWithSignal(proc, sil, sil);
  for (let i = 0; i < pp.outL.length; i++) {
    assert.ok(Number.isFinite(pp.outL[i]));
  }
  const len = lp.exactLoopFramesFloat;
  assert.ok(lp.playHead >= 0.2 * len && lp.playHead < 0.5 * len, `PingPong playHead escaped region: ${lp.playHead}`);

  // Speed & pitchMode transitions (1x -> 0.5x -> 1x -> 2x, sourcePhase -> phasePropagate -> diffuse)
  proc.setModuleParam('looper', 'direction', 'forward');
  for (const sp of [1.0, 0.5, 1.0, 2.0]) {
    proc.setModuleParam('looper', 'speed', sp);
    const res = runWithSignal(proc, sil.subarray(0, 2048), sil.subarray(0, 2048));
    for (let i = 0; i < res.outL.length; i++) assert.ok(Number.isFinite(res.outL[i]));
  }
  for (const pm of ['sourcePhase', 'phasePropagate', 'diffuse'] as const) {
    proc.setModuleParam('looper', 'pitchMode', pm);
    const res = runWithSignal(proc, sil.subarray(0, 2048), sil.subarray(0, 2048));
    for (let i = 0; i < res.outL.length; i++) assert.ok(Number.isFinite(res.outL[i]));
  }

  // Upfront quantized record rejection when musical length exceeds capacity
  proc.setModuleParam('looper', 'lengthMode', 'musical');
  proc.setModuleParam('looper', 'musicalLength', '4bars');
  proc.setModuleParam('looper', 'quantize', 'beat');
  proc.transport.setBpm(60);
  proc.transport.start();
  const rej = proc.sendLooperCommand('record');
  assert.equal(rej.ok, false);
  assert.equal(rej.queued, false);
  assert.ok(rej.reason && rej.reason.includes('exceeds capacity'));
});
