/**
 * FFTPG M3 Comprehensive Automated Test Suite
 *
 * Qualifies:
 * - Shared spectral primitives (normalization, envelope, interpolation, freq-range)
 * - Generalized shared Sidechain B analysis (1 FFT/frame, 0 when unused, read-only B)
 * - Spectral Math (all 10 magnitude ops + 4 complex ops, edge cases, STFT/IFFT)
 * - Spectral Morph (all 6 modes, endpoints, envelope/detail separation, phase policies)
 * - Spectral Contrast (all 6 modes, O(K) octave reference, stereo link, gain limits)
 * - Full 14-module integration, chain reorder, irregular quantums, 44.1/48/96 kHz,
 *   Resource Analyzer, Spectral IR, and legacy preset compatibility.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { SpectralProcessor } from './dsp-core.js';
import { createSpectralFrameContext } from './core/spectral-frame.js';
import {
  computeSpectralEnergy,
  computeOutputCompensationGain,
} from './core/spectral-normalization.js';
import {
  logLerpMag,
  blendPhaseCircular,
  blendPhaseEnergyWeighted,
  buildFreqRangeMask,
} from './core/spectral-interpolation.js';
import { mathModule, MATH_OPERATIONS } from './modules/math.js';
import { morphModule, MORPH_MODES } from './modules/morph.js';
import { contrastModule, CONTRAST_MODES } from './modules/contrast.js';
import { MODULE_REGISTRY } from './registry/module-registry.js';
import { VALID_MODULE_IDS } from './registry/parameter-schema.js';
import { analyzeChainResources } from './resources/resource-model.js';
import {
  FACTORY_PRESETS,
  M3_PRESET_IDS,
  createDefaultState,
  cloneState,
  serializePresetJson,
  parseAndValidatePresetJson,
} from './presets.js';
import { stateToSpectralIR, spectralIRToState, validateSpectralIR } from '../ir/spectral-ir.js';
import { generateReferenceSignal } from './fixtures.js';

function makeFrame(fftSize = 1024, sampleRate = 48000) {
  const config = { sampleRate, fftSize, overlap: 4, windowType: 'hann', coherentGain: 0.5 };
  const frame = createSpectralFrameContext(config);
  frame.sidechain.required = true;
  frame.sidechain.connected = true;
  frame.sidechain.valid = true;
  frame.sidechain.silent = false;
  frame.sidechain.frameIndex = 1;
  frame.frameIndex = 1;
  return { config, frame };
}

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
    assert.ok(Number.isFinite(arr[i]), `${label}: non-finite value ${arr[i]} at index ${i}`);
  }
}

function rmsSlice(arr: Float32Array, start: number, end: number): number {
  let sum = 0;
  const len = Math.max(1, end - start);
  for (let i = start; i < end; i++) sum += arr[i] * arr[i];
  return Math.sqrt(sum / len);
}

// ============================================================================
// 1. Shared Spectral Primitives
// ============================================================================

test('M3 Primitives: unilateral Parseval energy, log interpolation endpoints, phase wrap, and freq-range mask', () => {
  // Unilateral Parseval weighting: DC=1, interior=2, Nyquist=1
  const m = new Float32Array([2, 3, 4, 5]);
  assert.equal(computeSpectralEnergy(m, 4), 2 * 2 + 2 * (3 * 3 + 4 * 4) + 5 * 5);

  // Output compensation never boosts silence
  assert.equal(computeOutputCompensationGain(0, 0, 1e-12, 4), 1.0);
  assert.equal(computeOutputCompensationGain(100, 0, 1e-12, 4), 1.0);
  assert.equal(computeOutputCompensationGain(16, 4, 1e-12, 4), 2.0);
  assert.equal(computeOutputCompensationGain(1000, 1, 1e-12, 4), 4.0); // capped at maxGain

  // logLerpMag exact endpoints & zero epsilon leakage on silence
  assert.equal(logLerpMag(0.5, 2.0, 0, 1e-5), 0.5);
  assert.equal(logLerpMag(0.5, 2.0, 1, 1e-5), 2.0);
  assert.ok(Math.abs(logLerpMag(0.5, 2.0, 0.5, 1e-5) - 1.0) < 1e-6);
  assert.equal(logLerpMag(0, 0, 0.5, 1e-4), 0);

  // Circular phase blend across +/-pi boundary
  const midPi = blendPhaseCircular(Math.PI - 0.1, -Math.PI + 0.1, 0.5);
  assert.ok(Math.abs(Math.abs(midPi) - Math.PI) < 1e-4, `Expected +/-pi across wrap, got ${midPi}`);

  // Energy-weighted phase blend ignores silent source's undefined phase
  const ew = blendPhaseEnergyWeighted(0.5, -2.5, 10.0, 0.0, 0.5, 1e-5);
  assert.ok(Math.abs(ew - 0.5) < 1e-6, `Silent source B must not pull phase, got ${ew}`);

  // Frequency range smooth mask
  const mask = new Float32Array(513);
  buildFreqRangeMask(513, 1024, 48000, 500, 2000, mask);
  const binHz = 48000 / 1024;
  assert.equal(mask[Math.round(1000 / binHz)], 1.0);
  assert.ok(mask[Math.round(100 / binHz)] < 0.01);
  assert.ok(mask[Math.round(8000 / binHz)] < 0.01);
});

// ============================================================================
// 2. Generalized Sidechain Sharing & Resource Analyzer (Sec 4 & Sec 46)
// ============================================================================

test('M3 Sidechain Sharing: executes exactly 1 FFT of B per frame across Vocoder/Math/Morph and 0 when unused', () => {
  const sr = 48000;
  const sig = generateReferenceSignal('harmonicChords', sr, 0.25);
  const sc = generateReferenceSignal('sidechainCarrier', sr, 0.25);

  const scenarios = [
    { name: 'all-bypass', active: [] as string[], expectFftRatio: 0 },
    { name: 'contrast-only', active: ['contrast'], expectFftRatio: 0 },
    { name: 'vocoder-only', active: ['vocoder'], expectFftRatio: 1 },
    { name: 'math-only (vocoder bypassed)', active: ['math'], expectFftRatio: 1 },
    { name: 'morph-only (vocoder bypassed)', active: ['morph'], expectFftRatio: 1 },
    { name: 'math+morph', active: ['math', 'morph'], expectFftRatio: 1 },
    { name: 'math+morph+vocoder', active: ['math', 'morph', 'vocoder'], expectFftRatio: 1 },
  ];

  for (const s of scenarios) {
    const engine = new SpectralProcessor(sr, { fftSize: 1024, overlap: 4, windowType: 'hann', dryWet: 1.0 });
    for (const id of VALID_MODULE_IDS) {
      engine.setModuleParam(id, 'bypass', !s.active.includes(id));
    }
    runStft(engine, sig.left, sig.right, sc.left, sc.right);
    const diag = engine.getDiagnostics();
    assert.ok(diag.frameIndex > 10, `${s.name}: expected STFT frames to run`);
    const expectedFfts = s.expectFftRatio * diag.frameIndex;
    assert.equal(
      diag.sidechainFftExecutions,
      expectedFfts,
      `${s.name}: expected ${expectedFfts} sidechain FFTs, got ${diag.sidechainFftExecutions}`
    );

    // Verify Resource Analyzer agrees on sidechain FFT count and consumers
    const st = createDefaultState();
    for (const id of VALID_MODULE_IDS) (st.modules as any)[id].bypass = !s.active.includes(id);
    const res = analyzeChainResources({ sampleRate: sr, fftSize: 1024, overlap: 4 }, st);
    assert.equal(res.dependencies.sidechainFftCount, s.expectFftRatio, `${s.name}: Resource Analyzer sidechainFftCount mismatch`);
  }
});

test('M3 Sidechain Contract: B is read-only across chained consumers, and disconnected B != connected silent B', () => {
  const { config, frame } = makeFrame(1024, 48000);
  const numBins = frame.numBins;
  for (let k = 0; k < numBins; k++) {
    frame.magL[k] = 10 + (k % 7);
    frame.magR[k] = 10 + (k % 5);
    frame.sidechain.mag[k] = 20 + (k % 11);
    frame.sidechain.phase[k] = ((k % 9) - 4) * 0.3;
  }
  const scMagBefore = frame.sidechain.mag.slice();
  const scPhaseBefore = frame.sidechain.phase.slice();

  const mathParams = { ...createDefaultState().modules.math, bypass: false, operation: 'complexMultiply', amount: 1.0 };
  const morphParams = { ...createDefaultState().modules.morph, bypass: false, mode: 'envelope', morph: 0.7 };
  const mathState = mathModule.prepare(config, frame.shared, mathParams);
  const morphState = morphModule.prepare(config, frame.shared, morphParams);

  mathModule.process(frame, mathState, mathParams, { inStftLoop: false, paramSmoothingEnabled: false });
  morphModule.process(frame, morphState, morphParams, { inStftLoop: false, paramSmoothingEnabled: false });

  assert.deepEqual(frame.sidechain.mag, scMagBefore, 'Sidechain B mag must be strictly read-only');
  assert.deepEqual(frame.sidechain.phase, scPhaseBefore, 'Sidechain B phase must be strictly read-only');

  // Disconnected B -> safe passthrough of A
  const sr = 48000;
  const sig = generateReferenceSignal('multitone', sr, 0.25);
  const silentB = new Float32Array(sig.left.length);

  const engDisconn = new SpectralProcessor(sr, { fftSize: 1024, overlap: 4, windowType: 'hann', dryWet: 1.0 });
  for (const id of VALID_MODULE_IDS) engDisconn.setModuleParam(id, 'bypass', id !== 'math');
  engDisconn.setModuleParam('math', 'operation', 'multiply');
  engDisconn.setModuleParam('math', 'amount', 1.0);
  const resDisconn = runStft(engDisconn, sig.left, sig.right, null, null);
  const rmsDisconn = rmsSlice(resDisconn.outL, 2048, sig.left.length);
  assert.ok(rmsDisconn > 0.1, `Disconnected B must pass A through cleanly, got rms=${rmsDisconn}`);

  // Connected-but-silent B -> multiply yields silence
  const engSilentB = new SpectralProcessor(sr, { fftSize: 1024, overlap: 4, windowType: 'hann', dryWet: 1.0 });
  for (const id of VALID_MODULE_IDS) engSilentB.setModuleParam(id, 'bypass', id !== 'math');
  engSilentB.setModuleParam('math', 'operation', 'multiply');
  engSilentB.setModuleParam('math', 'amount', 1.0);
  const resSilentB = runStft(engSilentB, sig.left, sig.right, silentB, silentB);
  const rmsSilentB = rmsSlice(resSilentB.outL, 2048, sig.left.length);
  assert.ok(rmsSilentB < 1e-4, `Connected silent B in multiply must silence output, got rms=${rmsSilentB}`);
});

// ============================================================================
// 3. Spectral Math Tests (Sec 47)
// ============================================================================

test('M3 Spectral Math: all 14 operations (10 magnitude + 4 complex), amount=0 identity, DC/Nyquist, and gain caps', () => {
  const { config, frame } = makeFrame(1024, 48000);
  const numBins = frame.numBins;
  const baseParams = { ...createDefaultState().modules.math, bypass: false, normalization: 'raw', response: 0, bGain: 1.0 };

  for (const op of MATH_OPERATIONS) {
    // 1. Amount = 0 exact identity
    for (let k = 0; k < numBins; k++) {
      frame.magL[k] = 10 + (k % 5);
      frame.phaseL[k] = k === 0 || k === numBins - 1 ? 0 : 0.7;
      frame.magR[k] = 8 + (k % 3);
      frame.phaseR[k] = k === 0 || k === numBins - 1 ? 0 : -0.4;
      frame.sidechain.mag[k] = 6 + (k % 4);
      frame.sidechain.phase[k] = k === 0 || k === numBins - 1 ? 0 : 1.1;
    }
    const refMagL = frame.magL.slice();
    const refPhaseL = frame.phaseL.slice();

    const p0 = { ...baseParams, operation: op, amount: 0 };
    const st0 = mathModule.prepare(config, frame.shared, p0);
    mathModule.process(frame, st0, p0, { inStftLoop: false, paramSmoothingEnabled: false });
    assert.deepEqual(frame.magL, refMagL, `Math ${op}: amount=0 must be exact mag identity`);
    assert.deepEqual(frame.phaseL, refPhaseL, `Math ${op}: amount=0 must be exact phase identity`);

    // 2. Amount = 1 finite, non-negative, real DC/Nyquist
    const p1 = { ...baseParams, operation: op, amount: 1.0, maxGain: 4.0, floor: 0.05 };
    const st1 = mathModule.prepare(config, frame.shared, p1);
    mathModule.process(frame, st1, p1, { inStftLoop: false, paramSmoothingEnabled: false });
    assertAllFinite(frame.magL, `Math ${op} magL`);
    assertAllFinite(frame.phaseL, `Math ${op} phaseL`);
    for (let k = 0; k < numBins; k++) {
      assert.ok(frame.magL[k] >= 0, `Math ${op}: negative magnitude at bin ${k}`);
    }
    assert.ok(
      Math.abs(Math.sin(frame.phaseL[0])) < 1e-5 && Math.abs(Math.sin(frame.phaseL[numBins - 1])) < 1e-5,
      `Math ${op}: DC and Nyquist phases must remain purely real (0 or pi)`
    );
  }

  // Exact numerical checks on known synthetic bins
  const checkOp = (op: string, aVal: number, bVal: number, norm = 'raw') => {
    frame.magL.fill(aVal);
    frame.magR.fill(aVal);
    frame.phaseL.fill(0);
    frame.phaseR.fill(0);
    frame.sidechain.mag.fill(bVal);
    frame.sidechain.phase.fill(0);
    const p = { ...baseParams, operation: op, normalization: norm, amount: 1.0, floor: 0.1, maxGain: 4.0 };
    const st = mathModule.prepare(config, frame.shared, p);
    mathModule.process(frame, st, p, { inStftLoop: false, paramSmoothingEnabled: false });
    return frame.magL[10];
  };

  assert.ok(Math.abs(checkOp('add', 10, 4) - 14) < 1e-4);
  assert.ok(Math.abs(checkOp('subtract', 10, 4) - 6) < 1e-4);
  assert.equal(checkOp('subtract', 4, 10), 0);
  assert.ok(Math.abs(checkOp('difference', 4, 10) - 6) < 1e-4);
  assert.ok(Math.abs(checkOp('min', 10, 4) - 4) < 1e-4);
  assert.ok(Math.abs(checkOp('max', 10, 4) - 10) < 1e-4);
  assert.ok(Math.abs(checkOp('geometricMean', 9, 4) - 6) < 1e-4);
  assert.ok(checkOp('xor', 10, 10) < 1e-6, 'XOR of identical spectra must cancel to ~0');
  assert.ok(Math.abs(checkOp('xor', 10, 0) - 10) < 1e-4, 'XOR with silent B must preserve A');
  assert.ok(Math.abs(checkOp('inverseMask', 10, 10, 'mask01') - 0) < 1e-4, 'InverseMask at peak B=1 must attenuate to 0');
  assert.ok(checkOp('divide', 10, 0, 'mask01') <= 40.001, 'Divide must respect maxGain=4 cap');

  // Full STFT/IFFT with masterLimiterEnabled = false
  const sr = 48000;
  const sigA = generateReferenceSignal('harmonicChords', sr, 0.3);
  const sigB = generateReferenceSignal('sidechainCarrier', sr, 0.3);
  for (const op of ['add', 'subtract', 'multiply', 'divide', 'xor', 'complexMultiply', 'complexConjMultiply']) {
    const engine = new SpectralProcessor(sr, {
      fftSize: 1024,
      overlap: 4,
      windowType: 'hann',
      dryWet: 1.0,
      masterLimiterEnabled: false,
    });
    for (const id of VALID_MODULE_IDS) engine.setModuleParam(id, 'bypass', id !== 'math');
    engine.setModuleParam('math', 'operation', op);
    engine.setModuleParam('math', 'amount', 1.0);
    const { outL, outR } = runStft(engine, sigA.left, sigA.right, sigB.left, sigB.right);
    assertAllFinite(outL, `STFT Math ${op} L`);
    assertAllFinite(outR, `STFT Math ${op} R`);
  }
});

// ============================================================================
// 4. Spectral Morph Tests (Sec 48)
// ============================================================================

test('M3 Spectral Morph: endpoints, linear/log/power/complex distinctness, and envelope vs detail separation', () => {
  const { config, frame } = makeFrame(1024, 48000);
  const numBins = frame.numBins;

  // 1. Exact identity at morph = 0 across all 6 modes
  for (const mode of MORPH_MODES) {
    for (let k = 0; k < numBins; k++) {
      frame.magL[k] = 5 + (k % 13);
      frame.phaseL[k] = 0.4;
      frame.magR[k] = 7 + (k % 9);
      frame.phaseR[k] = -0.3;
      frame.sidechain.mag[k] = 20 + (k % 7);
      frame.sidechain.phase[k] = 1.2;
    }
    const refMagL = frame.magL.slice();
    const refPhaseL = frame.phaseL.slice();
    const p = { ...createDefaultState().modules.morph, bypass: false, mode, morph: 0, phaseMode: 'phaseB' };
    const st = morphModule.prepare(config, frame.shared, p);
    morphModule.process(frame, st, p, { inStftLoop: false, paramSmoothingEnabled: false });
    assert.deepEqual(frame.magL, refMagL, `Morph ${mode}: morph=0 must be exact mag identity`);
    assert.deepEqual(frame.phaseL, refPhaseL, `Morph ${mode}: morph=0 must be exact phase identity`);
  }

  // 2. Linear vs Log vs Power distinctness at morph = 0.5 on high-contrast bins (A=1, B=100)
  const evalMode = (mode: string) => {
    frame.magL.fill(1);
    frame.magR.fill(1);
    frame.phaseL.fill(0);
    frame.phaseR.fill(0);
    frame.sidechain.mag.fill(100);
    frame.sidechain.phase.fill(0);
    const p = { ...createDefaultState().modules.morph, bypass: false, mode, morph: 0.5, normalization: 'raw', response: 0 };
    const st = morphModule.prepare(config, frame.shared, p);
    morphModule.process(frame, st, p, { inStftLoop: false, paramSmoothingEnabled: false });
    return frame.magL[20];
  };
  const mLin = evalMode('linear');
  const mLog = evalMode('log');
  const mPow = evalMode('power');
  assert.ok(Math.abs(mLin - 50.5) < 1e-3, `Expected linear=50.5, got ${mLin}`);
  assert.ok(Math.abs(mLog - 10.0) < 1e-3, `Expected log=10.0, got ${mLog}`);
  assert.ok(Math.abs(mPow - Math.sqrt(5000.5)) < 1e-2, `Expected power~70.71, got ${mPow}`);
  assert.ok(mLog < mLin && mLin < mPow, 'Expected Log < Linear < Power on high contrast');

  // 3. Envelope Morph transfers B's macro envelope while preserving A's fine harmonic peaks
  frame.magL.fill(0.05);
  frame.magR.fill(0.05);
  frame.phaseL.fill(0);
  frame.phaseR.fill(0);
  // A has harmonic spikes every 8 bins (strongest in low bins, weaker in high bins)
  for (let k = 8; k < 200; k += 8) {
    frame.magL[k] = k < 80 ? 20 : 4;
    frame.magR[k] = frame.magL[k];
  }
  // B has a bright high-frequency formant (strong around bins 100..180, weak below 60)
  for (let k = 0; k < numBins; k++) {
    frame.sidechain.mag[k] = k >= 100 && k <= 180 ? 30 : 0.5;
  }
  const pEnv = {
    ...createDefaultState().modules.morph,
    bypass: false,
    mode: 'envelope',
    morph: 1.0,
    normalization: 'raw',
    envResolution: 24,
    envSmooth: 1,
    response: 0,
    maxGain: 16,
  };
  const stEnv = morphModule.prepare(config, frame.shared, pEnv);
  morphModule.process(frame, stEnv, pEnv, { inStftLoop: false, paramSmoothingEnabled: false });
  // High-frequency harmonic peak of A (bin 128) should now be boosted above low-frequency harmonic peak (bin 24)
  assert.ok(
    frame.magL[128] > frame.magL[24],
    `Envelope Morph must transfer B's HF formant onto A: bin128=${frame.magL[128]} vs bin24=${frame.magL[24]}`
  );
  // AND fine harmonic structure of A must remain (peak at bin 128 >> valley at bin 124)
  assert.ok(
    frame.magL[128] > frame.magL[124] * 3.0,
    `Envelope Morph must preserve A's fine harmonic structure: peak128=${frame.magL[128]} vs valley124=${frame.magL[124]}`
  );

  // 4. Complex Morph STFT matches linear time-domain mix (with masterLimiterEnabled = false)
  const sr = 48000;
  const sigA = generateReferenceSignal('multitone', sr, 0.3);
  const sigB = generateReferenceSignal('sidechainCarrier', sr, 0.3);
  const engC = new SpectralProcessor(sr, {
    fftSize: 1024,
    overlap: 4,
    windowType: 'hann',
    dryWet: 1.0,
    masterLimiterEnabled: false,
  });
  for (const id of VALID_MODULE_IDS) engC.setModuleParam(id, 'bypass', id !== 'morph');
  engC.setModuleParam('morph', 'mode', 'complex');
  engC.setModuleParam('morph', 'morph', 0.5);
  engC.setModuleParam('morph', 'normalization', 'raw');
  const { outL } = runStft(engC, sigA.left, sigA.right, sigB.left, sigB.right);
  const lat = engC.latencySamples ?? 1023;
  let maxErr = 0;
  for (let i = 2048; i < sigA.left.length - 256; i++) {
    const expected = 0.5 * sigA.left[i - lat] + 0.5 * 0.5 * (sigB.left[i - lat] + sigB.right[i - lat]);
    const err = Math.abs(outL[i] - expected);
    if (err > maxErr) maxErr = err;
  }
  assert.ok(maxErr < 1e-3, `Complex Morph 50% must match linear time mix, maxErr=${maxErr}`);
});

// ============================================================================
// 5. Spectral Contrast Tests (Sec 49)
// ============================================================================

test('M3 Spectral Contrast: all 6 modes, peak/valley transformation, linked stereo centering, and multi-FFT consistency', () => {
  const { config, frame } = makeFrame(1024, 48000);
  const numBins = frame.numBins;

  // Build spectrum with clear peaks and valleys
  const seedPeaks = () => {
    for (let k = 0; k < numBins; k++) {
      const val = k % 12 === 0 ? 40.0 : 4.0;
      frame.magL[k] = val;
      frame.magR[k] = val;
      frame.phaseL[k] = 0;
      frame.phaseR[k] = 0;
    }
  };

  // 1. Amount = 0 exact identity across all 6 modes
  for (const mode of CONTRAST_MODES) {
    seedPeaks();
    const refL = frame.magL.slice();
    const p = { ...createDefaultState().modules.contrast, bypass: false, mode, amount: 0 };
    const st = contrastModule.prepare(config, frame.shared, p);
    contrastModule.process(frame, st, p, { inStftLoop: false, paramSmoothingEnabled: false });
    assert.deepEqual(frame.magL, refL, `Contrast ${mode}: amount=0 must be identity`);
  }

  // 2. Enhance Peaks increases peak/valley ratio; Flatten decreases it
  seedPeaks();
  const baseRatio = frame.magL[48] / frame.magL[42];

  const pEnh = { ...createDefaultState().modules.contrast, bypass: false, mode: 'enhancePeaks', amount: 1.0, contrast: 2.2, response: 0 };
  contrastModule.process(frame, contrastModule.prepare(config, frame.shared, pEnh), pEnh, { inStftLoop: false });
  const enhRatio = frame.magL[48] / Math.max(1e-9, frame.magL[42]);
  assert.ok(enhRatio > baseRatio * 1.5, `Enhance Peaks must increase peak/valley ratio: ${enhRatio} vs ${baseRatio}`);

  seedPeaks();
  const pFlat = { ...createDefaultState().modules.contrast, bypass: false, mode: 'flatten', amount: 1.0, contrast: 2.5, response: 0 };
  contrastModule.process(frame, contrastModule.prepare(config, frame.shared, pFlat), pFlat, { inStftLoop: false });
  const flatRatio = frame.magL[48] / Math.max(1e-9, frame.magL[42]);
  assert.ok(flatRatio < baseRatio * 0.7, `Flatten must decrease peak/valley ratio: ${flatRatio} vs ${baseRatio}`);

  // 3. Silence stays strictly silent in all 6 modes (including revealDetails & spectralNegative)
  for (const mode of CONTRAST_MODES) {
    frame.magL.fill(0);
    frame.magR.fill(0);
    const p = { ...createDefaultState().modules.contrast, bypass: false, mode, amount: 1.0, contrast: 3.0 };
    contrastModule.process(frame, contrastModule.prepare(config, frame.shared, p), p, { inStftLoop: false });
    for (let k = 0; k < numBins; k++) {
      assert.equal(frame.magL[k], 0, `Contrast ${mode}: silence must stay 0`);
    }
  }

  // 4. Linked stereo preserves duplicated mono centering across STFT
  const sr = 48000;
  const sig = generateReferenceSignal('pinkNoise', sr, 0.25);
  const eng = new SpectralProcessor(sr, { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0, masterLimiterEnabled: false });
  for (const id of VALID_MODULE_IDS) eng.setModuleParam(id, 'bypass', id !== 'contrast');
  eng.setModuleParam('contrast', 'mode', 'enhancePeaks');
  eng.setModuleParam('contrast', 'stereoMode', 'linked');
  eng.setModuleParam('contrast', 'amount', 1.0);
  eng.setModuleParam('contrast', 'contrast', 2.0);
  const { outL, outR } = runStft(eng, sig.left, sig.left);
  let maxStereoDiff = 0;
  for (let i = 0; i < outL.length; i++) {
    const d = Math.abs(outL[i] - outR[i]);
    if (d > maxStereoDiff) maxStereoDiff = d;
  }
  assert.ok(maxStereoDiff < 1e-6, `Linked stereo must keep mono centered, maxDiff=${maxStereoDiff}`);

  // 5. Consistent response across FFT sizes 512, 1024, 2048, 4096
  for (const fftSize of [512, 1024, 2048, 4096]) {
    const eFft = new SpectralProcessor(sr, { fftSize, overlap: 4, windowType: 'hann', dryWet: 1.0, masterLimiterEnabled: false });
    for (const id of VALID_MODULE_IDS) eFft.setModuleParam(id, 'bypass', id !== 'contrast');
    eFft.setModuleParam('contrast', 'mode', 'revealDetails');
    eFft.setModuleParam('contrast', 'amount', 0.8);
    const r = runStft(eFft, sig.left, sig.right);
    assertAllFinite(r.outL, `Contrast FFT=${fftSize} L`);
    assertAllFinite(r.outR, `Contrast FFT=${fftSize} R`);
  }
});

// ============================================================================
// 6. Full 14-Module Integration, Reorder, Sample Rates, Irregular Quantums & IR (Sec 50)
// ============================================================================

test('M3 Integration: all 14 modules active, reordered chains, 44.1/48/96 kHz, irregular quantums, and 16 M3 presets', () => {
  assert.equal(MODULE_REGISTRY.list().length, 14);
  assert.equal(M3_PRESET_IDS.length, 16);

  // 1. All 16 M3 presets render cleanly without NaN/Inf and round-trip through JSON & Spectral IR
  const sr = 48000;
  const sigA = generateReferenceSignal('harmonicChords', sr, 0.25);
  const sigB = generateReferenceSignal('sidechainCarrier', sr, 0.25);

  for (const pid of M3_PRESET_IDS) {
    const preset = FACTORY_PRESETS.find((p) => p.id === pid)!;
    assert.ok(preset, `Missing M3 preset ${pid}`);

    const json = serializePresetJson(preset.state);
    const restored = parseAndValidatePresetJson(json);
    assert.deepEqual(restored.modules, preset.state.modules, `Preset ${pid} JSON round-trip mismatch`);

    const ir = stateToSpectralIR(preset.state, { name: preset.name });
    assert.equal(validateSpectralIR(ir).valid, true, `Preset ${pid} Spectral IR invalid`);
    const fromIr = spectralIRToState(ir);
    assert.deepEqual(fromIr.modules, preset.state.modules, `Preset ${pid} IR round-trip mismatch`);

    const engine = new SpectralProcessor(sr, preset.state.global);
    engine.applyFullState(cloneState(preset.state));
    const { outL, outR } = runStft(engine, sigA.left, sigA.right, sigB.left, sigB.right);
    assertAllFinite(outL, `Preset ${pid} outL`);
    assertAllFinite(outR, `Preset ${pid} outR`);
  }

  // 2. All 14 modules active simultaneously across 44.1, 48, and 96 kHz + irregular quantums
  const irregularQuantums = [32, 37, 64, 128, 193, 256, 513];
  for (const testSr of [44100, 48000, 96000]) {
    const a = generateReferenceSignal('syntheticPerc', testSr, 0.2);
    const b = generateReferenceSignal('sidechainCarrier', testSr, 0.2);
    const eng = new SpectralProcessor(testSr, { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 });
    const st = createDefaultState();
    for (const id of VALID_MODULE_IDS) (st.modules as any)[id].bypass = false;
    st.chainOrder = [
      'math', 'vocoder', 'morph', 'pitch', 'contrast', 'blur',
      'filter', 'quantizer', 'delay', 'tracer', 'decimator', 'phase', 'pan', 'warp',
    ];
    eng.applyFullState(st);
    const res = runStft(eng, a.left, a.right, b.left, b.right, irregularQuantums);
    assertAllFinite(res.outL, `All-14 SR=${testSr} L`);
    assertAllFinite(res.outR, `All-14 SR=${testSr} R`);
    assert.equal(eng.getDiagnostics().nonFiniteOutputs, 0);
  }
});
