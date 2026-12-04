/**
 * M8.1 Qualification — Sync Player, RMS Loudness Matching, Blind Mode & Evaluation Store Tests
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { computeActiveAudioMetrics, computeRmsMatchingGains } from './loudness.js';
import { SyncAuditionPlayer } from './sync-player.js';
import {
  BlindSessionMapper,
  EvaluationStore,
  EVALUATION_SCHEMA,
  EVALUATION_SCHEMA_VERSION,
} from './evaluation-store.js';

function makeSineArray(freq: number, amp: number, durSec: number, sr = 48000, activeTailSec = durSec) {
  const n = Math.round(durSec * sr);
  const activeN = Math.round(activeTailSec * sr);
  const arr = new Float32Array(n);
  for (let i = 0; i < Math.min(n, activeN); i++) {
    arr[i] = amp * Math.sin((2 * Math.PI * freq * i) / sr);
  }
  return arr;
}

function makeMockAudioContext() {
  let time = 10.0;
  const createdSources: any[] = [];
  const ctx = {
    state: 'running',
    get currentTime() {
      return time;
    },
    advanceTime(sec: number) {
      time += sec;
    },
    destination: { kind: 'destination' },
    async resume() {
      this.state = 'running';
    },
    createGain() {
      const gainParam = {
        value: 1,
        events: [] as any[],
        setValueAtTime(v: number, t: number) {
          this.value = v;
          this.events.push({ type: 'set', v, t });
        },
        setTargetAtTime(v: number, t: number, tau: number) {
          this.value = v;
          this.events.push({ type: 'target', v, t, tau });
        },
        cancelScheduledValues(t: number) {
          this.events.push({ type: 'cancel', t });
        },
      };
      return {
        gain: gainParam,
        connect() {},
        disconnect() {},
      };
    },
    createBufferSource() {
      const node = {
        buffer: null as any,
        loop: false,
        loopStart: 0,
        loopEnd: 0,
        startedAt: null as number | null,
        offsetAt: null as number | null,
        stopped: false,
        disconnected: false,
        connect() {},
        disconnect() {
          this.disconnected = true;
        },
        start(when: number, offset: number) {
          this.startedAt = when;
          this.offsetAt = offset;
        },
        stop() {
          this.stopped = true;
        },
      };
      createdSources.push(node);
      return node;
    },
    async decodeAudioData(ab: any) {
      return ab; // mock passes prebuilt AudioBuffer-like object
    },
    _createdSources: createdSources,
  };
  return ctx;
}

function makeMockAudioBuffer(left: Float32Array, right = left, sr = 48000) {
  return {
    sampleRate: sr,
    length: left.length,
    duration: left.length / sr,
    numberOfChannels: 2,
    getChannelData(ch: number) {
      return ch === 0 ? left : right;
    },
  };
}

test('M8.1 Loudness: active-gated RMS matching ignores silent tails and uses common headroom attenuation', () => {
  const dry = makeSineArray(440, 0.4, 2.0);
  const quietWetWithTail = makeSineArray(440, 0.1, 4.0, 48000, 1.0); // 1s active, 3s silence
  const hotPeak = makeSineArray(440, 0.85, 2.0);

  const mDry = computeActiveAudioMetrics(dry, dry, 48000);
  const mQuiet = computeActiveAudioMetrics(quietWetWithTail, quietWetWithTail, 48000);
  assert.equal(mDry.method, 'RMS Matching');
  assert.equal(mDry.truePeakComputed, false);
  // Active RMS of 0.1 amplitude sine is ~0.0707 (-23 dB), NOT diluted by 3s silence tail
  assert.ok(Math.abs(mQuiet.activeRmsDb - (-23.01)) < 0.3, `Expected ~-23 dB active RMS, got ${mQuiet.activeRmsDb}`);

  // Test common headroom attenuation when boosting a track would exceed -0.5 dBFS
  const spikeyQuiet = new Float32Array(48000);
  for (let i = 0; i < 48000; i++) spikeyQuiet[i] = 0.08 * Math.sin((2 * Math.PI * 440 * i) / 48000);
  spikeyQuiet[1000] = 0.9; // high peak relative to RMS

  const match = computeRmsMatchingGains([
    { id: 'dry', left: dry, right: dry, sampleRate: 48000 },
    { id: 'spikey', left: spikeyQuiet, right: spikeyQuiet, sampleRate: 48000 },
    { id: 'hot', left: hotPeak, right: hotPeak, sampleRate: 48000 },
  ]);

  assert.equal(match.method, 'RMS Matching');
  assert.equal(match.headroomWarning, true);
  assert.ok(match.commonAttenuationDb < 0, 'Common headroom attenuation must be negative dB');
  for (const t of Object.values(match.tracks) as any[]) {
    assert.ok(t.projectedPeakDb <= -0.49, `Track ${t.id} peak ${t.projectedPeakDb} exceeds headroom ceiling`);
  }
});

test('M8.1 Player: synchronized switching preserves position, avoids duplicate playback, honors alignmentPolicy & LRU cache', async () => {
  const mockCtx = makeMockAudioContext();
  const dryBuf = makeMockAudioBuffer(makeSineArray(220, 0.4, 6.0));
  const candABuf = makeMockAudioBuffer(makeSineArray(330, 0.2, 6.0));
  const candBBuf = makeMockAudioBuffer(makeSineArray(440, 0.6, 6.0));

  const player = new SyncAuditionPlayer({
    createAudioContext: () => mockCtx,
    fetchArrayBuffer: async (url: string) => {
      if (url.includes('dry')) return dryBuf;
      if (url.includes('cand-a')) return candABuf;
      return candBBuf;
    },
  });

  const makeCase = (caseId: string, alignmentPolicy: string) => ({
    caseId,
    alignmentPolicy,
    stft: { fftSize: 2048, overlap: 4, sampleRate: 48000 },
    dryAudioPath: `audition-m8-1/dry/${caseId}.wav`,
    candidates: [
      { id: 'cand-a', audioPath: `audition-m8-1/cases/${caseId}/cand-a.wav` },
      { id: 'cand-b', audioPath: `audition-m8-1/cases/${caseId}/cand-b.wav` },
    ],
  });

  await player.loadCaseFromUrls(makeCase('case-1', 'stftLatencyCompensated'));
  assert.equal(player.activeTrackId, 'cand-a');

  await player.play();
  assert.equal(player.isPlaying, true);
  assert.equal(player.activeSourceNodes.size, 3); // dry + cand-a + cand-b

  // Verify STFT latency offset applied to wet candidates, 0 for dry
  const dryNode = player.activeSourceNodes.get('dry');
  const wetNode = player.activeSourceNodes.get('cand-a');
  assert.equal(dryNode.offsetAt, 0);
  assert.ok(Math.abs(wetNode.offsetAt - 2047 / 48000) < 1e-6);

  // Advance time and switch track -> position & play state preserved, NO new nodes spawned!
  mockCtx.advanceTime(1.5);
  const posBefore = player.getCurrentPositionSec();
  assert.ok(posBefore >= 1.45);

  const countBeforeSwitch = mockCtx._createdSources.length;
  player.setActiveTrack('cand-b');
  assert.equal(player.activeTrackId, 'cand-b');
  assert.equal(player.isPlaying, true);
  assert.equal(mockCtx._createdSources.length, countBeforeSwitch, 'Switching track must not restart/spawn duplicate nodes');
  assert.ok(Math.abs(player.getCurrentPositionSec() - posBefore) < 0.02);

  // Switch to dry and enable Loudness Matching -> microfade gain applied
  player.setActiveTrack('dry');
  player.setLoudnessMatching(true);
  assert.ok(player.trackGains.get('dry').gain.value > 0);
  assert.equal(player.trackGains.get('cand-b').gain.value, 0);

  // Seek & verify old nodes are stopped and disconnected (no duplicates!)
  player.seekTo(2.5);
  assert.equal(dryNode.stopped, true);
  assert.equal(dryNode.disconnected, true);
  assert.equal(player.activeSourceNodes.size, 3);

  // Loop toggle must rebase the clock without restarting nodes or jumping.
  const beforeToggle = player.getCurrentPositionSec();
  const nodesBeforeToggle = mockCtx._createdSources.length;
  player.setLooping(false);
  assert.ok(Math.abs(player.getCurrentPositionSec() - beforeToggle) < 1e-6);
  assert.equal(mockCtx._createdSources.length, nodesBeforeToggle);
  mockCtx.advanceTime(0.25);
  const beforeEnable = player.getCurrentPositionSec();
  player.setLooping(true);
  assert.ok(Math.abs(player.getCurrentPositionSec() - beforeEnable) < 1e-6);
  player.setLooping(false);
  assert.equal(player.activeSourceNodes.get('dry').loop, false);
  player.setLoopRegion(1.0, 3.0);
  assert.equal(player.loopStartSec, 1.0);
  assert.equal(player.loopEndSec, 3.0);

  // Pause & Stop
  player.pause();
  assert.equal(player.isPlaying, false);
  player.stop();
  assert.equal(player.getCurrentPositionSec(), 1.0);

  // LRU cache caps at 3 cases & alignmentPolicy='preserveCreativeDelay' uses offset=0
  await player.loadCaseFromUrls(makeCase('case-2', 'preserveCreativeDelay'));
  assert.equal(player.currentBundle.tracks.get('cand-a').latencyOffsetSec, 0);
  await player.loadCaseFromUrls(makeCase('case-3', 'preserveCreativeDelay'));
  await player.loadCaseFromUrls(makeCase('case-4', 'preserveCreativeDelay'));
  assert.deepEqual(player.getCachedCaseIds(), ['case-2', 'case-3', 'case-4']);
});

test('M8.1 EvaluationStore & Blind: persistence, stale detection, quota fallback, JSON export/import/merge & Markdown', () => {
  const backing = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => backing.get(k) ?? null,
    setItem: (k: string, v: string) => { backing.set(k, v); },
    removeItem: (k: string) => { backing.delete(k); },
  };

  const case1 = {
    caseId: 'c-gran',
    roundId: 'round-4-spectral-time',
    module: 'granulator',
    fixture: 'synthGuitarArp',
    dryAudioSha256: 'dry111',
    candidates: [
      { id: 'energy', audioSha256: 'e111', effectiveParams: { density: 14 } },
      { id: 'legacy', audioSha256: 'l111', effectiveParams: { density: 14 } },
      { id: 'coherent', audioSha256: 'c111', effectiveParams: { density: 14 } },
    ],
  };
  const case2 = {
    caseId: 'c-harm',
    roundId: 'round-1-pitch-harmony',
    module: 'harmonizer',
    fixture: 'synthVocalVowels',
    candidates: [
      { id: 'peak-on', effectiveParams: { phaseLock: 'peak' } },
      { id: 'peak-off', effectiveParams: { phaseLock: 'off' } },
    ],
  };

  // Blind mode maps slots to real IDs consistently in session
  const blind = new BlindSessionMapper(4242);
  const slots1 = blind.getSlots(case1);
  const slots2 = blind.getSlots(case1);
  assert.deepEqual(slots1.map((s: any) => s.candidateId), slots2.map((s: any) => s.candidateId));
  const chosenRealId = blind.resolveRealCandidateId(case1, 'A');
  assert.ok(['energy', 'legacy', 'coherent'].includes(chosenRealId));
  assert.equal(blind.isRevealed('c-gran'), false);
  blind.reveal('c-gran');
  assert.equal(blind.isRevealed('c-gran'), true);

  const store = new EvaluationStore({ storage: mockStorage });
  store.saveEvaluation(
    case1,
    {
      status: 'evaluated',
      preferenceChoice: 'prefer_a',
      preferredCandidateId: chosenRealId,
      quickRating: 'excellent',
      scores: { musicality: 5, definition: 4 },
      tags: ['organic', 'atmospheric'],
      notes: 'Mais natural em acordes.',
      favorite: true,
      loudnessMatching: true,
      blindModeUsed: true,
      evaluatedAt: '2026-12-04T12:00:00.000Z',
    },
    { manifestVersion: 2, dspCoreSha256: 'sha-v1' }
  );

  // Reload from storage -> survives reload
  const reloaded = new EvaluationStore({ storage: mockStorage });
  const ev = reloaded.getEvaluation('c-gran');
  assert.ok(ev);
  assert.equal(ev.preferredCandidateId, chosenRealId);
  assert.equal(ev.favorite, true);

  // Stale detection when dspCoreSha256 or candidate audio hash changes
  assert.equal(reloaded.isEvaluationStale(ev, case1, { dspCoreSha256: 'sha-v1' }), false);
  assert.equal(reloaded.isEvaluationStale(ev, case1, { dspCoreSha256: 'sha-v2' }), true);

  // Save new revision -> preserves old evaluation in history
  reloaded.saveEvaluation(case1, { status: 'evaluated', preferredCandidateId: 'energy' }, { manifestVersion: 2, dspCoreSha256: 'sha-v2' });
  assert.equal(reloaded.history.length, 1);

  // Export full & round-filtered JSON
  reloaded.saveEvaluation(case2, { status: 'evaluated', preferredCandidateId: 'peak-on', evaluatedAt: '2026-12-04T12:05:00.000Z' }, { manifestVersion: 2, dspCoreSha256: 'sha-v2' });
  const fullExp = reloaded.exportJson();
  assert.equal(fullExp.schema, EVALUATION_SCHEMA);
  assert.equal(fullExp.version, EVALUATION_SCHEMA_VERSION);
  assert.equal(fullExp.evaluations.length, 2);

  const roundExp = reloaded.exportJson({ roundId: 'round-1-pitch-harmony' });
  assert.equal(roundExp.evaluations.length, 1);
  assert.equal(roundExp.evaluations[0].caseId, 'c-harm');

  // Import invalid JSON / incompatible version -> preserves existing data untouched
  const badVer = reloaded.importJson(JSON.stringify({ schema: EVALUATION_SCHEMA, version: 99, evaluations: [] }));
  assert.equal(badVer.ok, false);
  assert.equal(reloaded.records.size, 2);

  const badJson = reloaded.importJson('{broken json');
  assert.equal(badJson.ok, false);
  assert.equal(reloaded.records.size, 2);

  // Reject invalid downstream fields (notes, scores, tags, status) before mutating store
  const badNotes = reloaded.importJson({
    schema: EVALUATION_SCHEMA,
    version: EVALUATION_SCHEMA_VERSION,
    evaluations: [{ caseId: 'c-new', notes: 12345 }],
  });
  assert.equal(badNotes.ok, false);
  assert.equal(reloaded.records.size, 2);

  const badScores = reloaded.importJson({
    schema: EVALUATION_SCHEMA,
    version: EVALUATION_SCHEMA_VERSION,
    evaluations: [{ caseId: 'c-new', scores: { musicality: 99 } }],
  });
  assert.equal(badScores.ok, false);
  assert.equal(reloaded.records.size, 2);

  // Merge without duplication
  const dupMerge = reloaded.importJson(fullExp);
  assert.equal(dupMerge.ok, true);
  assert.equal(dupMerge.added, 0);
  assert.equal(dupMerge.updated, 0);
  assert.equal(reloaded.records.size, 2);

  // Markdown export contains case info
  const md = reloaded.exportMarkdownSummary([case1, case2], { manifestVersion: 2, dspCoreSha256: 'sha-v2' });
  assert.ok(md.includes('c-gran') && md.includes('c-harm') && md.includes('granulator'));

  // QuotaExceededError handling preserves in-memory state cleanly
  const quotaStorage = {
    getItem: () => null,
    setItem: () => { throw new Error('QuotaExceededError'); },
    removeItem: () => {},
  };
  const qStore = new EvaluationStore({ storage: quotaStorage });
  qStore.saveEvaluation(case2, { status: 'evaluated', preferredCandidateId: 'peak-on' });
  assert.equal(qStore.storageStatus, 'quota-or-write-error');
  assert.equal(qStore.getEvaluation('c-harm')?.preferredCandidateId, 'peak-on');
});


test('M8.1.1: per-candidate latency is measured at render rate, not decode rate', () => {
  const p = new SyncAuditionPlayer();
  const c = { alignmentPolicy: 'stftLatencyCompensated', stft: { fftSize: 2048, sampleRate: 48000 } };
  assert.ok(Math.abs(p.computeAlignmentOffsetSec(c, 44100, { metrics: { latencyMs: 511 / 48 } }) - 511 / 48000) < 1e-9);
  assert.ok(Math.abs(p.computeAlignmentOffsetSec(c, 44100, { stft: { fftSize: 4096 } }) - 4095 / 48000) < 1e-9);
  assert.equal(p.computeAlignmentOffsetSec({ ...c, alignmentPolicy: 'preserveCreativeDelay' }, 44100, { metrics: { latencyMs: 99 } }), 0);
});

test('M8.1 Review: CustomAuditionController ignores superseded file decodes per slot', async () => {
  const { CustomAuditionController } = await import('./custom-audition.js');
  let resolveSlow: any;
  let call = 0;
  const ctrl = new CustomAuditionController({
    getAudioContext: () => ({
      decodeAudioData: async () => {
        const cur = ++call;
        if (cur === 1) {
          return new Promise((r) => {
            resolveSlow = () => r({ duration: 5, sampleRate: 48000, numberOfChannels: 1 });
          });
        }
        return { duration: 2, sampleRate: 48000, numberOfChannels: 1 };
      },
    }),
  });

  const slowFile: any = { name: 'slow.wav', arrayBuffer: async () => new ArrayBuffer(8) };
  const fastFile: any = { name: 'fast.wav', arrayBuffer: async () => new ArrayBuffer(8) };
  const p1 = ctrl.loadMainAudioFile(slowFile);
  const p2 = ctrl.loadMainAudioFile(fastFile);
  const r2: any = await p2;
  resolveSlow();
  const r1: any = await p1;

  assert.equal(r2.superseded, false);
  assert.equal(r1.superseded, true);
  assert.equal(ctrl.sourceFileName, 'fast.wav');
});
