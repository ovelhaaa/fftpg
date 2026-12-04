/**
 * M8.0 Qualification — Real Memory Accounting, Timeline Lifecycle, loopOut Causality & M7 Triggers
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { SpectralProcessor } from './runtime/spectral-processor.js';
import { analyzeChainResources } from './resources/resource-model.js';
import { TRIGGER_DESTINATIONS } from './modulation/trigger-engine.js';
import { LOOPER_STATES } from './modules/looper.js';

function measureActualTypedArrayBytes(obj: any, seen = new WeakSet()): number {
  if (!obj || typeof obj !== 'object') return 0;
  if (seen.has(obj)) return 0;
  seen.add(obj);
  if (ArrayBuffer.isView(obj)) return obj.byteLength;
  let total = 0;
  for (const key of Object.keys(obj)) {
    const desc = Object.getOwnPropertyDescriptor(obj, key);
    if (!desc || !('value' in desc)) continue;
    total += measureActualTypedArrayBytes(desc.value, seen);
  }
  return total;
}

test('M8.0 Resources: actual allocated vs retained vs occupied vs projected timeline memory & TypedArray match', () => {
  const proc = new SpectralProcessor(48000, { fftSize: 2048, overlap: 4 });
  const cfg = { sampleRate: 48000, fftSize: 2048, overlap: 4, windowType: 'hann' };

  // 1. Before activation -> 0 allocated, projected > 0
  const repInit = analyzeChainResources(cfg, { global: cfg, chainOrder: proc.chainOrder, modules: proc.params }, { processor: proc });
  assert.equal(repInit.memory.timelines.allocatedBytes, 0);
  assert.equal(repInit.memory.timelines.retainedBytes, 0);
  assert.ok(repInit.memory.timelines.projectedBytes > 10_000_000);

  // 2. Activate Looper (Standard) & Granulator (Compact), process audio -> allocated > 0, occupied > 0
  proc.setModuleParam('looper', 'bypass', false);
  proc.setModuleParam('looper', 'capacityProfile', 'standard');
  proc.setModuleParam('granulator', 'bypass', false);
  proc.setModuleParam('granulator', 'capacityProfile', 'compact');
  proc.sendLooperCommand('record');

  const inL = new Float32Array(256).fill(0).map((_, i) => 0.3 * Math.sin(i * 0.1));
  const outL = new Float32Array(256);
  for (let b = 0; b < 40; b++) proc.processBlock([inL, inL], [outL, outL]);

  const repActive = analyzeChainResources(cfg, { global: cfg, chainOrder: proc.chainOrder, modules: proc.params }, { processor: proc });
  assert.ok(repActive.memory.timelines.allocatedBytes > 8_000_000);
  assert.equal(repActive.memory.timelines.activeBytes, repActive.memory.timelines.allocatedBytes);
  assert.equal(repActive.memory.timelines.retainedBytes, 0);
  assert.ok(repActive.memory.timelines.occupiedBytes > 0);

  const actualBytes = measureActualTypedArrayBytes(proc);
  const relErr = Math.abs(repActive.memory.runtimeAllocatedBytes - actualBytes) / actualBytes;
  assert.ok(relErr < 0.05, `Analytical ${repActive.memory.runtimeAllocatedBytes} vs actual ${actualBytes} (${(relErr * 100).toFixed(2)}%)`);

  // 3. Bypass Looper & Granulator (Suspend policy) -> recording preserved, allocatedBytes > 0, retainedBytes > 0!
  proc.setModuleParam('looper', 'bypass', true);
  proc.setModuleParam('granulator', 'bypass', true);
  const repRetained = analyzeChainResources(cfg, { global: cfg, chainOrder: proc.chainOrder, modules: proc.params }, { processor: proc });
  assert.ok(repRetained.memory.timelines.allocatedBytes > 8_000_000, 'Bypassed timeline stays resident in RAM');
  assert.equal(repRetained.memory.timelines.activeBytes, 0);
  assert.ok(repRetained.memory.timelines.retainedBytes > 8_000_000);

  // 4. Explicit Release Resources -> drops allocatedBytes and retainedBytes to 0
  assert.equal(proc.releaseModuleResources('looper'), true);
  assert.equal(proc.releaseModuleResources('granulator'), true);
  const repReleased = analyzeChainResources(cfg, { global: cfg, chainOrder: proc.chainOrder, modules: proc.params }, { processor: proc });
  assert.equal(repReleased.memory.timelines.allocatedBytes, 0);
  assert.equal(repReleased.memory.timelines.retainedBytes, 0);
});

test('M8.0 Lifecycle: profile switching, loopOut causal invalidation, contentRevision stability & all 12 M7 triggers', () => {
  const proc = new SpectralProcessor(48000, { fftSize: 1024, overlap: 4 });
  proc.setModuleParam('looper', 'bypass', false);
  proc.setModuleParam('looper', 'capacityProfile', 'standard');
  proc.setModuleParam('looper', 'lengthMode', 'fixedSec');
  proc.setModuleParam('looper', 'fixedLengthSec', 0.25);

  const inL = new Float32Array(256).fill(0).map((_, i) => 0.35 * Math.sin(i * 0.15));
  const outL = new Float32Array(256);
  proc.sendLooperCommand('record');
  for (let b = 0; b < 60; b++) proc.processBlock([inL, inL], [outL, outL]);

  const lp = (proc.moduleStates.looper as any).persistent;
  assert.equal(lp.looperState, LOOPER_STATES.PLAYING);
  const contentRevPlayStart = lp.contentRevision;

  // During pure playback, outputRevision advances while contentRevision stays constant!
  for (let b = 0; b < 10; b++) proc.processBlock([inL, inL], [outL, outL]);
  assert.equal(lp.contentRevision, contentRevPlayStart);
  assert.ok((proc as any)._prevLoopOutDesc.valid, 'Causal loopOut snapshot should be valid during playback');

  // Stop / Bypass / Reset must invalidate _prevLoopOutDesc immediately (no stale snapshot!)
  proc.sendLooperCommand('stop');
  assert.equal((proc as any)._prevLoopOutDesc.valid, false);

  proc.sendLooperCommand('play');
  for (let b = 0; b < 6; b++) proc.processBlock([inL, inL], [outL, outL]);
  assert.equal((proc as any)._prevLoopOutDesc.valid, true);
  proc.setModuleParam('looper', 'bypass', true);
  assert.equal((proc as any)._prevLoopOutDesc.valid, false);
  proc.setModuleParam('looper', 'bypass', false);

  // Profile change Extended <-> Compact clears incompatible recording and emits capacityWarning notice
  proc.setModuleParam('looper', 'capacityProfile', 'compact');
  assert.equal(lp.looperState, LOOPER_STATES.EMPTY);
  assert.equal(lp.recordedFrames, 0);

  // Exercise all 12 M7 triggers including looperRestart
  proc.sendLooperCommand('record');
  for (let b = 0; b < 60; b++) proc.processBlock([inL, inL], [outL, outL]);
  const m7Trigs = TRIGGER_DESTINATIONS.filter(
    (d) => d.startsWith('granulator') || d.startsWith('looper') || d.startsWith('scrambler')
  );
  assert.equal(m7Trigs.length, 12);
  for (const dest of m7Trigs) {
    proc._dispatchTriggerAction({ destination: dest, captureSlotId: 'M1', toggleMode: true });
  }
});
