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
import { createSpectralLabWorkletProcessorClass } from '../dsp/worklet-loader.js';
import { FACTORY_PRESETS, cloneState, createDefaultState, buildFactoryMemoryAsset } from '../dsp/presets.js';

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

  // Instantiate real modular SpectralLabWorkletProcessor class
  class BaseWorkletProcessor {
    port = {
      onmessage: null as any,
      postMessage: (_msg: any) => {},
    };
  }
  const RegisteredProcessorCtor = createSpectralLabWorkletProcessorClass(
    BaseWorkletProcessor,
    () => sampleRate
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
    async suspend() {
      this.state = 'suspended';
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

  try {
    await engine.start();
    const node = harness.createdNodes[0];
    node.pumpBlocks(20); // enter active steady-state

    const presetA = FACTORY_PRESETS.find((p) => p.id === 'shimmering-drone')!;
    const presetB = FACTORY_PRESETS.find((p) => p.id === 'daft-colono-classic')!; // FFT 1024

    // 1) Preset A -> immediate parameter edit BEFORE FADE_OUT completes
    engine.applyFullState(cloneState(presetA.state));
    engine.setModuleParam('delay', 'feedback', 0.33);
    engine.setDryWet(0.42);
    engine.flushPendingParams();
    node.pumpBlocks(40);
    assert.equal(node.processor.engine.params.delay.feedback, 0.33, 'Param edit after Preset A must survive transition');
    assert.ok(Math.abs(node.processor.engine.dryWet - 0.42) < 1e-6, 'DryWet after Preset A must survive transition');

    // 2) Preset A -> Preset B (different STFT: 2048 -> 1024) -> FFT change -> param -> chain reorder while fading out!
    engine.applyFullState(cloneState(presetA.state));
    engine.applyFullState(cloneState(presetB.state));
    engine.configureStft(4096, 4, 'blackman');
    engine.setModuleParam('pitch', 'pitchSemitones', -5);
    const newOrder = [...presetB.state.chainOrder].reverse();
    engine.setChainOrder(newOrder);
    engine.flushPendingParams();

    // Pump enough blocks to complete FADE_OUT + WARM_UP (4095 smp) + FADE_IN
    node.pumpBlocks(70);

    assert.equal(node.processor.engine.fftSize, 4096);
    assert.equal(node.processor.engine.windowType, 'blackman');
    assert.equal(node.processor.engine.params.pitch.pitchSemitones, -5);
    assert.deepEqual(node.processor.engine.chainOrder, newOrder);
    assert.equal(engine.effectiveConfig.fftSize, 4096);
    assert.equal(engine.requestedState.modules.pitch.pitchSemitones, -5);
    assert.deepEqual(engine.requestedState.chainOrder, newOrder);
  } finally {
    await engine.stop();
  }
});

test('M1.1 Sec 4: Randomized deterministic model-based sequence (60 ops) converges to exact canonical state match', async () => {
  const harness = createMockWebAudioHarness();
  const engine = new SpectralAudioEngine({
    AudioContextClass: harness.AudioContextClass,
    AudioWorkletNodeClass: harness.AudioWorkletNodeClass,
    createWorkletBlobUrl: harness.createWorkletBlobUrl,
    transactionTimeoutMs: 5000,
  });

  try {
    await engine.start();
    const node = harness.createdNodes[0];
    node.pumpBlocks(16);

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
        const preset = FACTORY_PRESETS[Math.floor(rand() * FACTORY_PRESETS.length)];
        engine.applyFullState(cloneState(preset.state));
      } else if (r < 0.5) {
        engine.configureStft({
          fftSize: fftOptions[Math.floor(rand() * fftOptions.length)],
          overlap: ovOptions[Math.floor(rand() * ovOptions.length)],
          windowType: winOptions[Math.floor(rand() * winOptions.length)],
        });
      } else if (r < 0.75) {
        const feedback = Number((0.1 + rand() * 0.8).toFixed(2));
        const pitch = Math.round((rand() - 0.5) * 24);
        engine.setModuleParam('delay', 'feedback', feedback);
        engine.setModuleParam('pitch', 'pitchSemitones', pitch);
        engine.setModuleParam('delay', 'bypass', rand() < 0.5);
      } else if (r < 0.9) {
        engine.setDryWet(Number(rand().toFixed(2)));
      } else {
        const cur = engine.requestedState.chainOrder.slice();
        const shifted = cur.shift();
        if (shifted) cur.push(shifted);
        engine.setChainOrder(cur);
      }

      const blocks = Math.floor(rand() * 6);
      if (blocks > 0) {
        engine.flushPendingParams();
        node.pumpBlocks(blocks);
      }
    }

    engine.flushPendingParams();
    node.pumpBlocks(120);

    assert.equal(node.processor.engine.fftSize, engine.requestedState.global.fftSize);
    assert.equal(node.processor.engine.overlap, engine.requestedState.global.overlap);
    assert.equal(node.processor.engine.windowType, engine.requestedState.global.windowType);
    assert.ok(Math.abs(node.processor.engine.dryWet - engine.requestedState.global.dryWet) < 1e-5);
    assert.equal(node.processor.engine.params.delay.bypass, engine.requestedState.modules.delay.bypass);
    assert.ok(Math.abs(node.processor.engine.params.delay.feedback - engine.requestedState.modules.delay.feedback) < 1e-5);
    assert.equal(node.processor.engine.params.pitch.pitchSemitones, engine.requestedState.modules.pitch.pitchSemitones);
    assert.deepEqual(node.processor.engine.chainOrder, engine.requestedState.chainOrder);
    assert.equal(node.processor.transitionState, 'RUNNING');
  } finally {
    await engine.stop();
  }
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

  try {
    await engine.start();
    const node = harness.createdNodes[0];
    node.pumpBlocks(16);

    engine.configureStft({ fftSize: 4096, overlap: 4, windowType: 'hann' });
    await new Promise((r) => setTimeout(r, 90));

    assert.equal(timeouts.length, 1, 'Watchdog must emit onTransactionTimeout when worklet stalls');
  } finally {
    await engine.stop();
  }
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
    onEngineStateChange: (ev: any) => stateHistory.push(ev.state),
    onRecovered: (info: any) => recoveredEvents.push(info),
    onProcessorError: (info: any) => processorErrors.push(info),
  });

  try {
    await engine.start();
    assert.equal(engine.engineState, ENGINE_STATES.RUNNING);

    const preset = FACTORY_PRESETS.find((p) => p.id === 'tubular-bell-stretch')!;
    engine.applyFullState(cloneState(preset.state));
    const customOrder = [...preset.state.chainOrder].reverse();
    engine.setChainOrder(customOrder);
    engine.setModuleParam('pitch', 'pitchSemitones', 9);
    harness.createdNodes[0].pumpBlocks(60);

    const firstNode = harness.createdNodes[0];

    firstNode.triggerProcessorError(new Error('Crash #1'));
    await new Promise((r) => setTimeout(r, 40));

    assert.equal(firstNode.disconnected, true, 'Broken node must be disconnected immediately');
    assert.equal(firstNode.onprocessorerror, null, 'Broken node handlers must be cleared');
    assert.equal(harness.createdNodes.length, 2, 'Exactly one replacement worklet node must be created');
    assert.equal(harness.createdContexts.length, 1, 'Lightweight node replacement must reuse healthy AudioContext');
    assert.equal(engine.engineState, ENGINE_STATES.RUNNING, 'Engine must return to RUNNING after automatic recovery');
    assert.equal(recoveredEvents.length, 1);

    const secondNode = harness.createdNodes[1];
    assert.equal(secondNode.processor.engine.fftSize, preset.state.global.fftSize);
    assert.equal(secondNode.processor.engine.params.pitch.pitchSemitones, 9);
    assert.deepEqual(secondNode.processor.engine.chainOrder, customOrder);

    secondNode.triggerProcessorError(new Error('Crash #2'));
    await new Promise((r) => setTimeout(r, 40));

    assert.equal(engine.engineState, ENGINE_STATES.FAILED, 'Second crash must settle in FAILED (no infinite auto-recovery loop)');
    assert.equal(harness.createdNodes.length, 2, 'No second automatic recovery attempt allowed');
    assert.equal(secondNode.disconnected, true);

    const ok = await engine.recoverWorklet({ automatic: false });
    assert.equal(ok, true);
    assert.equal(engine.engineState, ENGINE_STATES.RUNNING);
    assert.equal(harness.createdNodes.length, 3);
    const thirdNode = harness.createdNodes[2];
    assert.equal(thirdNode.processor.engine.params.pitch.pitchSemitones, 9);
    assert.deepEqual(thirdNode.processor.engine.chainOrder, customOrder);

    assert.ok(stateHistory.includes(ENGINE_STATES.RECOVERING));
    assert.ok(stateHistory.includes(ENGINE_STATES.FAILED));
    assert.equal(processorErrors.length, 2);
  } finally {
    await engine.stop();
  }
  assert.equal(engine.engineState, ENGINE_STATES.IDLE);
});

test('M1.1 Sec 7: addModule / node creation failures enter FAILED cleanly, and start() after stop() never leaks ghost nodes', async () => {
  const failHarness = createMockWebAudioHarness({ failAddModuleCount: 1 });
  const failEngine = new SpectralAudioEngine({
    AudioContextClass: failHarness.AudioContextClass,
    AudioWorkletNodeClass: failHarness.AudioWorkletNodeClass,
    createWorkletBlobUrl: failHarness.createWorkletBlobUrl,
  });
  try {
    await assert.rejects(() => failEngine.start(), /Simulated addModule failure/);
    assert.equal(failEngine.engineState, ENGINE_STATES.FAILED);
    assert.equal(failEngine.isRunning, false);

    await failEngine.start();
    assert.equal(failEngine.engineState, ENGINE_STATES.RUNNING);
  } finally {
    await failEngine.stop();
  }

  const raceHarness = createMockWebAudioHarness();
  const raceEngine = new SpectralAudioEngine({
    AudioContextClass: raceHarness.AudioContextClass,
    AudioWorkletNodeClass: raceHarness.AudioWorkletNodeClass,
    createWorkletBlobUrl: raceHarness.createWorkletBlobUrl,
  });
  try {
    const pStart1 = raceEngine.start();
    const pStop = raceEngine.stop();
    await Promise.allSettled([pStart1, pStop]);
    assert.equal(raceEngine.engineState, ENGINE_STATES.IDLE);
    assert.equal(raceEngine.isRunning, false);

    await raceEngine.start();
    assert.equal(raceEngine.engineState, ENGINE_STATES.RUNNING);
    const liveNodes = raceHarness.createdNodes.filter((n) => !n.disconnected);
    assert.equal(liveNodes.length, 1, 'Exactly one active worklet node should exist after start/stop/start race');
  } finally {
    await raceEngine.stop();
  }
  assert.equal(raceEngine.engineState, ENGINE_STATES.IDLE);
  const openContexts = raceHarness.createdContexts.filter((c) => !c.closed);
  assert.equal(openContexts.length, 1, 'Aborted start() context must be closed; only 1 open AudioContext should remain');
  assert.equal(openContexts[0].state, 'suspended', 'Remaining AudioContext cleanly suspended on stop()');
});

// ============================================================================
// M2.0 SECTIONS 5, 7, 8: 3-Way State Sync, Causal Topology+Configure, STFT Validation
// ============================================================================

test('M2.0 Sec 5: requestedState, effectiveState, effectiveRevision and real DSP converge across param, dryWet, chainOrder, configure, preset, and out-of-range sanitization', async () => {
  const harness = createMockWebAudioHarness();
  const stateSyncEvents: any[] = [];
  const settledEvents: any[] = [];
  const engine = new SpectralAudioEngine({
    AudioContextClass: harness.AudioContextClass,
    AudioWorkletNodeClass: harness.AudioWorkletNodeClass,
    createWorkletBlobUrl: harness.createWorkletBlobUrl,
    onStateSync: (ev: any) => stateSyncEvents.push(ev),
    onTransitionComplete: (ev: any) => settledEvents.push(ev),
  });

  try {
    await engine.start();
    const node = harness.createdNodes[0];
    node.pumpBlocks(16);

    // 1. Continuous module param edit -> updates effectiveState & effectiveRevision via stateAck
    engine.setModuleParam('delay', 'feedback', 0.57);
    engine.flushPendingParams();
    assert.equal(engine.effectiveRevision, engine.stateRevision);
    assert.ok(Math.abs(engine.effectiveState.modules.delay.feedback - 0.57) < 1e-6);
    assert.ok(Math.abs(node.processor.engine.params.delay.feedback - 0.57) < 1e-6);

    // 2. dryWet edit -> converges across all 3 views
    engine.setDryWet(0.65);
    engine.flushPendingParams();
    assert.equal(engine.effectiveRevision, engine.stateRevision);
    assert.ok(Math.abs(engine.effectiveState.global.dryWet - 0.65) < 1e-6);
    assert.ok(Math.abs(node.processor.engine.dryWet - 0.65) < 1e-6);

    // 3. Out-of-range param -> DSP clamps to valid max (delay.feedback max = 0.96), effectiveState reflects real DSP!
    engine.setModuleParam('delay', 'feedback', 99.0);
    engine.flushPendingParams();
    assert.ok(
      Math.abs(engine.effectiveState.modules.delay.feedback - node.processor.engine.params.delay.feedback) < 1e-6,
      'effectiveState must mirror exact DSP-sanitized value'
    );
    assert.ok(engine.effectiveState.modules.delay.feedback <= 0.96);

    // 4. Topological chainOrder -> configureStft while fading out -> all 3 converge after settle
    const customOrder = engine.requestedState.chainOrder.slice().reverse();
    engine.setChainOrder(customOrder);
    assert.equal(engine.configureStft(1024, 8, 'blackman'), true);
    node.pumpBlocks(60);

    assert.equal(engine.effectiveRevision, engine.stateRevision);
    assert.equal(engine.effectiveState.global.fftSize, 1024);
    assert.equal(engine.effectiveState.global.overlap, 8);
    assert.equal(engine.effectiveState.global.windowType, 'blackman');
    assert.deepEqual(engine.effectiveState.chainOrder, customOrder);
    assert.deepEqual(node.processor.engine.chainOrder, customOrder);
    assert.equal(node.processor.engine.fftSize, 1024);
    assert.ok(settledEvents.length >= 1, 'transitionComplete must fire when FADE_IN finishes');
    assert.ok(stateSyncEvents.length >= 2, 'onStateSync must receive control-rate stateAcks');

    // 5. Full preset recall -> converges cleanly
    const preset = FACTORY_PRESETS.find((p) => p.id === 'shimmering-drone')!;
    engine.applyFullState(cloneState(preset.state));
    node.pumpBlocks(70);
    assert.equal(engine.effectiveRevision, engine.stateRevision);
    assert.equal(engine.effectiveState.global.fftSize, preset.state.global.fftSize);
    assert.equal(engine.effectiveState.modules.blur.bypass, preset.state.modules.blur.bypass);
    assert.equal(node.processor.engine.params.blur.bypass, preset.state.modules.blur.bypass);
  } finally {
    await engine.stop();
  }
});

test('M2.0 Sec 8: configureStft rejects invalid fftSize, overlap, and windowType before mutating requestedState or posting to worklet', async () => {
  const harness = createMockWebAudioHarness();
  const invalidEvents: any[] = [];
  const engine = new SpectralAudioEngine({
    AudioContextClass: harness.AudioContextClass,
    AudioWorkletNodeClass: harness.AudioWorkletNodeClass,
    createWorkletBlobUrl: harness.createWorkletBlobUrl,
    onInvalidConfig: (ev: any) => invalidEvents.push(ev),
  });

  try {
    await engine.start();
    const node = harness.createdNodes[0];
    node.pumpBlocks(16);

    const revBefore = engine.stateRevision;
    const reqBefore = cloneState(engine.requestedState);
    const txBefore = engine.activeTxId;

    assert.equal(engine.configureStft(123, 4, 'hann'), false);
    assert.equal(engine.configureStft(2048, 3, 'hann'), false);
    assert.equal(engine.configureStft(2048, 4, 'hamming'), false);
    assert.equal(engine.configureStft({ fftSize: NaN, overlap: 4, windowType: 'hann' }), false);
    assert.equal(engine.configureStft({ fftSize: 2048, overlap: 16, windowType: 'hann' }), false);
    assert.equal(engine.configureStft({ fftSize: 2048, overlap: 4, windowType: '' }), false);
    assert.equal(engine.configureStft(null as any, 4, 'hann'), false);

    assert.equal(engine.stateRevision, revBefore, 'Invalid configureStft must NOT increment stateRevision');
    assert.equal(engine.activeTxId, txBefore, 'Invalid configureStft must NOT create a transaction');
    assert.deepEqual(engine.requestedState.global, reqBefore.global, 'Invalid configureStft must NOT mutate requestedState');
    assert.equal(node.processor.engine.fftSize, reqBefore.global.fftSize);
    assert.equal(invalidEvents.length, 7, 'Each invalid call must report via onInvalidConfig');
  } finally {
    await engine.stop();
  }
});

test('M6.1 Sec 75: Pre-start modulation buffering, causal ACKs, Replace vs Patch, MIDI Learn, and visual telemetry', async () => {
  const harness = createMockWebAudioHarness();
  const acks: any[] = [];
  const learnMsgs: any[] = [];
  const telemetries: any[] = [];
  const engine = new SpectralAudioEngine({
    AudioContextClass: harness.AudioContextClass,
    AudioWorkletNodeClass: harness.AudioWorkletNodeClass,
    createWorkletBlobUrl: harness.createWorkletBlobUrl,
    onModulationAck: (m: any) => acks.push(m),
    onMidiLearnStatus: (m: any) => learnMsgs.push(m),
    onModulationTelemetry: (t: any) => telemetries.push(t),
  });

  try {
    // 1. Pre-start buffering BEFORE start() must NOT drop edits
    engine.setTransport({ bpm: 135, playing: true });
    engine.setMacroValue('macro1', 0.75, true);
    engine.setModulationState(
      {
        lfos: [{ id: 'lfo1', enabled: true, waveform: 'triangle', rateMode: 'sync', division: '1/8' }],
        routes: [{ id: 'r_pre', enabled: true, sourceId: 'lfo1', destinationId: 'delay.mix', depth: 0.4 }],
      },
      { mode: 'patch' }
    );
    assert.equal((engine.requestedState as any).modulation.transport.bpm, 135);
    assert.equal((engine.requestedState as any).modulation.macros[0].value, 0.75);

    await engine.start();
    const node = harness.createdNodes[0];
    node.pumpBlocks(16);

    assert.equal(node.processor.engine.transport.bpm, 135, 'Buffered BPM must apply on start()');
    assert.equal(node.processor.engine.modulationMatrix.routes.length, 1, 'Buffered route must compile on start()');
    assert.ok(telemetries.length >= 1, 'Telemetry must emit on spectrum frame cadence');

    // 2. Patch preserves unrelated modulation fields & routes
    engine.setModulationState({ transport: { bpm: 142 } }, { mode: 'patch' });
    node.pumpBlocks(8);
    assert.equal(node.processor.engine.transport.bpm, 142);
    assert.equal(node.processor.engine.modulationMatrix.routes.length, 1);

    // 3. Replace clears previous routes cleanly
    engine.setModulationState({ transport: { bpm: 120 }, routes: [] }, { mode: 'replace' });
    node.pumpBlocks(8);
    assert.equal(node.processor.engine.modulationMatrix.routes.length, 0);
    assert.ok(acks.length >= 2);

    // 4. MIDI Learn lifecycle via worklet messages
    engine.armMidiLearn('macro2', { mode: 'continuous' });
    node.pumpBlocks(4);
    assert.ok(learnMsgs.some((m) => m.learning && m.learnTarget === 'macro2'));
    engine.cancelMidiLearn();
    node.pumpBlocks(4);
    assert.equal(learnMsgs[learnMsgs.length - 1].learning, false);
  } finally {
    await engine.stop();
  }
});

test('M7 Part A Sec 6: modulationAck causal ordering prevents stale ACKs, protects rapid sliders, handles rejections, and survives recall & restart', async () => {
  const harness = createMockWebAudioHarness();
  const acks: any[] = [];
  const engine = new SpectralAudioEngine({
    AudioContextClass: harness.AudioContextClass,
    AudioWorkletNodeClass: harness.AudioWorkletNodeClass,
    createWorkletBlobUrl: harness.createWorkletBlobUrl,
    onModulationAck: (m: any) => acks.push(m),
  });

  try {
    await engine.start();
    const node = harness.createdNodes[0];
    node.pumpBlocks(8);

    // 1. Rapid macro slider burst: hold worklet messages briefly to simulate out-of-order ACK delivery
    const origPost = node.port.postMessage.bind(node.port);
    const heldMsgs: any[] = [];
    node.port.postMessage = (m: any) => { heldMsgs.push(m); };

    engine.setMacroValue('macro1', 0.25, true);
    const rev1 = engine.modulationRevision;
    engine.setMacroValue('macro1', 0.55, true);
    const rev2 = engine.modulationRevision;
    engine.setMacroValue('macro1', 0.85, true);
    const rev3 = engine.modulationRevision;
    assert.ok(rev3 > rev2 && rev2 > rev1);
    node.port.postMessage = origPost;

    // Simulate out-of-order ACK delivery: rev2 arrives first, then stale rev1 arrives, then rev3
    acks.length = 0;
    const reqMod = () => (engine.requestedState as any).modulation;
    const effMod = () => (engine.effectiveState as any).modulation;
    const modClone = (v: number) => ({
      ...reqMod(),
      macros: reqMod().macros.map((m: any, idx: number) => (idx === 0 ? { ...m, value: v } : m)),
    });
    engine.handleWorkletModulationAck({
      type: 'modulationAck',
      revision: rev2,
      status: 'applied',
      kind: 'setMacroValue',
      modulation: modClone(0.55),
    });
    assert.equal(engine.effectiveModulationRevision, rev2);
    assert.equal(reqMod().macros[0].value, 0.85, 'Latest requested slider value must NOT be reverted by earlier ACK');
    assert.equal(acks.length, 1);
    assert.equal(acks[0].isLatestRequested, false, 'rev2 ACK must signal it is not the latest requested revision');

    // Stale rev1 (< effectiveModulationRevision rev2) must be completely dropped
    engine.handleWorkletModulationAck({
      type: 'modulationAck',
      revision: rev1,
      status: 'applied',
      kind: 'setMacroValue',
      modulation: modClone(0.25),
    });
    assert.equal(engine.effectiveModulationRevision, rev2);
    assert.equal(effMod().macros[0].value, 0.55, 'Stale rev1 ACK must NOT overwrite newer rev2 effective state');
    assert.equal(acks.length, 1, 'Stale ACK must not trigger UI callback');

    // Final rev3 arrives -> converges and marks isLatestRequested=true
    engine.handleWorkletModulationAck({
      type: 'modulationAck',
      revision: rev3,
      status: 'applied',
      kind: 'setMacroValue',
      modulation: modClone(0.85),
    });
    assert.equal(engine.effectiveModulationRevision, rev3);
    assert.equal(effMod().macros[0].value, 0.85);
    assert.equal(acks.length, 2);
    assert.equal(acks[1].isLatestRequested, true);

    // 2. Rejected ACK preserves applied effectiveState and surfaces rejection cleanly
    const prevEffBpm = effMod().transport.bpm;
    engine.modulationRevision++;
    const rejRev = engine.modulationRevision;
    engine.handleWorkletModulationAck({
      type: 'modulationAck',
      revision: rejRev,
      status: 'rejected',
      kind: 'transportControl',
      reason: 'Invalid transport parameters',
      modulation: effMod(),
    });
    assert.equal(engine.effectiveModulationRevision, rev3, 'Rejected ACK must not advance effectiveModulationRevision');
    assert.equal(effMod().transport.bpm, prevEffBpm);
    assert.equal(acks[acks.length - 1].ok, false);
    assert.equal(acks[acks.length - 1].status, 'rejected');

    // 3. Revision monotonicity across preset recall & stop/start restart
    const preset = FACTORY_PRESETS.find((p) => p.id === 'm61-pulse-gate-shimmer')!;
    engine.applyFullState(cloneState(preset.state));
    node.pumpBlocks(16);
    const revAfterRecall = engine.modulationRevision;
    assert.ok(revAfterRecall > rev3, 'Preset recall must keep modulationRevision strictly monotonic');
    assert.equal(engine.effectiveModulationRevision, revAfterRecall);

    await engine.stop();
    await engine.start();
    const node2 = harness.createdNodes[harness.createdNodes.length - 1];
    node2.pumpBlocks(16);
    engine.setTransport({ bpm: 132 });
    node2.pumpBlocks(4);
    assert.ok(engine.modulationRevision > revAfterRecall, 'modulationRevision must survive stop/start restart monotonically');
    assert.equal(engine.effectiveModulationRevision, engine.modulationRevision);
  } finally {
    await engine.stop();
  }
});



// PR #2 Codex review regressions: exercise the real DSP through the mock port.
test('PR #2: deferred factory assets load on first start and never replace personal memories', async () => {
  const harness = createMockWebAudioHarness();
  const engine = new SpectralAudioEngine({
    AudioContextClass: harness.AudioContextClass,
    AudioWorkletNodeClass: harness.AudioWorkletNodeClass,
    createWorkletBlobUrl: harness.createWorkletBlobUrl,
  });
  try {
    const organ = FACTORY_PRESETS.find(p => p.id === 'organ-imprint')!;
    const ghost = FACTORY_PRESETS.find(p => p.id === 'harmonic-ghost')!;
    engine.applyFullState(cloneState(organ.state));
    assert.equal(engine.importMemoryAsset('M1', buildFactoryMemoryAsset('organEnvelope'), { isFactory: true }), true);
    // Superseding a preset before startup must cancel its deferred imports.
    engine.applyFullState(cloneState(ghost.state));
    const asset = buildFactoryMemoryAsset('harmonicChordMask', ghost.state.global.fftSize, 48000);
    assert.equal(engine.importMemoryAsset('M2', asset, { isFactory: true }), true);
    await engine.start();
    const node = harness.createdNodes[0];
    node.pumpBlocks(32);
    const dsp = node.processor.engine;
    assert.equal(dsp.getMemoryBankSummary().slots.find((s: any) => s.id === 'M1').occupied, false);
    assert.equal(dsp.getMemoryBankSummary().slots.find((s: any) => s.id === 'M2').isFactory, true);
    assert.equal(dsp.importMemoryAsset('M2', asset, {}).ok, true);
    const revision = dsp.getMemoryBankSummary().slots.find((s: any) => s.id === 'M2').revision;
    engine.importMemoryAsset('M2', buildFactoryMemoryAsset('organEnvelope'), { isFactory: true });
    node.pumpBlocks(8);
    const slot = dsp.getMemoryBankSummary().slots.find((s: any) => s.id === 'M2');
    assert.equal(slot.isFactory, false);
    assert.equal(slot.revision, revision);
  } finally {
    await engine.stop();
  }
});

test('PR #2: tapped tempo is canonical, sparse patches preserve one-shot LFO and newer BPM wins', async () => {
  const harness = createMockWebAudioHarness();
  const engine = new SpectralAudioEngine({
    AudioContextClass: harness.AudioContextClass,
    AudioWorkletNodeClass: harness.AudioWorkletNodeClass,
    createWorkletBlobUrl: harness.createWorkletBlobUrl,
  });
  try {
    await engine.start();
    const node = harness.createdNodes[0];
    node.pumpBlocks(16);
    engine.setTransport({ action: 'pause' });
    node.pumpBlocks(4);
    assert.equal(node.processor.engine.transport.playing, false);
    engine.setTransport({ action: 'start' });
    node.pumpBlocks(4);
    assert.equal(node.processor.engine.transport.playing, true);
    engine.tapTempo(1000);
    engine.tapTempo(1400);
    node.pumpBlocks(4);
    assert.equal(node.processor.engine.transport.bpm, 150);
    assert.equal((engine.requestedState as any).modulation.transport.bpm, 150);
    engine.setModulationState({ lfos: [{ id: 'lfo1', enabled: true, rateMode: 'oneShot', rateHz: 0.1 }] }, { mode: 'patch' });
    node.pumpBlocks(4);
    const lfoEngine = node.processor.engine.lfoEngine;
    lfoEngine.triggerLfo('lfo1');
    assert.equal(lfoEngine.getLfo('lfo1').oneShotState, 'running');
    const origPost = node.port.postMessage.bind(node.port);
    const messages: any[] = [];
    node.port.postMessage = (msg: any) => { messages.push(msg); origPost(msg); };
    const patch = { routes: [] };
    engine.setModulationState(patch, { mode: 'patch' });
    node.pumpBlocks(4);
    assert.deepEqual(messages.find(m => m.type === 'setModulationState').modulation, patch);
    assert.equal(lfoEngine.getLfo('lfo1').oneShotState, 'running');
    assert.equal(node.processor.engine.transport.bpm, 150);
    const tappedRev = engine.modulationRevision;
    engine.setTransport({ bpm: 110 });
    node.pumpBlocks(4);
    engine.handleWorkletModulationAck({
      revision: tappedRev, kind: 'tapTempo', ok: true,
      modulation: { ...(engine.requestedState as any).modulation, transport: { bpm: 150 } },
    });
    assert.equal((engine.requestedState as any).modulation.transport.bpm, 110);
    assert.equal(node.processor.engine.transport.bpm, 110);
  } finally {
    await engine.stop();
  }
});
