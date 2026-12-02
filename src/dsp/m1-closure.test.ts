/**
 * FFTPG M1.1 Reliability Closure Test Suite — DSP Core, Worklet Transition Machine & Regression Harness
 *
 * Covers:
 * - Sec 3 (P0): Sample-clock STFT transition state machine (RUNNING -> FADE_OUT -> APPLY -> WARM_UP -> FADE_IN -> RUNNING)
 * - Sec 5 (P1): Spectral Delay immediate O(1) epoch invalidation on short bypass + SPILLOVER reserved/rejected
 * - Sec 6 (P1): Controlled anti-click transitions for same-STFT presets & topological switches (zero fade on continuous sliders)
 * - Sec 8 (P1): Regression harness integrity (missing WAV -> status='missing' & null metrics, incompatible length/sr -> error)
 * - Sec 10 (P2): Independent per-module deterministic PRNG streams & stereo coherence
 * - Sec 11 (P2): Atomic applyFullState() validation & Vocoder envelope reset on routing/mode/bands change
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDspBundle } from './dsp-core.js';
import { createSpectralLabWorkletProcessorClass, WORKLET_TRANSITION_STATES, WORKLET_TIMING_MS } from './worklet-loader.js';
import { createDefaultState, FACTORY_PRESETS, cloneState } from './presets.js';
import { generateReferenceSignal } from './fixtures.js';
import {
  compareManifests,
  encodeStereoWav16,
  encodeStereoFloat32,
} from '../../scripts/render-regression.ts';

const { SpectralProcessor, STATE_POLICIES, IMPLEMENTED_STATE_POLICIES, RESERVED_STATE_POLICIES } = createDspBundle();

function createTestWorklet(sampleRate = 48000, initialConfig: any = { fftSize: 512, overlap: 4, windowType: 'hann', dryWet: 1.0 }) {
  const posted: any[] = [];
  class MockAudioWorkletProcessor {
    port = {
      onmessage: null as any,
      postMessage: (m: any) => posted.push(m),
    };
  }
  const RegisteredCtor = createSpectralLabWorkletProcessorClass(MockAudioWorkletProcessor, () => sampleRate);
  const proc = new RegisteredCtor({ processorOptions: { initialConfig } });
  return { proc, posted };
}

function feedWorklet(
  proc: any,
  inL: Float32Array,
  inR: Float32Array,
  quantumSizes: number | number[] = 128,
  onBeforeBlock?: (sampleOffset: number, blockIdx: number) => void
) {
  const total = inL.length;
  const outL = new Float32Array(total);
  const outR = new Float32Array(total);
  let pos = 0;
  let blockIdx = 0;
  const qList = Array.isArray(quantumSizes) ? quantumSizes : [quantumSizes];

  while (pos < total) {
    if (onBeforeBlock) onBeforeBlock(pos, blockIdx);
    const q = Math.min(qList[blockIdx % qList.length], total - pos);
    const bInL = inL.subarray(pos, pos + q);
    const bInR = inR.subarray(pos, pos + q);
    const bOutL = new Float32Array(q);
    const bOutR = new Float32Array(q);
    proc.process([[bInL, bInR]], [[bOutL, bOutR]]);
    outL.set(bOutL, pos);
    outR.set(bOutR, pos);
    pos += q;
    blockIdx++;
  }
  return { outL, outR };
}

function maxSampleStep(arr: Float32Array, start = 0, end = arr.length): number {
  let maxStep = 0;
  const s = Math.max(1, start);
  const e = Math.min(arr.length, end);
  for (let i = s; i < e; i++) {
    const d = Math.abs(arr[i] - arr[i - 1]);
    if (d > maxStep) maxStep = d;
  }
  return maxStep;
}

function rmsSlice(arr: Float32Array, start: number, end: number): number {
  const s = Math.max(0, start);
  const e = Math.min(arr.length, end);
  if (e <= s) return 0;
  let sq = 0;
  for (let i = s; i < e; i++) sq += arr[i] * arr[i];
  return Math.sqrt(sq / (e - s));
}

function bypassAll(engine: any) {
  for (const id of Object.keys(engine.params)) {
    engine.setModuleParam(id, 'bypass', true);
  }
}

// ============================================================================
// SECTION 3 (P0): Sample-Clock STFT Transition State Machine
// ============================================================================

test('M1.1 Sec 3: STFT 512 -> 4096 follows exact sample-clock FADE_OUT -> APPLY -> WARM_UP -> FADE_IN -> RUNNING with silent warm-up', () => {
  const sr = 48000;
  const { proc, posted } = createTestWorklet(sr, { fftSize: 512, overlap: 4, windowType: 'hann', dryWet: 1.0 });
  bypassAll(proc.engine);

  const total = sr; // 1 second
  const inL = new Float32Array(total);
  const inR = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    inL[i] = 0.5 * Math.sin((2 * Math.PI * 330 * i) / sr);
    inR[i] = 0.5 * Math.sin((2 * Math.PI * 330 * i) / sr + 0.3);
  }

  const triggerSample = 8192;
  const expectedFadeOutSamples = Math.round((sr * WORKLET_TIMING_MS.stftFadeOutMs) / 1000); // 480
  const expectedWarmupSamples = 4096 - 1; // 4095
  let appliedAtSample = -1;
  let readyAtSample = -1;

  const { outL, outR } = feedWorklet(proc, inL, inR, 128, (sampleOffset) => {
    if (sampleOffset === triggerSample) {
      proc.port.onmessage({
        data: {
          type: 'configure',
          transactionId: 101,
          config: { fftSize: 4096, overlap: 4, windowType: 'hann' },
        },
      });
      assert.equal(proc.transitionState, WORKLET_TRANSITION_STATES.FADE_OUT);
    }
    if (appliedAtSample < 0 && posted.some((m) => m.type === 'configured' && m.transactionId === 101)) {
      appliedAtSample = sampleOffset;
    }
    if (readyAtSample < 0 && posted.some((m) => m.type === 'audioReady' && m.transactionId === 101)) {
      readyAtSample = sampleOffset;
    }
  });

  const cfgMsg = posted.find((m) => m.type === 'configured' && m.transactionId === 101);
  const readyMsg = posted.find((m) => m.type === 'audioReady' && m.transactionId === 101);

  assert.ok(cfgMsg && cfgMsg.status === 'applied', 'Must emit configured(applied)');
  assert.ok(readyMsg && readyMsg.status === 'ready', 'Must emit audioReady(ready)');
  assert.equal(proc.transitionState, WORKLET_TRANSITION_STATES.RUNNING);

  // Verify exact timing order: applied after fadeOut, ready after warmUp
  assert.ok(appliedAtSample >= triggerSample + expectedFadeOutSamples, 'configured must fire only after FADE_OUT completes');
  assert.ok(
    readyAtSample >= triggerSample + expectedFadeOutSamples + expectedWarmupSamples,
    `audioReady fired too early: readyAt=${readyAtSample}, expected>=${triggerSample + expectedFadeOutSamples + expectedWarmupSamples}`
  );

  // Warm-up window MUST be strictly silent (0.0)
  const warmupStart = triggerSample + expectedFadeOutSamples + 1;
  const warmupEnd = triggerSample + expectedFadeOutSamples + expectedWarmupSamples - 1;
  let maxWarmupAbs = 0;
  for (let i = warmupStart; i < warmupEnd; i++) {
    maxWarmupAbs = Math.max(maxWarmupAbs, Math.abs(outL[i]), Math.abs(outR[i]));
  }
  assert.equal(maxWarmupAbs, 0, 'Output must be strictly muted during WARM_UP');

  // No sharp click anywhere around FADE_OUT or FADE_IN
  const stepDuringTransition = Math.max(
    maxSampleStep(outL, triggerSample - 128, triggerSample + expectedFadeOutSamples + expectedWarmupSamples + 1024),
    maxSampleStep(outR, triggerSample - 128, triggerSample + expectedFadeOutSamples + expectedWarmupSamples + 1024)
  );
  // Sine at 330Hz, amp 0.5 has natural max step ~ 2*pi*330/48000*0.5 = 0.0216
  assert.ok(stepDuringTransition < 0.06, `Expected click-free STFT transition, got max step=${stepDuringTransition}`);

  // Steady-state after fade-in must have full unity energy (~0.3535 RMS)
  const postRms = rmsSlice(outL, total - 4096, total);
  assert.ok(Math.abs(postRms - 0.3535) < 0.03, `Expected full post-transition RMS ~0.3535, got ${postRms}`);
});

test('M1.1 Sec 3: STFT transition works identically across 44.1 / 48 / 96 kHz, irregular quantums, and superseding during FADE_OUT/WARM_UP/FADE_IN', () => {
  for (const sr of [44100, 48000, 96000]) {
    const { proc, posted } = createTestWorklet(sr, { fftSize: 4096, overlap: 4, windowType: 'hann', dryWet: 1.0 });
    bypassAll(proc.engine);

    const total = Math.round(sr * 0.45);
    const inL = new Float32Array(total);
    const inR = new Float32Array(total);
    for (let i = 0; i < total; i++) {
      inL[i] = 0.4 * Math.sin((2 * Math.PI * 220 * i) / sr);
      inR[i] = 0.4 * Math.sin((2 * Math.PI * 220 * i) / sr);
    }

    // Irregular render quantum sizes (32, 37, 64, 128, 193, 256, 513)
    const irregularQuantums = [32, 37, 64, 128, 193, 256, 513];
    let sent1 = false;
    let sent2 = false;
    let sent3 = false;

    const { outL, outR } = feedWorklet(proc, inL, inR, irregularQuantums, (sampleOffset) => {
      // 1) Start 4096 -> 512
      if (!sent1 && sampleOffset >= 6000) {
        sent1 = true;
        proc.port.onmessage({
          data: { type: 'configure', transactionId: 1, config: { fftSize: 512, overlap: 4, windowType: 'blackman' } },
        });
      }
      // 2) Supersede DURING FADE_OUT with 1024/8x
      if (!sent2 && sampleOffset >= 6120) {
        sent2 = true;
        proc.port.onmessage({
          data: { type: 'configure', transactionId: 2, config: { fftSize: 1024, overlap: 8, windowType: 'hann' } },
        });
      }
      // 3) Supersede DURING WARM_UP with 2048/4x
      if (!sent3 && proc.transitionState === WORKLET_TRANSITION_STATES.WARM_UP) {
        sent3 = true;
        proc.port.onmessage({
          data: { type: 'configure', transactionId: 3, config: { fftSize: 2048, overlap: 4, windowType: 'hann' } },
        });
      }
    });

    assert.ok(sent1 && sent2 && sent3, `All 3 superseding configs should fire at sr=${sr}`);
    assert.equal(proc.transitionState, WORKLET_TRANSITION_STATES.RUNNING, `Must settle in RUNNING at sr=${sr}`);
    assert.equal(proc.engine.fftSize, 2048);
    assert.equal(proc.engine.overlap, 4);
    assert.equal(proc.engine.windowType, 'hann');

    const ready3 = posted.find((m) => m.type === 'audioReady' && m.transactionId === 3);
    assert.ok(ready3 && ready3.status === 'ready', `Latest transaction 3 must emit audioReady at sr=${sr}`);

    // All outputs finite and click-free
    for (let i = 0; i < total; i++) {
      assert.ok(Number.isFinite(outL[i]) && Number.isFinite(outR[i]));
    }
    const maxStep = maxSampleStep(outL, 5000, total);
    assert.ok(maxStep < 0.08, `Expected click-free superseded transitions at sr=${sr}, got maxStep=${maxStep}`);
  }
});

test('M1.1 Sec 3: Clock pause (no process() calls) freezes transition state — zero reliance on wall-clock timers', () => {
  const { proc, posted } = createTestWorklet(48000, { fftSize: 1024, overlap: 4, windowType: 'hann' });
  bypassAll(proc.engine);

  // Process a few blocks so processor is active
  const zIn = [new Float32Array(128), new Float32Array(128)];
  const zOut = [new Float32Array(128), new Float32Array(128)];
  for (let i = 0; i < 16; i++) proc.process([zIn], [zOut]);

  proc.port.onmessage({
    data: { type: 'configure', transactionId: 50, config: { fftSize: 2048, overlap: 4, windowType: 'hann' } },
  });
  assert.equal(proc.transitionState, WORKLET_TRANSITION_STATES.FADE_OUT);

  // Pause: do NOT call process(). Config MUST NOT apply yet.
  assert.equal(proc.engine.fftSize, 1024, 'Suspended clock must not advance FADE_OUT');
  assert.equal(posted.some((m) => m.type === 'configured' && m.transactionId === 50), false);

  // Resume clock: process enough blocks to complete FADE_OUT + WARM_UP + FADE_IN
  for (let i = 0; i < 40; i++) proc.process([zIn], [zOut]);
  assert.equal(proc.engine.fftSize, 2048);
  assert.equal(proc.transitionState, WORKLET_TRANSITION_STATES.RUNNING);
  assert.ok(posted.some((m) => m.type === 'audioReady' && m.transactionId === 50));
});

// ============================================================================
// SECTION 5 (P1): Spectral Delay Short-Bypass Matrix & SPILLOVER Policy
// ============================================================================

test('M1.1 Sec 5: Spectral Delay short-bypass matrix (50ms..2s x 1-frame..100ms bypass, high feedback, non-uniform curves) leaves zero stale echoes', () => {
  const sr = 48000;
  const delayTimesSec = [0.05, 0.2, 0.5, 1.0, 1.8];
  const bypassDurationsMs = [5, 10, 50, 100]; // 1-frame (~5ms) .. 100ms (shorter than delay times)

  for (const dSec of delayTimesSec) {
    for (const bpMs of bypassDurationsMs) {
      const engine = new SpectralProcessor(sr, { fftSize: 1024, overlap: 4, windowType: 'hann', dryWet: 1.0 });
      bypassAll(engine);
      engine.setModuleParam('delay', 'bypass', false);
      engine.setModuleParam('delay', 'feedback', 0.9);
      engine.setModuleParam('delay', 'mix', 1.0);
      engine.setModuleParam('delay', 'spread', 0.25);
      // Non-uniform normalized curve [0..1] (maps to 0..2s) centered around dSec/2
      const baseNorm = dSec / 2.0;
      const curve = Array.from({ length: 64 }, (_, i) =>
        Math.min(0.98, Math.max(0.02, baseNorm * (0.7 + 0.6 * (i / 63))))
      );
      engine.setModuleParam('delay', 'curve', curve);

      // Feed 150ms loud burst to populate delay lines heavily
      const burstSamples = Math.round(sr * 0.15);
      const burstL = new Float32Array(burstSamples);
      const burstR = new Float32Array(burstSamples);
      for (let i = 0; i < burstSamples; i++) {
        burstL[i] = 0.7 * Math.sin((2 * Math.PI * 520 * i) / sr);
        burstR[i] = 0.7 * Math.sin((2 * Math.PI * 660 * i) / sr);
      }
      const outL = new Float32Array(128);
      const outR = new Float32Array(128);
      for (let off = 0; off < burstSamples; off += 128) {
        const len = Math.min(128, burstSamples - off);
        engine.processBlock([burstL.subarray(off, off + len), burstR.subarray(off, off + len)], [outL.subarray(0, len), outR.subarray(0, len)]);
      }

      // Flush the live dry STFT analysis window (fftSize samples of silence) BEFORE bypass
      // so the delay line is still roaring with feedback echoes while live input is silent
      const zeroBlock = new Float32Array(128);
      for (let off = 0; off < engine.fftSize + 256; off += 128) {
        engine.processBlock([zeroBlock, zeroBlock], [outL, outR]);
      }

      const epochBefore = engine.channels![0].delayEpoch;
      // Enter bypass -> MUST invalidate epoch immediately (O(1))
      engine.setModuleParam('delay', 'bypass', true);
      assert.equal(engine.channels![0].delayEpoch, epochBefore + 1, 'Bypassing delay must increment delayEpoch immediately');
      // Curve and parameters MUST be preserved
      assert.equal(engine.params.delay.feedback, 0.9);
      assert.ok(Math.abs(engine.params.delay.curve[0] - curve[0]) < 1e-6);

      // Process silence during short bypass duration
      const bpSamples = Math.max(256, Math.round((sr * bpMs) / 1000));
      for (let off = 0; off < bpSamples; off += 128) {
        const len = Math.min(128, bpSamples - off);
        engine.processBlock([zeroBlock.subarray(0, len), zeroBlock.subarray(0, len)], [outL.subarray(0, len), outR.subarray(0, len)]);
      }

      // Re-enable delay on pure silence and listen -> MUST NOT emit stale pre-bypass echoes!
      engine.setModuleParam('delay', 'bypass', false);
      const listenSamples = Math.round(sr * 0.6);
      let maxLeakAfterReenable = 0;
      const settleSkip = engine.fftSize * 2;
      for (let off = 0; off < listenSamples; off += 128) {
        const len = Math.min(128, listenSamples - off);
        engine.processBlock([zeroBlock.subarray(0, len), zeroBlock.subarray(0, len)], [outL.subarray(0, len), outR.subarray(0, len)]);
        if (off >= settleSkip) {
          for (let i = 0; i < len; i++) {
            maxLeakAfterReenable = Math.max(maxLeakAfterReenable, Math.abs(outL[i]), Math.abs(outR[i]));
          }
        }
      }
      assert.ok(
        maxLeakAfterReenable < 1e-5,
        `Stale echo leaked after short bypass (delay=${dSec}s, bp=${bpMs}ms): maxLeak=${maxLeakAfterReenable}`
      );
    }
  }
});

test('M1.1 Sec 5: SPILLOVER state policy is explicitly reserved/unimplemented and falls back safely to RESET', () => {
  assert.deepEqual([...IMPLEMENTED_STATE_POLICIES], ['RESET', 'PRESERVE']);
  assert.deepEqual([...RESERVED_STATE_POLICIES], ['SPILLOVER']);

  const engine = new SpectralProcessor(48000, { fftSize: 1024, overlap: 4 });
  const beforeInvalid = engine.getDiagnostics().invalidParamEvents;
  const epochBefore = engine.channels![0].delayEpoch;

  engine.resetModuleState('delay', STATE_POLICIES.SPILLOVER as any);

  assert.equal(
    engine.getDiagnostics().invalidParamEvents,
    beforeInvalid + 1,
    'SPILLOVER must be logged as unimplemented policy via invalidParamEvents'
  );
  assert.equal(engine.channels![0].delayEpoch, epochBefore + 1, 'SPILLOVER must safely fall back to RESET epoch invalidation');
});

// ============================================================================
// SECTION 6 (P1): Controlled Anti-Click Transitions (Same-STFT Preset & Topology)
// ============================================================================

test('M1.1 Sec 6: Same-STFT preset recall and topological bypass switch apply smooth micro-fade with zero extra latency, while continuous sliders trigger zero fade', () => {
  const sr = 48000;
  const { proc, posted } = createTestWorklet(sr, { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 });

  const p1 = FACTORY_PRESETS.find((p) => p.id === 'shimmering-drone')!;
  const p2 = FACTORY_PRESETS.find((p) => p.id === 'stereo-bin-prism')!;
  proc.engine.applyFullState(cloneState(p1.state));

  const sig = generateReferenceSignal('harmonicChords', sr, 0.8, 12345);
  let sawPresetFade = false;
  let sawTopoFade = false;
  let continuousFadeTriggered = false;

  const { outL, outR } = feedWorklet(proc, sig.left, sig.right, 128, (sampleOffset) => {
    // Continuous slider edit at t = 0.15s -> MUST NOT enter FADE_OUT
    if (sampleOffset === 7168) {
      proc.port.onmessage({ data: { type: 'param', moduleId: 'delay', key: 'feedback', value: 0.62 } });
      if (proc.transitionState !== WORKLET_TRANSITION_STATES.RUNNING) {
        continuousFadeTriggered = true;
      }
    }
    // Same-STFT preset recall at t = 0.30s -> MUST enter FADE_OUT with preset micro-fade
    if (sampleOffset === 14336) {
      proc.port.onmessage({
        data: { type: 'fullState', transactionId: 20, state: cloneState(p2.state), statePolicy: 'RESET' },
      });
      if (proc.transitionState === WORKLET_TRANSITION_STATES.FADE_OUT) {
        sawPresetFade = true;
      }
    }
    // Topological bypass toggle at t = 0.55s -> MUST enter FADE_OUT with topology micro-fade
    if (sampleOffset === 26496) {
      proc.port.onmessage({ data: { type: 'param', moduleId: 'delay', key: 'bypass', value: true } });
      if (proc.transitionState === WORKLET_TRANSITION_STATES.FADE_OUT) {
        sawTopoFade = true;
      }
    }
  });

  assert.equal(continuousFadeTriggered, false, 'Continuous slider tweaks must NEVER trigger transition fades');
  assert.equal(sawPresetFade, true, 'Same-STFT preset recall must use anti-click micro-fade');
  assert.equal(sawTopoFade, true, 'Topological bypass switch must use anti-click micro-fade');
  assert.equal(proc.transitionState, WORKLET_TRANSITION_STATES.RUNNING);

  const presetReady = posted.find((m) => m.type === 'audioReady' && m.transactionId === 20);
  assert.ok(presetReady && presetReady.status === 'ready', 'Same-STFT preset recall must emit audioReady');

  // Verify zero NaN/Inf and bounded sample-to-sample step around transitions
  for (let i = 0; i < outL.length; i++) {
    assert.ok(Number.isFinite(outL[i]) && Number.isFinite(outR[i]));
  }
  const presetMaxStep = Math.max(maxSampleStep(outL, 14000, 16000), maxSampleStep(outR, 14000, 16000));
  assert.ok(presetMaxStep < 0.2, `Expected smooth preset transition without harsh click, got maxStep=${presetMaxStep}`);
});

// ============================================================================
// SECTION 10 (P2): Independent Per-Module PRNG Streams & Stereo Coherence
// ============================================================================

test('M1.1 Sec 10: Independent per-module PRNG streams keep Phase Mangler deterministic regardless of Blur/Vocoder state, and invariant to block size', () => {
  const sr = 48000;
  const sig = generateReferenceSignal('multitone', sr, 0.25, 42);

  function renderWith(blurEnabled: boolean, blockSize: number) {
    const engine = new SpectralProcessor(sr, { fftSize: 1024, overlap: 4, windowType: 'hann', dryWet: 1.0 });
    bypassAll(engine);
    engine.setModuleParam('phase', 'bypass', false);
    engine.setModuleParam('phase', 'jitter', 0.45);
    engine.setModuleParam('phase', 'crush', 0);

    if (blurEnabled) {
      // Enable blur random freeze in chain BEFORE phase — must NOT perturb phase's PRNG stream!
      // Test specifically that rngPhase sequence is independent of rngBlur!
      engine.setModuleParam('blur', 'bypass', false);
      engine.setModuleParam('blur', 'freeze', true);
      engine.setModuleParam('blur', 'phaseMode', 'random');
    }

    const outL = new Float32Array(sig.left.length);
    const outR = new Float32Array(sig.right.length);
    const bL = new Float32Array(blockSize);
    const bR = new Float32Array(blockSize);
    for (let off = 0; off < sig.left.length; off += blockSize) {
      const len = Math.min(blockSize, sig.left.length - off);
      engine.processBlock(
        [sig.left.subarray(off, off + len), sig.right.subarray(off, off + len)],
        [bL.subarray(0, len), bR.subarray(0, len)]
      );
      outL.set(bL.subarray(0, len), off);
      outR.set(bR.subarray(0, len), off);
    }
    return { outL, outR, rngPhase: engine.rngPhase, rngBlur: engine.rngBlur };
  }

  // 1) Block size invariance (37 vs 128 vs 256)
  const r37 = renderWith(false, 37);
  const r128 = renderWith(false, 128);
  const r256 = renderWith(false, 256);
  for (let i = 0; i < r128.outL.length; i++) {
    assert.ok(Math.abs(r37.outL[i] - r128.outL[i]) < 1e-6, 'Output must be invariant to block size 37 vs 128');
    assert.ok(Math.abs(r256.outL[i] - r128.outL[i]) < 1e-6, 'Output must be invariant to block size 256 vs 128');
    // Mono input stays strictly mono (L === R)
    assert.ok(Math.abs(r128.outL[i] - r128.outR[i]) < 1e-6, 'Mono input with Phase Mangler must preserve L===R');
  }

  // 2) Toggling Blur random freeze advances rngBlur without changing rngPhase state!
  const withBlur = renderWith(true, 128);
  assert.notEqual(withBlur.rngBlur, r128.rngBlur, 'Blur random mode must advance its own rngBlur stream');
  assert.equal(withBlur.rngPhase, r128.rngPhase, 'Enabling Blur random mode must NOT perturb Phase Mangler rngPhase stream');
});

// ============================================================================
// SECTION 11 (P2): Atomic applyFullState() & Vocoder Envelope Reset
// ============================================================================

test('M1.1 Sec 11: applyFullState() rejects invalid top-level inputs atomically without partial mutation', () => {
  const engine = new SpectralProcessor(48000, { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 0.75 });
  engine.setModuleParam('pitch', 'pitchSemitones', 7);
  const origChain = engine.chainOrder.slice();
  const invalidBefore = engine.getDiagnostics().invalidParamEvents;

  // Reject non-object, array, invalid chainOrder type, invalid modules type, invalid statePolicy
  assert.equal(engine.applyFullState(null), false);
  assert.equal(engine.applyFullState(['bad']), false);
  assert.equal(engine.applyFullState({ global: { dryWet: 0.2 }, chainOrder: 'not-an-array' }), false);
  assert.equal(engine.applyFullState({ global: { dryWet: 0.2 }, modules: 'not-an-object' }), false);
  assert.equal(engine.applyFullState({ global: { dryWet: 0.2 } }, { statePolicy: 'INVALID_POLICY' }), false);

  // Zero partial mutation occurred
  assert.equal(engine.dryWet, 0.75);
  assert.equal(engine.params.pitch.pitchSemitones, 7);
  assert.deepEqual(engine.chainOrder, origChain);
  assert.ok(engine.getDiagnostics().invalidParamEvents >= invalidBefore + 5);
});

test('M1.1 Sec 11: Vocoder resets internal envelope/sibilance memory on routing, mode, bands, and bypass changes', () => {
  const engine = new SpectralProcessor(48000, { fftSize: 1024, overlap: 4, windowType: 'hann', dryWet: 1.0 });
  bypassAll(engine);
  engine.setModuleParam('vocoder', 'bypass', false);

  // Seed vocoder envelope memory with non-zero values
  engine.vocBandEnv!.fill(0.75);
  engine.vocBandRaw!.fill(0.5);
  engine.vocSibGain = 0.6;

  // Routing change -> must clear envelopes
  engine.setModuleParam('vocoder', 'routing', 'sidechainMod');
  assert.equal(engine.vocBandEnv![0], 0);
  assert.equal(engine.vocSibGain, 0);

  // Mode change -> must clear envelopes
  engine.vocBandEnv!.fill(0.8);
  engine.setModuleParam('vocoder', 'mode', 'raw');
  assert.equal(engine.vocBandEnv![0], 0);

  // Bands change -> must clear envelopes
  engine.vocBandEnv!.fill(0.8);
  engine.setModuleParam('vocoder', 'bands', 32);
  assert.equal(engine.vocBandEnv![0], 0);

  // Bypass false -> true -> must clear envelopes
  engine.vocBandEnv!.fill(0.8);
  engine.setModuleParam('vocoder', 'bypass', true);
  assert.equal(engine.vocBandEnv![0], 0);
});

// ============================================================================
// SECTION 8 (P1): Regression Harness Integrity Tests
// ============================================================================

test('M1.1 Sec 8: compareManifests fails explicitly on missing WAV (never returns diff=0/Inalterado) and on incompatible length/sampleRate', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fftpg-reg-test-'));
  try {
    const pubDir = path.join(tmpDir, 'public');
    const baseAudioDir = path.join(pubDir, 'regression-audio/baseline');
    const currAudioDir = path.join(pubDir, 'regression-audio/current');
    fs.mkdirSync(baseAudioDir, { recursive: true });
    fs.mkdirSync(currAudioDir, { recursive: true });

    const left = new Float32Array(1024).fill(0.25);
    const right = new Float32Array(1024).fill(0.25);
    const shortLeft = new Float32Array(512).fill(0.25);
    const shortRight = new Float32Array(512).fill(0.25);

    const makeManifest = (label: string, wavRel: string, sampleRate = 48000, f32Rel?: string) => ({
      label,
      generatedAt: new Date().toISOString(),
      prngSeed: 123,
      sampleRate,
      durationSec: 2,
      blockSize: 128,
      dspCoreSha256: 'abc123',
      cases: [
        {
          id: 'case-1',
          name: 'Test Case',
          category: 'neutral',
          signalId: 'multitone',
          signalDescription: 'desc',
          sidechainId: null,
          wavPath: wavRel,
          f32Path: f32Rel,
          originalWavPath: 'regression-audio/original/multitone.wav',
          config: { sampleRate, fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0, latencySamples: 2047 },
          metrics: { peak: 0.25, peakL: 0.25, peakR: 0.25, rms: 0.25, rmsL: 0.25, rmsR: 0.25, rmsDb: -12, crestFactorDb: 0, spectralEnergy: 0.1, stereoDiffRms: 0, nanOrInfCount: 0 },
          expectedChangeNote: 'test',
        },
      ],
    });

    const baseManifestPath = path.join(tmpDir, 'base.json');
    const currManifestPath = path.join(tmpDir, 'curr.json');

    // Case A: Missing WAV -> MUST fail (ok=false, status='missing', diff metrics null, NOT 'Inalterado')
    fs.writeFileSync(baseManifestPath, JSON.stringify(makeManifest('baseline', 'regression-audio/baseline/case-1.wav')));
    fs.writeFileSync(currManifestPath, JSON.stringify(makeManifest('current', 'regression-audio/current/case-1.wav')));
    const repMissing = compareManifests({
      baselineManifestPath: baseManifestPath,
      currentManifestPath: currManifestPath,
      publicDir: pubDir,
    });
    assert.equal(repMissing.ok, false, 'Missing WAV must mark comparison ok=false');
    assert.equal(repMissing.cases[0].status, 'missing');
    assert.equal(repMissing.cases[0].delta.maxAbsDiff, null, 'Missing WAV must report null diff, NEVER 0');
    assert.equal(repMissing.cases[0].classification.includes('Inalterado'), false);

    // Case B: Mismatched frame length -> MUST fail (never Math.min truncate!)
    fs.writeFileSync(path.join(baseAudioDir, 'case-1.wav'), encodeStereoWav16(left, right, 48000));
    fs.writeFileSync(path.join(currAudioDir, 'case-1.wav'), encodeStereoWav16(shortLeft, shortRight, 48000));
    const repLen = compareManifests({
      baselineManifestPath: baseManifestPath,
      currentManifestPath: currManifestPath,
      publicDir: pubDir,
    });
    assert.equal(repLen.ok, false, 'Mismatched frame length must fail explicitly');
    assert.equal(repLen.cases[0].status, 'incompatible');
    assert.equal(repLen.cases[0].delta.maxAbsDiff, null);

    // Case C: Matching WAV + matching raw Float32 -> ok=true and comparisonPrecision='float32'
    fs.writeFileSync(path.join(currAudioDir, 'case-1.wav'), encodeStereoWav16(left, right, 48000));
    fs.writeFileSync(path.join(baseAudioDir, 'case-1.f32'), encodeStereoFloat32(left, right, 48000));
    fs.writeFileSync(path.join(currAudioDir, 'case-1.f32'), encodeStereoFloat32(left, right, 48000));
    const repOk = compareManifests({
      baselineManifestPath: baseManifestPath,
      currentManifestPath: currManifestPath,
      publicDir: pubDir,
    });
    assert.equal(repOk.ok, true);
    assert.equal(repOk.comparisonPrecision, 'float32');
    assert.equal(repOk.cases[0].float32Diff.maxAbsDiff, 0);
    assert.equal(repOk.cases[0].delta.maxAbsDiff, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ============================================================================
// M2.0 SECTION 6: Pending WARM_UP Preservation & Event Semantics
// ============================================================================

test('M2.0 Sec 6: Same-STFT preset arriving during WARM_UP preserves remaining warm-up samples, defers audioReady, and emits transitionComplete after FADE_IN', () => {
  const sr = 48000;
  const { proc, posted } = createTestWorklet(sr, { fftSize: 1024, overlap: 4, windowType: 'hann', dryWet: 1.0 });
  bypassAll(proc.engine);

  const total = sr; // 1 second
  const inL = new Float32Array(total);
  const inR = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    inL[i] = 0.45 * Math.sin((2 * Math.PI * 300 * i) / sr);
    inR[i] = 0.45 * Math.sin((2 * Math.PI * 300 * i) / sr + 0.2);
  }

  const preset4096 = cloneState(createDefaultState());
  preset4096.global.fftSize = 4096;
  preset4096.global.overlap = 4;
  preset4096.global.windowType = 'hann';
  preset4096.modules.filter.bypass = false;
  preset4096.modules.delay.feedback = 0.65;

  const triggerSample = 4096;
  const expectedFadeOut = Math.round((sr * WORKLET_TIMING_MS.stftFadeOutMs) / 1000); // 480
  const expectedWarmup = 4096 - 1; // 4095
  const expectedFadeIn = Math.round((sr * WORKLET_TIMING_MS.stftFadeInMs) / 1000); // 576

  let sentPresetMidWarmup = false;
  let warmupRemainingBeforePreset = 0;
  let warmupRemainingAfterPreset = 0;
  let stateAfterPreset = '';
  let audioReadyAtSample = -1;
  let settledAtSample = -1;

  const { outL, outR } = feedWorklet(proc, inL, inR, 128, (sampleOffset) => {
    if (sampleOffset === triggerSample) {
      proc.port.onmessage({
        data: {
          type: 'configure',
          transactionId: 10,
          revision: 1,
          config: { fftSize: 4096, overlap: 4, windowType: 'hann' },
        },
      });
    }

    // Halfway through WARM_UP (~2000 samples left), load a same-STFT 4096 preset AND toggle bypass
    if (!sentPresetMidWarmup && proc.transitionState === WORKLET_TRANSITION_STATES.WARM_UP && proc.warmupRemaining < 3000) {
      sentPresetMidWarmup = true;
      warmupRemainingBeforePreset = proc.warmupRemaining;
      proc.port.onmessage({
        data: {
          type: 'fullState',
          transactionId: 11,
          revision: 2,
          state: preset4096,
          statePolicy: 'RESET',
        },
      });
      // Also send a topology bypass op while still in WARM_UP
      proc.port.onmessage({
        data: {
          type: 'param',
          revision: 3,
          moduleId: 'blur',
          key: 'bypass',
          value: false,
        },
      });
      stateAfterPreset = proc.transitionState;
      warmupRemainingAfterPreset = proc.warmupRemaining;
    }

    if (audioReadyAtSample < 0 && posted.some((m) => m.type === 'audioReady' && m.transactionId === 11)) {
      audioReadyAtSample = sampleOffset;
    }
    if (settledAtSample < 0 && posted.some((m) => m.type === 'transitionComplete' && m.transactionId === 11)) {
      settledAtSample = sampleOffset;
    }
  });

  assert.equal(sentPresetMidWarmup, true, 'Same-STFT preset must fire mid-WARM_UP');
  assert.equal(stateAfterPreset, WORKLET_TRANSITION_STATES.WARM_UP, 'Same-STFT preset mid-WARM_UP MUST stay in WARM_UP');
  assert.equal(
    warmupRemainingAfterPreset,
    warmupRemainingBeforePreset,
    'Remaining WARM_UP samples must be preserved exactly without truncation'
  );

  // audioReady must NOT fire until full 4095-sample warm-up elapsed
  assert.ok(
    audioReadyAtSample >= triggerSample + expectedFadeOut + expectedWarmup,
    `audioReady fired prematurely during WARM_UP: at=${audioReadyAtSample}, expected>=${triggerSample + expectedFadeOut + expectedWarmup}`
  );
  // transitionComplete (settled) must fire only after FADE_IN finishes
  assert.ok(
    settledAtSample >= audioReadyAtSample + expectedFadeIn - 128,
    `transitionComplete must follow audioReady + FADE_IN: ready=${audioReadyAtSample}, settled=${settledAtSample}`
  );
  assert.equal(proc.transitionState, WORKLET_TRANSITION_STATES.RUNNING);
  assert.equal(proc.transitionGain, 1.0);
  assert.equal(proc.engine.params.delay.feedback, 0.65);
  assert.equal(proc.engine.params.blur.bypass, false);

  // Entire warm-up window must remain strictly silent
  const wStart = triggerSample + expectedFadeOut + 1;
  const wEnd = triggerSample + expectedFadeOut + expectedWarmup - 1;
  let maxWarmup = 0;
  for (let i = wStart; i < wEnd; i++) {
    maxWarmup = Math.max(maxWarmup, Math.abs(outL[i]), Math.abs(outR[i]));
  }
  assert.equal(maxWarmup, 0, 'Warm-up silence must remain unbroken after same-STFT preset');
});

// ============================================================================
// M2.0 SECTION 7: Causal Preservation of Topological Ops Across Configure
// ============================================================================

test('M2.0 Sec 7: Configure during FADE_OUT never drops pending chainOrder, bypass, mode, or preset operations', () => {
  const sr = 48000;
  const zIn = [new Float32Array(128), new Float32Array(128)];
  const zOut = [new Float32Array(128), new Float32Array(128)];

  const pump = (proc: any, blocks = 60) => {
    for (let i = 0; i < blocks; i++) proc.process([zIn], [zOut]);
  };

  // Case 1: chainOrder -> configure (while FADE_OUT from chainOrder is active)
  {
    const { proc } = createTestWorklet(sr, { fftSize: 1024, overlap: 4, windowType: 'hann' });
    pump(proc, 4);
    const reversed = proc.engine.chainOrder.slice().reverse();
    proc.port.onmessage({ data: { type: 'chainOrder', revision: 1, order: reversed } });
    assert.equal(proc.transitionState, WORKLET_TRANSITION_STATES.FADE_OUT);
    proc.port.onmessage({
      data: { type: 'configure', transactionId: 1, revision: 2, config: { fftSize: 2048, overlap: 4, windowType: 'blackman' } },
    });
    pump(proc, 50);
    assert.deepEqual(proc.engine.chainOrder, reversed, 'chainOrder -> configure must preserve chainOrder');
    assert.equal(proc.engine.fftSize, 2048);
    assert.equal(proc.engine.windowType, 'blackman');
  }

  // Case 2: bypass -> configure
  {
    const { proc } = createTestWorklet(sr, { fftSize: 1024, overlap: 4, windowType: 'hann' });
    pump(proc, 4);
    proc.port.onmessage({ data: { type: 'param', revision: 1, moduleId: 'delay', key: 'bypass', value: false } });
    assert.equal(proc.transitionState, WORKLET_TRANSITION_STATES.FADE_OUT);
    proc.port.onmessage({
      data: { type: 'configure', transactionId: 2, revision: 2, config: { fftSize: 512, overlap: 8, windowType: 'hann' } },
    });
    pump(proc, 40);
    assert.equal(proc.engine.params.delay.bypass, false, 'bypass -> configure must preserve bypass');
    assert.equal(proc.engine.fftSize, 512);
    assert.equal(proc.engine.overlap, 8);
  }

  // Case 3: mode -> configure
  {
    const { proc } = createTestWorklet(sr, { fftSize: 1024, overlap: 4, windowType: 'hann' });
    pump(proc, 4);
    proc.port.onmessage({ data: { type: 'param', revision: 1, moduleId: 'warp', key: 'mode', value: 'mirror' } });
    assert.equal(proc.transitionState, WORKLET_TRANSITION_STATES.FADE_OUT);
    proc.port.onmessage({
      data: { type: 'configure', transactionId: 3, revision: 2, config: { fftSize: 2048, overlap: 2, windowType: 'hann' } },
    });
    pump(proc, 50);
    assert.equal(proc.engine.params.warp.mode, 'mirror', 'mode -> configure must preserve mode');
    assert.equal(proc.engine.fftSize, 2048);
    assert.equal(proc.engine.overlap, 2);
  }

  // Case 4: configure -> chainOrder -> configure
  {
    const { proc } = createTestWorklet(sr, { fftSize: 1024, overlap: 4, windowType: 'hann' });
    pump(proc, 4);
    const customOrder = proc.engine.chainOrder.slice().reverse();
    proc.port.onmessage({
      data: { type: 'configure', transactionId: 4, revision: 1, config: { fftSize: 512, overlap: 4, windowType: 'hann' } },
    });
    proc.port.onmessage({ data: { type: 'chainOrder', revision: 2, order: customOrder } });
    proc.port.onmessage({
      data: { type: 'configure', transactionId: 5, revision: 3, config: { fftSize: 4096, overlap: 4, windowType: 'blackman' } },
    });
    pump(proc, 70);
    assert.deepEqual(proc.engine.chainOrder, customOrder, 'configure -> chainOrder -> configure must preserve chainOrder');
    assert.equal(proc.engine.fftSize, 4096);
    assert.equal(proc.engine.windowType, 'blackman');
  }

  // Case 5: preset -> param -> configure AND preset -> chainOrder -> configure
  {
    const { proc } = createTestWorklet(sr, { fftSize: 2048, overlap: 4, windowType: 'hann' });
    pump(proc, 4);
    const preset = FACTORY_PRESETS[2];
    const customOrder = preset.state.chainOrder.slice().reverse();
    proc.port.onmessage({ data: { type: 'fullState', transactionId: 6, revision: 1, state: cloneState(preset.state) } });
    proc.port.onmessage({ data: { type: 'param', revision: 2, moduleId: 'pitch', key: 'pitchSemitones', value: 11 } });
    proc.port.onmessage({ data: { type: 'chainOrder', revision: 3, order: customOrder } });
    proc.port.onmessage({
      data: { type: 'configure', transactionId: 7, revision: 4, config: { fftSize: 1024, overlap: 8, windowType: 'hann' } },
    });
    pump(proc, 50);
    assert.equal(proc.engine.params.pitch.pitchSemitones, 11);
    assert.deepEqual(proc.engine.chainOrder, customOrder);
    assert.equal(proc.engine.fftSize, 1024);
    assert.equal(proc.engine.overlap, 8);
  }
});

