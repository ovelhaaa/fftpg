/**
 * M8.0 Qualification — Spectral Scrambler PRNG Isolation, Full Coverage, Bijectivity & Transitions
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { SpectralProcessor } from './runtime/spectral-processor.js';
import { scramblerModule, SCRAMBLER_MAX_GROUPS } from './modules/scrambler.js';

test('M8.0 Scrambler: independent mappingRng vs phaseRng guarantees identical maps across phase modes', () => {
  const runMaps = (phaseMode: string) => {
    const proc = new SpectralProcessor(48000, { fftSize: 1024, overlap: 4 });
    proc.setModuleParam('scrambler', 'bypass', false);
    proc.setModuleParam('scrambler', 'mode', 'bandShuffle');
    proc.setModuleParam('scrambler', 'seed', 7331);
    proc.setModuleParam('scrambler', 'phaseMode', phaseMode);
    proc.setModuleParam('scrambler', 'evolution', 'free');
    proc.setModuleParam('scrambler', 'rate', 8.0);
    proc.setModuleParam('scrambler', 'transitionMs', 0);

    const inL = new Float32Array(128).fill(0).map((_, i) => 0.3 * Math.sin(i * 0.1));
    const outL = new Float32Array(128);
    const maps: number[][] = [];
    for (let b = 0; b < 60; b++) {
      proc.processBlock([inL, inL], [outL, outL]);
      if (b % 20 === 19) {
        maps.push(Array.from((proc.moduleStates.scrambler as any).persistent.currMap));
      }
    }
    return maps;
  };

  const mProp = runMaps('propagate');
  const mDiff = runMaps('diffuse');
  const mDest = runMaps('destination');
  assert.deepEqual(mProp, mDiff, 'diffuse phaseMode must never perturb permutation maps');
  assert.deepEqual(mProp, mDest, 'destination phaseMode must never perturb permutation maps');
});

test('M8.0 Scrambler: full range coverage in linearBins even above SCRAMBLER_MAX_GROUPS and strict bijectivity', () => {
  const bijectiveModes = ['binShuffle', 'bandShuffle', 'blockReverse', 'pairSwap', 'rotate', 'harmonicShuffle'] as const;

  for (const fftSize of [1024, 4096]) {
    const binHz = 48000 / fftSize;
    const fLo = 40;
    const fHi = 20000;
    const maxBin = (fftSize >> 1) - 1;
    const startBin = Math.max(1, Math.min(maxBin, Math.floor(fLo / binHz)));
    const endBin = Math.max(startBin, Math.min(maxBin, Math.ceil(fHi / binHz)));

    for (const groupingMode of ['linearBins', 'logBands'] as const) {
      for (const mode of bijectiveModes) {
        const proc = new SpectralProcessor(48000, { fftSize, overlap: 4 });
        proc.setModuleParam('scrambler', 'bypass', false);
        proc.setModuleParam('scrambler', 'mode', mode);
        proc.setModuleParam('scrambler', 'groupingMode', groupingMode);
        proc.setModuleParam('scrambler', 'groupSize', 1); // forces > SCRAMBLER_MAX_GROUPS at FFT=4096!
        proc.setModuleParam('scrambler', 'freqMin', fLo);
        proc.setModuleParam('scrambler', 'freqMax', fHi);

        const sp = (proc.moduleStates.scrambler as any).persistent;
        const map: Int32Array = sp.currMap;
        const K = map.length;

        // DC and Nyquist strictly identity
        assert.equal(map[0], 0);
        assert.equal(map[K - 1], K - 1);
        for (let k = 0; k < startBin; k++) assert.equal(map[k], k);
        for (let k = endBin + 1; k < K; k++) assert.equal(map[k], k);

        // Exact bijection on [startBin..endBin]: every bin appears once, no collisions, no drops
        const seen = new Uint8Array(K);
        for (let k = startBin; k <= endBin; k++) {
          const s = map[k];
          assert.ok(s >= startBin && s <= endBin, `${mode}/${groupingMode} out-of-range src ${s} at ${k}`);
          assert.equal(seen[s], 0, `${mode}/${groupingMode} duplicate src ${s} at FFT=${fftSize}`);
          seen[s] = 1;
        }
        for (let k = startBin; k <= endBin; k++) {
          assert.equal(seen[k], 1, `${mode}/${groupingMode} missing bin ${k} at FFT=${fftSize} (maxGroups=${SCRAMBLER_MAX_GROUPS})`);
        }
      }
    }
  }
});

test('M8.0 Scrambler: interrupted transitions, sync evolution coalescing, and kaleidoscope energy bound', () => {
  const proc = new SpectralProcessor(48000, { fftSize: 1024, overlap: 4 });
  proc.setModuleParam('scrambler', 'bypass', false);
  proc.setModuleParam('scrambler', 'mode', 'binShuffle');
  proc.setModuleParam('scrambler', 'evolution', 'sync');
  proc.setModuleParam('scrambler', 'syncDivision', '1/16');
  proc.setModuleParam('scrambler', 'transitionMs', 120);
  proc.transport.setBpm(180);
  proc.transport.start();

  const sp = (proc.moduleStates.scrambler as any).persistent;
  const inL = new Float32Array(256).fill(0).map((_, i) => 0.3 * Math.sin(i * 0.2));
  const outL = new Float32Array(256);

  // Trigger rapid reseed mid-transition when transitionAlpha < 0.5
  proc.reseedScrambler();
  const prevBeforeInterrupt = Array.from(sp.prevMap);
  assert.ok(sp.transitionAlpha < 0.5);
  proc.reseedScrambler();
  assert.deepEqual(Array.from(sp.prevMap), prevBeforeInterrupt, 'Early interrupted transition must preserve prevMap rather than snap to unreached currMap');

  // Run synced evolution over several beats -> verifies generation advances without NaN
  const genStart = sp.mapGeneration;
  for (let b = 0; b < 200; b++) {
    proc.processBlock([inL, inL], [outL, outL]);
    for (let i = 0; i < outL.length; i++) assert.ok(Number.isFinite(outL[i]));
  }
  assert.ok(sp.mapGeneration > genStart);

  // Kaleidoscope energy normalization check
  proc.setModuleParam('scrambler', 'mode', 'kaleidoscope');
  proc.setModuleParam('scrambler', 'amount', 1.0);
  proc.setModuleParam('scrambler', 'mix', 1.0);
  const srcGains: Float32Array = sp.currSrcGain;
  const map: Int32Array = sp.currMap;
  const counts = new Map<number, number>();
  for (let k = 1; k < map.length - 1; k++) counts.set(map[k], (counts.get(map[k]) || 0) + 1);
  for (let k = 1; k < map.length - 1; k++) {
    const c = counts.get(map[k]) || 1;
    const expectedG = c > 1 ? 1 / Math.sqrt(c) : 1;
    assert.ok(Math.abs(srcGains[k] - expectedG) < 1e-5);
  }
});
