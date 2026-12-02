/**
 * FFTPG M2 Exact Numerical Equivalence Suite (M2 Sec 9 & Sec 29)
 *
 * Compares the modular M2 SpectralProcessor directly against the frozen
 * pre-modularization M2 monolithic reference (`/regression/pre-m2-dsp-core.snapshot.js`)
 * across:
 * - All 36 WOLA (FFT x Overlap x Window) neutral configurations
 * - All 11 modules isolated individually (including Vocoder Classic/Raw/PhaseSwap)
 * - All 12 factory presets (with synchronized stereo + Sidechain B)
 * - All 11 modules active simultaneously
 * - Variable/irregular render quantum sizes (32, 37, 64, 128, 193, 256, 513)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { SpectralProcessor } from './dsp-core.js';
import { FACTORY_PRESETS, LEGACY_M2_PRESET_IDS, createDefaultState, cloneState } from './presets.js';
import { LEGACY_M2_MODULE_IDS, VALID_MODULE_IDS } from './registry/parameter-schema.js';
import { generateReferenceSignal } from './fixtures.js';

const SNAPSHOT_PATH = path.resolve(process.cwd(), 'regression/pre-m2-dsp-core.snapshot.js');
const { createDspBundle: createPreM2Bundle } = await import(pathToFileURL(SNAPSHOT_PATH).href);
const { SpectralProcessor: PreM2SpectralProcessor } = createPreM2Bundle();

function runStereoBlockwise(
  ProcessorCtor: any,
  sampleRate: number,
  state: any,
  inL: Float32Array,
  inR: Float32Array,
  scL: Float32Array | null,
  scR: Float32Array | null,
  quantumSizes: number | number[] = 128
) {
  const proc = new ProcessorCtor(sampleRate, state.global);
  proc.applyFullState(state);

  const total = inL.length;
  const outL = new Float32Array(total);
  const outR = new Float32Array(total);
  const qList = Array.isArray(quantumSizes) ? quantumSizes : [quantumSizes];

  let pos = 0;
  let idx = 0;
  while (pos < total) {
    const q = Math.min(qList[idx % qList.length], total - pos);
    const bInL = inL.subarray(pos, pos + q);
    const bInR = inR.subarray(pos, pos + q);
    const bOutL = outL.subarray(pos, pos + q);
    const bOutR = outR.subarray(pos, pos + q);
    if (scL && scR) {
      proc.processBlock([bInL, bInR], [bOutL, bOutR], [scL.subarray(pos, pos + q), scR.subarray(pos, pos + q)]);
    } else {
      proc.processBlock([bInL, bInR], [bOutL, bOutR]);
    }
    pos += q;
    idx++;
  }
  return { outL, outR, diagnostics: proc.getDiagnostics() };
}

function maxStereoAbsDiff(aL: Float32Array, aR: Float32Array, bL: Float32Array, bR: Float32Array): number {
  let maxDiff = 0;
  for (let i = 0; i < aL.length; i++) {
    const dL = Math.abs(aL[i] - bL[i]);
    const dR = Math.abs(aR[i] - bR[i]);
    if (dL > maxDiff) maxDiff = dL;
    if (dR > maxDiff) maxDiff = dR;
  }
  return maxDiff;
}

test('M2 Equivalence: All 36 WOLA (FFT x Overlap x Window) neutral configurations match pre-M2 snapshot', () => {
  const sr = 48000;
  const sig = generateReferenceSignal('harmonicChords', sr, 0.35);

  for (const fftSize of [512, 1024, 2048, 4096]) {
    for (const overlap of [2, 4, 8]) {
      for (const windowType of ['hann', 'blackman', 'rectangular']) {
        const st = createDefaultState();
        st.global = { fftSize, overlap, windowType, dryWet: 1.0 };

        const ref = runStereoBlockwise(PreM2SpectralProcessor, sr, st, sig.left, sig.right, null, null);
        const mod = runStereoBlockwise(SpectralProcessor, sr, st, sig.left, sig.right, null, null);
        const diff = maxStereoAbsDiff(ref.outL, ref.outR, mod.outL, mod.outR);

        assert.ok(
          diff <= 1e-6,
          `Neutral ${fftSize}/${overlap}x/${windowType} drifted: maxAbsDiff=${diff}`
        );
      }
    }
  }
});

test('M2 Equivalence: All 11 modules isolated individually match pre-M2 snapshot identically', () => {
  const sr = 48000;
  const sig = generateReferenceSignal('harmonicChords', sr, 0.5);
  const sc = generateReferenceSignal('sidechainCarrier', sr, 0.5);

  const isolatedConfigs: Array<{ name: string; id: string; params: Record<string, any>; useSc?: boolean }> = [
    { name: 'filter', id: 'filter', params: { curveDb: Array.from({ length: 64 }, (_, i) => (i < 16 ? -24 : i > 48 ? -18 : 3)) } },
    { name: 'quantizer', id: 'quantizer', params: { root: 2, scale: 'minor9', depth: 0.9, sharpness: 0.8 } },
    { name: 'blur', id: 'blur', params: { attack: 0.15, release: 0.8, freeze: false, phaseMode: 'random' } },
    { name: 'delay', id: 'delay', params: { feedback: 0.65, spread: 0.4, mix: 0.7 } },
    { name: 'pitch (phaseLock)', id: 'pitch', params: { pitchSemitones: 5, freqShiftHz: 25, phaseLock: true } },
    { name: 'pitch (raw)', id: 'pitch', params: { pitchSemitones: -4, freqShiftHz: -30, phaseLock: false } },
    { name: 'tracer', id: 'tracer', params: { topN: 16, invert: false, contrast: 0.4 } },
    { name: 'decimator', id: 'decimator', params: { gateThresh: 0.2, gateSmooth: 0.3, binGroup: 4, frameHold: 4 } },
    { name: 'phase', id: 'phase', params: { jitter: 0.35, crush: 4, zeroPhase: false } },
    { name: 'pan (drift)', id: 'pan', params: { mode: 'drift', width: 0.9, rate: 0.4 } },
    { name: 'warp (stretch)', id: 'warp', params: { mode: 'stretch', amount: 0.45, pivotHz: 440, lfoRate: 0.2, mix: 0.9, phaseMode: 'vocoder' } },
    { name: 'warp (mirror)', id: 'warp', params: { mode: 'mirror', amount: 0.8, pivotHz: 600, lfoRate: 0.15, mix: 0.8, phaseMode: 'raw' } },
    { name: 'vocoder (classic)', id: 'vocoder', params: { mode: 'classic', routing: 'mainMod', bands: 24, formantShift: -3, release: 0.04, sibilance: 0.45, mix: 1.0 }, useSc: true },
    { name: 'vocoder (raw)', id: 'vocoder', params: { mode: 'raw', routing: 'sidechainMod', bands: 24, formantShift: 0, release: 0.04, sibilance: 0.2, mix: 0.9 }, useSc: true },
    { name: 'vocoder (phaseSwap)', id: 'vocoder', params: { mode: 'phaseSwap', routing: 'mainMod', bands: 24, formantShift: 0, release: 0.04, sibilance: 0.2, mix: 0.85 }, useSc: true },
  ];

  for (const cfg of isolatedConfigs) {
    const st = createDefaultState();
    for (const id of VALID_MODULE_IDS) {
      st.modules[id].bypass = id !== cfg.id;
    }
    Object.assign(st.modules[cfg.id], cfg.params);

    const ref = runStereoBlockwise(
      PreM2SpectralProcessor,
      sr,
      st,
      sig.left,
      sig.right,
      cfg.useSc ? sc.left : null,
      cfg.useSc ? sc.right : null
    );
    const mod = runStereoBlockwise(
      SpectralProcessor,
      sr,
      st,
      sig.left,
      sig.right,
      cfg.useSc ? sc.left : null,
      cfg.useSc ? sc.right : null
    );
    const diff = maxStereoAbsDiff(ref.outL, ref.outR, mod.outL, mod.outR);
    assert.ok(diff <= 1e-6, `Isolated ${cfg.name} drifted: maxAbsDiff=${diff}`);
  }
});

test('M2 Equivalence: All 12 factory presets, all-11-active chain, and irregular quantums match pre-M2 snapshot', () => {
  const sr = 48000;
  const sig = generateReferenceSignal('syntheticPerc', sr, 0.5);
  const sc = generateReferenceSignal('sidechainCarrier', sr, 0.5);

  // 1. All 12 legacy M2 factory presets (new M3 modules remain bypassed and must not alter legacy output)
  const legacyPresets = FACTORY_PRESETS.filter((p) => LEGACY_M2_PRESET_IDS.includes(p.id));
  assert.equal(legacyPresets.length, 12);
  for (const preset of legacyPresets) {
    const st = cloneState(preset.state);
    const ref = runStereoBlockwise(PreM2SpectralProcessor, sr, st, sig.left, sig.right, sc.left, sc.right);
    const mod = runStereoBlockwise(SpectralProcessor, sr, st, sig.left, sig.right, sc.left, sc.right);
    const diff = maxStereoAbsDiff(ref.outL, ref.outR, mod.outL, mod.outR);
    assert.ok(diff <= 1e-6, `Preset "${preset.id}" drifted: maxAbsDiff=${diff}`);
  }

  // 2. All 11 legacy modules active simultaneously (with M3 modules bypassed) + irregular quantum sizes
  const allActive = createDefaultState();
  allActive.global = { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 0.9 };
  for (const id of VALID_MODULE_IDS) {
    allActive.modules[id].bypass = !LEGACY_M2_MODULE_IDS.includes(id);
  }
  allActive.modules.pitch.pitchSemitones = 3;
  allActive.modules.warp.amount = 0.25;
  allActive.modules.delay.feedback = 0.55;
  allActive.modules.phase.jitter = 0.2;

  const irregularQuantums = [32, 37, 64, 128, 193, 256, 513];
  const refAll = runStereoBlockwise(PreM2SpectralProcessor, sr, allActive, sig.left, sig.right, sc.left, sc.right, irregularQuantums);
  const modAll = runStereoBlockwise(SpectralProcessor, sr, allActive, sig.left, sig.right, sc.left, sc.right, irregularQuantums);
  const diffAll = maxStereoAbsDiff(refAll.outL, refAll.outR, modAll.outL, modAll.outR);
  assert.ok(diffAll <= 1e-6, `All-11-active irregular-quantum drifted: maxAbsDiff=${diffAll}`);
});
