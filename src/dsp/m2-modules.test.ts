/**
 * FFTPG M2 Test Suite — Modular DSP Contract, Registry, State Separation & Template (M2 Sec 29 & 30)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { MODULE_REGISTRY, getAllRegisteredModules } from './registry/module-registry.js';
import {
  LEGACY_M2_MODULE_IDS,
  VALID_MODULE_IDS,
  MODULE_PARAM_SPECS,
  createDefaultModuleParams,
} from './registry/parameter-schema.js';
import { createSpectralFrameContext } from './core/spectral-frame.js';
import { createWindowPair } from './core/windows.js';
import { MODULE_IDS, MODULE_META, createDefaultState } from './presets.js';
import { templateModule } from './modules/_template.js';

function createTestContext(fftSize = 1024, overlap = 4, sampleRate = 48000) {
  const { coherentGain } = createWindowPair(fftSize, overlap, 'hann');
  const config = { sampleRate, fftSize, overlap, windowType: 'hann', coherentGain };
  const frame = createSpectralFrameContext(config);
  const hopSec = (fftSize / overlap) / sampleRate;
  const ctx = {
    frameSmoothAlpha: Math.exp(-hopSec / 0.018),
    panSmoothAlpha: Math.exp(-hopSec / 0.025),
    paramSmoothingEnabled: true,
    diagnostics: { spectralLimitEvents: 0 },
  };
  return { config, frame, ctx };
}

test('M2/M3/M4: MODULE_REGISTRY contains all 11 legacy + 3 M3 + 2 M4 modules (16 total) and aligns with PARAM_SPECS and presets', () => {
  const mods = getAllRegisteredModules();
  assert.equal(mods.length, 19);
  assert.equal(LEGACY_M2_MODULE_IDS.length, 11);
  for (const legacyId of LEGACY_M2_MODULE_IDS) {
    assert.equal(MODULE_REGISTRY.has(legacyId), true, `Legacy M2 module missing: ${legacyId}`);
  }
  assert.deepEqual(MODULE_REGISTRY.listIds(), VALID_MODULE_IDS);
  assert.deepEqual(MODULE_IDS, VALID_MODULE_IDS);

  const defState = createDefaultState();
  const paramSpecsById = MODULE_PARAM_SPECS as Record<string, any>;
  const metaById = MODULE_META as Record<string, any>;
  for (const id of VALID_MODULE_IDS) {
    assert.equal(MODULE_REGISTRY.has(id), true, `Registry missing ${id}`);
    assert.ok(paramSpecsById[id], `PARAM_SPECS missing ${id}`);
    assert.ok(metaById[id], `MODULE_META missing ${id}`);
    assert.ok(defState.modules[id], `Default state missing ${id}`);

    const mod: any = MODULE_REGISTRY.get(id);
    assert.equal(mod.descriptor.id, id);
    assert.equal(mod.descriptor.parameters, paramSpecsById[id]);
    assert.equal(typeof mod.prepare, 'function');
    assert.equal(typeof mod.reset, 'function');
    assert.equal(typeof mod.updateParameters, 'function');
    assert.equal(typeof mod.process, 'function');
    assert.equal(typeof mod.processBypass, 'function');
    assert.equal(typeof mod.estimateResources, 'function');
  }
});

test('M2: All 11 modules execute standalone with explicit persistent/scratch/coefficients separation and zero NaN', () => {
  const { config, frame, ctx } = createTestContext(1024, 4, 48000);
  const numBins = frame.numBins;

  for (const mod of getAllRegisteredModules() as any[]) {
    const id = mod.descriptor.id;
    const params = createDefaultModuleParams(id, { typedArrays: true })!;
    params.bypass = false;

    const state = mod.prepare(config, frame.shared, params);
    assert.ok(state && typeof state === 'object', `${id}: prepare must return state object`);
    assert.ok(state.persistent && typeof state.persistent === 'object', `${id}: state.persistent required`);
    assert.ok(state.scratch && typeof state.scratch === 'object', `${id}: state.scratch required`);
    assert.ok(state.coefficients && typeof state.coefficients === 'object', `${id}: state.coefficients required`);

    // Seed synthetic polar frame + sidechain frame
    for (let k = 0; k < numBins; k++) {
      frame.magL[k] = k === 12 ? 0.5 : 0.01;
      frame.phaseL[k] = (k * 0.17) % Math.PI;
      frame.magR[k] = k === 12 ? 0.45 : 0.01;
      frame.phaseR[k] = (k * 0.13) % Math.PI;
      frame.sidechain.mag[k] = k === 16 ? 0.4 : 0.02;
      frame.sidechain.phase[k] = (k * 0.09) % Math.PI;
    }
    frame.sidechain.connected = true;
    frame.sidechain.valid = true;
    frame.frameIndex = 1;

    // Active process
    assert.doesNotThrow(() => mod.process(frame, state, params, ctx), `${id}: process() threw`);
    for (let k = 0; k < numBins; k++) {
      assert.ok(Number.isFinite(frame.magL[k]) && Number.isFinite(frame.phaseL[k]), `${id}: non-finite L bin ${k}`);
      assert.ok(Number.isFinite(frame.magR[k]) && Number.isFinite(frame.phaseR[k]), `${id}: non-finite R bin ${k}`);
    }

    // Bypass maintenance hook
    frame.frameIndex = 2;
    assert.doesNotThrow(() => mod.processBypass(frame, state, params, ctx), `${id}: processBypass() threw`);

    // Update parameters & reset hooks
    assert.doesNotThrow(
      () => mod.updateParameters(state, params, frame.shared, ctx),
      `${id}: updateParameters() threw`
    );
    assert.doesNotThrow(() => mod.reset(state, 'RESET', frame.shared, params), `${id}: reset() threw`);

    // Resource estimation contract
    const res = mod.estimateResources(config, params);
    assert.ok(Number.isInteger(res.persistentBytes) && res.persistentBytes >= 0, `${id}: invalid persistentBytes`);
    assert.ok(Number.isInteger(res.scratchBytes) && res.scratchBytes >= 0, `${id}: invalid scratchBytes`);
    assert.ok(Number.isInteger(res.coefficientBytes) && res.coefficientBytes >= 0, `${id}: invalid coefficientBytes`);
    assert.equal(res.totalBytes, res.persistentBytes + res.scratchBytes + res.coefficientBytes);
    assert.equal(res.opsPerFrameEstimate, null, `${id}: opsPerFrameEstimate must be null (no fabricated cycles)`);
  }
});

test('M2: _template.js satisfies the complete module contract and is NOT registered in MODULE_REGISTRY or main rack', () => {
  assert.ok(templateModule && templateModule.descriptor);
  const tid = templateModule.descriptor.id;

  // Strictly unregistered (M2 Sec 4 & Sec 30)
  assert.equal(MODULE_REGISTRY.has(tid), false, '_template.js must NOT be registered in MODULE_REGISTRY');
  assert.equal(VALID_MODULE_IDS.includes(tid), false, '_template.js must NOT appear in VALID_MODULE_IDS');
  assert.equal(MODULE_IDS.includes(tid), false, '_template.js must NOT appear in MODULE_IDS');

  // Contract verification
  const { config, frame, ctx } = createTestContext(1024, 4, 48000);
  const params = { bypass: false, amount: 0.5, mix: 1.0 };
  const state = templateModule.prepare(config, frame.shared, params);
  assert.ok(state.persistent && state.scratch && state.coefficients);

  frame.magL.fill(0.25);
  frame.magR.fill(0.25);
  templateModule.updateParameters(state, params, frame.shared, ctx);
  templateModule.process(frame, state, params, ctx);
  templateModule.processBypass(frame, state, params, ctx);
  templateModule.reset(state, 'RESET', frame.shared, params);

  const res = templateModule.estimateResources(config, params);
  assert.equal(res.totalBytes, res.persistentBytes + res.scratchBytes + res.coefficientBytes);
  assert.equal(res.opsPerFrameEstimate, null);
});
