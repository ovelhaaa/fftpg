/**
 * FFTPG M7 Part A — Verification of Remaining M6.1 Fixes
 *
 * Covers:
 * - Sec 4: Memory Sequencer `envelopeMorph` consistency (Alternative A: Envelope Output)
 * - Sec 5: MIDI Bindings `preserve`, `replace`, `merge` + conflict resolution + invalid guard
 * - Sec 7: Staged ModulationMatrix compilation outside audio hot path
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createDspBundle } from './dsp-core.js';
import { SpectralMemorySequencer } from './modulation/memory-sequencer.js';
import { SpectralMemoryBank } from './core/spectral-memory-bank.js';
import { GlobalTransport } from './modulation/transport.js';
import { MidiLearnManager } from './modulation/midi-learn.js';
import { ModulationMatrix } from './modulation/modulation-matrix.js';
import { MacroEngine } from './modulation/macros.js';
import { buildFactoryMemoryAsset } from './presets.js';

const { SpectralProcessor } = createDspBundle();

function makeTestBank(fftSize = 512, sampleRate = 48000) {
  const bank = new SpectralMemoryBank({ fftSize, overlap: 4, sampleRate, windowType: 'hann', coherentGain: 0.5 });
  return bank;
}

function makeNarrowPeakSlot(bank: any, slotId: string, peakBinL: number, peakBinR: number, amp = 20, stereo = false, fftSize = 512, sampleRate = 48000) {
  const K = (fftSize >> 1) + 1;
  const mag = new Array(K).fill(0.001);
  const magR = new Array(K).fill(0.001);
  mag[peakBinL] = amp;
  magR[stereo ? peakBinR : peakBinL] = amp;
  const asset: any = {
    schema: 'fftpg.spectral-memory',
    version: 1,
    name: `Narrow_${slotId}`,
    representation: 'complex',
    channels: stereo ? 2 : 1,
    fftSize,
    overlap: 4,
    sampleRate,
    window: 'hann',
    data: {
      mag,
      phase: new Array(K).fill(0.25),
    },
  };
  if (stereo) {
    asset.data.magR = magR;
    asset.data.phaseR = new Array(K).fill(-0.4);
  }
  const res = bank.importAssetToSlot(slotId, asset);
  assert.equal(res.ok, true, `Import ${slotId} failed: ${res.error}`);
}

function maxAbsDiff(a: Float32Array, b: Float32Array): number {
  let m = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs(a[i] - b[i]);
    if (d > m) m = d;
  }
  return m;
}

test('M7 Part A Sec 4: envelopeMorph stays consistent Envelope Output across start, end, interrupted xfade, narrow peaks, stereo, and mode switch', () => {
  const fftSize = 512;
  const sr = 48000;
  const hopSec = (fftSize / 4) / sr;
  const bank = makeTestBank(fftSize, sr);

  // M1 and M2: narrow peaks at distinct bins (complex representation)
  makeNarrowPeakSlot(bank, 'M1', 12, 18, 25.0, true);
  makeNarrowPeakSlot(bank, 'M2', 40, 52, 25.0, true);
  // M3: envelope-only representation
  bank.importAssetToSlot('M3', buildFactoryMemoryAsset('organEnvelope', fftSize, sr));
  // M4: narrow peak mono
  makeNarrowPeakSlot(bank, 'M4', 24, 24, 18.0, false);

  const transport = new GlobalTransport(sr, { bpm: 120, playing: true });
  const seq = new SpectralMemorySequencer({ fftSize, overlap: 4, sampleRate: sr });
  seq.setParam('enabled', true);
  seq.setParam('division', '1/4');
  seq.setParam('length', 3);
  seq.setParam('transitionMode', 'envelopeMorph');
  seq.setParam('crossfadeMs', 30);
  seq.setStep(0, { slotId: 'M1', enabled: true });
  seq.setStep(1, { slotId: 'M2', enabled: true });
  seq.setStep(2, { slotId: 'M3', enabled: true });

  // 1. Transition start (first frame latched onto M1): must already output smoothed envelope, not raw complex peak
  const dStart = seq.step(transport, bank, hopSec);
  assert.equal(dStart.valid, true);
  assert.equal(dStart.representation, 'envelope');
  assert.equal(dStart.hasPhase, false);
  assert.equal(dStart.phaseCompatible, false);
  assert.equal(dStart.channels, 2);
  const rawM1 = bank.getSlot('M1');
  // Narrow peak at bin 12 is smoothed (lower peak than raw 25.0, neighbors raised)
  assert.ok(dStart.magnitude[12] < rawM1.mag[12] * 0.85, 'Start must output smoothed envelope rather than raw peak');
  assert.ok(dStart.magnitudeR[18] > dStart.magnitude[18] * 1.5, 'Stereo Independent R peak at bin 18 preserved in envelope');

  // 2. Trigger M1 -> M2 transition and capture frames through completion
  const prevOut = new Float32Array(dStart.magnitude);
  let maxStepJump = 0;
  let sawTransitioning = false;
  let steadyEndDesc: any = null;

  for (let i = 0; i < 240; i++) {
    transport.advanceSamples(fftSize / 4);
    const d = seq.step(transport, bank, hopSec);
    assert.equal(d.representation, 'envelope', `Frame ${i}: representation must always be 'envelope'`);
    assert.equal(d.hasPhase, false, `Frame ${i}: envelopeMorph never exposes phase`);
    assert.equal(d.hasInstantFreq, false);
    const jump = maxAbsDiff(d.magnitude, prevOut);
    if (jump > maxStepJump) maxStepJump = jump;
    prevOut.set(d.magnitude);
    if (d.transitioning) sawTransitioning = true;
    if (!d.transitioning && seq.activeSlotId === 'M2') {
      steadyEndDesc = new Float32Array(d.magnitude);
      break;
    }
  }
  assert.equal(sawTransitioning, true, 'Must observe active envelopeMorph transition M1 -> M2');
  assert.ok(steadyEndDesc !== null, 'Must reach steady M2 endpoint');
  // At steady endpoint, output must NOT jump back to raw un-smoothed peak of M2 (25.0 at bin 40)
  assert.ok(
    steadyEndDesc![40] < bank.getSlot('M2').mag[40] * 0.85,
    'Steady endpoint must remain envelope representation (zero timbral snap)'
  );
  // Step-to-step max difference must stay bounded (no sudden 25.0 discontinuity jump at alpha=1.0)
  assert.ok(maxStepJump < 4.5, `Unexpected discontinuity jump during envelopeMorph: ${maxStepJump}`);

  // 3. Interrupted crossfade A -> B -> C (trigger step 2 mid-crossfade)
  seq.setParam('crossfadeMs', 200);
  seq.setStep(0, { slotId: 'M1', enabled: true });
  seq.setStep(1, { slotId: 'M4', enabled: true });
  seq.setStep(2, { slotId: 'M3', enabled: true });
  seq.reset();
  transport.stop();
  transport.start();
  seq.step(transport, bank, hopSec); // M1
  transport.advanceSamples(Math.round(0.5 * sr)); // advance 1 beat -> M4 starts
  const midAB = seq.step(transport, bank, hopSec);
  assert.equal(midAB.transitioning, true);
  const snapMidAB = new Float32Array(midAB.magnitude);
  // Interrupt immediately with another beat -> M3 (envelope-only slot)
  transport.advanceSamples(Math.round(0.5 * sr));
  const startBC = seq.step(transport, bank, hopSec);
  assert.equal(startBC.representation, 'envelope');
  // First frame of B->C at alpha~0 must stay continuous with interrupted A->B output
  const interruptJump = maxAbsDiff(startBC.magnitude, snapMidAB);
  assert.ok(interruptJump < 1.5, `Interrupted crossfade caused jump ${interruptJump}`);

  // 4. Advance until steady M3 (envelope-only memory) -> must match M3 envelope without double-smoothing error
  for (let i = 0; i < 90; i++) {
    seq.step(transport, bank, hopSec);
  }
  const dM3 = seq.outputDescriptor;
  assert.equal(dM3.transitioning, false);
  assert.equal(dM3.representation, 'envelope');
  const rawM3 = bank.getSlot('M3');
  assert.ok(maxAbsDiff(dM3.magnitude!, rawM3.mag) < 1e-6, 'Envelope-only slot must not be double-smoothed');

  // 5. Representation / mode switch back to crossfade restores raw complex/magnitude endpoint
  seq.setParam('transitionMode', 'crossfade');
  seq.setStep(0, { slotId: 'M1', enabled: true });
  seq.reset();
  transport.stop();
  transport.start();
  const dCross = seq.step(transport, bank, hopSec);
  assert.equal(dCross.representation, 'complex');
  assert.equal(dCross.hasPhase, true);
  assert.ok(Math.abs(dCross.magnitude[12] - 25.0) < 1e-4);
});

test('M7 Part A Sec 5: MIDI Bindings preserve, replace, and merge policies with conflict & invalid handling', () => {
  const mgr = new MidiLearnManager();
  mgr.addBinding({ id: 'b1', channel: 1, messageType: 'cc', controller: 10, destination: 'macro1', min: 0, max: 1 });
  mgr.addBinding({ id: 'b2', channel: 1, messageType: 'cc', controller: 11, destination: 'delay.mix', min: 0.1, max: 0.9 });

  // Merge: existing + new + duplicate conflict + invalid
  const mergeRes = mgr.mergeBindings(
    [
      { channel: 1, messageType: 'cc', controller: 10, destination: 'macro1', min: 0.2, max: 0.8 }, // conflict (incomingWins)
      { id: 'b3', channel: 2, messageType: 'cc', controller: 12, destination: 'macro2' }, // new
      { channel: 1, messageType: 'badType', controller: 15, destination: 'macro3' }, // invalid type
      { channel: 1, messageType: 'cc', controller: 16, destination: 'global.fftSize' }, // incompatible structural dest
    ],
    { conflictPolicy: 'incomingWins' }
  );
  assert.equal(mergeRes.updated, 1);
  assert.equal(mergeRes.added, 1);
  assert.equal(mergeRes.rejected, 2);
  assert.equal(mgr.bindings.length, 3);
  assert.ok(Math.abs(mgr.bindings[0].min - 0.2) < 1e-6);

  // Merge with keepExisting conflict policy
  const keepRes = mgr.mergeBindings(
    [
      { channel: 1, messageType: 'cc', controller: 10, destination: 'macro1', min: 0.0, max: 1.0 },
      { channel: 1, messageType: 'cc', controller: 22, destination: 'macro4' },
    ],
    { conflictPolicy: 'keepExisting' }
  );
  assert.equal(keepRes.skipped, 1);
  assert.equal(keepRes.added, 1);
  assert.ok(Math.abs(mgr.bindings[0].min - 0.2) < 1e-6, 'keepExisting must preserve existing min');

  // SpectralProcessor.applyModulationState policies: preserve / merge / replace
  const proc = new SpectralProcessor(48000, { fftSize: 512, overlap: 4 });
  proc.applyModulationState(
    {
      midiBindings: [
        { id: 'user_1', channel: 1, messageType: 'cc', controller: 74, destination: 'macro1', min: 0, max: 1 },
      ],
    },
    { mode: 'replace', midiBindingsPolicy: 'replace' }
  );
  assert.equal(proc.midiLearn.bindings.length, 1);

  // 1) preserve even when incoming preset has bindings
  proc.applyModulationState(
    {
      midiBindings: [
        { id: 'preset_1', channel: 1, messageType: 'cc', controller: 1, destination: 'macro2' },
      ],
    },
    { mode: 'replace', midiBindingsPolicy: 'preserve' }
  );
  assert.equal(proc.midiLearn.bindings.length, 1);
  assert.equal(proc.midiLearn.bindings[0].id, 'user_1');

  // 2) merge when incoming preset has bindings (was broken before M7 Part A!)
  proc.applyModulationState(
    {
      midiBindings: [
        { id: 'preset_1', channel: 1, messageType: 'cc', controller: 1, destination: 'macro2' },
        { id: 'dup_user', channel: 1, messageType: 'cc', controller: 74, destination: 'macro1', min: 0.1, max: 0.9 },
      ],
    },
    { mode: 'replace', midiBindingsPolicy: 'merge' }
  );
  assert.equal(proc.midiLearn.bindings.length, 2, 'merge must combine existing + non-conflicting incoming bindings');
  assert.ok(Math.abs(proc.midiLearn.bindings[0].min - 0.1) < 1e-6);

  // 3) replace overwrites completely
  proc.applyModulationState(
    {
      midiBindings: [
        { id: 'only_new', channel: 3, messageType: 'cc', controller: 7, destination: 'global.dryWet' },
      ],
    },
    { mode: 'replace', midiBindingsPolicy: 'replace' }
  );
  assert.equal(proc.midiLearn.bindings.length, 1);
  assert.equal(proc.midiLearn.bindings[0].id, 'only_new');
});

test('M7 Part A Sec 7: ModulationMatrix stages compilation at control rate and swaps pre-built plan', () => {
  const macros = new MacroEngine();
  const matrix = new ModulationMatrix();
  matrix.addRoute({ id: 'r1', sourceId: 'macro1', destinationId: 'delay.mix', depth: 0.5 });
  const staged = matrix.stageCompileIfDirty(macros as any);
  assert.ok(staged !== null);
  assert.equal(matrix._stagedPlan, staged);

  // Adding another route invalidates stale staged plan immediately
  matrix.addRoute({ id: 'r2', sourceId: 'macro1', destinationId: 'delay.feedback', depth: 0.3 });
  assert.equal(matrix._stagedPlan, null);

  matrix.stageCompileIfDirty(macros as any);
  assert.ok(matrix._stagedPlan !== null);
  matrix.compile(macros as any);
  assert.equal(matrix._dirty, false);
  assert.equal(matrix._compiledDests.length, 2);

  // MacroEngine callback in SpectralProcessor pre-stages plan automatically
  const proc = new SpectralProcessor(48000, { fftSize: 512, overlap: 4 });
  proc.macroEngine.setAssignments('macro1', [{ destinationId: 'delay.mix', min: 0.1, max: 0.9 }]);
  assert.ok(proc.modulationMatrix._stagedPlan !== null, 'Macro assignment mutation must pre-stage matrix plan at control rate');
});
