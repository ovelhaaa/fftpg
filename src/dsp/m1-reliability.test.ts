import test from 'node:test';
import assert from 'node:assert/strict';
import { createDspBundle } from './dsp-core.js';
import { createDefaultState, cloneState, FACTORY_PRESETS } from './presets.js';
import { createSeededRng, generateReferenceSignal } from './fixtures.js';
import { buildWorkletSource } from './worklet-loader.js';
import { SpectralAudioEngine } from '../audio/engine.js';

const {
  SpectralProcessor,
  PARAM_SPECS,
  STATE_POLICIES,
  VALID_MODULE_IDS,
  softLimitMagnitude,
} = createDspBundle();

function bypassAll(engine: any, exceptId: string | null = null) {
  for (const id of VALID_MODULE_IDS) {
    engine.setModuleParam(id, 'bypass', id !== exceptId);
  }
}

function runBlocks(
  engine: any,
  inL: Float32Array,
  inR: Float32Array | null,
  blockSize: number,
  scL: Float32Array | null = null,
  scR: Float32Array | null = null
) {
  const n = inL.length;
  const outL = new Float32Array(n);
  const outR = new Float32Array(n);
  for (let off = 0; off < n; off += blockSize) {
    const len = Math.min(blockSize, n - off);
    const iL = inL.subarray(off, off + len);
    const inArg = inR ? [iL, inR.subarray(off, off + len)] : [iL];
    const oL = new Float32Array(len);
    const oR = new Float32Array(len);
    let scArg: Float32Array[] | null = null;
    if (scL) {
      scArg = scR ? [scL.subarray(off, off + len), scR.subarray(off, off + len)] : [scL.subarray(off, off + len)];
    }
    engine.processBlock(inArg, [oL, oR], scArg);
    outL.set(oL, off);
    outR.set(oR, off);
  }
  return { outL, outR };
}

function rmsSlice(arr: Float32Array, start: number, end = arr.length) {
  let sum = 0;
  let cnt = 0;
  for (let i = start; i < end; i++) {
    sum += arr[i] * arr[i];
    cnt++;
  }
  return cnt > 0 ? Math.sqrt(sum / cnt) : 0;
}

// --- M1.2: Synchronized Stereo STFT & Variable Render Quantums ---

test('M1.2: Neutral reconstruction passes across all 36 (FFT x Overlap x Window) combinations with maxErr < 1e-4', () => {
  const sr = 48000;
  const fftSizes = [512, 1024, 2048, 4096];
  const overlaps = [2, 4, 8];
  const windows = ['hann', 'blackman', 'rectangular'];

  for (const N of fftSizes) {
    for (const ov of overlaps) {
      for (const win of windows) {
        const engine = new SpectralProcessor(sr, {
          fftSize: N,
          overlap: ov,
          windowType: win,
          dryWet: 1.0,
          masterLimiterEnabled: false,
        });
        bypassAll(engine);

        const total = N * 3 + 512;
        const sig = generateReferenceSignal('decorrelatedStereo', sr, total / sr, 1234);
        const { outL, outR } = runBlocks(engine, sig.left.subarray(0, total), sig.right.subarray(0, total), 128);
        const latency = engine.latencySamples ?? (N - 1);

        let maxErr = 0;
        for (let i = N + 256; i < total; i++) {
          const eL = Math.abs(outL[i] - sig.left[i - latency]);
          const eR = Math.abs(outR[i] - sig.right[i - latency]);
          if (eL > maxErr) maxErr = eL;
          if (eR > maxErr) maxErr = eR;
        }
        assert.ok(
          maxErr < 1e-4,
          `Neutral reconstruction failed for N=${N}, ov=${ov}, win=${win}: maxErr=${maxErr}`
        );
      }
    }
  }
});

test('M1.2: Variable & irregular render quantums (32, 64, 128, 256, 37, 193, 513) produce identical outputs', () => {
  const sr = 48000;
  // Use N=512, overlap=8 -> hop=64 so blockSizes 128/193/256/513 exercise multi-hop quantums!
  const N = 512;
  const ov = 8;
  const total = 4096;
  const sig = generateReferenceSignal('decorrelatedStereo', sr, total / sr, 42);
  const inL = sig.left.subarray(0, total);
  const inR = sig.right.subarray(0, total);

  const makeEngine = () => {
    const e = new SpectralProcessor(sr, { fftSize: N, overlap: ov, windowType: 'hann', dryWet: 0.75 });
    bypassAll(e, 'delay');
    e.setModuleParam('delay', 'feedback', 0.4);
    e.setModuleParam('delay', 'mix', 0.6);
    e.setModuleParam('pan', 'bypass', false);
    e.setModuleParam('pan', 'mode', 'drift');
    return e;
  };

  const ref = runBlocks(makeEngine(), inL, inR, 128);

  for (const bs of [32, 64, 256, 37, 193, 513]) {
    const res = runBlocks(makeEngine(), inL, inR, bs);
    let maxDiff = 0;
    for (let i = 0; i < total; i++) {
      const dL = Math.abs(res.outL[i] - ref.outL[i]);
      const dR = Math.abs(res.outR[i] - ref.outR[i]);
      if (dL > maxDiff) maxDiff = dL;
      if (dR > maxDiff) maxDiff = dR;
    }
    assert.ok(maxDiff < 1e-5, `Quantum invariance broken for blockSize=${bs}: maxDiff=${maxDiff}`);
  }
});

test('M1.2: Stereo channel isolation (L-only, R-only, identical L/R) and mono->stereo->mono clock lockstep', () => {
  const sr = 48000;
  const N = 1024;

  // L-only stays strictly in L; R stays 0
  const engL = new SpectralProcessor(sr, { fftSize: N, overlap: 4, windowType: 'hann', dryWet: 1.0 });
  bypassAll(engL);
  const sigL = generateReferenceSignal('leftOnly', sr, 0.25, 11);
  const resL = runBlocks(engL, sigL.left, sigL.right, 128);
  assert.ok(rmsSlice(resL.outL, N + 256) > 0.15, 'L-only should have strong L output');
  assert.ok(rmsSlice(resL.outR, N + 256) < 1e-6, 'L-only should have silent R output');

  // R-only stays strictly in R; L stays 0
  const engR = new SpectralProcessor(sr, { fftSize: N, overlap: 4, windowType: 'hann', dryWet: 1.0 });
  bypassAll(engR);
  const sigR = generateReferenceSignal('rightOnly', sr, 0.25, 11);
  const resR = runBlocks(engR, sigR.left, sigR.right, 128);
  assert.ok(rmsSlice(resR.outR, N + 256) > 0.15, 'R-only should have strong R output');
  assert.ok(rmsSlice(resR.outL, N + 256) < 1e-6, 'R-only should have silent L output');

  // Mono -> Stereo -> Mono + Pan bypass toggle keeps L and R sample clocks locked
  const engTrans = new SpectralProcessor(sr, { fftSize: N, overlap: 4, windowType: 'hann', dryWet: 1.0 });
  bypassAll(engTrans);
  const tone = generateReferenceSignal('binAlignedSine', sr, 0.4, 7);
  const bs = 128;
  for (let b = 0; b < 60; b++) {
    const off = b * bs;
    const oL = new Float32Array(bs);
    const oR = new Float32Array(bs);
    if (b === 20) engTrans.setModuleParam('pan', 'bypass', false);
    if (b === 40) engTrans.setModuleParam('pan', 'bypass', true);
    const inCh = b >= 15 && b < 45
      ? [tone.left.subarray(off, off + bs), tone.right.subarray(off, off + bs)]
      : [tone.left.subarray(off, off + bs)];
    engTrans.processBlock(inCh, [oL, oR]);
    assert.ok(engTrans.channels);
    assert.equal(engTrans.channels[0].writePos, engTrans.channels[1].writePos);
    assert.equal(engTrans.channels[0].hopCounter, engTrans.channels[1].hopCounter);
    for (let i = 0; i < bs; i++) {
      assert.ok(Number.isFinite(oL[i]) && Number.isFinite(oR[i]));
    }
  }
});

// --- M1.3: Sidechain B Synchronization & Stereo-Linked Vocoder ---

test('M1.3: Stereo-Linked Vocoder handles R-only modulator, L/R symmetry, and 180-deg out-of-phase stereo without cancellation', () => {
  const sr = 48000;
  const N = 1024;
  const dur = 0.5;
  const carrier = generateReferenceSignal('sidechainCarrier', sr, dur, 99);
  const leftOnly = generateReferenceSignal('leftOnly', sr, dur, 55);
  const rightOnly = generateReferenceSignal('rightOnly', sr, dur, 55);
  // Make exact symmetric L-only and R-only with identical waveform
  const symL = leftOnly.left;
  const zeros = new Float32Array(symL.length);
  const invR = new Float32Array(symL.length);
  for (let i = 0; i < symL.length; i++) invR[i] = -symL[i];

  const runVoc = (inL: Float32Array, inR: Float32Array) => {
    const e = new SpectralProcessor(sr, { fftSize: N, overlap: 4, windowType: 'hann', dryWet: 1.0 });
    bypassAll(e, 'vocoder');
    e.setModuleParam('vocoder', 'mode', 'classic');
    e.setModuleParam('vocoder', 'routing', 'mainMod');
    e.setModuleParam('vocoder', 'bands', 24);
    e.setModuleParam('vocoder', 'sibilance', 0);
    e.setModuleParam('vocoder', 'mix', 1.0);
    return runBlocks(e, inL, inR, 128, carrier.left, carrier.right);
  };

  const outLeftOnly = runVoc(symL, zeros);
  const outRightOnly = runVoc(zeros, symL);
  const outInPhase = runVoc(symL, symL);
  const outOutOfPhase = runVoc(symL, invR);

  const rmsLO = rmsSlice(outLeftOnly.outL, N * 3);
  const rmsRO = rmsSlice(outRightOnly.outR, N * 3);
  const rmsInPh = rmsSlice(outInPhase.outL, N * 3);
  const rmsOutPh = rmsSlice(outOutOfPhase.outL, N * 3);

  assert.ok(rmsRO > 0.025, `R-only modulator must produce strong vocoder output (got rms=${rmsRO})`);
  assert.ok(Math.abs(rmsLO - rmsRO) < 1e-4, `L-only and R-only modulators must be symmetric (${rmsLO} vs ${rmsRO})`);
  assert.ok(
    Math.abs(rmsRO / rmsInPh - Math.SQRT1_2) < 0.05,
    `Single-channel stereo modulator should scale near sqrt(0.5) of dual-channel (${rmsRO / rmsInPh})`
  );
  assert.ok(
    Math.abs(rmsInPh - rmsOutPh) < 1e-4,
    `Out-of-phase stereo modulator must not cancel in Stereo-Linked envelope (${rmsInPh} vs ${rmsOutPh})`
  );
  assert.ok(rightOnly.right.length > 0);
});

test('M1.3: Sidechain B stays synchronized across multi-hop quantums (N=512, ov=8), bypass->active, and disconnect/reconnect', () => {
  const sr = 48000;
  const N = 512;
  const ov = 8; // hop = 64 -> 2 hops per 128-sample block, 4 hops per 256-sample block!
  const dur = 0.4;
  const modSig = generateReferenceSignal('syntheticPerc', sr, dur, 21);
  const carSig = generateReferenceSignal('sidechainCarrier', sr, dur, 22);

  const runWithBs = (bs: number) => {
    const e = new SpectralProcessor(sr, { fftSize: N, overlap: ov, windowType: 'hann', dryWet: 1.0 });
    bypassAll(e, 'vocoder');
    e.setModuleParam('vocoder', 'mode', 'classic');
    e.setModuleParam('vocoder', 'routing', 'mainMod');
    e.setModuleParam('vocoder', 'sibilance', 0);
    const out = runBlocks(e, modSig.left, modSig.right, bs, carSig.left, carSig.right);
    assert.equal(e.scFrameIndex, e.frameIndex, 'Sidechain frameIndex must match Main STFT frameIndex');
    return out;
  };

  const ref128 = runWithBs(128);
  const res64 = runWithBs(64);
  const res256 = runWithBs(256);

  let maxDiff64 = 0;
  let maxDiff256 = 0;
  for (let i = 0; i < ref128.outL.length; i++) {
    maxDiff64 = Math.max(maxDiff64, Math.abs(res64.outL[i] - ref128.outL[i]), Math.abs(res64.outR[i] - ref128.outR[i]));
    maxDiff256 = Math.max(maxDiff256, Math.abs(res256.outL[i] - ref128.outL[i]), Math.abs(res256.outR[i] - ref128.outR[i]));
  }
  assert.ok(maxDiff64 < 1e-5, `Multi-hop sidechain diverged at bs=64: ${maxDiff64}`);
  assert.ok(maxDiff256 < 1e-5, `Multi-hop sidechain diverged at bs=256: ${maxDiff256}`);

  // Continuous sidechain ring update during bypass + disconnect/reconnect safety
  const eDisc = new SpectralProcessor(sr, { fftSize: 1024, overlap: 4, windowType: 'hann', dryWet: 1.0 });
  bypassAll(eDisc); // vocoder bypassed initially
  for (let b = 0; b < 24; b++) {
    const oL = new Float32Array(128);
    const oR = new Float32Array(128);
    const off = b * 128;
    eDisc.processBlock(
      [modSig.left.subarray(off, off + 128)],
      [oL, oR],
      [carSig.left.subarray(off, off + 128)]
    );
  }
  assert.equal(eDisc.scFrameIndex, -1, 'Sidechain FFT should not run while Vocoder is bypassed');
  // Now enable Vocoder with disconnected sidechain (null) -> finite silent carrier
  eDisc.setModuleParam('vocoder', 'bypass', false);
  for (let b = 24; b < 44; b++) {
    const oL = new Float32Array(128);
    const oR = new Float32Array(128);
    const off = b * 128;
    eDisc.processBlock([modSig.left.subarray(off, off + 128)], [oL, oR], null);
    for (let i = 0; i < 128; i++) assert.ok(Number.isFinite(oL[i]) && Number.isFinite(oR[i]));
  }
  assert.equal(eDisc.scConnected, false);
  assert.equal(eDisc.scFrameIndex, eDisc.frameIndex);
});

// --- M1.4: Explicit DSP State Lifecycle ---

test('M1.4: Spectral Delay bypass ages out stale echoes and same-STFT preset recall resets all temporal states', () => {
  const sr = 48000;
  const N = 1024;
  const engine = new SpectralProcessor(sr, { fftSize: N, overlap: 4, windowType: 'hann', dryWet: 1.0 });
  bypassAll(engine, 'delay');
  engine.setModuleParam('delay', 'curve', new Array(64).fill(0.1)); // ~200ms
  engine.setModuleParam('delay', 'feedback', 0.85);
  engine.setModuleParam('delay', 'mix', 1.0);

  const perc = generateReferenceSignal('syntheticPerc', sr, 0.4, 33);
  const silence = new Float32Array(128);

  // Feed loud audio into Delay
  runBlocks(engine, perc.left, perc.right, 128);

  // Bypass Delay and run > 0.35s of silence so delay slots age out / invalidate
  engine.setModuleParam('delay', 'bypass', true);
  for (let b = 0; b < 140; b++) {
    const oL = new Float32Array(128);
    const oR = new Float32Array(128);
    engine.processBlock([silence, silence], [oL, oR]);
  }

  // Reactivate Delay while still feeding silence -> ZERO stale echoes!
  engine.setModuleParam('delay', 'bypass', false);
  let maxStale = 0;
  for (let b = 0; b < 60; b++) {
    const oL = new Float32Array(128);
    const oR = new Float32Array(128);
    engine.processBlock([silence, silence], [oL, oR]);
    for (let i = 0; i < 128; i++) {
      maxStale = Math.max(maxStale, Math.abs(oL[i]), Math.abs(oR[i]));
    }
  }
  assert.ok(maxStale < 1e-5, `Spectral Delay replayed stale echo after bypass: max=${maxStale}`);

  // Same-STFT preset recall clears Delay & Freeze tails
  const ePreset = new SpectralProcessor(sr, { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 });
  const drone = cloneState(FACTORY_PRESETS.find((p) => p.id === 'shimmering-drone')!.state);
  ePreset.applyFullState(drone);
  ePreset.setModuleParam('blur', 'freeze', true);
  runBlocks(ePreset, perc.left, perc.right, 128);

  // Load neutral init state with IDENTICAL STFT (2048/4/hann) -> must clear all temporal states
  const initState = createDefaultState();
  initState.modules.delay.bypass = false;
  initState.modules.delay.mix = 1.0;
  initState.modules.blur.bypass = false;
  initState.modules.blur.freeze = false;
  ePreset.applyFullState(initState);

  let tailPeak = 0;
  for (let b = 0; b < 40; b++) {
    const oL = new Float32Array(128);
    const oR = new Float32Array(128);
    ePreset.processBlock([silence, silence], [oL, oR]);
    if (b >= 20) {
      for (let i = 0; i < 128; i++) tailPeak = Math.max(tailPeak, Math.abs(oL[i]));
    }
  }
  assert.ok(tailPeak < 1e-5, `Same-STFT preset recall leaked previous delay/freeze tail: ${tailPeak}`);
});

test('M1.4: Chain reordering conservatively resets stateful modules whose predecessors changed', () => {
  const sr = 48000;
  const engine = new SpectralProcessor(sr, { fftSize: 1024, overlap: 4, windowType: 'hann', dryWet: 1.0 });
  bypassAll(engine, 'delay');
  const sig = generateReferenceSignal('multitone', sr, 0.25, 19);
  runBlocks(engine, sig.left, sig.right, 128);

  const resetsBefore = engine.getDiagnostics().stateResets;
  const newOrder = VALID_MODULE_IDS.slice().reverse();
  engine.setChainOrder(newOrder);
  const resetsAfter = engine.getDiagnostics().stateResets;
  assert.ok(resetsAfter > resetsBefore, 'Reordering chain should conservatively reset predecessor-dependent stateful modules');
});

// --- M1.5: C1 Continuous Spectral Soft-Limiter & Numerical Diagnostics ---

test('M1.5: softLimitMagnitude is linear <= knee, C1 continuous at knee, strictly monotonic, < ceiling, and NaN-safe', () => {
  const knee = 1400;
  const ceiling = 2000;

  // Linear below knee
  assert.equal(softLimitMagnitude(0, knee, ceiling), 0);
  assert.equal(softLimitMagnitude(500, knee, ceiling), 500);
  assert.equal(softLimitMagnitude(knee, knee, ceiling), knee);

  // C1 derivative continuity across knee
  const eps = 1e-4;
  const leftSlope = (softLimitMagnitude(knee, knee, ceiling) - softLimitMagnitude(knee - eps, knee, ceiling)) / eps;
  const rightSlope = (softLimitMagnitude(knee + eps, knee, ceiling) - softLimitMagnitude(knee, knee, ceiling)) / eps;
  assert.ok(Math.abs(leftSlope - 1.0) < 1e-5, `Left derivative at knee must be 1: ${leftSlope}`);
  assert.ok(Math.abs(rightSlope - 1.0) < 1e-4, `Right derivative at knee must be 1 (C1 continuity): ${rightSlope}`);

  // Strict monotonicity across transition and deep saturation
  let prev = -1;
  for (const m of [0, 100, 1399.9, 1400, 1400.1, 1500, 1800, 2500, 5000, 1e5, 1e9]) {
    const val = softLimitMagnitude(m, knee, ceiling);
    assert.ok(val >= prev, `Non-monotonic at m=${m}: ${val} < ${prev}`);
    assert.ok(val < ceiling, `Must remain strictly < ceiling (${ceiling}): got ${val} at m=${m}`);
    prev = val;
  }

  // Non-finite & negative safety
  assert.equal(softLimitMagnitude(-5, knee, ceiling), 0);
  assert.equal(softLimitMagnitude(Number.NaN, knee, ceiling), 0);
  assert.equal(softLimitMagnitude(Number.POSITIVE_INFINITY, knee, ceiling), 0);
  assert.equal(softLimitMagnitude(Number.NEGATIVE_INFINITY, knee, ceiling), 0);
});

test('M1.5: Non-finite inputs are sanitized and counted in diagnostics; extreme spectral limiting increments counter', () => {
  const sr = 48000;
  const engine = new SpectralProcessor(sr, { fftSize: 1024, overlap: 4, windowType: 'hann', dryWet: 1.0 });
  bypassAll(engine, 'delay');
  engine.setModuleParam('delay', 'feedback', 0.92);
  engine.setModuleParam('delay', 'mix', 1.0);
  engine.setModuleParam('delay', 'curve', new Array(64).fill(0.02));

  const badIn = new Float32Array(128).fill(0.8);
  badIn[5] = Number.NaN;
  badIn[17] = Number.POSITIVE_INFINITY;
  const outL = new Float32Array(128);
  const outR = new Float32Array(128);
  engine.processBlock([badIn, badIn], [outL, outR]);

  for (let i = 0; i < 128; i++) {
    assert.ok(Number.isFinite(outL[i]) && Number.isFinite(outR[i]), 'Output must stay finite under NaN/Inf input');
  }
  const d1 = engine.getDiagnostics();
  assert.ok(d1.nonFiniteInputs >= 4, `Expected >=4 nonFiniteInputs (2ch x 2 bad samples), got ${d1.nonFiniteInputs}`);
  assert.equal(d1.nonFiniteOutputs, 0);

  // Trigger spectral limiter directly via high-energy Delay frames
  assert.ok(engine.channels && engine.numBins && engine.fftSize);
  const ch0 = engine.channels[0];
  const bins = engine.numBins;
  for (let f = 0; f < 30; f++) {
    const m = new Float32Array(bins).fill(engine.fftSize * 0.9);
    const p = new Float32Array(bins).fill(0.5);
    engine.applySpectralDelay(m, p, bins, ch0);
  }
  assert.ok(engine.getDiagnostics().spectralLimitingEvents > 0, 'Expected spectralLimitingEvents > 0 under intense delay');
});

// --- M1.6: Phase Continuity & Time-Constant Parameter Smoothing ---

test('M1.6: Pitch Shifter & Warp bypass->active transitions and phaseLock toggle remain continuous and finite', () => {
  const sr = 48000;
  const N = 1024;
  const engine = new SpectralProcessor(sr, { fftSize: N, overlap: 4, windowType: 'hann', dryWet: 1.0 });
  bypassAll(engine);
  engine.setModuleParam('pitch', 'pitchSemitones', 7);
  engine.setModuleParam('warp', 'amount', 0.45);
  engine.setModuleParam('warp', 'lfoRate', 0.5);

  const sine = generateReferenceSignal('binMisalignedSine', sr, 0.8, 77);
  const bs = 128;
  const totalBlocks = Math.floor(sine.left.length / bs);

  for (let b = 0; b < totalBlocks; b++) {
    if (b === 30) {
      // Confirm phase trackers stayed synced during bypass
      assert.ok(engine.channels);
      assert.equal(engine.channels[0].hasPrevPitchPhase, true);
      assert.equal(engine.channels[0].hasPrevWarpPhase, true);
      engine.setModuleParam('pitch', 'bypass', false);
    }
    if (b === 70) {
      engine.setModuleParam('pitch', 'phaseLock', false);
    }
    if (b === 110) {
      engine.setModuleParam('pitch', 'bypass', true);
      engine.setModuleParam('warp', 'bypass', false);
    }
    const off = b * bs;
    const oL = new Float32Array(bs);
    const oR = new Float32Array(bs);
    engine.processBlock([sine.left.subarray(off, off + bs), sine.right.subarray(off, off + bs)], [oL, oR]);
    for (let i = 0; i < bs; i++) {
      assert.ok(Number.isFinite(oL[i]) && Number.isFinite(oR[i]));
      assert.ok(Math.abs(oL[i]) <= 1.0);
    }
  }
  // Warp LFO phase must stay identical across L and R
  assert.ok(engine.channels);
  assert.equal(engine.channels[0].warpLfoPhase, engine.channels[1].warpLfoPhase);
  assert.ok(engine.channels[0].warpLfoPhase > 0);
});

test('M1.6: Live mid-stream parameter changes smooth exponentially toward target without step jumps', () => {
  const sr = 48000;
  const engine = new SpectralProcessor(sr, { fftSize: 1024, overlap: 4, windowType: 'hann', dryWet: 0.0 });
  bypassAll(engine, 'filter');
  const sig = generateReferenceSignal('binAlignedSine', sr, 0.3, 12);

  // Process a few blocks so frameIndex > 0
  runBlocks(engine, sig.left.subarray(0, 2048), sig.right.subarray(0, 2048), 128);
  assert.ok(engine.frameIndex > 0);

  // Trigger sudden Dry/Wet jump 0 -> 1 mid-stream
  engine.setDryWet(1.0);
  const oL = new Float32Array(128);
  const oR = new Float32Array(128);
  engine.processBlock([sig.left.subarray(2048, 2176)], [oL, oR]);
  assert.ok(engine.dryWetCurrent > 0.05 && engine.dryWetCurrent < 0.95, `Dry/Wet should glide smoothly over 10ms, got ${engine.dryWetCurrent}`);

  // After 80 ms (~30 blocks) it must converge to 1.0
  for (let b = 0; b < 35; b++) {
    engine.processBlock([sig.left.subarray(2176, 2304)], [oL, oR]);
  }
  assert.ok(Math.abs(engine.dryWetCurrent - 1.0) < 1e-3, `Dry/Wet should converge to 1.0, got ${engine.dryWetCurrent}`);
});

// --- M1.7: Strict DSP Boundary Validation & Deterministic Fuzzing ---

test('M1.7: Parameter bounds unified (delay.feedback <= 0.92), chainOrder deduplicated, and deterministic fuzzing never crashes', () => {
  const engine = new SpectralProcessor(48000, { fftSize: 1024, overlap: 4, windowType: 'hann' });

  // Unified bound check
  assert.equal(PARAM_SPECS.delay.feedback.max, 0.92);
  engine.setModuleParam('delay', 'feedback', 0.99);
  assert.equal(engine.params.delay.feedback, 0.92);

  // Chain order deduplication & unknown rejection
  engine.setChainOrder(['pan', 'pan', 'unknown_mod', 'vocoder', 'filter']);
  assert.equal(engine.chainOrder.length, VALID_MODULE_IDS.length);
  assert.equal(new Set(engine.chainOrder).size, VALID_MODULE_IDS.length);
  assert.deepEqual(engine.chainOrder.slice(0, 3), ['pan', 'vocoder', 'filter']);

  // Deterministic fuzz test (500 invalid mutations)
  const rng = createSeededRng(0xbadc0ffe);
  const badValues: any[] = [
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    null,
    undefined,
    'invalid',
    {},
    [],
    [1, 2, 3],
    new Array(64).fill(Number.NaN),
    -999999,
    999999,
    true,
    false,
  ];
  const modNames = [...VALID_MODULE_IDS, 'nonexistent', '__proto__', 'constructor'];
  const keyNames = [
    'bypass',
    'curveDb',
    'curve',
    'curvePan',
    'feedback',
    'mix',
    'pitchSemitones',
    'mode',
    'bands',
    'topN',
    'unknownKey',
    '__proto__',
  ];

  const beforeInvalid = engine.getDiagnostics().invalidParamEvents;
  for (let i = 0; i < 500; i++) {
    const m = modNames[Math.floor(rng() * modNames.length)];
    const k = keyNames[Math.floor(rng() * keyNames.length)];
    const v = badValues[Math.floor(rng() * badValues.length)];
    assert.doesNotThrow(() => engine.setModuleParam(m, k, v));
    if (i % 25 === 0) {
      assert.doesNotThrow(() => engine.applyFullState({ global: { fftSize: v, overlap: v, dryWet: v }, chainOrder: v, modules: { [m]: { [k]: v } } }));
    }
  }
  assert.ok(engine.getDiagnostics().invalidParamEvents > beforeInvalid + 100);

  // Engine must still process audio cleanly with finite output after fuzzing
  const tone = generateReferenceSignal('multitone', 48000, 0.15, 5);
  const res = runBlocks(engine, tone.left, tone.right, 128);
  for (let i = 0; i < res.outL.length; i++) {
    assert.ok(Number.isFinite(res.outL[i]) && Number.isFinite(res.outR[i]), 'Engine must remain finite after fuzzing');
  }
});

// --- M1.8: Transactional AudioWorklet Reconfiguration Protocol ---

test('M1.8: Worklet processor executes transactional configure/fullState/batchParams/resetState and engine ignores stale transactionIds', () => {
  // Instantiate real compiled worklet class in a mock AudioWorklet environment
  let RegisteredCtor: any = null;
  const posted: any[] = [];
  class MockAudioWorkletProcessor {
    port = {
      onmessage: null as any,
      postMessage: (m: any) => posted.push(m),
    };
  }
  const registerProcessor = (_name: string, ctor: any) => {
    RegisteredCtor = ctor;
  };
  const src = buildWorkletSource();
  const factory = new Function('AudioWorkletProcessor', 'registerProcessor', 'sampleRate', src);
  factory(MockAudioWorkletProcessor, registerProcessor, 48000);
  assert.ok(RegisteredCtor, 'Worklet processor should register cleanly');

  const proc = new RegisteredCtor({ processorOptions: { initialConfig: { fftSize: 1024, overlap: 4, windowType: 'hann' } } });

  // Transactional configure: emits 'configured' (applied) immediately on cold processor,
  // and 'audioReady' (ready) only after real sample-clock WARM_UP completes
  proc.port.onmessage({ data: { type: 'configure', transactionId: 7, config: { fftSize: 2048, overlap: 8, windowType: 'blackman' } } });
  const ack = posted.find((m) => m.type === 'configured' && m.transactionId === 7);
  assert.ok(ack, 'Expected transactional configured acknowledgement');
  assert.equal(ack.status, 'applied');
  assert.equal(ack.config.fftSize, 2048);
  assert.equal(ack.config.overlap, 8);
  assert.equal(ack.config.windowType, 'blackman');
  assert.equal(
    posted.some((m) => m.type === 'audioReady' && m.transactionId === 7),
    false,
    'audioReady must NOT fire before WARM_UP completes'
  );
  // Feed >= latencySamples (2047) samples to complete WARM_UP
  const zIn = [new Float32Array(128), new Float32Array(128)];
  const zOut = [new Float32Array(128), new Float32Array(128)];
  for (let b = 0; b < 20; b++) {
    proc.process([zIn], [zOut]);
  }
  const readyMsg = posted.find((m) => m.type === 'audioReady' && m.transactionId === 7);
  assert.ok(readyMsg, 'Expected audioReady after WARM_UP completes');
  assert.equal(readyMsg.status, 'ready');

  // Coalesced batchParams + diagnostics
  proc.port.onmessage({
    data: {
      type: 'batchParams',
      updates: [
        { moduleId: 'delay', key: 'feedback', value: 0.8 },
        { moduleId: 'pitch', key: 'pitchSemitones', value: 5 },
      ],
      dryWet: 0.65,
    },
  });
  assert.equal(proc.engine.params.delay.feedback, 0.8);
  assert.equal(proc.engine.params.pitch.pitchSemitones, 5);
  assert.equal(proc.engine.dryWet, 0.65);

  proc.port.onmessage({ data: { type: 'getDiagnostics', transactionId: 9 } });
  const diag = posted.find((m) => m.type === 'diagnostics' && m.transactionId === 9);
  assert.ok(diag && typeof diag.diagnostics.frameIndex === 'number');

  // Verify SpectralAudioEngine ignores stale transaction confirmations
  const configuredEvents: any[] = [];
  const audioEngine = new SpectralAudioEngine({
    onConfigured: (msg: any) => configuredEvents.push(msg),
  });
  audioEngine.activeTxId = 5;
  audioEngine.effectiveConfig = { fftSize: 2048, overlap: 4, windowType: 'hann' };
  // Stale tx 3 arrives -> MUST be ignored
  audioEngine.handleWorkletConfigured({
    type: 'configured',
    transactionId: 3,
    config: { fftSize: 512, overlap: 2, windowType: 'rectangular' },
  });
  assert.equal(audioEngine.effectiveConfig.fftSize, 2048, 'Stale transactionId must be ignored');
  assert.equal(configuredEvents.length, 0);

  // Current tx 5 arrives -> accepted
  audioEngine.handleWorkletConfigured({
    type: 'configured',
    transactionId: 5,
    config: { fftSize: 4096, overlap: 4, windowType: 'blackman' },
  });
  assert.equal(audioEngine.effectiveConfig.fftSize, 4096);
  assert.equal(configuredEvents.length, 1);
});

// --- M1.10: Dry/Wet Alignment & Output Protection Separation ---

test('M1.10: Disabling masterLimiterEnabled yields exact mathematical transparency above 0.85 linear amplitude', () => {
  const sr = 48000;
  const N = 1024;
  const total = 4096;
  const loudSine = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    loudSine[i] = 0.96 * Math.sin((2 * Math.PI * 440 * i) / sr);
  }

  // With limiter OFF -> mathematically exact at Dry/Wet 0% and 100%
  for (const dw of [0.0, 1.0]) {
    const eOpen = new SpectralProcessor(sr, {
      fftSize: N,
      overlap: 4,
      windowType: 'hann',
      dryWet: dw,
      masterLimiterEnabled: false,
    });
    bypassAll(eOpen);
    const res = runBlocks(eOpen, loudSine, loudSine, 128);
    const latency = eOpen.latencySamples ?? (N - 1);
    let maxErr = 0;
    for (let i = N + 256; i < total; i++) {
      maxErr = Math.max(maxErr, Math.abs(res.outL[i] - loudSine[i - latency]));
    }
    assert.ok(maxErr < 1e-4, `Expected exact transparency at dryWet=${dw} with limiter off, got maxErr=${maxErr}`);
    assert.equal(eOpen.getDiagnostics().outputClippingEvents, 0);
  }

  // With limiter ON -> engages softClip above 0.85 and counts outputClippingEvents
  const eLim = new SpectralProcessor(sr, {
    fftSize: N,
    overlap: 4,
    windowType: 'hann',
    dryWet: 0.0,
    masterLimiterEnabled: true,
  });
  bypassAll(eLim);
  const resLim = runBlocks(eLim, loudSine, loudSine, 128);
  let peakLim = 0;
  for (let i = N + 256; i < total; i++) peakLim = Math.max(peakLim, Math.abs(resLim.outL[i]));
  assert.ok(peakLim < 0.96 && peakLim > 0.9, `Expected softClip compression of 0.96 peak, got ${peakLim}`);
  assert.ok(eLim.getDiagnostics().outputClippingEvents > 0);
});

test('M1.2: Stochastic modules (Phase jitter, Blur random freeze, Vocoder sibilance) preserve mono inputs without accidental stereoization', () => {
  const sr = 48000;
  const mono = generateReferenceSignal('syntheticPerc', sr, 0.35, 11);
  const sc = generateReferenceSignal('sidechainCarrier', sr, 0.35, 12);
  const maxDiff = (a: Float32Array, b: Float32Array) => {
    let m = 0;
    for (let i = 0; i < a.length; i++) {
      const d = Math.abs(a[i] - b[i]);
      if (d > m) m = d;
    }
    return m;
  };

  // 1. Phase Mangler jitter on mono -> L === R bit-identically
  const ePhase = new SpectralProcessor(sr, { fftSize: 1024, overlap: 4, windowType: 'hann' });
  bypassAll(ePhase);
  ePhase.setModuleParam('phase', 'bypass', false);
  ePhase.setModuleParam('phase', 'jitter', 0.65);
  const rPhase = runBlocks(ePhase, mono.left, mono.left, 128);
  assert.equal(maxDiff(rPhase.outL, rPhase.outR), 0, 'Phase jitter must preserve mono L===R');

  // 2. Blur random freeze on mono -> L === R bit-identically
  const eBlur = new SpectralProcessor(sr, { fftSize: 1024, overlap: 4, windowType: 'hann' });
  bypassAll(eBlur);
  eBlur.setModuleParam('blur', 'bypass', false);
  eBlur.setModuleParam('blur', 'freeze', true);
  eBlur.setModuleParam('blur', 'phaseMode', 'random');
  const rBlur = runBlocks(eBlur, mono.left, mono.left, 128);
  assert.equal(maxDiff(rBlur.outL, rBlur.outR), 0, 'Blur random freeze must preserve mono L===R');

  // 3. Vocoder with sibilance on mono -> L === R bit-identically
  const eVoc = new SpectralProcessor(sr, { fftSize: 1024, overlap: 4, windowType: 'hann' });
  bypassAll(eVoc);
  eVoc.setModuleParam('vocoder', 'bypass', false);
  eVoc.setModuleParam('vocoder', 'sibilance', 0.8);
  const rVoc = runBlocks(eVoc, mono.left, mono.left, 128, sc.left, sc.right);
  assert.equal(maxDiff(rVoc.outL, rVoc.outR), 0, 'Vocoder sibilance must preserve mono L===R');

  // 4. Stereo decorrelated input with Phase jitter stays genuinely stereo
  const stereo = generateReferenceSignal('decorrelatedStereo', sr, 0.35, 13);
  const eStereo = new SpectralProcessor(sr, { fftSize: 1024, overlap: 4, windowType: 'hann' });
  bypassAll(eStereo);
  eStereo.setModuleParam('phase', 'bypass', false);
  eStereo.setModuleParam('phase', 'jitter', 0.4);
  const rStereo = runBlocks(eStereo, stereo.left, stereo.right, 128);
  assert.ok(maxDiff(rStereo.outL, rStereo.outR) > 0.05, 'Stereo decorrelated signal must retain L/R separation');
});

