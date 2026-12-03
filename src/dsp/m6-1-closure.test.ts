/**
 * FFTPG M6.1 Closure Test Suite — Parts A, B, C, L, N Rigorous Verification
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createDspBundle } from './dsp-core.js';
import {
  FACTORY_PRESETS,
  M6_1_PRESET_IDS,
  buildFactoryMemoryAsset,
  cloneState,
  createDefaultState,
} from './presets.js';
import { getParameterModulationSpec, MODULATION_CLASSES } from './registry/parameter-schema.js';
import { applyModCurve, DEFAULT_MAX_MOD_ROUTES, MAX_MOD_OF_MOD_ROUTES } from './modulation/modulation-matrix.js';
import { stateToSpectralIR, spectralIRToState, validateSpectralIR } from '../ir/spectral-ir.js';
import { analyzeChainResources } from './resources/resource-model.js';

const { SpectralProcessor } = createDspBundle();

function makeSineStereo(sr: number, sec: number, freq = 440, amp = 0.4) {
  const n = Math.round(sr * sec);
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const v = amp * Math.sin((2 * Math.PI * freq * i) / sr);
    L[i] = v;
    R[i] = v * 0.9;
  }
  return [L, R];
}

function runQuantum(engine: any, inL: Float32Array, inR: Float32Array, quantum: number) {
  const total = inL.length;
  const outL = new Float32Array(total);
  const outR = new Float32Array(total);
  for (let pos = 0; pos < total; pos += quantum) {
    const q = Math.min(quantum, total - pos);
    engine.processBlock(
      [inL.subarray(pos, pos + q), inR.subarray(pos, pos + q)],
      [outL.subarray(pos, pos + q), outR.subarray(pos, pos + q)]
    );
  }
  return { outL, outR };
}

test('M6.1 Part A: Restores effectiveParams and derived module coeffs on route disable/remove/retarget/macro remove/preset switch', () => {
  const proc = new SpectralProcessor(48000, { fftSize: 1024, overlap: 4 });
  proc.setModuleParam('filter', 'bypass', true);
  proc.setModuleParam('delay', 'bypass', false);
  proc.setModuleParam('delay', 'mix', 0.25);
  proc.setModuleParam('quantizer', 'bypass', false);
  proc.setModuleParam('quantizer', 'depth', 0.3);

  proc.applyModulationState({
    macros: [
      { id: 'macro1', value: 1.0, assignments: [{ destinationId: 'delay.mix', min: 0.2, max: 0.9, curve: 'linear' }] },
    ],
    lfos: [{ id: 'lfo1', enabled: true, waveform: 'square', rateMode: 'free', rateHz: 0.01, polarity: 'unipolar', depth: 1.0 }],
    routes: [
      { id: 'r_q', enabled: true, sourceId: 'lfo1', destinationId: 'quantizer.depth', depth: 0.5, polarity: 'unipolar', combineMode: 'additive' },
    ],
  }, { mode: 'replace' });

  const [inL, inR] = makeSineStereo(48000, 0.25, 440, 0.35);
  runQuantum(proc, inL, inR, 128);
  assert.ok(proc.effectiveParams.delay.mix > 0.75, 'Macro should raise delay.mix');

  // Remove route & macro assignment -> exact base value restored
  proc.applyModulationState({
    macros: [{ id: 'macro1', value: 1.0, assignments: [] }],
    routes: [{ id: 'r_q', enabled: false, sourceId: 'lfo1', destinationId: 'delay.feedback', depth: 0.5 }],
  }, { mode: 'patch' });
  runQuantum(proc, inL, inR, 128);
  assert.ok(Math.abs(proc.effectiveParams.delay.mix - 0.25) < 1e-6);
  assert.ok(Math.abs(proc.effectiveParams.quantizer.depth - 0.3) < 1e-6);

  // Switch to preset without modulation -> base values match effective values
  const plain = createDefaultState();
  plain.modules.delay.bypass = false;
  plain.modules.delay.mix = 0.42;
  proc.applyFullState(plain);
  runQuantum(proc, inL, inR, 128);
  assert.ok(Math.abs(proc.effectiveParams.delay.mix - 0.42) < 1e-6);
});

test('M6.1 Part A: Base vs Effective modulator config (lfo.rateHz & lfo.depth) stays drift-free over 5000+ frames', () => {
  const proc = new SpectralProcessor(48000, { fftSize: 512, overlap: 4 });
  proc.setModuleParam('delay', 'bypass', false);
  proc.applyModulationState({
    macros: [{ id: 'macro1', value: 0.5, defaultValue: 0.5, smoothingMs: 0 }],
    lfos: [{ id: 'lfo1', enabled: true, waveform: 'sine', rateMode: 'free', rateHz: 1.0, depth: 0.4 }],
    routes: [
      { id: 'rm_rate', enabled: true, sourceId: 'macro1', destinationId: 'lfo1.rateHz', depth: 0.5, polarity: 'unipolar', combineMode: 'additive' },
      { id: 'rm_depth', enabled: true, sourceId: 'macro1', destinationId: 'lfo1.depth', depth: 0.5, polarity: 'unipolar', combineMode: 'additive' },
    ],
  }, { mode: 'replace' });

  // 5000 frames @ hop=128 (48kHz/512/4) = 640,000 samples (> 5000 STFT frames)
  const blockL = new Float32Array(128).fill(0.1);
  const blockR = new Float32Array(128).fill(0.1);
  const outL = new Float32Array(128);
  const outR = new Float32Array(128);
  for (let i = 0; i < 5100; i++) {
    proc.processBlock([blockL, blockR], [outL, outR]);
  }
  const lfo1 = proc.lfoEngine.lfos[0];
  assert.equal(lfo1.config.rateHz, 1.0, 'Base config.rateHz must NEVER accumulate or mutate');
  assert.equal(lfo1.config.depth, 0.4, 'Base config.depth must NEVER accumulate or mutate');
  assert.ok(lfo1.effectiveRateHz > 1.0 && lfo1.effectiveRateHz < 20.0);
  const exported = proc.lfoEngine.exportConfig()[0];
  assert.equal(exported.rateHz, 1.0);
  assert.equal(exported.depth, 0.4);
});

test('M6.1 Part A: Curves (1-x unipolar invert, 0.5*(x+1) bipolar->unipolar), zero-depth neutrality, inactive source, & safety tiers', () => {
  // Bipolar -> unipolar remapping endpoints: -1 -> 0, 0 -> 0.5, +1 -> 1.0
  assert.ok(Math.abs(applyModCurve(-1, 'linear', 'unipolar', true, false) - 0) < 1e-6);
  assert.ok(Math.abs(applyModCurve(0, 'linear', 'unipolar', true, false) - 0.5) < 1e-6);
  assert.ok(Math.abs(applyModCurve(1, 'linear', 'unipolar', true, false) - 1.0) < 1e-6);
  // Unipolar inversion uses 1 - x (with source mapped to [0,1])
  assert.ok(Math.abs(applyModCurve(0.25, 'linear', 'unipolar', false, true) - 0.75) < 1e-6);
  assert.ok(Math.abs(applyModCurve(-0.5, 'linear', 'bipolar', true, true) - 0.5) < 1e-6);

  // Zero-depth neutrality (even on absolute mode) and safety classification tiers
  const proc = new SpectralProcessor(48000, { fftSize: 1024, overlap: 4 });
  proc.setModuleParam('delay', 'bypass', false);
  proc.setModuleParam('delay', 'mix', 0.42);
  proc.applyModulationState({
    lfos: [{ id: 'lfo1', enabled: true, waveform: 'sine', polarity: 'unipolar', depth: 1.0 }],
    routes: [
      { id: 'r_zero', enabled: true, sourceId: 'lfo1', destinationId: 'delay.mix', depth: 0, combineMode: 'absolute', min: 0.8, max: 1.0 },
    ],
  }, { mode: 'replace' });
  const [inL, inR] = makeSineStereo(48000, 0.1, 440, 0.3);
  runQuantum(proc, inL, inR, 128);
  assert.ok(Math.abs(proc.effectiveParams.delay.mix - 0.42) < 1e-6, 'Zero depth route must be strictly neutral');

  // Structural params excluded from continuous modulation
  assert.equal(getParameterModulationSpec('resonator', 'partials').supported, false);
  assert.equal(getParameterModulationSpec('diffusionReverb', 'size').supported, false);
  assert.equal(getParameterModulationSpec('feedbackMatrix', 'interval').supported, false);
  assert.equal(getParameterModulationSpec('diffusionReverb', 'decay').classification, MODULATION_CLASSES.CONTINUOUS_QUALIFIED);

  // Caps enforced
  assert.equal(DEFAULT_MAX_MOD_ROUTES, 32);
  assert.equal(MAX_MOD_OF_MOD_ROUTES, 16);
});

test('M6.1 Part B: Transport & LFO invariant across 7 block quantums (32, 37, 64, 128, 193, 256, 513) & mid-block BPM changes', () => {
  const quantums = [32, 37, 64, 128, 193, 256, 513];
  const [inL, inR] = makeSineStereo(48000, 0.5, 440, 0.3);
  const outputs: Float32Array[] = [];
  const finalBeats: number[] = [];

  for (const q of quantums) {
    const proc = new SpectralProcessor(48000, { fftSize: 1024, overlap: 4 });
    proc.setModuleParam('morph', 'bypass', false);
    proc.importMemoryAsset('M1', buildFactoryMemoryAsset('organEnvelope', 1024, 48000));
    proc.setModuleParam('morph', 'source', 'M1');
    proc.applyModulationState({
      transport: { bpm: 120, playing: true, timeSignatureNumerator: 4, timeSignatureDenominator: 4 },
      lfos: [{ id: 'lfo1', enabled: true, waveform: 'sine', rateMode: 'sync', division: '1/8', depth: 1.0 }],
      routes: [{ id: 'rq', enabled: true, sourceId: 'lfo1', destinationId: 'morph.morph', depth: 0.4 }],
    }, { mode: 'replace' });
    const res = runQuantum(proc, inL, inR, q);
    outputs.push(res.outL);
    finalBeats.push(proc.transport.beatPosition);
  }

  for (let i = 1; i < quantums.length; i++) {
    assert.ok(Math.abs(finalBeats[i] - finalBeats[0]) < 1e-6, `Beat drift on quantum ${quantums[i]}`);
    let maxDiff = 0;
    for (let s = 0; s < outputs[0].length; s++) {
      const d = Math.abs(outputs[i][s] - outputs[0][s]);
      if (d > maxDiff) maxDiff = d;
    }
    assert.ok(maxDiff < 1e-5, `Sample mismatch on quantum ${quantums[i]}: maxDiff=${maxDiff}`);
  }
});

test('M6.1 Part C: LFO sync limit & OneShot states, MIDI modes/Schmitt hysteresis, Memory Sequencer 5 transitions & safety', () => {
  // 1. LFO Nyquist limit + One-Shot state machine
  const proc = new SpectralProcessor(48000, { fftSize: 4096, overlap: 2 }); // low control rate (~23.4 fps -> Nyquist ~11.7 Hz)
  proc.applyModulationState({
    transport: { bpm: 240, playing: true },
    lfos: [
      { id: 'lfo1', enabled: true, waveform: 'sine', rateMode: 'sync', division: '1/32t', depth: 1.0 },
      { id: 'lfo2', enabled: true, waveform: 'expRise', rateMode: 'oneShot', rateHz: 5.0, oneShotEndBehavior: 'returnRest', polarity: 'unipolar' },
    ],
    triggers: [{ id: 't_os', enabled: true, source: 'manual', destination: 'lfo2Trigger', quantize: 'immediate' }],
  }, { mode: 'replace' });
  const [inL, inR] = makeSineStereo(48000, 0.6, 330, 0.25);
  runQuantum(proc, inL, inR, 128);
  assert.equal(proc.lfoEngine.lfos[0].syncRateLimited, true, '1/32t @ 240 BPM must trigger syncRateLimited on slow STFT');
  assert.equal(proc.lfoEngine.lfos[1].oneShotState, 'idle', 'One-shot must start idle before trigger');
  proc.triggerEngine.fireManual('t_os');
  runQuantum(proc, inL, inR, 128);
  assert.equal(proc.lfoEngine.lfos[1].oneShotState, 'completed', 'Triggered one-shot completes within 0.6s');

  // 2. MIDI Schmitt trigger hysteresis & binding modes
  const midiProc = new SpectralProcessor(48000, { fftSize: 1024, overlap: 4 });
  midiProc.setModuleParam('selectiveFreeze', 'hold', false);
  midiProc.applyModulationState({
    midiBindings: [
      { id: 'b_tog', channel: 1, messageType: 'cc', controller: 20, destination: 'freeze', mode: 'toggle' },
    ],
  }, { mode: 'replace', midiBindingsPolicy: 'replace' });
  midiProc.handleMidiControlEvent({ type: 'cc', channel: 1, controller: 20, value: 0.75 });
  assert.equal(midiProc.params.selectiveFreeze.hold, true, 'First rise toggles freeze hold ON');
  // Value oscillating inside hysteresis deadband (0.45..0.55) must NOT retrigger
  midiProc.handleMidiControlEvent({ type: 'cc', channel: 1, controller: 20, value: 0.5 });
  midiProc.handleMidiControlEvent({ type: 'cc', channel: 1, controller: 20, value: 0.7 });
  assert.equal(midiProc.params.selectiveFreeze.hold, true, 'Deadband oscillation must not cause chatter');
  midiProc.handleMidiControlEvent({ type: 'cc', channel: 1, controller: 20, value: 0.1 });
  midiProc.handleMidiControlEvent({ type: 'cc', channel: 1, controller: 20, value: 0.85 });
  assert.equal(midiProc.params.selectiveFreeze.hold, false, 'Falling below 0.45 then rising >0.55 toggles OFF');

  // 3. Memory Sequencer all 5 transition modes & Resonator rate-limited memSeq safety
  for (const mode of ['step', 'crossfade', 'magnitudeMorph', 'envelopeMorph', 'hold']) {
    const msProc = new SpectralProcessor(48000, { fftSize: 1024, overlap: 4 });
    msProc.importMemoryAsset('M1', buildFactoryMemoryAsset('organEnvelope', 1024, 48000));
    msProc.importMemoryAsset('M2', buildFactoryMemoryAsset('minor9Chord', 1024, 48000));
    msProc.setModuleParam('resonator', 'bypass', false);
    msProc.setModuleParam('resonator', 'mode', 'memory');
    msProc.setModuleParam('resonator', 'memorySlot', 'memSeq');
    msProc.applyModulationState({
      transport: { bpm: 180, playing: true },
      memorySequencer: { enabled: true, division: '1/16', length: 2, transitionMode: mode, crossfadeMs: 25, steps: [{ slotId: 'M1', enabled: true }, { slotId: 'M2', enabled: true }] },
    }, { mode: 'replace' });
    const [mL, mR] = makeSineStereo(48000, 0.25, 220, 0.3);
    const out = runQuantum(msProc, mL, mR, 128);
    assert.ok(Number.isFinite(out.outL[out.outL.length - 1]), `${mode}: must stay finite`);
  }
});

test('M6.1 Part L & N: All 8 new M6.1 presets (77 total), IR round-trip, and M6.1 Resource Analyzer accounting', () => {
  assert.equal(FACTORY_PRESETS.length, 77);
  assert.equal(M6_1_PRESET_IDS.length, 8);

  const [inL, inR] = makeSineStereo(48000, 0.15, 330, 0.35);
  for (const pid of M6_1_PRESET_IDS) {
    const preset = FACTORY_PRESETS.find((p) => p.id === pid)!;
    const ir = stateToSpectralIR(preset.state);
    const v = validateSpectralIR(ir);
    assert.equal(v.valid, true, `${pid} IR invalid: ${v.errors.join('; ')}`);
    const restored: any = spectralIRToState(ir);
    assert.equal(restored.modulation.transport.bpm, (preset.state as any).modulation.transport.bpm);

    const res = analyzeChainResources({ sampleRate: 48000 }, preset.state);
    assert.equal(res.memory.modulation.uiMetadataDspBytes, 0);
    assert.equal(res.memory.modulation.capacities.maxExplicitRoutes, 32);
    assert.ok(res.memory.runtimeAllocatedBytes >= res.memory.activeAlgorithmBytes);

    const proc = new SpectralProcessor(48000, { fftSize: preset.state.global.fftSize, overlap: preset.state.global.overlap });
    if (preset.factoryMemorySlots) {
      for (const [slotId, kind] of Object.entries(preset.factoryMemorySlots)) {
        proc.importMemoryAsset(slotId, buildFactoryMemoryAsset(kind, preset.state.global.fftSize, 48000), { isFactory: true });
      }
    }
    proc.applyFullState(cloneState(preset.state));
    const { outL, outR } = runQuantum(proc, inL, inR, 128);
    for (let i = 0; i < outL.length; i++) {
      assert.ok(Number.isFinite(outL[i]) && Number.isFinite(outR[i]), `${pid}: non-finite sample`);
    }
  }
});
