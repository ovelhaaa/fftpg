/**
 * M8.1 Qualification — Offline Renderer Determinism, Seeds, Cancellation, Silence & Effective Params Tests
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { CustomAuditionController, hashAuditionContent } from './custom-audition.js';
import { commonExportGain } from './loudness.js';
import { applyAuditionSettings } from '../dsp/core/audition-settings.js';
import { renderCaseCandidateOffline } from './offline-renderer.js';
import { generateReferenceSignal } from '../dsp/fixtures.js';

const manifest = JSON.parse(fs.readFileSync(path.resolve('regression/m8-1-audition-manifest.json'), 'utf8'));

test('M8.1 OfflineRenderer: bit-identical determinism, explicit seeds, effective params, and silence preservation', () => {
  const granCase = manifest.cases.find((c: any) => c.caseId === 'r4-granulator-normalization');
  assert.ok(granCase);
  const sig = generateReferenceSignal(granCase.fixture, 48000, 1.5, granCase.seed);

  const run1: any = renderCaseCandidateOffline({
    caseObj: granCase,
    candidate: granCase.candidates[0],
    left: sig.left,
    right: sig.right,
    sampleRate: 48000,
  });
  const run2: any = renderCaseCandidateOffline({
    caseObj: granCase,
    candidate: granCase.candidates[0],
    left: sig.left,
    right: sig.right,
    sampleRate: 48000,
  });

  assert.equal(run1.cancelled, false);
  assert.deepEqual(run1.left, run2.left, 'Repeated offline render with same seed must be bit-identical');
  assert.deepEqual(run1.right, run2.right);
  assert.equal(run1.effectiveParams?.granulator?.bypass, false);
  assert.equal(run1.effectiveInternalPolicies?.granulator?.normStrategy, 'energy');

  // Verify legacy normStrategy applies distinctly
  const runLegacy: any = renderCaseCandidateOffline({
    caseObj: granCase,
    candidate: granCase.candidates[1],
    left: sig.left,
    right: sig.right,
    sampleRate: 48000,
  });
  assert.equal(runLegacy.effectiveInternalPolicies?.granulator?.normStrategy, 'legacy');

  // Silence input -> zero/silent finite output
  const sil = new Float32Array(24000);
  const pitchCase = manifest.cases.find((c: any) => c.caseId === 'r1-pitch-octave-phaselock');
  const silRun = renderCaseCandidateOffline({
    caseObj: pitchCase,
    candidate: pitchCase.candidates[0],
    left: sil,
    right: sil,
    sampleRate: 48000,
  });
  let maxAbs = 0;
  for (let i = 0; i < silRun.left!.length; i++) {
    assert.ok(Number.isFinite(silRun.left![i]));
    maxAbs = Math.max(maxAbs, Math.abs(silRun.left![i]));
  }
  assert.ok(maxAbs < 1e-6, `Silent input must remain silent, got peak ${maxAbs}`);
});

test('M8.1 OfflineRenderer: mid-flight cancellation aborts cleanly and reports progress', () => {
  const harmCase = manifest.cases.find((c: any) => c.caseId === 'r1-harmonizer-voicing-formants');
  const sig = generateReferenceSignal(harmCase.fixture, 48000, 1.0, harmCase.seed);
  let calls = 0;
  let sawProgress = false;

  const res = renderCaseCandidateOffline({
    caseObj: harmCase,
    candidate: harmCase.candidates[0],
    left: sig.left,
    right: sig.right,
    sampleRate: 48000,
    onProgress: () => { sawProgress = true; },
    shouldCancel: () => ++calls > 55,
  });

  assert.equal(res.cancelled, true);
  assert.equal(sawProgress, true);
});


test('M8.1.1: worker cancellation settles once and new jobs remain independent', async () => {
  const workers: any[] = [];
  const ctrl = new CustomAuditionController({ createWorker: () => {
    const w = { terminated: 0, addEventListener() {}, postMessage() {}, terminate() { this.terminated++; } };
    workers.push(w);
    return w;
  } });
  const samples = new Float32Array(48000);
  (ctrl as any).sourceBuffer = { sampleRate: 48000, duration: 1, numberOfChannels: 1, getChannelData: () => samples };
  const caseObj = manifest.cases[0];
  for (let i = 0; i < 2; i++) {
    const rejected = assert.rejects(ctrl.renderComparison({ caseObj, candidateIds: [caseObj.candidates[0].id], startSec: 0, endSec: 1 }), /cancelada/);
    assert.equal(ctrl.cancelRender(), true);
    await rejected;
    assert.equal(ctrl.cancelRender(), false);
    assert.equal(workers[i].terminated, 1);
  }
});

test('M8.1.1: recording identity depends on local PCM and excerpt', async () => {
  const a = new Float32Array([0, 0.3, -0.2]);
  const b = new Float32Array([0, 0.4, -0.2]);
  const meta = { sampleRate: 48000, startSec: 0 };
  const h = await hashAuditionContent(meta, [a, a]);
  assert.equal(h, await hashAuditionContent(meta, [a, a]));
  assert.notEqual(h, await hashAuditionContent(meta, [b, b]));
  assert.notEqual(h, await hashAuditionContent({ ...meta, startSec: 1 }, [a, a]));
});

test('M8.1.1: common PCM attenuation preserves relative levels', () => {
  assert.equal(commonExportGain([0.2, 0.5]), 1);
  const gain = commonExportGain([0.5, 2, 0.8]);
  assert.ok(gain < 0.5 && 2 * gain < 1);
  assert.ok(Math.abs((0.5 * gain) / (2 * gain) - 0.25) < 1e-10);
  assert.throws(() => commonExportGain([NaN]));
});

test('M8.1.1: audition policies are allowlisted and normal recall restores defaults', () => {
  const proc: any = { moduleStates: { granulator: { persistent: { normStrategy: 'energy' } }, smear: { persistent: { energyPolicy: 'bounded', rngState: 123 } } } };
  applyAuditionSettings(proc, { seed: 42, internalPolicies: { granulator: { normStrategy: 'coherent', invalid: 42 }, smear: { energyPolicy: 'exact' } } });
  assert.equal(proc.moduleStates.granulator.persistent.normStrategy, 'coherent');
  assert.equal(proc.moduleStates.granulator.persistent.invalid, undefined);
  assert.equal(proc.moduleStates.smear.persistent.energyPolicy, 'exact');
  assert.equal(proc.moduleStates.smear.persistent.rngState, (42 ^ (5 * 2654435761)) >>> 0 || 1);
  applyAuditionSettings(proc, null);
  assert.equal(proc.moduleStates.granulator.persistent.normStrategy, 'energy');
  assert.equal(proc.moduleStates.smear.persistent.energyPolicy, 'bounded');
});

test('M8.1 Review: explicit scrambler seed preserved and sub-block events + memoryCapture + initialEffectiveParams verified', async () => {
  const { SpectralProcessor } = await import('../dsp/runtime/spectral-processor.js');
  const { VALID_MODULE_IDS } = await import('../dsp/registry/parameter-schema.js');

  // 1. Explicit scrambler seed precedence vs audition fallback seed
  const procExplicit = new SpectralProcessor(48000, { fftSize: 1024, overlap: 4 });
  procExplicit.setModuleParam('scrambler', 'bypass', false);
  procExplicit.setModuleParam('scrambler', 'seed', 7101);
  procExplicit.resetModuleState('scrambler');
  const expectedMap = (procExplicit.moduleStates.scrambler as any).persistent.mappingRng;
  applyAuditionSettings(procExplicit, { seed: 9999, explicitSeeds: { scrambler: true } });
  assert.equal((procExplicit.moduleStates.scrambler as any).persistent.mappingRng, expectedMap, 'Explicit scrambler seed must not be overwritten');

  // Fallback seed matches offline-renderer when no explicit scrambler seed is set
  const procFallback = new SpectralProcessor(48000, { fftSize: 1024, overlap: 4 });
  procFallback.setModuleParam('scrambler', 'bypass', false);
  procFallback.resetModuleState('scrambler');
  applyAuditionSettings(procFallback, { seed: 4242, explicitSeeds: { scrambler: false } });
  assert.equal(procFallback.effectiveParams.scrambler.seed, 4243);

  // 2. Sub-block event in final block + memoryCapture + initialEffectiveParams
  const sig = generateReferenceSignal('synthGuitarArp', 48000, 0.2, 55);
  const testCase = {
    caseId: 'subblock-test',
    module: 'pitch',
    stft: { sampleRate: 48000, fftSize: 1024, overlap: 4, windowType: 'hann' },
    seed: 55,
    events: [
      { type: 'memoryCapture', timeSec: 0.05, slotId: 'M2', source: 'inputA' },
      { type: 'paramChange', timeSec: (sig.left.length - 10) / 48000, moduleId: 'pitch', key: 'pitchSemitones', value: 12 },
    ],
  };
  const cand = { id: 'c1', params: { pitchSemitones: 5 } };
  const res: any = renderCaseCandidateOffline({
    caseObj: testCase,
    candidate: cand,
    left: sig.left,
    right: sig.right,
    sampleRate: 48000,
  });
  assert.equal(res.initialEffectiveParams.pitch.pitchSemitones, 5, 'initialEffectiveParams must reflect starting param');
  assert.equal(res.effectiveParams.pitch.pitchSemitones, 12, 'Final block sub-sample event must dispatch before render end');
  assert.ok(VALID_MODULE_IDS.length === 24);
});
