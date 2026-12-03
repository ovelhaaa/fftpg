/**
 * FFTPG M2 Test Suite — Backend-Independent Spectral IR, Deterministic Serialization & Migrations
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SPECTRAL_IR_KIND,
  SPECTRAL_IR_SCHEMA_VERSION,
  stateToSpectralIR,
  spectralIRToState,
  serializeSpectralIR,
  deserializeSpectralIR,
  validateSpectralIR,
  inspectSpectralIRDependencies,
} from './spectral-ir.js';
import {
  legacyPresetToSpectralIR,
  spectralIRToLegacyPreset,
  runtimeStateToSpectralIR,
  spectralIRToRuntimeState,
} from './migrations.js';
import { FACTORY_PRESETS, LEGACY_M2_PRESET_IDS, createDefaultState, cloneState } from '../dsp/presets.js';

test('M2/M3/M4/M5/M6/M6.1 IR: Lossless round-trip across all factory presets (12 M2 + 16 M3 + 15 M4 + 18 M5 + 8 M6 + 8 M6.1 = 77)', () => {
  assert.equal(LEGACY_M2_PRESET_IDS.length, 12);
  assert.equal(FACTORY_PRESETS.length, 77);

  for (const preset of FACTORY_PRESETS) {
    const ir1 = legacyPresetToSpectralIR(preset);
    const validation = validateSpectralIR(ir1);
    assert.equal(validation.valid, true, `${preset.id}: IR invalid: ${validation.errors.join('; ')}`);
    assert.equal(ir1.kind, SPECTRAL_IR_KIND);
    assert.equal(ir1.schemaVersion, SPECTRAL_IR_SCHEMA_VERSION);
    assert.equal(ir1.chain.length, 19);

    const restoredState = spectralIRToRuntimeState(ir1);
    assert.deepEqual(restoredState.global, preset.state.global, `${preset.id}: global mismatch`);
    assert.deepEqual(restoredState.chainOrder, preset.state.chainOrder, `${preset.id}: chainOrder mismatch`);
    assert.deepEqual(restoredState.modules, preset.state.modules, `${preset.id}: modules mismatch`);

    const ir2 = runtimeStateToSpectralIR(restoredState, {
      name: preset.name,
      description: preset.description,
    });
    assert.equal(
      serializeSpectralIR(ir1),
      serializeSpectralIR(ir2),
      `${preset.id}: second IR serialization drifted`
    );

    const legacyBack = spectralIRToLegacyPreset(ir1);
    assert.deepEqual(legacyBack.modules, preset.state.modules);
  }
});

test('M2 IR: Deterministic canonical JSON serialization regardless of object key insertion order', () => {
  const st = cloneState(FACTORY_PRESETS[0].state);
  const irA = stateToSpectralIR(st);

  // Reconstruct the exact same IR with reversed top-level & nested key order
  const irB: any = {};
  for (const k of Object.keys(irA).reverse()) {
    irB[k] = (irA as any)[k];
  }
  irB.stft = {
    windowType: irA.stft.windowType,
    overlap: irA.stft.overlap,
    fftSize: irA.stft.fftSize,
  };
  irB.chain = irA.chain.map((node) => {
    const revParams: Record<string, any> = {};
    for (const pk of Object.keys(node.parameters).reverse()) {
      revParams[pk] = node.parameters[pk];
    }
    return { parameters: revParams, enabled: node.enabled, id: node.id };
  });

  const jsonA = serializeSpectralIR(irA);
  const jsonB = serializeSpectralIR(irB);
  assert.equal(jsonA, jsonB, 'Canonical JSON must be byte-identical regardless of key order');

  const reparsed = deserializeSpectralIR(jsonA);
  assert.deepEqual(reparsed, irA);
});

test('M2 IR: Legacy v1 (6-module) and intermediate (10-module) presets migrate cleanly to valid Spectral IR', () => {
  const v1SixModulePreset = {
    presetName: 'Legacy V1 Six Mod',
    global: { fftSize: 1024, overlap: 4, windowType: 'hann', dryWet: 0.8 },
    chainOrder: ['filter', 'blur', 'delay', 'pitch', 'tracer', 'phase'],
    modules: {
      filter: { bypass: false, curveDb: new Array(64).fill(-3) },
      blur: { bypass: false, attack: 0.2, release: 0.9, freeze: false, phaseMode: 'random' },
      delay: { bypass: true, curve: new Array(64).fill(0.25), feedback: 0.5, spread: 0, mix: 0.5 },
      pitch: { bypass: true, pitchSemitones: 0, freqShiftHz: 0, phaseLock: true },
      tracer: { bypass: true, topN: 24, invert: false, contrast: 0 },
      phase: { bypass: true, jitter: 0, crush: 0, zeroPhase: false },
    },
  };

  const ir = legacyPresetToSpectralIR(JSON.stringify(v1SixModulePreset));
  assert.equal(validateSpectralIR(ir).valid, true);
  assert.equal(ir.stft.fftSize, 1024);
  assert.equal(ir.chain.length, 19);
  // Missing v2 & M3 modules default to bypassed (enabled: false)
  const quantNode = ir.chain.find((n) => n.id === 'quantizer');
  const warpNode = ir.chain.find((n) => n.id === 'warp');
  const vocNode = ir.chain.find((n) => n.id === 'vocoder');
  const mathNode = ir.chain.find((n) => n.id === 'math');
  const morphNode = ir.chain.find((n) => n.id === 'morph');
  const contrastNode = ir.chain.find((n) => n.id === 'contrast');
  assert.equal(quantNode?.enabled, false);
  assert.equal(warpNode?.enabled, false);
  assert.equal(vocNode?.enabled, false);
  assert.equal(mathNode?.enabled, false);
  assert.equal(morphNode?.enabled, false);
  assert.equal(contrastNode?.enabled, false);
  assert.equal(ir.routing.usesSidechain, false);

  // Active vocoder marks usesSidechain = true
  const vocPreset = FACTORY_PRESETS.find((p) => p.id === 'daft-colono-classic')!;
  const vocIr = legacyPresetToSpectralIR(vocPreset);
  assert.equal(vocIr.routing.usesSidechain, true);
  assert.deepEqual(vocIr.routing.inputs, ['mainStereo', 'sidechain']);
  const deps = inspectSpectralIRDependencies(vocIr);
  assert.equal(deps.usesSidechain, true);
  assert.ok(deps.activeModules.includes('vocoder'));
});

test('M2 IR: Validator strictly rejects corrupted, unknown-version, temporal-state, and hardware-specific IRs', () => {
  const validIr = stateToSpectralIR(createDefaultState());

  // 1. Unknown schemaVersion
  const badVer = structuredClone(validIr);
  (badVer as any).schemaVersion = 99;
  assert.equal(validateSpectralIR(badVer).valid, false);

  // 2. Unknown module ID
  const badMod = structuredClone(validIr);
  badMod.chain[0].id = 'nonexistent_fx';
  assert.equal(validateSpectralIR(badMod).valid, false);

  // 3. Out-of-bounds parameter (delay.feedback > 0.92)
  const badParam = structuredClone(validIr);
  const delayNode = badParam.chain.find((n) => n.id === 'delay')!;
  delayNode.parameters.feedback = 0.99;
  assert.equal(validateSpectralIR(badParam).valid, false);

  // 4. Non-finite number
  const nanIr = structuredClone(validIr);
  nanIr.global.dryWet = Number.NaN;
  assert.equal(validateSpectralIR(nanIr).valid, false);

  // 5. Wrong curve length
  const badCurve = structuredClone(validIr);
  const filterNode = badCurve.chain.find((n) => n.id === 'filter')!;
  filterNode.parameters.curveDb = [0, 0, 0];
  assert.equal(validateSpectralIR(badCurve).valid, false);

  // 6. Internal temporal DSP state forbidden
  const tempStateIr: any = structuredClone(validIr);
  tempStateIr.chain[0].delayReBuf = [0, 0, 0];
  const tempRes = validateSpectralIR(tempStateIr);
  assert.equal(tempRes.valid, false);
  assert.ok(tempRes.errors.some((e) => e.includes('temporal DSP state')));

  // 7. Hardware / MCU / ARM cycle fields forbidden
  const hwIr: any = structuredClone(validIr);
  hwIr.metadata.targetMcu = 'STM32H7';
  const hwRes = validateSpectralIR(hwIr);
  assert.equal(hwRes.valid, false);
  assert.ok(hwRes.errors.some((e) => e.includes('hardware/MCU')));

  // 8. Functions / TypedArrays forbidden
  const fnIr: any = structuredClone(validIr);
  fnIr.metadata.cb = () => {};
  assert.equal(validateSpectralIR(fnIr).valid, false);

  const taIr: any = structuredClone(validIr);
  taIr.chain.find((n: any) => n.id === 'filter').parameters.curveDb = new Float32Array(64);
  assert.equal(validateSpectralIR(taIr).valid, false);

  // 9. deserializeSpectralIR rejects invalid JSON / invalid schema
  assert.throws(() => deserializeSpectralIR('{ broken'));
  assert.throws(() => deserializeSpectralIR(JSON.stringify(badVer)));
});
