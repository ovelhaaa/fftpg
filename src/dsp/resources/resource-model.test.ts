/**
 * FFTPG M2 Test Suite — Analytical Resource Model (M2 Sec 24–27 & Sec 29)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeStftResources,
  analyzeChainResources,
  formatResourceBytes,
} from './resource-model.js';
import { SpectralProcessor } from '../runtime/spectral-processor.js';
import { FACTORY_PRESETS, createDefaultState, cloneState } from '../presets.js';
import { stateToSpectralIR } from '../../ir/spectral-ir.js';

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

test('M2 Resources: STFT analytical formulas are exact across (FFT x Overlap x SampleRate)', () => {
  for (const sampleRate of [44100, 48000, 96000]) {
    for (const fftSize of [512, 1024, 2048, 4096]) {
      for (const overlap of [2, 4, 8]) {
        const stft = analyzeStftResources({
          sampleRate,
          fftSize,
          overlap,
          windowType: 'hann',
        });
        assert.equal(stft.hopSize, fftSize / overlap);
        assert.equal(stft.numBins, (fftSize >> 1) + 1);
        assert.equal(stft.latencySamples, fftSize - 1);
        assert.ok(Math.abs(stft.latencyMs - ((fftSize - 1) / sampleRate) * 1000) < 1e-12);
        assert.ok(Math.abs(stft.binResolutionHz - sampleRate / fftSize) < 1e-12);
        assert.ok(Math.abs(stft.framesPerSecond - sampleRate / (fftSize / overlap)) < 1e-12);
      }
    }
  }
});

test('M2 Resources: Spectral Delay 2s circular history & epoch bytes match runtime allocation', () => {
  const sr = 48000;
  const fftSize = 2048;
  const overlap = 4;
  const hopSize = fftSize / overlap;
  const numBins = (fftSize >> 1) + 1;
  const expectedFrames = Math.max(8, Math.ceil((2 * sr) / hopSize) + 2);
  const expectedRingBytes = 2 * 2 * expectedFrames * numBins * 4; // 2 ch * (re+im) * frames * bins * f32
  const expectedEpochBytes = 2 * expectedFrames * 4; // 2 ch * frames * u32

  const st = createDefaultState();
  st.modules.delay.bypass = false;
  const report = analyzeChainResources({ sampleRate: sr }, st);

  assert.equal(report.modules.delay.details.maxDelayFrames, expectedFrames);
  assert.ok(
    report.modules.delay.persistentBytes >= expectedRingBytes + expectedEpochBytes,
    `Expected delay persistentBytes >= ${expectedRingBytes + expectedEpochBytes}, got ${report.modules.delay.persistentBytes}`
  );
  // Delay dominates total runtime memory (~3.1 MB at 2048/4x/48kHz)
  assert.ok(report.modules.delay.totalBytes > 2_500_000);
});

test('M2 Resources: Runtime vs Active vs Specialized ordering, shared deduplication, and zero fabricated CPU/cycles', () => {
  const defaultState = createDefaultState();
  const defReport = analyzeChainResources({ sampleRate: 48000 }, defaultState);

  assert.equal(defReport.memory.sharedBuffersDeduplicated, true);
  assert.equal(defReport.opsPerFrameEstimate, null);
  for (const mod of defReport.orderedModules) {
    assert.equal(mod.opsPerFrameEstimate, null, `${mod.id}: must not fabricate op counts`);
  }

  // With only filter active, active memory is dramatically smaller than full 11-module runtime
  assert.ok(
    defReport.memory.runtimeAllocatedBytes > defReport.memory.activeAlgorithmBytes * 5,
    'Active filter-only memory must exclude inactive delay/vocoder/warp buffers'
  );
  assert.ok(
    defReport.memory.activeAlgorithmBytes >= defReport.memory.estimatedSpecializedBytes
  );
  assert.equal(defReport.dependencies.usesSidechain, false);

  // Enabling vocoder adds sidechain buffers to active & specialized footprints
  const withVoc = cloneState(defaultState);
  withVoc.modules.vocoder.bypass = false;
  const vocReport = analyzeChainResources({ sampleRate: 48000 }, withVoc);
  assert.equal(vocReport.dependencies.usesSidechain, true);
  assert.ok(
    vocReport.memory.activeAlgorithmBytes > defReport.memory.activeAlgorithmBytes
  );
  assert.ok(
    vocReport.memory.runtimeAllocatedBytes >= vocReport.memory.activeAlgorithmBytes
  );
  assert.ok(
    vocReport.memory.activeAlgorithmBytes >= vocReport.memory.estimatedSpecializedBytes
  );

  // Works identically from both runtime state and Spectral IR across all 12 factory presets
  for (const preset of FACTORY_PRESETS) {
    const fromState = analyzeChainResources({ sampleRate: 48000 }, preset.state);
    const ir = stateToSpectralIR(preset.state);
    const fromIR = analyzeChainResources({ sampleRate: 48000 }, ir);

    assert.equal(fromState.memory.runtimeAllocatedBytes, fromIR.memory.runtimeAllocatedBytes);
    assert.equal(fromState.memory.activeAlgorithmBytes, fromIR.memory.activeAlgorithmBytes);
    assert.equal(fromState.memory.estimatedSpecializedBytes, fromIR.memory.estimatedSpecializedBytes);
    assert.ok(
      fromIR.memory.runtimeAllocatedBytes >= fromIR.memory.activeAlgorithmBytes &&
        fromIR.memory.activeAlgorithmBytes >= fromIR.memory.estimatedSpecializedBytes
    );
  }
});

test('M2 Resources: Analytical runtimeAllocatedBytes closely matches actual measured SpectralProcessor TypedArray bytes', () => {
  for (const fftSize of [512, 2048, 4096]) {
    const proc = new SpectralProcessor(48000, { fftSize, overlap: 4, windowType: 'hann' });
    const actualBytes = measureActualTypedArrayBytes(proc);
    const report = analyzeChainResources(
      { sampleRate: 48000, fftSize, overlap: 4, windowType: 'hann' },
      createDefaultState()
    );
    const relErr = Math.abs(report.memory.runtimeAllocatedBytes - actualBytes) / actualBytes;
    assert.ok(
      relErr < 0.05,
      `FFT ${fftSize}: analytical ${report.memory.runtimeAllocatedBytes} vs actual ${actualBytes} (relErr=${(relErr * 100).toFixed(2)}%)`
    );
  }

  assert.equal(formatResourceBytes(512), '512 B');
  assert.equal(formatResourceBytes(2048), '2.0 KB');
  assert.equal(formatResourceBytes(2 * 1024 * 1024), '2.00 MB');
});
