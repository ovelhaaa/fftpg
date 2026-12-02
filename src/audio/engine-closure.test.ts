/**
 * FFTPG M1.1 Reliability Closure Test Suite — Main-Thread AudioEngine, Causal State & Worklet Recovery
 *
 * Uses a faithful mock Web Audio environment wired directly to the REAL compiled
 * SpectralLabWorkletProcessor (from buildWorkletSource()) so tests exercise actual
 * message ordering, two-phase confirmations, failure recovery, and lifecycle races.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { SpectralAudioEngine, ENGINE_STATES } from './engine.js';
import { buildWorkletSource } from '../dsp/worklet-loader.js';
import { FACTORY_PRESETS, cloneState, createDefaultState } from '../dsp/presets.js';

function createMockWebAudioHarness(options: {
  sampleRate?: number;
  failAddModuleCount?: number;
  failNodeCreateCount?: number;
  autoPumpBlocksOnMessage?: number;
} = {}) {
  const sampleRate = options.sampleRate || 48000;
  let failAddModuleRemaining = options.failAddModuleCount || 0;
  let failNodeCreateRemaining = options.failNodeCreateCount || 0;
  const createdNodes: any[] = [];
  const createdContexts: any[] = [];

  // Compile real SpectralLabWorkletProcessor class
  let RegisteredProcessorCtor: any = null;
  class BaseWorkletProcessor {
    port = {
      onmessage: null as any,
      postMessage: (_msg: any) => {},
    };
  }
  const src = buildWorkletSource();
  new Function('AudioWorkletProcessor', 'registerProcessor', 'sampleRate', src)(
    BaseWorkletProcessor,
    (_name: string, ctor: any) => {
      RegisteredProcessorCtor = ctor;
    },
    sampleRate
  );

  class MockAudioParam {
    value: number;
    constructor(v = 1) {
      this.value = v;
    }
    cancelScheduledValues() {}
    setValueAtTime(v: number) {
      this.value = v;
    }
    linearRampToValueAtTime(v: number) {
      this.value = v;
    }
    exponentialRampToValueAtTime(v: number) {
      this.value = v;
    }
    setTargetAtTime(v: number) {
      this.value = v;
    }
  }

  class MockAudioNode {
    connectedTo: any[] = [];
    disconnected = false;
    connect(dest: any) {
      this.connectedTo.push(dest);
      return dest;
    }
    disconnect() {
      this.disconnected = true;
      this.connectedTo = [];
    }
  }

  class MockGainNode extends MockAudioNode {
    gain = new MockAudioParam(1);
  }

  class MockBiquadFilterNode extends MockAudioNode {
    type = 'lowpass';
    frequency = new MockAudioParam(1000);
    Q = new MockAudioParam(1);
    gain = new MockAudioParam(0);
  }

  class MockOscillatorNode extends MockAudioNode {
    type = 'sine';
    frequency = new MockAudioParam(440);
    detune = new MockAudioParam(0);
    start() {}
    stop() {}
  }

  class MockBufferSourceNode extends MockAudioNode {
    buffer: any = null;
    loop = false;
    onended: any = null;
    start() {}
    stop() {}
  }

  class MockAudioContext {
    sampleRate = sampleRate;
    currentTime = 0;
    state = 'running';
    destination = new MockAudioNode();
    closed = false;
    addModuleCalls = 0;
    audioWorklet = {
      addModule: async (_url: string) => {
        this.addModuleCalls++;
        if (failAddModuleRemaining > 0) {
          failAddModuleRemaining--;
          throw new Error('Simulated addModule failure');
        }
      },
    };
    constructor() {
      createdContexts.push(this);
    }
    createGain() {
      return new MockGainNode();
    }
    createStereoPanner() {
      const node: any = new MockAudioNode();
      node.pan = new MockAudioParam(0);
      return node;
    }
    createDynamicsCompressor() {
      const node: any = new MockAudioNode();
      node.threshold = new MockAudioParam(-24);
      node.knee = new MockAudioParam(30);
      node.ratio = new MockAudioParam(12);
      node.attack = new MockAudioParam(0.003);
      node.release = new MockAudioParam(0.25);
      return node;
    }
    createBiquadFilter() {
      return new MockBiquadFilterNode();
    }
    createOscillator() {
      return new MockOscillatorNode();
    }
    createBufferSource() {
      return new MockBufferSourceNode();
    }
    createBuffer(channels: number, length: number, sr: number) {
      const data = Array.from({ length: channels }, () => new Float32Array(length));
      return {
        numberOfChannels: channels,
        length,
        sampleRate: sr,
        duration: length / sr,
        getChannelData: (c: number) => data[c],
      };
    }
    async resume() {
      this.state = 'running';
    }
    async close() {
      this.state = 'closed';
      this.closed = true;
    }
  }

  class MockAudioWorkletNode extends MockAudioNode {
    port: { onmessage: any; postMessage: (msg: any) => void };
    onprocessorerror: any = null;
    processor: any;
    ctx: MockAudioContext;

    constructor(ctx: MockAudioContext, _name: string, opts: any) {
      super();
      if (failNodeCreateRemaining > 0) {
        failNodeCreateRemaining--;
        throw new Error('Simulated AudioWorkletNode creation failure');
      }
      this.ctx = ctx;
      this.processor = new RegisteredProcessorCtor(opts);

      const nodeSelf = this;
      this.processor.port.postMessage = (msg: any) => {
        if (typeof nodeSelf.port.onmessage === 'function') {
          nodeSelf.port.onmessage({ data: msg });
        }
      };

      this.port = {
        onmessage: null,
        postMessage: (msg: any) => {
          if (typeof nodeSelf.processor.port.onmessage === 'function') {
            nodeSelf.processor.port.onmessage({ data: msg });
          }
          if (options.autoPumpBlocksOnMessage) {
            nodeSelf.pumpBlocks(options.autoPumpBlocksOnMessage);
          }
        },
      };
      createdNodes.push(this);
    }

    pumpBlocks(count: number, blockSize = 128) {
      const inL = new Float32Array(blockSize);
      const inR = new Float32Array(blockSize);
      const outL = new Float32Array(blockSize);
      const outR = new Float32Array(blockSize);
      for (let b = 0; b < count; b++) {
        for (let i = 0; i < blockSize; i++) {
          const s = 0.25 * Math.sin((2 * Math.PI * 440 * (b * blockSize + i)) / sampleRate);
          inL[i] = s;
          inR[i] = s;
        }
        this.processor.process([[inL, inR]], [[outL, outR]]);
        this.ctx.currentTime += blockSize / sampleRate;
      }
    }

    triggerProcessorError(err: any = new Error('Simulated AudioWorklet crash')) {
      if (typeof this.onprocessorerror === 'function') {
        this.onprocessorerror(err);
      }
    }
  }

  return {
    AudioContextClass: MockAudioContext,
    AudioWorkletNodeClass: MockAudioWorkletNode,
    createWorkletBlobUrl: () => 'blob:mock-worklet',
    createdNodes,
    createdContexts,
  };
}

// ============================================================================
// SECTION 4 (P0): Canonical State Model & Semantic Causal Ordering
// ============================================================================

test('M1.1 Sec 4: Semantic ordering (Preset A -> param, Preset A -> Preset B, Preset A -> FFT change -> param, Preset -> chainOrder) matches final real DSP state 100%', async () => {
  const harness = createMockWebAudioHarness();
  const engine = new SpectralAudioEngine({
    AudioContextClass: harness.AudioContextClass,
    AudioWorkletNodeClass: harness.AudioWorkletNodeClass,
    createWorkletBlobUrl: harness.createWorkletBlobUrl,
    transactionTimeoutMs: 5000,
  });

  await engine.start();
  const node = harness.createdNodes[0];
  node.pumpBlocks(20); // enter active steady-state

  const presetA = FACTORY_PRESETS.find((p) => p.id === 'shimmering-drone')!;
  const presetB = FACTORY_PRESETS.find((p) => p.id === 'daft-colono-classic')!; // FFT 1024

  // 1) Preset A -> immediate parameter edit BEFORE FADE_OUT completes
  engine.applyFullState(cloneState(presetA.state));
  engine.setModuleParam('delay', 'feedback', 0.33);
  engine.setDryWet(0.42);
  node.pumpBlocks(40);
  assert.equal(node.processor.engine.params.delay.feedback, 0.33, 'Param edit after Preset A must survive transition');
  assert.ok(Math.abs(node.processor.engine.dryWet - 0.42) < 1e-6, 'DryWet after Preset A must survive transition');

  // 2) Preset A -> Preset B (different STFT: 2048 -> 1024) -> FFT change -> param -> chain reorder while fading out!
  engine.applyFullState(cloneState(presetA.state));
  engine.applyFullState(cloneState(presetB.state));
  engine.configureStft({ fftSize: 4096, overlap: 4, windowType: 'blackman' });
  engine.setModuleParam('pitch', 'pitchSemitones', -5);
  const newOrder = [...presetB.state.chainOrder].reverse();
  engine.setChainOrder(newOrder);

  // Pump enough blocks to complete FADE_OUT + WARM_UP (4095 smp) + FADE_IN
  node.pumpBlocks(70);

  assert.equal(node.processor.engine.fftSize, 4096);
  assert.equal(node.processor.engine.windowType, 'blackman');
  assert.equal(node.processor.engine.params.pitch.pitchSemitones, -5);
  assert.deepEqual(node.processor.engine.chainOrder, newOrder);
  assert.equal(engine.effectiveConfig.fftSize, 4096);
  assert.equal(engine.effectiveState.modules.pitch.pitchSemitones, -5);
  assert.deepEqual(engine.effectiveState.chainOrder, newOrder);

  await engine.stop();
});

test('M1.1 Sec 4: Randomized deterministic model-based sequence (60 ops) converges to exact canonical state match', async () => {
  const harness = createMockWebAudioHarness();
  const engine = new SpectralAudioEngine({
    AudioContextClass: harness.AudioContextClass,
    AudioWorkletNodeClass: harness.AudioWorkletNodeClass,
    createWorkletBlobUrl: harness.createWorkletBlobUrl,
    transactionTimeoutMs: 5000,
  });

  await engine.start();
  const node = harness.createdNodes[0];
  node.pumpBlocks(16);

  // Deterministic PRNG
  let seed = 0x1337beef;
  const rand = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) / 4294967296;
  };

  const fftOptions = [512, 1024, 2048, 4096];
  const ovOptions = [2, 4, 8];
  const winOptions = ['hann', 'blackman', 'rectangular'];

  for (let step = 0; step < 60; step++) {
    const r = rand();
    if (r < 0.25) {
      // Recall random preset
      const preset = FACTORY_PRESETS[Math.floor(rand() * FACTORY_PRESETS.length)];
      engine.applyFullState(cloneState(preset.state));
    } else if (r < 0.5) {
      // Change STFT config
      engine.configureStft({
        fftSize: fftOptions[Math.floor(rand() * fftOptions.length)],
        overlap: ovOptions[Math.floor(rand() * ovOptions.length)],
        windowType: winOptions[Math.floor(rand() * winOptions.length)],
      });
    } else if (r < 0.75) {
      // Continuous or topological param change
      const feedback = Number((0.1 + rand() * 0.8).toFixed(2));
      const pitch = Math.round((rand() - 0.5) * 24);
      engine.setModuleParam('delay', 'feedback', feedback);
      engine.setModuleParam('pitch', 'pitchSemitones', pitch);
      engine.setModuleParam('delay', 'bypass', rand() < 0.5);
    } else if (r < 0.9) {
      // DryWet
      engine.setDryWet(Number(rand().toFixed(2)));
    } else {
      // Chain reorder (rotate)
      const cur = engine.requestedState.chainOrder.slice();
      cur.push(cur.shift());
      engine.setChainOrder(cur);
    }

    // Pump random small number of blocks (0..6) so operations intentionally overlap transitions!
    const blocks = Math.floor(rand() * 6);
    if (blocks > 0) node.pumpBlocks(blocks);
  }

  // Drain all remaining transitions
  node.pumpBlocks(100);

  // Final real DSP processor state MUST match canonical requestedState 100%
  assert.equal(node.processor.engine.fftSize, engine.requestedState.global.fftSize);
  assert.equal(node.processor.engine.overlap, engine.requestedState.global.overlap);
  assert.equal(node.processor.engine.windowType, engine.requestedState.global.windowType);
  assert.ok(Math.abs(node.processor.engine.dryWet - engine.requestedState.global.dryWet) < 1e-5);
  assert.equal(node.processor.engine.params.delay.bypass, engine.requestedState.modules.delay.bypass);
  assert.ok(Math.abs(node.processor.engine.params.delay.feedback - engine.requestedState.modules.delay.feedback) < 1e-5);
  assert.equal(node.processor.engine.params.pitch.pitchSemitones, engine.requestedState.modules.pitch.pitchSemitones);
  assert.deepEqual(node.processor.engine.chainOrder, engine.requestedState.chainOrder);
  assert.equal(node.processor.transitionState, 'RUNNING');

  await engine.stop();
});

test('M1.1 Sec 4: Transaction watchdog fires onTransactionTimeout if AudioWorklet never replies', async () => {
  const harness = createMockWebAudioHarness();
  const timeouts: any[] = [];
  const engine = new SpectralAudioEngine({
    AudioContextClass: harness.AudioContextClass,
    AudioWorkletNodeClass: harness.AudioWorkletNodeClass,
    createWorkletBlobUrl: harness.createWorkletBlobUrl,
    transactionTimeoutMs: 40,
    onTransactionTimeout: (info: any) => timeouts.push(info),
  });

  await engine.start();
  const node = harness.createdNodes[0];
  node.pumpBlocks(16);

  // Trigger STFT reconfig and NEVER pump blocks -> audioReady never arrives -> watchdog fires
  engine.configureStft({ fftSize: 4096, overlap: 4, windowType: 'hann' });
  await new Promise((r) => setTimeout(r, 90));

  assert.equal(timeouts.length, 1, 'Watchdog must emit onTransactionTimeout when worklet stalls');
  await engine.stop();
});

// ============================================================================
// SECTION 7 (P1): Real AudioWorklet Failure Handling, Bounded Recovery & Lifecycle Races
// ============================================================================

test('M1.1 Sec 7: Worklet crash triggers at most 1 automatic recovery restoring canonical state; second crash stays FAILED until manual recovery succeeds', async () => {
  const harness = createMockWebAudioHarness({ autoPumpBlocksOnMessage: 50 });
  const stateHistory: string[] = [];
  const recoveredEvents: any[] = [];
  const processorErrors: any[] = [];

  const engine = new SpectralAudioEngine({
    AudioContextClass: harness.AudioContextClass,
    AudioWorkletNodeClass: harness.AudioWorkletNodeClass,
    createWorkletBlobUrl: harness.createWorkletBlobUrl,
    onEngineStateChange: (st: string) => stateHistory.push(st),
    onRecovered: (info: any) => recoveredEvents.push(info),
    onProcessorError: (info: any) => processorErrors.push(info),
  });

  await engine.start();
  assert.equal(engine.engineState, ENGINE_STATES.RUNNING);

  // Apply non-neutral preset + custom chain order + STFT config
  const preset = FACTORY_PRESETS.find((p) => p.id === 'tubular-bell-stretch')!;
  engine.applyFullState(cloneState(preset.state));
  const customOrder = [...preset.state.chainOrder].reverse();
  engine.setChainOrder(customOrder);
  engine.setModuleParam('pitch', 'pitchSemitones', 9);
  harness.createdNodes[0].pumpBlocks(60);

  const firstNode = harness.createdNodes[0];

  // 1st crash -> automatic recovery fires ONCE and replaces broken worklet node on healthy context
  firstNode.triggerProcessorError(new Error('Crash #1'));
  await new Promise((r) => setTimeout(r, 40));

  assert.equal(firstNode.disconnected, true, 'Broken node must be disconnected immediately');
  assert.equal(firstNode.onprocessorerror, null, 'Broken node handlers must be cleared');
  assert.equal(harness.createdNodes.length, 2, 'Exactly one replacement worklet node must be created');
  assert.equal(harness.createdContexts.length, 1, 'Lightweight node replacement must reuse healthy AudioContext');
  assert.equal(engine.engineState, ENGINE_STATES.RUNNING, 'Engine must return to RUNNING after automatic recovery');
  assert.equal(recoveredEvents.length, 1);

  // Verify restored canonical state on replacement worklet processor!
  const secondNode = harness.createdNodes[1];
  assert.equal(secondNode.processor.engine.fftSize, preset.state.global.fftSize);
  assert.equal(secondNode.processor.engine.params.pitch.pitchSemitones, 9);
  assert.deepEqual(secondNode.processor.engine.chainOrder, customOrder);

  // 2nd crash -> MUST NOT loop infinitely! Must stop in FAILED state waiting for manual recovery
  secondNode.triggerProcessorError(new Error('Crash #2'));
  await new Promise((r) => setTimeout(r, 40));

  assert.equal(engine.engineState, ENGINE_STATES.FAILED, 'Second crash must settle in FAILED (no infinite auto-recovery loop)');
  assert.equal(harness.createdNodes.length, 2, 'No second automatic recovery attempt allowed');
  assert.equal(secondNode.disconnected, true);

  // Manual recovery -> restores RUNNING cleanly
  const ok = await engine.recoverWorklet({ manual: true });
  assert.equal(ok, true);
  assert.equal(engine.engineState, ENGINE_STATES.RUNNING);
  assert.equal(harness.createdNodes.length, 3);
  const thirdNode = harness.createdNodes[2];
  assert.equal(thirdNode.processor.engine.params.pitch.pitchSemitones, 9);
  assert.deepEqual(thirdNode.processor.engine.chainOrder, customOrder);

  assert.ok(stateHistory.includes(ENGINE_STATES.RECOVERING));
  assert.ok(stateHistory.includes(ENGINE_STATES.FAILED));
  assert.equal(processorErrors.length, 2);

  await engine.stop();
  assert.equal(engine.engineState, ENGINE_STATES.IDLE);
});

test('M1.1 Sec 7: addModule / node creation failures enter FAILED cleanly, and start() after stop() never leaks ghost nodes', async () => {
  // 1) addModule failure -> FAILED
  const failHarness = createMockWebAudioHarness({ failAddModuleCount: 1 });
  const failEngine = new SpectralAudioEngine({
    AudioContextClass: failHarness.AudioContextClass,
    AudioWorkletNodeClass: failHarness.AudioWorkletNodeClass,
    createWorkletBlobUrl: failHarness.createWorkletBlobUrl,
  });
  await assert.rejects(() => failEngine.start(), /Simulated addModule failure/);
  assert.equal(failEngine.engineState, ENGINE_STATES.FAILED);
  assert.equal(failEngine.isRunning, false);

  // Subsequent start() succeeds cleanly
  await failEngine.start();
  assert.equal(failEngine.engineState, ENGINE_STATES.RUNNING);
  await failEngine.stop();

  // 2) Rapid start() -> stop() -> start() concurrency race
  const raceHarness = createMockWebAudioHarness();
  const raceEngine = new SpectralAudioEngine({
    AudioContextClass: raceHarness.AudioContextClass,
    AudioWorkletNodeClass: raceHarness.AudioWorkletNodeClass,
    createWorkletBlobUrl: raceHarness.createWorkletBlobUrl,
  });

  const pStart1 = raceEngine.start();
  const pStop = raceEngine.stop();
  await Promise.allSettled([pStart1, pStop]);
  assert.equal(raceEngine.engineState, ENGINE_STATES.IDLE);
  assert.equal(raceEngine.isRunning, false);

  // Restart cleanly -> only 1 live active node
  await raceEngine.start();
  assert.equal(raceEngine.engineState, ENGINE_STATES.RUNNING);
  const liveNodes = raceHarness.createdNodes.filter((n) => !n.disconnected);
  assert.equal(liveNodes.length, 1, 'Exactly one active worklet node should exist after start/stop/start race');

  await raceEngine.stop();
  const liveAfterStop = raceHarness.createdNodes.filter((n) => !n.disconnected);
  assert.equal(liveAfterStop.length, 0, 'Zero live worklet nodes must remain after stop()');
});
