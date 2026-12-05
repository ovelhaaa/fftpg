/**
 * M8.1 Qualification — Strict Manifest Validator & 24-Module Coverage Tests
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { validateAuditionManifest, VALID_ROUND_IDS } from './manifest-validator.js';
import { VALID_MODULE_IDS } from '../dsp/registry/parameter-schema.js';
import { ALL_AUDITION_FIXTURE_IDS, generateReferenceSignal } from '../dsp/fixtures.js';

function loadRealManifest() {
  const raw = fs.readFileSync(path.resolve('regression/m8-1-audition-manifest.json'), 'utf8');
  return JSON.parse(raw);
}

test('M8.1 Manifest: real regression/m8-1-audition-manifest.json validates strictly and covers all 24 modules & 8 rounds', () => {
  const manifest = loadRealManifest();
  const res = validateAuditionManifest(manifest);
  assert.equal(res.valid, true, `Manifest validation errors:\n${res.errors.join('\n')}`);
  assert.ok(res.coverage);
  assert.equal(res.coverage.coveredModules.length, 24);
  assert.deepEqual(res.coverage.missingModules, []);
  assert.equal(res.coverage.coveredRounds.length, 8);
  assert.deepEqual(res.coverage.missingRounds, []);
  assert.ok(res.coverage.totalCases >= 24 && res.coverage.totalCases <= 40);

  // Every module in VALID_MODULE_IDS is represented
  for (const modId of VALID_MODULE_IDS) {
    assert.ok(res.coverage.coveredModules.includes(modId), `Missing module coverage: ${modId}`);
  }
  for (const roundId of VALID_ROUND_IDS) {
    assert.ok(res.coverage.coveredRounds.includes(roundId), `Missing round coverage: ${roundId}`);
  }
  // Verify humanEvaluation remains strictly pending
  assert.equal(manifest.humanEvaluation.status, 'pending');
  for (const c of manifest.cases) {
    assert.equal(c.humanEvaluation.status, 'pending', `Case ${c.caseId} must remain pending`);
  }
});

test('M8.1 Manifest: validator strictly rejects invalid params, enums, modules, duplicate candidates, events, and missing assets', () => {
  const base = loadRealManifest();

  // 1. Unknown parameter
  {
    const m = structuredClone(base);
    m.cases[0].candidates[0].params.nonExistentParam = 42;
    const res = validateAuditionManifest(m);
    assert.equal(res.valid, false);
    assert.ok(res.errors.some((e) => e.includes('nonExistentParam')));
  }

  // 2. Invalid enum (e.g., old M8.0 draft mistakes)
  {
    const m = structuredClone(base);
    const harmCase = m.cases.find((c: any) => c.module === 'harmonizer');
    harmCase.candidates[0].params.phaseLock = 'peakLock';
    const res = validateAuditionManifest(m);
    assert.equal(res.valid, false);
    assert.ok(res.errors.some((e) => e.includes('phaseLock') && e.includes('peakLock')));
  }

  // 3. Unknown module
  {
    const m = structuredClone(base);
    m.cases[0].module = 'spectralMagicFake';
    const res = validateAuditionManifest(m);
    assert.equal(res.valid, false);
    assert.ok(res.errors.some((e) => e.includes('spectralMagicFake')));
  }

  // 4. Duplicate candidate IDs
  {
    const m = structuredClone(base);
    m.cases[0].candidates[1].id = m.cases[0].candidates[0].id;
    const res = validateAuditionManifest(m);
    assert.equal(res.valid, false);
    assert.ok(res.errors.some((e) => e.includes('duplicate candidate id')));
  }

  // 5. Distinct candidate IDs resolving to identical effective DSP config
  {
    const m = structuredClone(base);
    m.cases[0].candidates[1].params = structuredClone(m.cases[0].candidates[0].params);
    const res = validateAuditionManifest(m);
    assert.equal(res.valid, false);
    assert.ok(res.errors.some((e) => e.includes('identical effective DSP configuration')));
  }

  // 6. Incompatible / unsupported event
  {
    const m = structuredClone(base);
    m.cases[0].events = [{ type: 'launchMissiles', timeSec: 1.0 }];
    const res = validateAuditionManifest(m);
    assert.equal(res.valid, false);
    assert.ok(res.errors.some((e) => e.includes('unsupported')));
  }

  // 7. Missing audio asset when assetExists callback rejects
  {
    const m = structuredClone(base);
    m.cases[0].dryAudioPath = 'audition-m8-1/dry/missing.wav';
    m.cases[0].candidates[0].audioPath = 'audition-m8-1/cases/missing.wav';
    const res = validateAuditionManifest(m, { assetExists: () => false });
    assert.equal(res.valid, false);
    assert.ok(res.errors.some((e) => e.includes('missing dry audio asset')));
    assert.ok(res.errors.some((e) => e.includes('missing audio asset')));
  }

  // 8. Out-of-range numeric param & wrong type
  {
    const m = structuredClone(base);
    m.cases[0].candidates[0].params.pitchSemitones = 99;
    const res = validateAuditionManifest(m);
    assert.equal(res.valid, false);
    assert.ok(res.errors.some((e) => e.includes('out of range')));
  }

  // 9. Unsafe caseId or candidate id path traversal
  {
    const m = structuredClone(base);
    m.cases[0].caseId = '../escape';
    const res1 = validateAuditionManifest(m);
    assert.equal(res1.valid, false);
    assert.ok(res1.errors.some((e) => e.includes('safe path component')));

    const m2 = structuredClone(base);
    m2.cases[0].candidates[0].id = 'bad/id';
    const res2 = validateAuditionManifest(m2);
    assert.equal(res2.valid, false);
    assert.ok(res2.errors.some((e) => e.includes('safe path component')));
  }

  // 10. Malformed params / modules shape rejected instead of silently ignored
  {
    const m = structuredClone(base);
    m.cases[0].candidates[0].params = 'invalid';
    const res = validateAuditionManifest(m);
    assert.equal(res.valid, false);
    assert.ok(res.errors.some((e) => e.includes('params must be a plain object')));
  }

  // 11. Object.prototype keys in internalPolicies rejected cleanly
  {
    const m = structuredClone(base);
    m.cases[0].candidates[0].internalPolicies = JSON.parse('{"toString":{"constructor":"energy"}}');
    const res = validateAuditionManifest(m);
    assert.equal(res.valid, false);
    assert.ok(res.errors.some((e) => e.includes('has no supported internalPolicies')));
  }

  // 12. Explicit null windowType & candidate sampleRate override rejected
  {
    const m = structuredClone(base);
    m.cases[0].stft.windowType = null;
    const res1 = validateAuditionManifest(m);
    assert.equal(res1.valid, false);
    assert.ok(res1.errors.some((e) => e.includes('windowType')));

    const m2 = structuredClone(base);
    m2.cases[0].candidates[0].stft = { sampleRate: 44100 };
    const res2 = validateAuditionManifest(m2);
    assert.equal(res2.valid, false);
    assert.ok(res2.errors.some((e) => e.includes('sampleRate override')));
  }

  // 13. Event ordering normalization & distinct candidate seeds
  {
    const m = structuredClone(base);
    const evCase = m.cases.find((c: any) => Array.isArray(c.events) && c.events.length >= 2);
    evCase.candidates[0].events = evCase.events.slice();
    evCase.candidates[1].events = evCase.events.slice().reverse();
    evCase.candidates[1].params = structuredClone(evCase.candidates[0].params);
    const resDupEv = validateAuditionManifest(m);
    assert.equal(resDupEv.valid, false);
    assert.ok(resDupEv.errors.some((e) => e.includes('identical effective DSP configuration')));

    const mSeed = structuredClone(base);
    const granCase = mSeed.cases.find((c: any) => c.module === 'granulator');
    granCase.candidates[1].params = structuredClone(granCase.candidates[0].params);
    granCase.candidates[1].internalPolicies = structuredClone(granCase.candidates[0].internalPolicies);
    granCase.candidates[1].seed = 9999;
    const resSeedDiff = validateAuditionManifest(mSeed);
    assert.equal(resSeedDiff.valid, true, `Distinct candidate seeds must not be flagged duplicate: ${resSeedDiff.errors.join('; ')}`);
  }

  // 14. All candidates bypassed excludes module from coveredModules
  {
    const m = structuredClone(base);
    const pitchCase = m.cases.find((c: any) => c.module === 'pitch');
    for (const cand of pitchCase.candidates) cand.params.bypass = true;
    const res = validateAuditionManifest(m);
    assert.equal(res.valid, false);
    assert.ok(res.coverage?.missingModules.includes('pitch'));
  }
});

test('M8.1 Fixtures: all audition fixtures generate finite non-silent deterministic stereo buffers', () => {
  for (const id of ALL_AUDITION_FIXTURE_IDS) {
    const a = generateReferenceSignal(id, 48000, 0.5, 12345);
    const b = generateReferenceSignal(id, 48000, 0.5, 12345);
    assert.equal(a.left.length, 24000);
    assert.equal(a.right.length, 24000);
    assert.deepEqual(a.left, b.left, `Fixture ${id} left must be bit-deterministic`);
    assert.deepEqual(a.right, b.right, `Fixture ${id} right must be bit-deterministic`);
    let energy = 0;
    for (let i = 0; i < a.left.length; i++) {
      assert.ok(Number.isFinite(a.left[i]) && Number.isFinite(a.right[i]));
      energy += a.left[i] * a.left[i] + a.right[i] * a.right[i];
    }
    assert.ok(energy > 1e-4, `Fixture ${id} must not be silent`);
  }
});
