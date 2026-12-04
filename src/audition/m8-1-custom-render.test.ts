/**
 * M8.1 Qualification — Offline Renderer Determinism, Seeds, Cancellation, Silence & Effective Params Tests
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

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
