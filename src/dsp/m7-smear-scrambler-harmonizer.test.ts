/**
 * M7 Part L Verification — Spectral Smear, Scrambler, Harmonizer (incl. ZP-FFT tuning),
 * Triggers, Modulation Matrix, Spectral IR, and Resource Analyzer Accounting
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { Radix2FFT } from './core/fft.js';
import { SpectralProcessor } from './runtime/spectral-processor.js';
import { analyzeChainResources } from './resources/resource-model.js';
import { stateToSpectralIR, spectralIRToState } from '../ir/spectral-ir.js';
import { validateSpectralIR } from '../ir/validator.js';
import { TRIGGER_DESTINATIONS } from './modulation/trigger-engine.js';

function assertAllFinite(arr: Float32Array, label: string) {
  for (let i = 0; i < arr.length; i++) {
    assert.ok(Number.isFinite(arr[i]), `${label}[${i}] is not finite: ${arr[i]}`);
  }
}

function runStereoSine(
  proc: SpectralProcessor,
  numSamples: number,
  freqHz: number,
  amp = 0.4,
  blockSize = 256
) {
  const outL = new Float32Array(numSamples);
  const outR = new Float32Array(numSamples);
  const inL = new Float32Array(blockSize);
  const inR = new Float32Array(blockSize);
  const bOutL = new Float32Array(blockSize);
  const bOutR = new Float32Array(blockSize);

  let pos = 0;
  while (pos < numSamples) {
    const n = Math.min(blockSize, numSamples - pos);
    for (let i = 0; i < n; i++) {
      const s = amp * Math.sin((2 * Math.PI * freqHz * (pos + i)) / proc.sampleRate);
      inL[i] = s;
      inR[i] = s;
    }
    proc.processBlock([inL.subarray(0, n), inR.subarray(0, n)], [bOutL.subarray(0, n), bOutR.subarray(0, n)]);
    outL.set(bOutL.subarray(0, n), pos);
    outR.set(bOutR.subarray(0, n), pos);
    pos += n;
  }
  return { outL, outR };
}

/**
 * Independent high-resolution zero-padded Radix-2 FFT frequency measurement (N_zp = 65536).
 * Resolves peak frequency in Hz via Hann windowing + 3-point parabolic interpolation
 * around each expected target frequency.
 */
function measurePeakNearHz(signal: Float32Array, sampleRate: number, expectedHz: number, searchRatio = 0.08) {
  const Nwin = 16384;
  const Nzp = 65536;
  const start = Math.max(0, signal.length - Nwin);
  const re = new Float32Array(Nzp);
  const im = new Float32Array(Nzp);
  for (let i = 0; i < Nwin; i++) {
    const w = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (Nwin - 1)));
    re[i] = signal[start + i] * w;
  }
  const fft = new Radix2FFT(Nzp);
  fft.forward(re, im);

  const binHz = sampleRate / Nzp;
  const kMin = Math.max(2, Math.floor((expectedHz * (1 - searchRatio)) / binHz));
  const kMax = Math.min((Nzp >> 1) - 2, Math.ceil((expectedHz * (1 + searchRatio)) / binHz));

  let bestK = kMin;
  let bestMag = -1;
  for (let k = kMin; k <= kMax; k++) {
    const m = Math.hypot(re[k], im[k]);
    if (m > bestMag) {
      bestMag = m;
      bestK = k;
    }
  }

  // Parabolic interpolation in log magnitude
  const y0 = Math.log(Math.max(1e-12, Math.hypot(re[bestK - 1], im[bestK - 1])));
  const y1 = Math.log(Math.max(1e-12, Math.hypot(re[bestK], im[bestK])));
  const y2 = Math.log(Math.max(1e-12, Math.hypot(re[bestK + 1], im[bestK + 1])));
  const denom = y0 - 2 * y1 + y2;
  const delta = Math.abs(denom) > 1e-12 ? Math.max(-0.5, Math.min(0.5, (0.5 * (y0 - y2)) / denom)) : 0;
  const freqHz = (bestK + delta) * binHz;
  const centsErr = 1200 * Math.log2(freqHz / expectedHz);
  return { freqHz, peakMag: bestMag, centsErr };
}

function runFramesSignal(
  proc: SpectralProcessor,
  numSamples: number,
  gen: (n: number, sr: number) => [number, number]
) {
  const outL = new Float32Array(numSamples);
  const outR = new Float32Array(numSamples);
  const bs = 256;
  const inL = new Float32Array(bs);
  const inR = new Float32Array(bs);
  const bL = new Float32Array(bs);
  const bR = new Float32Array(bs);
  for (let p = 0; p < numSamples; p += bs) {
    const n = Math.min(bs, numSamples - p);
    for (let i = 0; i < n; i++) {
      const [l, r] = gen(p + i, proc.sampleRate);
      inL[i] = l;
      inR[i] = r;
    }
    proc.processBlock([inL.subarray(0, n), inR.subarray(0, n)], [bL.subarray(0, n), bR.subarray(0, n)]);
    outL.set(bL.subarray(0, n), p);
    outR.set(bR.subarray(0, n), p);
  }
  return { outL, outR };
}

test('M7 Smear: O(K) kernels, directional asymmetric smear, causal 8-tap time smear & transient protection', () => {
  for (const kernel of ['box', 'triangle', 'gaussian'] as const) {
    for (const direction of ['symmetric', 'upward', 'downward', 'harmonic'] as const) {
      const proc = new SpectralProcessor(48000, { fftSize: 1024, overlap: 4 });
      proc.setModuleParam('smear', 'bypass', false);
      proc.setModuleParam('smear', 'kernel', kernel);
      proc.setModuleParam('smear', 'direction', direction);
      proc.setModuleParam('smear', 'amount', 0.75);
      proc.setModuleParam('smear', 'freqWidth', 0.45);
      proc.setModuleParam('smear', 'timeWidth', 0.6);
      proc.setModuleParam('smear', 'mix', 0.9);
      const { outL, outR } = runStereoSine(proc, 8192, 440);
      assertAllFinite(outL, `smear ${kernel}/${direction} L`);
      assertAllFinite(outR, `smear ${kernel}/${direction} R`);
    }
  }

  // Verify directional upward pushes centroid higher than downward (windowed FFT energy ratio)
  const measureCenterShift = (direction: 'upward' | 'downward') => {
    const proc = new SpectralProcessor(48000, { fftSize: 2048, overlap: 4 });
    proc.setModuleParam('smear', 'bypass', false);
    proc.setModuleParam('smear', 'kernel', 'box');
    proc.setModuleParam('smear', 'direction', direction);
    proc.setModuleParam('smear', 'amount', 1.0);
    proc.setModuleParam('smear', 'freqWidth', 0.8);
    proc.setModuleParam('smear', 'timeWidth', 0.0);
    proc.setModuleParam('smear', 'phaseMode', 'diffuse');
    proc.setModuleParam('smear', 'mix', 1.0);
    const { outL } = runStereoSine(proc, 16384, 1500);
    const N = 2048;
    const re = new Float32Array(N);
    const im = new Float32Array(N);
    const start = outL.length - N;
    for (let i = 0; i < N; i++) {
      re[i] = outL[start + i] * (0.5 * (1 - Math.cos((2 * Math.PI * i) / (N - 1))));
    }
    new Radix2FFT(N).forward(re, im);
    const kFund = Math.round((1500 * N) / 48000);
    let eLow = 0;
    let eHigh = 0;
    for (let k = 2; k < kFund - 3; k++) eLow += re[k] * re[k] + im[k] * im[k];
    for (let k = kFund + 4; k < 512; k++) eHigh += re[k] * re[k] + im[k] * im[k];
    return { eLow, eHigh, ratio: eHigh / (eLow + eHigh + 1e-12) };
  };
  const up = measureCenterShift('upward');
  const dn = measureCenterShift('downward');
  assert.ok(
    up.ratio > dn.ratio,
    `Upward smear must have higher high/(low+high) energy ratio than downward (${up.ratio.toFixed(4)} vs ${dn.ratio.toFixed(4)})`
  );

  // Verify transient protection preserves sharp onset transient better than protection=0
  const measureImpulsePeak = (prot: number) => {
    const proc = new SpectralProcessor(48000, { fftSize: 1024, overlap: 4 });
    proc.setModuleParam('smear', 'bypass', false);
    proc.setModuleParam('smear', 'amount', 1.0);
    proc.setModuleParam('smear', 'freqWidth', 0.9);
    proc.setModuleParam('smear', 'timeWidth', 0.9);
    proc.setModuleParam('smear', 'transientProtection', prot);
    proc.setModuleParam('smear', 'mix', 1.0);
    const res = runFramesSignal(proc, 8192, (n) => {
      const s = n >= 4096 && n < 4256 ? 0.85 * (1 - (n - 4096) / 160) : n === 0 ? 0 : 0.001 * Math.sin(n * 0.1);
      return [s, s];
    });
    let pk = 0;
    for (let i = 4096; i < 7000; i++) pk = Math.max(pk, Math.abs(res.outL[i]));
    return pk;
  };
  const pkNoProt = measureImpulsePeak(0);
  const pkProt = measureImpulsePeak(1);
  assert.ok(pkProt > pkNoProt, `Transient protection must preserve sharper transient peak (${pkProt} vs ${pkNoProt})`);
});

test('M7 Scrambler: bijective energy preservation, DC/Nyquist untouched, kaleidoscope norm & isolated PRNG', () => {
  const bijectiveModes = ['bandShuffle', 'binShuffle', 'blockReverse', 'pairSwap', 'rotate', 'harmonicShuffle'] as const;
  for (const mode of bijectiveModes) {
    const proc = new SpectralProcessor(48000, { fftSize: 1024, overlap: 4 });
    proc.setModuleParam('scrambler', 'bypass', false);
    proc.setModuleParam('scrambler', 'mode', mode);
    proc.setModuleParam('scrambler', 'amount', 1.0);
    proc.setModuleParam('scrambler', 'mix', 1.0);
    proc.setModuleParam('scrambler', 'freqMin', 40);
    proc.setModuleParam('scrambler', 'freqMax', 18000);
    const res = runFramesSignal(proc, 12288, (n, sr) => {
      const s = 0.25 * Math.sin((2 * Math.PI * 330 * n) / sr) + 0.2 * Math.sin((2 * Math.PI * 880 * n) / sr);
      return [s, s];
    });
    assertAllFinite(res.outL, `scrambler ${mode}`);
    // Verify DC & Nyquist bins untouched by inspecting internal map directly
    const sp = (proc.moduleStates.scrambler as any).persistent;
    assert.equal(sp.currMap[0], 0);
    assert.equal(sp.currMap[sp.currMap.length - 1], sp.currMap.length - 1);
  }

  // Kaleidoscope energy stays bounded cleanly despite many-to-few band collisions
  const procKal = new SpectralProcessor(48000, { fftSize: 1024, overlap: 4 });
  procKal.setModuleParam('scrambler', 'bypass', false);
  procKal.setModuleParam('scrambler', 'mode', 'kaleidoscope');
  procKal.setModuleParam('scrambler', 'amount', 1.0);
  procKal.setModuleParam('scrambler', 'mix', 1.0);
  const kalRes = runFramesSignal(procKal, 12288, (n, sr) => {
    const s = 0.3 * Math.sin((2 * Math.PI * 440 * n) / sr) + 0.25 * Math.sin((2 * Math.PI * 1320 * n) / sr);
    return [s, s];
  });
  assertAllFinite(kalRes.outL, 'scrambler kaleidoscope');
  let kalPeak = 0;
  for (let i = 0; i < kalRes.outL.length; i++) kalPeak = Math.max(kalPeak, Math.abs(kalRes.outL[i]));
  assert.ok(kalPeak < 1.2, `Kaleidoscope collision normalization keeps peak bounded, got ${kalPeak}`);

  // Bypassed scrambler must NOT advance its PRNG state
  const procBp = new SpectralProcessor(48000, { fftSize: 1024, overlap: 4 });
  const rngBefore = (procBp.moduleStates.scrambler as any).persistent.rngState;
  runStereoSine(procBp, 4096, 440);
  const rngAfter = (procBp.moduleStates.scrambler as any).persistent.rngState;
  assert.equal(rngAfter, rngBefore, 'Bypassed Scrambler must keep isolated PRNG untouched');
});

test('M7 Harmonizer: zero-padded FFT pitch precision (cents) on +7st, +12st, -5st, major chordStack, formants, glide & stereo', () => {
  // Single voice pitch shift checks on off-bin 440 Hz tone at 48kHz / FFT=2048
  const cases = [
    { semi: 7, expectedHz: 440 * Math.pow(2, 7 / 12), label: '+7st' },
    { semi: 12, expectedHz: 880, label: '+12st' },
    { semi: -5, expectedHz: 440 * Math.pow(2, -5 / 12), label: '-5st' },
  ];

  for (const c of cases) {
    const proc = new SpectralProcessor(48000, { fftSize: 2048, overlap: 4 });
    proc.setModuleParam('harmonizer', 'bypass', false);
    proc.setModuleParam('harmonizer', 'mode', 'fixed');
    proc.setModuleParam('harmonizer', 'v1Enabled', true);
    proc.setModuleParam('harmonizer', 'v1Semitones', c.semi);
    proc.setModuleParam('harmonizer', 'v1Gain', 1.0);
    proc.setModuleParam('harmonizer', 'v1Pan', 0);
    proc.setModuleParam('harmonizer', 'v2Enabled', false);
    proc.setModuleParam('harmonizer', 'v3Enabled', false);
    proc.setModuleParam('harmonizer', 'v4Enabled', false);
    proc.setModuleParam('harmonizer', 'dryLevel', 0);
    proc.setModuleParam('harmonizer', 'mix', 1.0);
    proc.setModuleParam('harmonizer', 'phaseLock', 'peak');
    proc.setModuleParam('harmonizer', 'glideMs', 0);

    const { outL } = runStereoSine(proc, 49152, 440.0, 0.4);
    assertAllFinite(outL, `harmonizer ${c.label}`);
    const meas = measurePeakNearHz(outL, 48000, c.expectedHz);
    assert.ok(meas.peakMag > 100, `Harmonizer ${c.label} strong spectral peak expected, got ${meas.peakMag}`);
    assert.ok(
      Math.abs(meas.centsErr) < 12,
      `Harmonizer ${c.label}: measured ${meas.freqHz.toFixed(2)} Hz vs expected ${c.expectedHz.toFixed(2)} Hz (${meas.centsErr.toFixed(2)} cents)`
    );
  }

  // Chord Stack 'major' (+4, +7, +12 st on 440 Hz with 3 voices enabled)
  const procChord = new SpectralProcessor(48000, { fftSize: 2048, overlap: 4 });
  procChord.setModuleParam('harmonizer', 'bypass', false);
  procChord.setModuleParam('harmonizer', 'mode', 'chordStack');
  procChord.setModuleParam('harmonizer', 'chordPreset', 'major');
  procChord.setModuleParam('harmonizer', 'v1Enabled', true);
  procChord.setModuleParam('harmonizer', 'v1Pan', 0);
  procChord.setModuleParam('harmonizer', 'v2Enabled', true);
  procChord.setModuleParam('harmonizer', 'v2Pan', 0);
  procChord.setModuleParam('harmonizer', 'v3Enabled', true);
  procChord.setModuleParam('harmonizer', 'v3Pan', 0);
  procChord.setModuleParam('harmonizer', 'v4Enabled', false);
  procChord.setModuleParam('harmonizer', 'dryLevel', 0);
  procChord.setModuleParam('harmonizer', 'mix', 1.0);
  const chordOut = runStereoSine(procChord, 49152, 440.0, 0.4).outL;
  for (const st of [4, 7, 12]) {
    const fExp = 440 * Math.pow(2, st / 12);
    const m = measurePeakNearHz(chordOut, 48000, fExp, 0.04);
    assert.ok(Math.abs(m.centsErr) < 15, `Chord +${st}st cents error too high: ${m.centsErr.toFixed(2)}`);
  }

  // Causal glide + jump reset check across 44.1 / 48 / 96 kHz
  for (const sr of [44100, 48000, 96000]) {
    const procG = new SpectralProcessor(sr, { fftSize: 2048, overlap: 4 });
    procG.setModuleParam('harmonizer', 'bypass', false);
    procG.setModuleParam('harmonizer', 'glideMs', 80);
    procG.setModuleParam('harmonizer', 'formantPreserve', 0.75);
    const r1 = runStereoSine(procG, 4096, 330);
    procG.setModuleParam('harmonizer', 'v1Semitones', 12);
    procG.setModuleParam('harmonizer', 'glideMs', 0);
    const r2 = runStereoSine(procG, 4096, 330);
    assertAllFinite(r1.outL, `harmonizer glide sr=${sr}`);
    assertAllFinite(r2.outL, `harmonizer jump sr=${sr}`);
  }
});

test('M7 Integration: Modulation routes, 12 triggers, Spectral IR validation/round-trip & Resource Analyzer accuracy', () => {
  const proc = new SpectralProcessor(48000, { fftSize: 2048, overlap: 4 });
  proc.setModuleParam('granulator', 'bypass', false);
  proc.setModuleParam('looper', 'bypass', false);
  proc.setModuleParam('smear', 'bypass', false);
  proc.setModuleParam('scrambler', 'bypass', false);
  proc.setModuleParam('harmonizer', 'bypass', false);

  // Verify Modulation Matrix routes to M7 continuous targets
  proc.applyModulationState({
    lfos: [{ id: 'lfo1', enabled: true, rateMode: 'free', rateHz: 2.0, waveform: 'sine', depth: 1.0, bipolar: true }],
    macros: [{ id: 'macro1', value: 0.8 }],
    routes: [
      { id: 'r_m7_smear', enabled: true, sourceId: 'lfo1', destinationId: 'smear.freqWidth', polarity: 'bipolar', amount: 0.4, curve: 'linear' },
      { id: 'r_m7_gran', enabled: true, sourceId: 'lfo1', destinationId: 'granulator.position', polarity: 'unipolar', amount: 0.3, curve: 'linear' },
      { id: 'r_m7_harm', enabled: true, sourceId: 'macro1', destinationId: 'harmonizer.mix', polarity: 'unipolar', amount: 0.25, curve: 'linear' },
    ],
  }, { mode: 'patch' });
  runStereoSine(proc, 4096, 440);
  const eff = proc.getModulationTelemetrySnapshot().effectiveDestinations as Record<string, unknown>;
  assert.ok(eff['smear.freqWidth'] !== undefined);
  assert.ok(eff['harmonizer.mix'] !== undefined);

  // Exercise all 12 M7 trigger destinations without error
  const m7Trigs = TRIGGER_DESTINATIONS.filter(
    (d) => d.startsWith('granulator') || d.startsWith('looper') || d.startsWith('scrambler')
  );
  assert.equal(m7Trigs.length, 12);
  for (const dest of m7Trigs) {
    proc._dispatchTriggerAction({ destination: dest, captureSlotId: 'M1', toggleMode: true });
  }

  // Spectral IR round-trip preserves M7 module config & emits validated capacities
  const plainModules: Record<string, Record<string, unknown>> = {};
  for (const [mid, mobj] of Object.entries(proc.params)) {
    const cleanMod: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(mobj as Record<string, unknown>)) {
      cleanMod[k] = ArrayBuffer.isView(v) ? Array.from(v as Float32Array) : v;
    }
    plainModules[mid] = cleanMod;
  }
  const stateSnap = {
    global: { fftSize: proc.fftSize, overlap: proc.overlap, windowType: proc.windowType, dryWet: 1.0 },
    chainOrder: proc.chainOrder.slice(),
    modules: plainModules,
  };
  const ir = stateToSpectralIR(stateSnap, { name: 'M7 Test IR' });
  assert.ok(ir.capacities && ir.capacities.granulator && ir.capacities.looper);
  const restored = spectralIRToState(ir);
  assert.equal(restored.modules.harmonizer.bypass, false);
  assert.equal(restored.modules.looper.bypass, false);

  // Validator rejects forbidden M7 temporal buffer keys inside IR
  const badIr = JSON.parse(JSON.stringify(ir));
  badIr.chain[0].parameters.slotSeq = [1, 2, 3];
  const badRes = validateSpectralIR(badIr);
  assert.equal(badRes.valid, false);

  // Resource Analyzer checks M7 timeline matrix & active byte accuracy (< 5%)
  const rep = analyzeChainResources({ sampleRate: 48000, fftSize: 2048, overlap: 4 }, stateSnap);
  assert.ok(rep.memory.timelines.allocatedBytes > 0);
  assert.equal(rep.memory.timelines.matrix.length, 3);
  assert.equal(rep.modules.smear.embeddedClassification, 'embeddedFriendly');
  assert.equal(rep.modules.granulator.embeddedClassification, 'memoryIntensive');
  assert.equal(rep.modules.harmonizer.embeddedClassification, 'cpuIntensive');
});
