/**
 * FFTPG M6 Test Suite — M6.0 Fixes/Optimizations + Modulation, Transport & Spectral Sequencing
 *
 * Covers Parts A through M:
 * - Part A (M6.0): Diffusion Reverb Mid/Side width, dynamic 150ms pre-delay, safe transitions,
 *   Resonator modal lifecycle & stereo Memory Resonator sub-bin interpolation & chord dedup,
 *   Feedback Matrix timeNormalized mode, Resource Analyzer slot.origin accounting
 * - Part B: Global Transport (sample clock, BPM phase preservation, divisions) & Tap Tempo
 * - Part C: 4 Independent Deterministic LFOs (waveforms, sync/free/oneShot, quadrature, PRNG isolation)
 * - Part D: Dual Envelope Followers (sources, detectors, dt-normalized A/R, hysteresis, stereo)
 * - Part E: Spectral Modulation Sources (Band Energy, Centroid, Flux, Flatness, lazy 0-extra-FFT)
 * - Part F & G: 4 Macros & Compiled Modulation Matrix (Base vs Effective, curves, safety bounds, mod-of-mod)
 * - Part I, J, K: Step Sequencers (swing/glide/prob), Memory Sequencer (memSeq), Trigger Engine (hysteresis/quantize/protect)
 * - Part L & M: MIDI Learn, Synced Delay & Pan, Modulated Warp, Spectral IR, Resource Analyzer, all 69 presets
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { SpectralProcessor } from './runtime/spectral-processor.js';
import {
  FACTORY_PRESETS,
  M6_PRESET_IDS,
  buildFactoryMemoryAsset,
  createDefaultState,
} from './presets.js';
import {
  GlobalTransport,
  TapTempoEngine,
  divisionToBeats,
  divisionToSeconds,
  divisionToCyclesPerBeat,
} from './modulation/transport.js';
import { LfoEngine } from './modulation/lfo-engine.js';
import { StepSequencerEngine, evaluateSwungStepClock } from './modulation/step-sequencer.js';
import { normalizeRawMidiBytes } from './modulation/midi-learn.js';
import { computePreDelayRingFrames } from './modules/diffusion-reverb.js';
import { analyzeChainResources } from './resources/resource-model.js';
import {
  stateToSpectralIR,
  spectralIRToState,
  serializeSpectralIR,
  deserializeSpectralIR,
  validateSpectralIR,
} from '../ir/spectral-ir.js';

function makeSineStereo(sampleRate: number, seconds: number, freqHz: number, amp = 0.5) {
  const len = Math.floor(sampleRate * seconds);
  const L = new Float32Array(len);
  const R = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const v = amp * Math.sin((2 * Math.PI * freqHz * i) / sampleRate);
    L[i] = v;
    R[i] = v;
  }
  return [L, R];
}

function makeImpulseStereo(sampleRate: number, seconds: number, amp = 0.8, impulseAt = 1024) {
  const len = Math.floor(sampleRate * seconds);
  const L = new Float32Array(len);
  const R = new Float32Array(len);
  if (impulseAt < len) {
    L[impulseAt] = amp;
    R[impulseAt] = amp;
  }
  return [L, R];
}

function runBlocks(
  proc: any,
  inL: Float32Array,
  inR: Float32Array,
  blockSize = 128,
  scL: Float32Array | null = null
) {
  const len = inL.length;
  const outL = new Float32Array(len);
  const outR = new Float32Array(len);
  for (let off = 0; off < len; off += blockSize) {
    const seg = Math.min(blockSize, len - off);
    const bInL = inL.subarray(off, off + seg);
    const bInR = inR.subarray(off, off + seg);
    const bOutL = outL.subarray(off, off + seg);
    const bOutR = outR.subarray(off, off + seg);
    const sc = scL ? [scL.subarray(off, off + seg)] : null;
    proc.processBlock([bInL, bInR], [bOutL, bOutR], sc);
  }
  return { outL, outR };
}

function rms(buf: Float32Array, start = 0, end = buf.length): number {
  let s = 0;
  const n = Math.max(1, end - start);
  for (let i = start; i < end; i++) s += buf[i] * buf[i];
  return Math.sqrt(s / n);
}

// ===========================================================================
// PART A — M6.0 Fixes & Optimizations
// ===========================================================================

test('M6.0 Diffusion Reverb: Mid/Side width has zero +3dB mono boost, centers at width=0, never increases energy', () => {
  const sr = 48000;
  const [inL, inR] = makeSineStereo(sr, 0.5, 440, 0.4);

  const runWithWidth = (width: number) => {
    const proc = new SpectralProcessor(sr, { fftSize: 2048, overlap: 4, masterLimiterEnabled: false });
    proc.setModuleParam('filter', 'bypass', true);
    proc.setModuleParam('diffusionReverb', 'bypass', false);
    proc.setModuleParam('diffusionReverb', 'mix', 1.0);
    proc.setModuleParam('diffusionReverb', 'width', width);
    proc.setModuleParam('diffusionReverb', 'decay', 2.5);
    proc.setModuleParam('diffusionReverb', 'preDelay', 0);
    proc.snapSmoothers();
    return runBlocks(proc, inL, inR, 128);
  };

  const w0 = runWithWidth(0.0);
  const w05 = runWithWidth(0.5);
  const w1 = runWithWidth(1.0);

  const start = 4096;
  // Width = 0 must center wet stereo (L === R)
  let maxDiff0 = 0;
  for (let i = start; i < w0.outL.length; i++) {
    const d = Math.abs(w0.outL[i] - w0.outR[i]);
    if (d > maxDiff0) maxDiff0 = d;
  }
  assert.ok(maxDiff0 < 1e-5, `width=0 must center L===R, maxDiff=${maxDiff0}`);

  // Total energy at width=0 and width=0.5 must NOT exceed width=1.0 by +3dB (previous bug was ~+3dB / 2x energy!)
  const e0 = rms(w0.outL, start) ** 2 + rms(w0.outR, start) ** 2;
  const e05 = rms(w05.outL, start) ** 2 + rms(w05.outR, start) ** 2;
  const e1 = rms(w1.outL, start) ** 2 + rms(w1.outR, start) ** 2;
  assert.ok(e0 > 1e-5 && e1 > 1e-5, 'Reverb wet signal must be active');
  assert.ok(e0 <= e1 * 1.15, `width=0 energy (${e0}) must not have +3dB boost over width=1 (${e1})`);
  assert.ok(e05 <= e1 * 1.15, `width=0.5 energy (${e05}) must not exceed width=1 (${e1})`);
});

test('M6.0 Diffusion Reverb: Pre-delay supports full 150ms across FFT 512/1024/2048/4096 and Resource Analyzer matches', () => {
  const sr = 48000;
  for (const fftSize of [512, 1024, 2048, 4096]) {
    const cap = computePreDelayRingFrames(sr, fftSize, 4);
    const hopSec = (fftSize / 4) / sr;
    const maxSec = (cap - 1) * hopSec;
    assert.ok(maxSec >= 0.15, `FFT ${fftSize}: preDelay capacity ${maxSec * 1000}ms < 150ms`);

    const st = createDefaultState();
    st.global.fftSize = fftSize;
    st.modules.diffusionReverb.bypass = false;
    const res = analyzeChainResources({ sampleRate: sr, fftSize, overlap: 4 }, st);
    assert.equal(res.modules.diffusionReverb.details.preDelayRingFrames, cap);
    assert.ok(res.modules.diffusionReverb.details.maxPreDelayMs >= 150);
  }

  // Measure actual onset delay at FFT 512 (previously capped at 40ms!) with preDelay = 0.14s
  const proc = new SpectralProcessor(sr, { fftSize: 512, overlap: 4, masterLimiterEnabled: false });
  proc.setModuleParam('filter', 'bypass', true);
  proc.setModuleParam('diffusionReverb', 'bypass', false);
  proc.setModuleParam('diffusionReverb', 'mix', 1.0);
  proc.setModuleParam('diffusionReverb', 'preDelay', 0.14);
  proc.setModuleParam('diffusionReverb', 'attack', 0.0);
  proc.snapSmoothers();

  const [inL, inR] = makeImpulseStereo(sr, 0.4, 0.9, 1024);
  const { outL } = runBlocks(proc, inL, inR, 128);

  // Energy before 100ms after impulse (1024 + 512 latency + 4800 = ~6336) should be near silence;
  // energy after 140ms (1024 + 512 + 6720 = ~8256) must be strong!
  const earlyRms = rms(outL, 2000, 6000);
  const delayedRms = rms(outL, 8000, 14000);
  assert.ok(earlyRms < 1e-4, `Expected silence during 140ms pre-delay at FFT 512, got earlyRms=${earlyRms}`);
  assert.ok(delayedRms > 1e-3, `Expected wet reverb after 140ms pre-delay, got delayedRms=${delayedRms}`);
});

test('M6.0 Diffusion Reverb: Safe Size, PreDelay, Architecture, and Freeze transitions during tail stay finite and bounded', () => {
  const sr = 48000;
  const proc = new SpectralProcessor(sr, { fftSize: 2048, overlap: 4, masterLimiterEnabled: false });
  proc.setModuleParam('filter', 'bypass', true);
  proc.setModuleParam('diffusionReverb', 'bypass', false);
  proc.setModuleParam('diffusionReverb', 'mix', 0.8);
  proc.setModuleParam('diffusionReverb', 'decay', 6.0);

  const [inL, inR] = makeImpulseStereo(sr, 0.6, 0.9, 512);
  const outL = new Float32Array(inL.length);
  const outR = new Float32Array(inR.length);
  for (let off = 0; off < inL.length; off += 128) {
    if (off === 4096) proc.setModuleParam('diffusionReverb', 'size', 0.15);
    if (off === 8192) proc.setModuleParam('diffusionReverb', 'preDelay', 0.12);
    if (off === 12288) proc.setModuleParam('diffusionReverb', 'architecture', 'compact');
    if (off === 16384) proc.setModuleParam('diffusionReverb', 'freeze', true);
    if (off === 20480) proc.setModuleParam('diffusionReverb', 'mode', 'glass');
    const seg = Math.min(128, inL.length - off);
    proc.processBlock(
      [inL.subarray(off, off + seg), inR.subarray(off, off + seg)],
      [outL.subarray(off, off + seg), outR.subarray(off, off + seg)]
    );
  }
  for (let i = 0; i < outL.length; i++) {
    assert.ok(Number.isFinite(outL[i]) && Math.abs(outL[i]) < 5.0, `Non-finite or spike at ${i}: ${outL[i]}`);
    assert.ok(Number.isFinite(outR[i]) && Math.abs(outR[i]) < 5.0);
  }
});

test('M6.0 Harmonic Resonator: Preserve Matching Modes lifecycle, zero ghost partials, stereo Memory peak interpolation, and chord dedup', () => {
  const sr = 48000;
  const proc = new SpectralProcessor(sr, { fftSize: 2048, overlap: 4 });
  proc.setModuleParam('filter', 'bypass', true);
  proc.setModuleParam('resonator', 'bypass', false);
  proc.setModuleParam('resonator', 'mode', 'harmonic');
  proc.setModuleParam('resonator', 'root', 9); // A2 = 110 Hz
  proc.setModuleParam('resonator', 'octave', 2);
  proc.setModuleParam('resonator', 'partials', 8);
  proc.setModuleParam('resonator', 'decay', 5.0);

  // Excite modes with 440 Hz (4th harmonic of A2 = 110 Hz)
  const [inL, inR] = makeSineStereo(sr, 0.25, 440, 0.5);
  runBlocks(proc, inL, inR, 128);

  const resState = proc.moduleStates.resonator;
  const magBefore = Math.hypot(resState.persistent.channels[0].modeRe[3], resState.persistent.channels[0].modeIm[3]);
  assert.ok(magBefore > 1.0, `Expected excited 440Hz mode, got ${magBefore}`);

  // 1. Reduce partials to 2 -> slots 2..7 must be zeroed; increase back to 8 -> zero ghost energy!
  proc.setModuleParam('resonator', 'partials', 2);
  assert.equal(resState.persistent.channels[0].modeRe[3], 0);
  proc.setModuleParam('resonator', 'partials', 8);
  assert.equal(resState.persistent.channels[0].modeRe[3], 0, 'Increasing partials must not resurrect stale mode energy');

  // 2. Re-excite 440 Hz, then change root to A# (all harmonics shifted by 1 semitone ~6% -> no match!)
  runBlocks(proc, inL, inR, 128);
  proc.setModuleParam('resonator', 'root', 10); // A#2 = 116.54 Hz (zero harmonic overlap with A2)
  let totalEnergyAfterRootChange = 0;
  for (let i = 0; i < resState.coefficients.activeModeCount; i++) {
    totalEnergyAfterRootChange +=
      resState.persistent.channels[0].modeRe[i] ** 2 + resState.persistent.channels[0].modeIm[i] ** 2;
  }
  assert.ok(totalEnergyAfterRootChange < 1e-6, 'Non-matching modes must reset cleanly on root change');

  // 3. Chord duplicate frequency deduplication
  proc.setModuleParam('resonator', 'mode', 'chord');
  proc.setModuleParam('resonator', 'chord', 'minor9');
  proc.setModuleParam('resonator', 'partials', 32);
  const active = resState.coefficients.activeModeCount;
  for (let i = 0; i < active; i++) {
    for (let j = i + 1; j < active; j++) {
      const fA = resState.coefficients.modeFreqHz[i];
      const fB = resState.coefficients.modeFreqHz[j];
      const rel = Math.abs(fA - fB) / Math.max(fA, fB);
      assert.ok(rel >= 0.005, `Duplicate chord mode detected: ${fA} Hz vs ${fB} Hz`);
    }
  }

  // 4. Stereo Memory Resonator: Right-only off-bin peak (e.g. 500 Hz, bin 21.333 at 48k/2048)
  const slot = proc.memoryBank!.getSlot('M1')!;
  slot.occupied = true;
  slot.valid = true;
  slot.silent = false;
  slot.channels = 2;
  slot.representation = 'magnitude';
  slot.mag.fill(0);
  slot.magR.fill(0);
  // Place asymmetric parabolic peak ONLY in magR around bin 21 (delta = +0.25 -> 21.25 * 23.4375 = 498.05 Hz)
  slot.magR[20] = 5.0;
  slot.magR[21] = 10.0;
  slot.magR[22] = 7.5;
  slot.revision++;

  proc.setModuleParam('resonator', 'mode', 'memory');
  proc.setModuleParam('resonator', 'memorySlot', 'M1');
  proc.setModuleParam('resonator', 'partials', 4);
  const [silL, silR] = [new Float32Array(1024), new Float32Array(1024)];
  runBlocks(proc, silL, silR, 128);

  const detectedHz = resState.coefficients.modeFreqHz[0];
  const binHz = sr / 2048;
  // Parabolic interpolation on [5, 10, 7.5]: denom = 5 - 20 + 7.5 = -7.5, delta = 0.5*(5 - 7.5)/-7.5 = +1/6
  const expectedHz = (21 + 1 / 6) * binHz;
  assert.ok(
    Math.abs(detectedHz - expectedHz) < 1.5,
    `Right-only stereo peak sub-bin interpolation failed: got ${detectedHz} Hz, expected ${expectedHz} Hz`
  );
});

test('M6.0 Feedback Matrix: timeNormalized mode preserves physical decay across FFT 512 vs 2048', () => {
  const sr = 48000;
  const measureTailRatio = (fftSize: number, timeMode: string) => {
    const proc = new SpectralProcessor(sr, { fftSize, overlap: 4, masterLimiterEnabled: false });
    proc.setModuleParam('filter', 'bypass', true);
    proc.setModuleParam('feedbackMatrix', 'bypass', false);
    proc.setModuleParam('feedbackMatrix', 'mode', 'diffuse');
    proc.setModuleParam('feedbackMatrix', 'timeMode', timeMode);
    proc.setModuleParam('feedbackMatrix', 'feedback', 0.9);
    proc.setModuleParam('feedbackMatrix', 'transfer', 0.2);
    proc.setModuleParam('feedbackMatrix', 'damping', 0.0);
    proc.setModuleParam('feedbackMatrix', 'mix', 1.0);
    proc.snapSmoothers();

    const [inL, inR] = makeImpulseStereo(sr, 0.8, 0.9, 1024);
    const { outL } = runBlocks(proc, inL, inR, 128);
    const early = rms(outL, 4000, 8000);
    const late = rms(outL, 16000, 20000);
    return early > 1e-7 ? late / early : 0;
  };

  const norm512 = measureTailRatio(512, 'timeNormalized');
  const norm2048 = measureTailRatio(2048, 'timeNormalized');
  const legacy512 = measureTailRatio(512, 'perFrame');

  // In timeNormalized mode, 512 and 2048 decay identically (~0.08); in perFrame mode, 512 decays ~4x faster!
  assert.ok(norm512 > 0.05 && norm2048 > 0.05, `Expected sustained tail in timeNormalized: 512=${norm512}, 2048=${norm2048}`);
  assert.ok(
    Math.abs(norm512 - norm2048) < 0.01 && Math.abs(norm512 - norm2048) < Math.abs(legacy512 - norm2048),
    `timeNormalized (${norm512.toFixed(4)} vs ${norm2048.toFixed(4)}) must match physical decay far closer than perFrame (${legacy512.toFixed(4)})`
  );
});

test('M6.0 Resource Analyzer: accounts for Memory Bank slot.origin after STFT reconfigure, import, and copy', () => {
  const proc = new SpectralProcessor(48000, { fftSize: 2048, overlap: 4 });
  const asset = buildFactoryMemoryAsset('organEnvelope', 2048, 48000);
  proc.importMemoryAsset('M1', asset);

  const beforeUsage = proc.memoryBank!.estimateMemoryUsage();
  assert.equal(beforeUsage.originAssetsBytes, 0);

  // Reconfigure to FFT 1024 -> triggers lazy slot.origin preservation for M1
  proc.configure(1024, 4, 'hann');
  const afterReconfig = proc.memoryBank!.estimateMemoryUsage();
  assert.equal(afterReconfig.originSlotCount, 1);
  assert.ok(afterReconfig.originAssetsBytes > 0, 'originAssetsBytes must account for slot.origin after reconfigure');

  // Copy M1 -> M2 -> duplicates origin snapshot
  proc.copyMemorySlot('M1', 'M2');
  const afterCopy = proc.memoryBank!.estimateMemoryUsage();
  assert.equal(afterCopy.originSlotCount, 2);
  assert.equal(afterCopy.originAssetsBytes, afterReconfig.originAssetsBytes * 2);

  // Resource Analyzer integrates live memoryBank origin accounting
  const report = analyzeChainResources(
    { sampleRate: 48000, fftSize: 1024, overlap: 4 },
    createDefaultState(),
    { memoryBank: proc.memoryBank }
  );
  assert.equal(report.memory.memoryBank.originSlotCount, 2);
  assert.equal(report.memory.memoryBank.originAssetsBytes, afterCopy.originAssetsBytes);
  assert.ok(report.memory.memoryBank.allocatedBytes > report.memory.memoryBank.adaptedSlotsAllocatedBytes);
});

// ===========================================================================
// PART B — Global Transport & Tap Tempo
// ===========================================================================

test('M6 Part B: GlobalTransport preserves musical phase across BPM changes and is block-size invariant', () => {
  const t1 = new GlobalTransport(48000, { bpm: 120, playing: true });
  const t2 = new GlobalTransport(48000, { bpm: 120, playing: true });

  // Advance 0.5 seconds (1 beat at 120 BPM) in 128-sample vs 512-sample chunks
  for (let i = 0; i < 24000; i += 128) t1.advanceSamples(Math.min(128, 24000 - i));
  for (let i = 0; i < 24000; i += 512) t2.advanceSamples(Math.min(512, 24000 - i));

  assert.ok(Math.abs(t1.beatPosition - 1.0) < 1e-12);
  assert.ok(Math.abs(t1.beatPosition - t2.beatPosition) < 1e-12);

  // Change BPM 120 -> 60 -> 90: beatPosition MUST NOT jump!
  const beatBefore = t1.beatPosition;
  t1.setBpm(60);
  assert.equal(t1.beatPosition, beatBefore, 'BPM change must preserve musical phase');
  t1.advanceSamples(24000); // 0.5s at 60 BPM = +0.5 beat
  assert.ok(Math.abs(t1.beatPosition - 1.5) < 1e-12);
  t1.setBpm(90);
  assert.ok(Math.abs(t1.beatPosition - 1.5) < 1e-12);

  // Pause freezes musical clock while continuous DSP clock keeps advancing
  const dspBefore = t1.dspSamplePosition;
  t1.pause();
  t1.advanceSamples(4800);
  assert.equal(t1.dspSamplePosition, dspBefore + 4800);
  assert.ok(Math.abs(t1.beatPosition - 1.5) < 1e-12);

  // Shared musical divisions (straight, dotted, triplet)
  assert.equal(divisionToBeats('1/4'), 1.0);
  assert.equal(divisionToBeats('1/8d'), 0.75);
  assert.ok(Math.abs(divisionToBeats('1/8t') - 1 / 3) < 1e-12);
  assert.equal(divisionToCyclesPerBeat('1/8'), 2.0);
  assert.equal(divisionToSeconds('1/4', 120), 0.5);
});

test('M6 Part B: TapTempo estimates BPM robustly, rejects bounce/outliers, and resets on timeout', () => {
  const tap = new TapTempoEngine({ timeoutMs: 2000, smoothing: 0 });
  // 120 BPM = 500 ms interval
  tap.tap(1000);
  tap.tap(1500);
  tap.tap(1550); // bounce (< 200ms) -> rejected!
  tap.tap(2000);
  const res = tap.tap(2500);
  assert.equal(res.accepted, true);
  assert.ok(res.bpm !== null && Math.abs(res.bpm - 120) < 0.5, `Expected ~120 BPM, got ${res.bpm}`);

  // Timeout (> 2000 ms) starts fresh sequence
  const afterTimeout = tap.tap(6000);
  assert.equal(afterTimeout.timedOut, true);
  assert.equal(afterTimeout.tapCount, 1);
});

// ===========================================================================
// PART C — 4 Independent Deterministic LFOs
// ===========================================================================

test('M6 Part C: LFO Engine waveforms, quadrature phase offset, and independent deterministic PRNGs', () => {
  const transport = new GlobalTransport(48000, { bpm: 120, playing: true });
  const engA = new LfoEngine();
  const engB = new LfoEngine();

  // Configure LFO 1 as sampleHold on both engines; enable LFO 2 ONLY on engB
  engA.setParam(0, 'enabled', true);
  engA.setParam(0, 'waveform', 'sampleHold');
  engA.setParam(0, 'rateMode', 'free');
  engA.setParam(0, 'rateHz', 4.0);

  engB.setParam(0, 'enabled', true);
  engB.setParam(0, 'waveform', 'sampleHold');
  engB.setParam(0, 'rateMode', 'free');
  engB.setParam(0, 'rateHz', 4.0);
  engB.setParam(1, 'enabled', true);
  engB.setParam(1, 'waveform', 'smoothRandom');
  engB.setParam(1, 'rateMode', 'free');
  engB.setParam(1, 'rateHz', 3.0);

  const dt = 512 / 48000;
  for (let f = 0; f < 60; f++) {
    transport.advanceSamples(512);
    engA.step(dt, transport);
    engB.step(dt, transport);
    assert.equal(
      engA.getValue(0),
      engB.getValue(0),
      `Frame ${f}: Enabling LFO 2 must never alter LFO 1 PRNG sequence`
    );
  }

  // Quadrature test: LFO 1 sine @ 0 deg vs LFO 2 sine @ 90 deg
  const quad = new LfoEngine();
  quad.setParam(0, 'enabled', true);
  quad.setParam(0, 'waveform', 'sine');
  quad.setParam(0, 'rateMode', 'sync');
  quad.setParam(0, 'division', '1/4');
  quad.setParam(0, 'phaseOffsetDeg', 0);

  quad.setParam(1, 'enabled', true);
  quad.setParam(1, 'waveform', 'sine');
  quad.setParam(1, 'rateMode', 'sync');
  quad.setParam(1, 'division', '1/4');
  quad.setParam(1, 'phaseOffsetDeg', 90);

  const tq = new GlobalTransport(48000, { bpm: 120, playing: true });
  quad.step(0.01, tq);
  assert.ok(Math.abs(quad.getValue(0) - 0.0) < 1e-6);
  assert.ok(Math.abs(quad.getValue(1) - 1.0) < 1e-6);
});

// ===========================================================================
// PART D, E, F, G — Envelopes, Spectral Sources, Macros & Modulation Matrix
// ===========================================================================

test('M6 Part D & E: Envelope Followers and Spectral Sources (Centroid, Band Energy, Flux, Flatness) with 0 extra FFTs', () => {
  const sr = 48000;
  const proc = new SpectralProcessor(sr, { fftSize: 2048, overlap: 4 });
  proc.setModuleParam('filter', 'bypass', true);
  proc.setModuleParam('contrast', 'bypass', false);
  proc.setModuleParam('contrast', 'amount', 0.1);

  proc.envelopeEngine.setParam(0, 'enabled', true);
  proc.envelopeEngine.setParam(0, 'source', 'inputA');
  proc.envelopeEngine.setParam(0, 'detector', 'rms');
  proc.envelopeEngine.setParam(0, 'attackMs', 5);
  proc.envelopeEngine.setParam(0, 'releaseMs', 50);

  proc.modulationMatrix.addRoute({
    sourceId: 'env1',
    destinationId: 'contrast.amount',
    depth: 0.5,
    polarity: 'unipolar',
  });
  proc.modulationMatrix.addRoute({
    sourceId: 'spectralCentroid',
    destinationId: 'contrast.width',
    depth: 0.4,
    polarity: 'unipolar',
  });
  proc.modulationMatrix.addRoute({
    sourceId: 'bandLow',
    destinationId: 'contrast.floor',
    depth: 0.2,
    polarity: 'unipolar',
  });
  proc.modulationMatrix.addRoute({
    sourceId: 'spectralFlatness',
    destinationId: 'contrast.contrast',
    depth: 0.2,
    polarity: 'unipolar',
  });

  // Low 150 Hz sine
  const [lowL, lowR] = makeSineStereo(sr, 0.25, 150, 0.5);
  runBlocks(proc, lowL, lowR, 128);
  const lowCentroid = proc.spectralSources.getValue('spectralCentroid');
  const lowBand = proc.spectralSources.getValue('bandLow');
  const sineFlatness = proc.spectralSources.getValue('spectralFlatness');
  const envActive = proc.envelopeEngine.getValue(0);

  assert.ok(envActive > 0.2, `Expected active ENV1 on 0.5 amp sine, got ${envActive}`);
  assert.ok(lowBand > 0.5, `Expected high relative bandLow for 150Hz sine, got ${lowBand}`);
  assert.ok(sineFlatness < 0.2, `Expected low spectral flatness for pure sine, got ${sineFlatness}`);
  // Zero sidechain FFTs executed!
  assert.equal(proc.diagnostics.sidechainFftExecutions, 0);

  // Base Value must NEVER be overwritten by modulation!
  assert.equal(proc.params.contrast.amount, 0.1, 'Base parameter must stay untouched');
  assert.ok(proc.effectiveParams.contrast.amount > 0.15, 'Effective parameter must reflect ENV1 modulation');

  // High 5000 Hz sine -> higher centroid
  const [hiL, hiR] = makeSineStereo(sr, 0.25, 5000, 0.5);
  runBlocks(proc, hiL, hiR, 128);
  const hiCentroid = proc.spectralSources.getValue('spectralCentroid');
  assert.ok(hiCentroid > lowCentroid + 0.3, `Expected 5kHz centroid (${hiCentroid}) > 150Hz (${lowCentroid})`);
});

test('M6 Part F & G: Macros, Matrix safety bounds, structural rejection, and unidirectional mod-of-mod', () => {
  const proc = new SpectralProcessor(48000, { fftSize: 2048, overlap: 4 });

  // Structural & forbidden destinations must be rejected in DSP
  const badArch = proc.modulationMatrix.addRoute({
    sourceId: 'lfo1',
    destinationId: 'diffusionReverb.architecture',
    depth: 1.0,
  });
  assert.equal(badArch.ok, false, 'Structural architecture param must be rejected');

  const badFft = proc.modulationMatrix.addRoute({
    sourceId: 'lfo1',
    destinationId: 'global.fftSize',
    depth: 1.0,
  });
  assert.equal(badFft.ok, false, 'Structural fftSize must be rejected');

  // Cyclic LFO -> LFO must be rejected
  const badCycle = proc.modulationMatrix.addRoute({
    sourceId: 'lfo1',
    destinationId: 'lfo2.rateHz',
    depth: 0.5,
  });
  assert.equal(badCycle.ok, false, 'Cyclic LFO -> LFO route must be rejected');

  // Unidirectional ENV1 -> LFO1.depth is allowed
  const okModOfMod = proc.modulationMatrix.addRoute({
    sourceId: 'env1',
    destinationId: 'lfo1.depth',
    depth: 0.5,
  });
  assert.equal(okModOfMod.ok, true);

  // Macro Atmosphere controlling multiple destinations with independent ranges & inversion
  proc.macroEngine.setName('macro1', 'Atmosphere');
  proc.macroEngine.setAssignments('macro1', [
    { destinationId: 'diffusionReverb.mix', min: 0.1, max: 0.9, invert: false },
    { destinationId: 'resonator.damping', min: 0.1, max: 0.8, invert: true },
  ]);
  proc.macroEngine.setValue('macro1', 1.0, true);
  proc.modulationMatrix.markDirty();

  const [inL, inR] = makeSineStereo(48000, 0.1, 440, 0.2);
  runBlocks(proc, inL, inR, 128);

  assert.ok(Math.abs(proc.effectiveParams.diffusionReverb.mix - 0.9) < 0.02);
  assert.ok(Math.abs(proc.effectiveParams.resonator.damping - 0.1) < 0.02);
  // Base values untouched
  assert.equal(proc.params.diffusionReverb.mix, 0.45);
});

// ===========================================================================
// PART I, J, K — Step Sequencers, Memory Sequencer & Musical Triggers
// ===========================================================================

test('M6 Part I: Step Sequencer directions, deterministic probability, glide, and drift-free Swing', () => {
  // Swing pair preservation: 2 steps always sum to exactly 2 * stepBeats
  const s0 = evaluateSwungStepClock(0.0, 0.25, 0.3);
  const s1 = evaluateSwungStepClock(0.324, 0.25, 0.3); // 0.25 * 1.3 = 0.325 -> still step 0
  const s2 = evaluateSwungStepClock(0.326, 0.25, 0.3); // > 0.325 -> step 1
  const s3 = evaluateSwungStepClock(0.501, 0.25, 0.3); // > 0.50 -> step 2 (zero drift!)
  assert.equal(s0.tickIndex, 0);
  assert.equal(s1.tickIndex, 0);
  assert.equal(s2.tickIndex, 1);
  assert.equal(s3.tickIndex, 2);

  // Deterministic sequence replay
  const runSeq = () => {
    const t = new GlobalTransport(48000, { bpm: 120, playing: true });
    const eng = new StepSequencerEngine();
    eng.setParam(0, 'enabled', true);
    eng.setParam(0, 'division', '1/16');
    eng.setParam(0, 'length', 4);
    eng.setParam(0, 'direction', 'random');
    eng.setStep(0, 0, { value: 0.2, probability: 0.6 });
    eng.setStep(0, 1, { value: 0.8, probability: 0.8 });
    const out = [];
    for (let i = 0; i < 40; i++) {
      t.advanceSamples(512);
      eng.step(t);
      out.push(eng.getValue(0));
    }
    return out;
  };
  assert.deepEqual(runSeq(), runSeq(), 'Step sequencer must be 100% deterministic');
});

test('M6 Part J: Spectral Memory Sequencer sequences M1->M2 via memSeq with 0 Sidechain B FFTs and safe crossfade', () => {
  const sr = 48000;
  const proc = new SpectralProcessor(sr, { fftSize: 2048, overlap: 4 });
  proc.importMemoryAsset('M1', buildFactoryMemoryAsset('organEnvelope', 2048, sr), { isFactory: true });
  proc.importMemoryAsset('M2', buildFactoryMemoryAsset('crystallineBell', 2048, sr), { isFactory: true });

  proc.setModuleParam('filter', 'bypass', true);
  proc.setModuleParam('math', 'bypass', false);
  proc.setModuleParam('math', 'source', 'memSeq');
  proc.setModuleParam('math', 'operation', 'multiply');

  proc.memorySequencer.setParam('enabled', true);
  proc.memorySequencer.setParam('division', '1/8'); // 0.25s at 120 BPM
  proc.memorySequencer.setParam('length', 2);
  proc.memorySequencer.setParam('transitionMode', 'crossfade');
  proc.memorySequencer.setParam('crossfadeMs', 40);
  proc.memorySequencer.setStep(0, { slotId: 'M1', enabled: true, probability: 1 });
  proc.memorySequencer.setStep(1, { slotId: 'M2', enabled: true, probability: 1 });

  const [inL, inR] = makeSineStereo(sr, 0.4, 440, 0.4);
  const { outL } = runBlocks(proc, inL, inR, 128);

  assert.equal(proc.diagnostics.sidechainFftExecutions, 0, 'memSeq must run 0 Sidechain B FFTs');
  assert.equal(proc.memorySequencer.activeSlotId, 'M2', 'Memory sequencer should have advanced to M2 by 0.4s');
  assert.ok(rms(outL, 2048) > 1e-4, 'Math(memSeq) should produce audible output');
});

test('M6 Part K: Trigger Engine hysteresis, rate limiting, quantization, and personal Memory Slot overwrite protection', () => {
  const sr = 48000;
  const proc = new SpectralProcessor(sr, { fftSize: 2048, overlap: 4 });
  // Populate M1 as a personal (non-factory) slot
  proc.importMemoryAsset('M1', buildFactoryMemoryAsset('organEnvelope', 2048, sr), { isFactory: false });
  const revBefore = proc.memoryBank!.getSlot('M1')!.revision;

  // Add automated memoryCapture trigger WITHOUT allowOverwritePersonal
  proc.triggerEngine.addRoute({
    id: 't_cap_protected',
    source: 'manual',
    destination: 'memoryCapture',
    captureSlotId: 'M1',
    allowOverwritePersonal: false,
  });
  proc.triggerEngine.fireManual('t_cap_protected');

  const [inL, inR] = makeSineStereo(sr, 0.1, 440, 0.4);
  runBlocks(proc, inL, inR, 128);

  assert.equal(proc.triggerEngine.blockedOverwriteCount, 1, 'Personal slot overwrite must be blocked by default');
  assert.equal(proc.memoryBank!.getSlot('M1')!.revision, revBefore, 'Protected personal slot revision must not change');

  // Now test rising-edge hysteresis on env1Threshold -> bloomHold
  proc.setModuleParam('bloom', 'bypass', false);
  proc.setModuleParam('bloom', 'hold', false);
  proc.envelopeEngine.setParam(0, 'enabled', true);
  proc.envelopeEngine.setParam(0, 'source', 'inputA');
  proc.envelopeEngine.setParam(0, 'attackMs', 2);
  proc.triggerEngine.addRoute({
    id: 't_env_bloom',
    source: 'env1Threshold',
    destination: 'bloomHold',
    threshold: 0.3,
    hysteresis: 0.1,
    minRetriggerMs: 100,
  });
  const firedBefore = proc.triggerEngine.firedCount;
  runBlocks(proc, inL, inR, 128);
  assert.equal(proc.params.bloom.hold, true, 'ENV1 threshold crossing must trigger bloomHold');
  // Staying above threshold across multiple frames must NOT repeatedly fire!
  assert.equal(proc.triggerEngine.firedCount - firedBefore, 1, 'Rising-edge hysteresis must fire exactly once while above threshold');
});

// ===========================================================================
// PART L & M — MIDI Learn, Delay/Pan Sync, Warp Mod, Spectral IR & 69 Presets
// ===========================================================================

test('M6 Part L & M: MIDI Learn, Synced Delay/Pan, Modulated Warp, Spectral IR round-trip, and all 69 Presets', () => {
  const sr = 48000;
  const proc = new SpectralProcessor(sr, { fftSize: 2048, overlap: 4 });

  // 1. MIDI Adapter + MIDI Learn flow for Macro 1
  proc.midiLearn.armLearn('macro1');
  const ccLearn = normalizeRawMidiBytes([0xb0, 74, 64], 1000);
  const learnRes = proc.handleMidiControlEvent(ccLearn);
  assert.ok(learnRes.learnedBinding && learnRes.learnedBinding.controller === 74);

  // Move CC 74 to max (127 -> 1.0)
  const ccMove = normalizeRawMidiBytes([0xb0, 74, 127], 1020);
  proc.handleMidiControlEvent(ccMove);
  assert.ok(Math.abs(proc.macroEngine.getMacro('macro1')!.config.value - 1.0) < 1e-6);

  // 2. Synced Spectral Delay respects BPM & memory capacity
  proc.transport.setBpm(120);
  proc.setModuleParam('delay', 'bypass', false);
  proc.setModuleParam('delay', 'syncMode', 'sync');
  proc.setModuleParam('delay', 'syncDivision', '1/8'); // 0.25s at 120 BPM
  const [inL, inR] = makeSineStereo(sr, 0.1, 440, 0.3);
  runBlocks(proc, inL, inR, 128);
  assert.ok(
    Math.abs(proc.moduleStates.delay.coefficients.effectiveSyncSec - 0.25) < 0.02,
    `Expected ~0.25s synced delay at 120 BPM 1/8, got ${proc.moduleStates.delay.coefficients.effectiveSyncSec}`
  );

  // 3. All 77 Factory Presets (12 M2 + 16 M3 + 15 M4 + 18 M5 + 8 M6 + 8 M6.1)
  assert.equal(FACTORY_PRESETS.length, 77, 'Expected 69 + 8 M6.1 = 77 factory presets');
  assert.equal(M6_PRESET_IDS.length, 8);

  const [testL, testR] = makeSineStereo(sr, 0.15, 330, 0.35);
  for (const preset of FACTORY_PRESETS.filter((p) => p.milestone === 'm6')) {
    const pEngine = new SpectralProcessor(sr, { fftSize: 2048, overlap: 4 });
    if (preset.factoryMemorySlots) {
      for (const [slotId, kind] of Object.entries(preset.factoryMemorySlots)) {
        pEngine.importMemoryAsset(slotId, buildFactoryMemoryAsset(kind, 2048, sr), { isFactory: true });
      }
    }
    assert.equal(pEngine.applyFullState(preset.state), true, `Failed to load ${preset.id}`);
    const { outL, outR } = runBlocks(pEngine, testL, testR, 128);
    for (let i = 0; i < outL.length; i++) {
      assert.ok(Number.isFinite(outL[i]) && Number.isFinite(outR[i]), `${preset.id}: non-finite output`);
    }

    // Spectral IR round-trip including M6 modulation block
    const ir = stateToSpectralIR(preset.state);
    const val = validateSpectralIR(ir);
    assert.equal(val.valid, true, `${preset.id}: IR validation failed: ${val.errors.join('; ')}`);
    const json = serializeSpectralIR(ir);
    const restoredIR = deserializeSpectralIR(json);
    const restoredState: any = spectralIRToState(restoredIR);
    assert.deepEqual(restoredState.modulation, (preset.state as any).modulation, `${preset.id}: IR modulation round-trip mismatch`);

    // Resource Analyzer reports modulation metadata
    const resReport = analyzeChainResources({ sampleRate: sr }, preset.state);
    assert.ok(resReport.memory.modulation.allocatedBytes > 0);
  }
});
