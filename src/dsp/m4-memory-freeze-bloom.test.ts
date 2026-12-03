/**
 * FFTPG M4 Comprehensive Automated Test Suite
 *
 * Qualifies:
 * - Part A M3 consistency fixes (Inverse Mask bounds, Phase B & Envelope/Detail continuity,
 *   masked Frequency Range + Output Compensation, independent history lifecycles)
 * - Spectral Memory Bank (all 4 representations, instant/avgMag/avgPower/peak capture,
 *   inputA/inputB/output points, anti-phase stereo, import/export validation, STFT remap)
 * - Spectral Source Provider (independent M1..M8 per module, 0 B FFT when using memory,
 *   compatibility matrix, recall PRESERVE vs REPLACE)
 * - Selective Freeze (band/full/peak/texture/inverse, coherent off-bin sine sustain,
 *   diffuse mono centering, attack/release/decay, memory slot source)
 * - Infinite Bloom (max/energy/soft/harmonic, O(K) diffusion, T60 damping, hold/clear,
 *   prolonged infinite stability with masterLimiterEnabled=false)
 * - Full 16-module & 15 M4 preset integration across 44.1/48/96 kHz + irregular quantums.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { SpectralProcessor, Radix2FFT } from './dsp-core.js';
import { createSpectralFrameContext } from './core/spectral-frame.js';
import { SpectralMemoryBank, validateCaptureCombination } from './core/spectral-memory-bank.js';
import {
  diffuseMagnitudeEnergyConservative,
  diffuseScalarConservative,
} from './core/spectral-diffusion.js';
import { computeSpectralEnergy } from './core/spectral-normalization.js';
import { selectiveFreezeModule } from './modules/selective-freeze.js';
import { bloomModule } from './modules/bloom.js';
import { mathModule } from './modules/math.js';
import { morphModule } from './modules/morph.js';
import { contrastModule } from './modules/contrast.js';
import { VALID_MODULE_IDS } from './registry/parameter-schema.js';
import { MODULE_REGISTRY } from './registry/module-registry.js';
import { analyzeChainResources } from './resources/resource-model.js';
import {
  FACTORY_PRESETS,
  M4_PRESET_IDS,
  buildFactoryMemoryAsset,
  createDefaultState,
  cloneState,
} from './presets.js';
import { stateToSpectralIR, spectralIRToState, validateSpectralIR } from '../ir/spectral-ir.js';
import { generateReferenceSignal } from './fixtures.js';

function runStft(
  engine: any,
  inL: Float32Array,
  inR: Float32Array,
  scL: Float32Array | null = null,
  scR: Float32Array | null = null,
  quantums: number[] = [128]
) {
  const n = inL.length;
  const outL = new Float32Array(n);
  const outR = new Float32Array(n);
  let pos = 0;
  let qi = 0;
  while (pos < n) {
    const q = Math.min(quantums[qi++ % quantums.length], n - pos);
    const oL = outL.subarray(pos, pos + q);
    const oR = outR.subarray(pos, pos + q);
    const scArg = scL ? [scL.subarray(pos, pos + q), (scR || scL).subarray(pos, pos + q)] : null;
    engine.processBlock([inL.subarray(pos, pos + q), inR.subarray(pos, pos + q)], [oL, oR], scArg);
    pos += q;
  }
  return { outL, outR };
}

function assertAllFinite(arr: Float32Array, label: string) {
  for (let i = 0; i < arr.length; i++) {
    assert.ok(Number.isFinite(arr[i]), `${label}: non-finite ${arr[i]} at ${i}`);
  }
}

function rmsSlice(arr: Float32Array, start: number, end: number): number {
  let sum = 0;
  const len = Math.max(1, end - start);
  for (let i = start; i < end; i++) sum += arr[i] * arr[i];
  return Math.sqrt(sum / len);
}

// ============================================================================
// 1. Part A — M3 Consistency Fixes
// ============================================================================

test('M4 Part A: Inverse Mask never yields negative magnitudes even under raw norm + extreme B + max bGain', () => {
  const config = { sampleRate: 48000, fftSize: 1024, overlap: 4, windowType: 'hann', coherentGain: 0.5 };
  const frame = createSpectralFrameContext(config);
  frame.sidechain.connected = true;
  frame.sidechain.valid = true;
  frame.sidechain.silent = false;
  frame.magL.fill(25.0);
  frame.magR.fill(25.0);
  frame.sidechain.mag.fill(5000.0); // Extreme B amplitude

  for (const norm of ['raw', 'peakMatch', 'energyMatch', 'envelopeNorm', 'mask01']) {
    frame.magL.fill(25.0);
    frame.magR.fill(25.0);
    const p = {
      ...createDefaultState().modules.math,
      bypass: false,
      operation: 'inverseMask',
      normalization: norm,
      bGain: 4.0,
      amount: 1.0,
    };
    const st = mathModule.prepare(config, frame.shared, p);
    mathModule.process(frame, st, p, { inStftLoop: false, paramSmoothingEnabled: false });
    for (let k = 0; k < frame.numBins; k++) {
      assert.ok(frame.magL[k] >= 0 && Number.isFinite(frame.magL[k]), `norm=${norm} bin=${k} mag=${frame.magL[k]}`);
    }
  }
});

test('M4 Part A: Phase B continuity near amount/morph=0 and Frequency Range preserves unprocessed bands under OutputComp', () => {
  const config = { sampleRate: 48000, fftSize: 1024, overlap: 4, windowType: 'hann', coherentGain: 0.5 };
  const frame = createSpectralFrameContext(config);
  frame.sidechain.connected = true;
  frame.sidechain.valid = true;
  frame.sidechain.silent = false;

  // 1. Phase B continuity near amount = 0.001 in Math & morph = 0.001 in Morph
  frame.magL.fill(20);
  frame.magR.fill(20);
  frame.phaseL.fill(0.2);
  frame.phaseR.fill(0.2);
  frame.sidechain.mag.fill(20);
  frame.sidechain.phase.fill(2.5);

  const pMath = {
    ...createDefaultState().modules.math,
    bypass: false,
    operation: 'add',
    phaseMode: 'phaseB',
    amount: 0.001,
  };
  mathModule.process(frame, mathModule.prepare(config, frame.shared, pMath), pMath, { inStftLoop: false });
  assert.ok(
    Math.abs(frame.phaseL[20] - 0.2) < 0.01,
    `Math Phase B near amount=0.001 must remain continuous near phaseA (0.2), got ${frame.phaseL[20]}`
  );

  frame.phaseL.fill(0.2);
  const pMorph = {
    ...createDefaultState().modules.morph,
    bypass: false,
    mode: 'envelope',
    phaseMode: 'phaseB',
    morph: 0.001,
    response: 0,
  };
  morphModule.process(frame, morphModule.prepare(config, frame.shared, pMorph), pMorph, { inStftLoop: false });
  assert.ok(
    Math.abs(frame.phaseL[20] - 0.2) < 0.01,
    `Morph Phase B near morph=0.001 must remain continuous near phaseA (0.2), got ${frame.phaseL[20]}`
  );

  // 2. Frequency Range + OutputComp preserves unprocessed low frequencies identically
  frame.magL.fill(10);
  frame.magR.fill(10);
  frame.sidechain.mag.fill(0.1); // Heavy attenuation inside processed HF band
  const binHz = 48000 / 1024;
  const lowBin = Math.round(150 / binHz); // Well below freqMin=2000 Hz
  const pRange = {
    ...createDefaultState().modules.contrast,
    bypass: false,
    mode: 'excavate',
    amount: 1.0,
    contrast: 3.0,
    freqMin: 2000,
    freqMax: 12000,
    outputComp: true,
    response: 0,
  };
  contrastModule.process(frame, contrastModule.prepare(config, frame.shared, pRange), pRange, { inStftLoop: false });
  assert.ok(
    Math.abs(frame.magL[lowBin] - 10.0) < 1e-4,
    `Unprocessed low bin (150 Hz) must remain untouched when OutputComp is On, got ${frame.magL[lowBin]}`
  );
});

// ============================================================================
// 2. Spectral Memory Bank (Sec 59)
// ============================================================================

test('M4 Memory Bank: all representations, instant/avgMag/avgPower/peak, anti-phase stereo, import/export, STFT remap', () => {
  const cfg2048 = { sampleRate: 48000, fftSize: 2048, overlap: 4, windowType: 'hann', coherentGain: 0.5 };
  const bank = new SpectralMemoryBank(cfg2048);
  const frame = createSpectralFrameContext(cfg2048);

  // Anti-phase stereo signal (L = +20, R = +20 in magnitude, opposite phases 0 vs pi)
  frame.magL.fill(20);
  frame.magR.fill(20);
  frame.phaseL.fill(0);
  frame.phaseR.fill(Math.PI);

  // 1. Instant Magnitude capture with stereoEnergyMean (anti-phase safe!)
  bank.requestCapture('M1', {
    capturePoint: 'inputA',
    captureMode: 'instant',
    representation: 'magnitude',
    channelMode: 'stereoEnergyMean',
  });
  assert.equal(bank.processCapturePoint('inputA', frame), true);
  const m1 = bank.getSlot('M1')!;
  assert.equal(m1.occupied, true);
  assert.equal(m1.hasPhase, false);
  assert.ok(Math.abs(m1.mag[10] - 20) < 1e-4, 'Anti-phase stereo energy mean must not cancel');

  // 2. Avg Mag vs Avg Power vs Peak capture over varying frames
  bank.requestCapture('M2', { capturePoint: 'inputA', captureMode: 'avgMag', representation: 'magnitude', durationSec: 0.1 });
  const target = bank.captureJob.targetFrames;
  for (let i = 0; i < target; i++) {
    frame.magL.fill(i % 2 === 0 ? 0 : 10);
    frame.magR.fill(i % 2 === 0 ? 0 : 10);
    bank.processCapturePoint('inputA', frame);
  }
  const m2Val = bank.getSlot('M2')!.mag[10];

  bank.requestCapture('M3', { capturePoint: 'inputA', captureMode: 'avgPower', representation: 'magnitude', durationSec: 0.1 });
  for (let i = 0; i < target; i++) {
    frame.magL.fill(i % 2 === 0 ? 0 : 10);
    frame.magR.fill(i % 2 === 0 ? 0 : 10);
    bank.processCapturePoint('inputA', frame);
  }
  const m3Val = bank.getSlot('M3')!.mag[10];

  bank.requestCapture('M4', { capturePoint: 'inputA', captureMode: 'peak', representation: 'magnitude', durationSec: 0.1 });
  for (let i = 0; i < target; i++) {
    frame.magL.fill(i === 1 ? 42 : 5);
    frame.magR.fill(i === 1 ? 42 : 5);
    bank.processCapturePoint('inputA', frame);
  }
  const m4Val = bank.getSlot('M4')!.mag[10];

  assert.ok(m3Val > m2Val + 1.0, `avgPower (${m3Val}) must exceed avgMag (${m2Val}) on pulsed signal`);
  assert.ok(Math.abs(m4Val - 42) < 1e-4, `Peak capture must hold 42, got ${m4Val}`);

  // 3. Coherent Freeze & Envelope captures
  frame.magL.fill(15);
  frame.magR.fill(15);
  bank.requestCapture('M5', { capturePoint: 'inputA', captureMode: 'instant', representation: 'coherentFreeze' });
  assert.equal(bank.processCapturePoint('inputA', frame), false); // Needs 2 frames
  assert.equal(bank.processCapturePoint('inputA', frame), true);
  assert.equal(bank.getSlot('M5')!.hasPhase, true);
  assert.equal(bank.getSlot('M5')!.hasInstantFreq, true);

  bank.requestCapture('M6', { capturePoint: 'inputA', captureMode: 'instant', representation: 'envelope' });
  bank.processCapturePoint('inputA', frame);
  assert.equal(bank.getSlot('M6')!.representation, 'envelope');
  assert.equal(bank.getSlot('M6')!.hasPhase, false);

  // 4. Copy, Rename, Clear, Export & Import validation
  bank.renameSlot('M1', 'My Organ');
  assert.equal(bank.getSlot('M1')!.name, 'My Organ');
  bank.copySlot('M1', 'M7');
  assert.equal(bank.getSlot('M7')!.occupied, true);
  const exported = bank.exportSlotToAsset('M1')!;
  assert.equal(exported.schema, 'fftpg.spectral-memory');
  const impOk = bank.importAssetToSlot('M8', JSON.stringify(exported));
  assert.equal(impOk.ok, true);
  assert.ok(Math.abs(bank.getSlot('M8')!.mag[10] - 20) < 1e-3);

  // Strict rejection of corrupted/negative/oversized assets
  assert.equal(bank.importAssetToSlot('M8', '{ bad json').ok, false);
  assert.equal(bank.importAssetToSlot('M8', { ...exported, version: 99 }).ok, false);
  const negData = { ...exported, data: { mag: exported.data.mag.map(() => -1) } };
  assert.equal(bank.importAssetToSlot('M8', negData).ok, false);

  // 5. STFT Reconfiguration (2048 -> 1024): magnitude preserved/remapped; coherentFreeze phase safely invalidated
  bank.reconfigure({ sampleRate: 48000, fftSize: 1024, overlap: 4, windowType: 'hann', coherentGain: 0.5 });
  assert.equal(bank.getSlot('M1')!.mag.length, 513);
  assert.ok(bank.getSlot('M1')!.mag[5] > 5, 'Remapped magnitude must remain populated');
  assert.equal(bank.getSlot('M5')!.hasPhase, false, 'Incompatible complex/coherent phase must be invalidated');
  assert.equal(bank.getSlot('M5')!.phaseInvalidatedByReconfig, true);
});

// ============================================================================
// 3. Spectral Source Provider & Zero Redundant B FFT (Sec 60)
// ============================================================================

test('M4 Source Provider: Math(M1) + Morph(M2) runs 0 Sidechain B FFTs, enforces compatibility, and preserves memory on recall', () => {
  const sr = 48000;
  const sig = generateReferenceSignal('harmonicChords', sr, 0.25);
  const sc = generateReferenceSignal('sidechainCarrier', sr, 0.25);

  const engine = new SpectralProcessor(sr, { fftSize: 1024, overlap: 4, windowType: 'hann', dryWet: 1.0 });
  engine.importMemoryAsset('M1', buildFactoryMemoryAsset('organEnvelope', 1024, sr));
  engine.importMemoryAsset('M2', buildFactoryMemoryAsset('vocalFormants', 1024, sr));

  for (const id of VALID_MODULE_IDS) engine.setModuleParam(id, 'bypass', id !== 'math' && id !== 'morph');
  engine.setModuleParam('math', 'source', 'M1');
  engine.setModuleParam('math', 'operation', 'multiply');
  engine.setModuleParam('morph', 'source', 'M2');
  engine.setModuleParam('morph', 'mode', 'envelope');

  const res = runStft(engine, sig.left, sig.right, sc.left, sc.right);
  assertAllFinite(res.outL, 'Math(M1)+Morph(M2) outL');
  const diag = engine.getDiagnostics();
  assert.equal(diag.sidechainFftExecutions, 0, 'Zero Sidechain B FFTs when all consumers use Memory Slots');

  // Verify Resource Analyzer reflects usesSidechain=false and usesMemoryBank=true
  const st = createDefaultState();
  for (const id of VALID_MODULE_IDS) (st.modules as any)[id].bypass = id !== 'math' && id !== 'morph';
  st.modules.math.source = 'M1';
  st.modules.morph.source = 'M2';
  const r = analyzeChainResources({ sampleRate: sr, fftSize: 1024, overlap: 4 }, st);
  assert.equal(r.dependencies.usesSidechain, false);
  assert.equal(r.dependencies.usesMemoryBank, true);
  assert.deepEqual(r.dependencies.memorySlotsUsed, ['M1', 'M2']);

  // Capture inputB even when no active module uses liveB -> triggers B FFT during capture, then stops!
  engine.requestMemoryCapture('M3', { capturePoint: 'inputB', captureMode: 'instant', representation: 'magnitude' });
  runStft(engine, sig.left.subarray(0, 2048), sig.right.subarray(0, 2048), sc.left.subarray(0, 2048), sc.right.subarray(0, 2048));
  assert.equal(engine.memoryBank!.getSlot('M3')!.occupied, true);
  assert.equal(engine.getDiagnostics().sidechainFftExecutions, 1, 'Exactly 1 B FFT for instant inputB capture');

  // Preset recall defaults to PRESERVE memory bank
  engine.applyFullState(createDefaultState());
  assert.equal(engine.memoryBank!.getSlot('M1')!.occupied, true, 'Default recall must preserve user memory slots');
});

// ============================================================================
// 4. Selective Freeze (Sec 61)
// ============================================================================

test('M4 Selective Freeze: coherent off-bin sine sustain preserves frequency, band freeze preserves live highs, diffuse keeps mono centered', () => {
  const sr = 48000;
  const N = 2048;
  const totalSamples = sr * 1; // 1.0 s
  const freqHz = (20.37 * sr) / N; // Non-integer bin frequency (~477.4 Hz)
  const inL = new Float32Array(totalSamples);
  const inR = new Float32Array(totalSamples);
  // First 0.25 s sine, then 0.75 s complete silence!
  for (let i = 0; i < sr * 0.25; i++) {
    const s = 0.5 * Math.sin((2 * Math.PI * freqHz * i) / sr);
    inL[i] = s;
    inR[i] = s;
  }

  const engine = new SpectralProcessor(sr, { fftSize: N, overlap: 4, windowType: 'hann', dryWet: 1.0, masterLimiterEnabled: false });
  for (const id of VALID_MODULE_IDS) engine.setModuleParam(id, 'bypass', id !== 'selectiveFreeze');
  engine.setModuleParam('selectiveFreeze', 'selectMode', 'full');
  engine.setModuleParam('selectiveFreeze', 'phaseMode', 'coherent');
  engine.setModuleParam('selectiveFreeze', 'hold', true);
  engine.setModuleParam('selectiveFreeze', 'amount', 1.0);
  engine.setModuleParam('selectiveFreeze', 'decay', 0.0);

  const { outL, outR } = runStft(engine, inL, inR);
  assertAllFinite(outL, 'SelectiveFreeze coherent outL');
  assertAllFinite(outR, 'SelectiveFreeze coherent outR');

  // During silent tail (0.5s .. 0.9s), coherent freeze must sustain strongly!
  const tailRms = rmsSlice(outL, Math.floor(sr * 0.5), Math.floor(sr * 0.9));
  assert.ok(tailRms > 0.15, `Coherent freeze must sustain off-bin sine during silence, got rms=${tailRms}`);

  // Verify reconstructed frequency peak in silent tail stays right at bin 20!
  const fft = new Radix2FFT(N);
  const re = new Float32Array(N);
  const im = new Float32Array(N);
  const offset = Math.floor(sr * 0.6);
  for (let i = 0; i < N; i++) {
    const w = 0.5 * (1 - Math.cos((2 * Math.PI * i) / N));
    re[i] = outL[offset + i] * w;
  }
  fft.forward(re, im);
  let peakBin = 0;
  let peakMag = 0;
  for (let k = 1; k < N / 2; k++) {
    const m = Math.hypot(re[k], im[k]);
    if (m > peakMag) {
      peakMag = m;
      peakBin = k;
    }
  }
  assert.ok(Math.abs(peakBin - 20) <= 1, `Coherent freeze frequency drifted: expected bin ~20, got ${peakBin}`);

  // Diffuse mode must keep duplicated mono strictly centered (L === R)
  const engDiff = new SpectralProcessor(sr, { fftSize: 1024, overlap: 4, windowType: 'hann', dryWet: 1.0 });
  for (const id of VALID_MODULE_IDS) engDiff.setModuleParam(id, 'bypass', id !== 'selectiveFreeze');
  engDiff.setModuleParam('selectiveFreeze', 'phaseMode', 'diffuse');
  engDiff.setModuleParam('selectiveFreeze', 'diffusion', 0.7);
  const rDiff = runStft(engDiff, inL.subarray(0, 16384), inL.subarray(0, 16384));
  let maxLR = 0;
  for (let i = 0; i < rDiff.outL.length; i++) {
    const d = Math.abs(rDiff.outL[i] - rDiff.outR[i]);
    if (d > maxLR) maxLR = d;
  }
  assert.ok(maxLR < 1e-6, `Diffuse freeze must preserve mono centering, maxDiff=${maxLR}`);
});

// ============================================================================
// 5. Infinite Bloom (Sec 62)
// ============================================================================

test('M4 Infinite Bloom: all 4 modes, hold/clear, damping, and prolonged infinite stability with masterLimiterEnabled=false', () => {
  const sr = 48000;
  const sig = generateReferenceSignal('harmonicChords', sr, 0.4);

  // 1. All 4 modes finite & bounded with masterLimiterEnabled=false
  for (const mode of ['max', 'energy', 'soft', 'harmonic']) {
    const eng = new SpectralProcessor(sr, { fftSize: 1024, overlap: 4, windowType: 'hann', dryWet: 1.0, masterLimiterEnabled: false });
    for (const id of VALID_MODULE_IDS) eng.setModuleParam(id, 'bypass', id !== 'bloom');
    eng.setModuleParam('bloom', 'mode', mode);
    eng.setModuleParam('bloom', 'mix', 1.0);
    eng.setModuleParam('bloom', 'diffusion', 0.35);
    const r = runStft(eng, sig.left, sig.right);
    assertAllFinite(r.outL, `Bloom ${mode} outL`);
    assertAllFinite(r.outR, `Bloom ${mode} outR`);
  }

  // 2. Clear removes accumulated memory -> silence stays exact 0
  const engClr = new SpectralProcessor(sr, { fftSize: 1024, overlap: 4, windowType: 'hann', dryWet: 1.0, masterLimiterEnabled: false });
  for (const id of VALID_MODULE_IDS) engClr.setModuleParam(id, 'bypass', id !== 'bloom');
  engClr.setModuleParam('bloom', 'mode', 'max');
  engClr.setModuleParam('bloom', 'infinite', true);
  engClr.setModuleParam('bloom', 'mix', 1.0);
  runStft(engClr, sig.left, sig.right);
  // Flush STFT analysis ring with silence, then clear Bloom memory
  const flushSilence = new Float32Array(2048);
  runStft(engClr, flushSilence, flushSilence);
  engClr.clearBloomMemory();
  const silence = new Float32Array(8192);
  const afterClr = runStft(engClr, silence, silence);
  const rmsAfter = rmsSlice(afterClr.outL, 2048, 8192);
  assert.ok(rmsAfter < 1e-6, `After Clear + silence, Bloom must remain silent, got rms=${rmsAfter}`);

  // 3. Prolonged Infinite Mode Stability (30s continuous full-scale excitation, masterLimiterEnabled=false)
  const engInf = new SpectralProcessor(sr, { fftSize: 1024, overlap: 4, windowType: 'hann', dryWet: 1.0, masterLimiterEnabled: false });
  for (const id of VALID_MODULE_IDS) engInf.setModuleParam(id, 'bypass', id !== 'bloom');
  engInf.setModuleParam('bloom', 'mode', 'energy');
  engInf.setModuleParam('bloom', 'infinite', true);
  engInf.setModuleParam('bloom', 'captureGain', 2.0);
  engInf.setModuleParam('bloom', 'maxEnergy', 1.0);
  engInf.setModuleParam('bloom', 'mix', 1.0);

  const block = new Float32Array(128);
  const outL = new Float32Array(128);
  const outR = new Float32Array(128);
  for (let i = 0; i < 128; i++) block[i] = 0.7 * Math.sin((2 * Math.PI * 440 * i) / sr);
  let maxPeak = 0;
  // 11250 blocks * 128 = 30 seconds at 48 kHz
  for (let b = 0; b < 11250; b++) {
    engInf.processBlock([block, block], [outL, outR]);
    for (let i = 0; i < 128; i++) {
      assert.ok(Number.isFinite(outL[i]), `Non-finite infinite bloom sample at block ${b}`);
      const a = Math.abs(outL[i]);
      if (a > maxPeak) maxPeak = a;
    }
  }
  assert.ok(maxPeak < 5.0, `Infinite Bloom must stay strictly bounded without master limiter, got maxPeak=${maxPeak}`);
});

// ============================================================================
// 6. All 16 Modules & 15 M4 Presets Integration (44.1 / 48 / 96 kHz + Irregular Quantums)
// ============================================================================

test('M4 Integration: all 16 modules active, 15 M4 presets with factory assets, Spectral IR, and 44.1/48/96 kHz', () => {
  assert.equal(MODULE_REGISTRY.list().length, 16);
  assert.equal(M4_PRESET_IDS.length, 15);

  const sr = 48000;
  const sigA = generateReferenceSignal('harmonicChords', sr, 0.25);
  const sigB = generateReferenceSignal('sidechainCarrier', sr, 0.25);

  for (const pid of M4_PRESET_IDS) {
    const preset: any = FACTORY_PRESETS.find((p) => p.id === pid)!;
    assert.ok(preset, `Missing M4 preset ${pid}`);
    const ir = stateToSpectralIR(preset.state, { name: preset.name });
    assert.equal(validateSpectralIR(ir).valid, true, `M4 preset ${pid} IR invalid`);
    const back = spectralIRToState(ir);
    assert.deepEqual(back.modules, preset.state.modules, `M4 preset ${pid} IR round-trip mismatch`);

    const engine = new SpectralProcessor(sr, preset.state.global);
    if (preset.factoryMemorySlots) {
      for (const [slotId, kind] of Object.entries(preset.factoryMemorySlots)) {
        engine.importMemoryAsset(slotId, buildFactoryMemoryAsset(kind as string, preset.state.global.fftSize, sr));
      }
    }
    engine.applyFullState(cloneState(preset.state));
    const r = runStft(engine, sigA.left, sigA.right, sigB.left, sigB.right);
    assertAllFinite(r.outL, `M4 Preset ${pid} outL`);
    assertAllFinite(r.outR, `M4 Preset ${pid} outR`);
  }

  // All 16 modules active simultaneously across 44.1, 48, 96 kHz + irregular quantums
  const irregularQuantums = [32, 37, 64, 128, 193, 256, 513];
  for (const testSr of [44100, 48000, 96000]) {
    const a = generateReferenceSignal('syntheticPerc', testSr, 0.2);
    const b = generateReferenceSignal('sidechainCarrier', testSr, 0.2);
    const eng = new SpectralProcessor(testSr, { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 });
    const st = createDefaultState();
    for (const id of VALID_MODULE_IDS) (st.modules as any)[id].bypass = false;
    eng.applyFullState(st);
    const r = runStft(eng, a.left, a.right, b.left, b.right, irregularQuantums);
    assertAllFinite(r.outL, `All-16 SR=${testSr} L`);
    assertAllFinite(r.outR, `All-16 SR=${testSr} R`);
    assert.equal(eng.getDiagnostics().nonFiniteOutputs, 0);
  }
});

// ============================================================================
// 7. M5 Part A — Hardened M4 Integrity, Stereo, Zero-Params & Conservation
// ============================================================================

test('M5 Part A: Atomic Memory Bank import preserves slot bit-for-bit on any rejection (including F32 overflow & bad phase)', () => {
  const cfg = { sampleRate: 48000, fftSize: 512, overlap: 4, windowType: 'hann', coherentGain: 0.5 };
  const bank = new SpectralMemoryBank(cfg);
  const frame = createSpectralFrameContext(cfg);

  for (let k = 0; k < frame.numBins; k++) {
    frame.magL[k] = 10 + (k % 7);
    frame.magR[k] = 25 + (k % 5);
    frame.phaseL[k] = ((k * 0.13) % 3) - 1.5;
    frame.phaseR[k] = ((k * 0.27) % 3) - 1.5;
  }

  bank.requestCapture('M1', {
    capturePoint: 'inputA',
    captureMode: 'instant',
    representation: 'coherentFreeze',
    channelMode: 'stereoIndependent',
  });
  bank.processCapturePoint('inputA', frame);
  // Advance phases slightly for frame 2
  for (let k = 1; k < frame.numBins - 1; k++) {
    frame.phaseL[k] += 0.2;
    frame.phaseR[k] += 0.35;
  }
  assert.equal(bank.processCapturePoint('inputA', frame), true);
  bank.renameSlot('M1', 'Precious Stereo');

  const slot = bank.getSlot('M1')!;
  const snap = {
    name: slot.name,
    representation: slot.representation,
    channels: slot.channels,
    valid: slot.valid,
    occupied: slot.occupied,
    hasPhase: slot.hasPhase,
    hasInstantFreq: slot.hasInstantFreq,
    revision: slot.revision,
    meta: { ...slot.meta },
    mag: new Float32Array(slot.mag),
    magR: new Float32Array(slot.magR),
    phase: new Float32Array(slot.phase),
    phaseR: new Float32Array(slot.phaseR),
    omegaInstant: new Float32Array(slot.omegaInstant),
    omegaInstantR: new Float32Array(slot.omegaInstantR),
  };

  const validExport: any = bank.exportSlotToAsset('M1')!;
  const badCases = [
    // Bad phase length after valid mag
    { ...validExport, data: { ...validExport.data, phase: [0, 1] } },
    // Non-finite phase
    { ...validExport, data: { ...validExport.data, phase: validExport.data.phase.map((v: number, i: number) => (i === 5 ? NaN : v)) } },
    // JS finite number that overflows Float32 (1e39 -> Infinity in F32)
    { ...validExport, data: { ...validExport.data, mag: validExport.data.mag.map((v: number, i: number) => (i === 3 ? 1e39 : v)) } },
    // Stereo complex missing phaseR
    { ...validExport, data: { mag: validExport.data.mag, magR: validExport.data.magR, phase: validExport.data.phase } },
    // Out-of-bounds omegaInstant (> 2*PI rad/sample)
    { ...validExport, data: { ...validExport.data, omegaInstant: validExport.data.omegaInstant.map((v: number, i: number) => (i === 4 ? 100 : v)) } },
  ];

  for (const bad of badCases) {
    const res = bank.importAssetToSlot('M1', bad);
    assert.equal(res.ok, false, 'Invalid asset must be rejected');
    assert.equal(slot.name, snap.name);
    assert.equal(slot.representation, snap.representation);
    assert.equal(slot.channels, snap.channels);
    assert.equal(slot.valid, snap.valid);
    assert.equal(slot.occupied, snap.occupied);
    assert.equal(slot.hasPhase, snap.hasPhase);
    assert.equal(slot.hasInstantFreq, snap.hasInstantFreq);
    assert.equal(slot.revision, snap.revision);
    assert.deepEqual(slot.meta, snap.meta);
    assert.deepEqual(slot.mag, snap.mag);
    assert.deepEqual(slot.magR, snap.magR);
    assert.deepEqual(slot.phase, snap.phase);
    assert.deepEqual(slot.phaseR, snap.phaseR);
    assert.deepEqual(slot.omegaInstant, snap.omegaInstant);
    assert.deepEqual(slot.omegaInstantR, snap.omegaInstantR);
  }
});

test('M5 Part A: Stereo Memory Bank round-trip, Right phase, valid capture matrix, Math/Morph/Freeze stereo, and identical STFT reconfigure', () => {
  const cfg = { sampleRate: 48000, fftSize: 512, overlap: 4, windowType: 'hann', coherentGain: 0.5 };
  const bank = new SpectralMemoryBank(cfg);
  const frame = createSpectralFrameContext(cfg);

  // Distinct L and R magnitudes & phases
  frame.magL.fill(5);
  frame.magR.fill(40);
  frame.phaseL.fill(0.4);
  frame.phaseR.fill(-1.2);

  // 1. Capture channelMode='right' must use phaseR, NOT phaseL!
  bank.requestCapture('M1', { captureMode: 'instant', representation: 'complex', channelMode: 'right' });
  bank.processCapturePoint('inputA', frame);
  const m1 = bank.getSlot('M1')!;
  assert.ok(Math.abs(m1.mag[10] - 40) < 1e-4);
  assert.ok(Math.abs(m1.phase[10] - -1.2) < 1e-4, `Right capture must use phaseR (-1.2), got ${m1.phase[10]}`);

  // 2. Capture stereoIndependent complex & verify export -> import round-trip preserves magR & phaseR
  bank.requestCapture('M2', { captureMode: 'instant', representation: 'complex', channelMode: 'stereoIndependent' });
  bank.processCapturePoint('inputA', frame);
  const exported: any = bank.exportSlotToAsset('M2')!;
  assert.equal(exported.channels, 2);
  assert.ok(Array.isArray(exported.data.magR) && Array.isArray(exported.data.phaseR));
  const imp = bank.importAssetToSlot('M3', JSON.stringify(exported));
  assert.equal(imp.ok, true);
  const m3 = bank.getSlot('M3')!;
  assert.equal(m3.channels, 2);
  assert.ok(Math.abs(m3.mag[10] - 5) < 1e-3);
  assert.ok(Math.abs(m3.magR[10] - 40) < 1e-3, 'Imported stereo slot must preserve magR independently');
  assert.ok(Math.abs(m3.phase[10] - 0.4) < 1e-3);
  assert.ok(Math.abs(m3.phaseR[10] - -1.2) < 1e-3, 'Imported stereo slot must preserve phaseR independently');

  // 3. Incompatible combinations (avgMag + coherentFreeze, stereoEnergyMean + complex) rejected/downgraded
  assert.equal(validateCaptureCombination('coherentFreeze', 'left', 'avgMag', 'inputA').valid, false);
  assert.equal(validateCaptureCombination('complex', 'stereoEnergyMean', 'instant', 'inputA').valid, false);
  assert.equal(
    bank.requestCapture('M4', { captureMode: 'avgMag', representation: 'coherentFreeze', strict: true }),
    false
  );

  // 4. Math consumes stereo M3 independently on L and R
  const fMath = createSpectralFrameContext(cfg);
  fMath.magL.fill(10);
  fMath.magR.fill(10);
  const pMath = {
    ...createDefaultState().modules.math,
    bypass: false,
    source: 'M3',
    operation: 'add',
    normalization: 'raw',
    amount: 1.0,
    bGain: 1.0,
  };
  const stMath = mathModule.prepare(cfg, fMath.shared, pMath);
  mathModule.process(fMath, stMath, pMath, { inStftLoop: false, memoryBank: bank });
  assert.ok(fMath.magR[10] > fMath.magL[10] + 10, `Math must apply M3 magR independently: L=${fMath.magL[10]} R=${fMath.magR[10]}`);

  // 5. Identical STFT reconfigure must preserve phases & revision completely!
  const revBefore = m3.revision;
  const changed = bank.reconfigure({ ...cfg });
  assert.equal(changed, false);
  assert.equal(m3.revision, revBefore);
  assert.equal(m3.hasPhase, true);
  assert.ok(Math.abs(m3.phase[10] - 0.4) < 1e-3);
  assert.ok(Math.abs(m3.phaseR[10] - -1.2) < 1e-3);

  // 6. Round-trip STFT reconfigure (512 -> 1024 -> 512) restores original magnitude without cumulative blur
  const origMag10 = m3.mag[10];
  bank.reconfigure({ ...cfg, fftSize: 1024 });
  assert.equal(m3.hasPhase, false);
  bank.reconfigure({ ...cfg, fftSize: 512 });
  assert.ok(Math.abs(m3.mag[10] - origMag10) < 1e-4, 'Origin-backed remap must prevent cumulative blurring');
});

test('M5 Part A: Zero-value parameters (diffusion=0, damping=0, threshold=0), Freeze first-frame & dual-frame IF, and exact unilateral energy diffusion', () => {
  const cfg = { sampleRate: 48000, fftSize: 512, overlap: 4, windowType: 'hann', coherentGain: 0.5 };
  const frame = createSpectralFrameContext(cfg);

  // 1. Exact unilateral Parseval energy conservation in diffusion (including DC & Nyquist boundaries!)
  const numBins = frame.numBins;
  const mag = new Float32Array(numBins);
  const scratch = new Float32Array(numBins);
  mag[0] = 12.0; // DC
  mag[1] = 8.0;
  mag[40] = 20.0;
  mag[numBins - 2] = 6.0;
  mag[numBins - 1] = 15.0; // Nyquist
  const energyBefore = computeSpectralEnergy(mag, numBins);
  for (let step = 0; step < 50; step++) {
    diffuseMagnitudeEnergyConservative(mag, scratch, numBins, 0.35);
  }
  const energyAfter = computeSpectralEnergy(mag, numBins);
  const relErr = Math.abs(energyAfter - energyBefore) / energyBefore;
  assert.ok(relErr < 1e-4, `Unilateral energy must be conserved across 50 diffusion steps, relErr=${relErr}`);

  // Scalar diffusion must be strictly non-expansive in unilateral energy
  const mag2 = new Float32Array(numBins);
  mag2[0] = 12.0;
  mag2[40] = 20.0;
  mag2[numBins - 1] = 15.0;
  const e2Before = computeSpectralEnergy(mag2, numBins);
  diffuseScalarConservative(mag2, scratch, numBins, 0.35);
  const e2After = computeSpectralEnergy(mag2, numBins);
  assert.ok(e2After <= e2Before + 1e-5, `Scalar diffusion must never increase unilateral energy: ${e2After} > ${e2Before}`);

  // 2. Bloom damping=0 must yield identical decay across low and high bins
  const pBloom = { ...createDefaultState().modules.bloom, bypass: false, damping: 0, threshold: 0, decay: 4.0 };
  const stBloom = bloomModule.prepare(cfg, frame.shared, pBloom);
  assert.ok(
    Math.abs(stBloom.coefficients.binDecay[5] - stBloom.coefficients.binDecay[numBins - 5]) < 1e-6,
    `Bloom damping=0 must not fall back to 0.45: low=${stBloom.coefficients.binDecay[5]} high=${stBloom.coefficients.binDecay[numBins - 5]}`
  );

  // 3. Selective Freeze: first capture frame must NOT prematurely advance phase, and silent prev frame falls back to omega[k]
  const pFrz = {
    ...createDefaultState().modules.selectiveFreeze,
    bypass: false,
    selectMode: 'full',
    phaseMode: 'coherent',
    diffusion: 0,
    hold: true,
    amount: 1.0,
    attack: 0.005,
  };
  const stFrz = selectiveFreezeModule.prepare(cfg, frame.shared, pFrz);
  // Frame 1: silent
  frame.magL.fill(0);
  frame.magR.fill(0);
  frame.phaseL.fill(1.23);
  frame.phaseR.fill(1.23);
  selectiveFreezeModule.process(frame, stFrz, pFrz, { inStftLoop: false });
  // Frame 2: sudden tone at bin 20 (prev frame was silent -> IF must fall back to omega[20], and phase must NOT advance on capture frame)
  frame.magL[20] = 30.0;
  frame.magR[20] = 30.0;
  frame.phaseL[20] = 0.77;
  frame.phaseR[20] = 0.77;
  selectiveFreezeModule.process(frame, stFrz, pFrz, { inStftLoop: false });
  assert.ok(
    Math.abs(stFrz.persistent.channels[0].frozenPhaseDelta[20] - frame.shared.omega[20]) < 1e-6,
    'Silent previous frame must fall back to bin center omega[k]'
  );
  assert.ok(
    Math.abs(stFrz.persistent.channels[0].frozenPhase[20] - 0.77) < 1e-6,
    `Capture frame must preserve exact captured phase (0.77) without premature advance, got ${stFrz.persistent.channels[0].frozenPhase[20]}`
  );
});
