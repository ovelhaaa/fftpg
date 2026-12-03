/**
 * M8.0 Qualification — Spectral Smear Energy Bounds, Boundaries, Width Continuity & Complex History
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { SpectralProcessor } from './runtime/spectral-processor.js';
import { smearModule } from './modules/smear.js';
import { createSpectralFrameContext } from './core/spectral-frame.js';

test('M8.0 Smear: energy conservation bound, out-of-band preservation, and DC/Nyquist isolation', () => {
  const cfg = { sampleRate: 48000, fftSize: 1024, overlap: 4, windowType: 'hann', coherentGain: 0.5 };
  const frame = createSpectralFrameContext(cfg);
  const K = frame.numBins;
  const binHz = cfg.sampleRate / cfg.fftSize;

  for (const kernel of ['box', 'triangle', 'gaussian'] as const) {
    for (const direction of ['symmetric', 'upward', 'downward', 'harmonic'] as const) {
      const state = smearModule.prepare(cfg, frame.shared, { amount: 1.0, mix: 1.0 });
      const params = {
        bypass: false,
        amount: 1.0,
        freqWidth: 0.9,
        lowWidth: 0.5,
        highWidth: 1.8,
        timeWidth: 0.7,
        direction,
        kernel,
        transientProtection: 0,
        phaseMode: 'coherentSpread',
        energyMode: 'energy',
        freqMin: 300,
        freqMax: 6000,
        mix: 1.0,
      };

      const startBin = Math.floor(300 / binHz);
      const endBin = Math.ceil(6000 / binHz);

      // Impulse near start, center, end + out-of-band probes at DC, bin 2, bin K-2, Nyquist
      for (const probeBin of [startBin, Math.floor((startBin + endBin) / 2), endBin]) {
        smearModule.reset(state, 'RESET', params as any);
        frame.magL.fill(0);
        frame.phaseL.fill(0);
        frame.magR.fill(0);
        frame.phaseR.fill(0);
        frame.magL[0] = 0.25;
        frame.magL[2] = 0.35;
        frame.magL[probeBin] = 10.0;
        frame.magL[K - 2] = 0.45;
        frame.magL[K - 1] = 0.15;

        let eInBand = 0;
        for (let k = startBin; k <= endBin; k++) eInBand += frame.magL[k] * frame.magL[k];

        smearModule.process(frame, state, params, { inStftLoop: false });

        let eOutBand = 0;
        for (let k = startBin; k <= endBin; k++) eOutBand += frame.magL[k] * frame.magL[k];

        assert.ok(
          eOutBand <= eInBand * 1.001 + 1e-6,
          `${kernel}/${direction} probe=${probeBin}: energy grew (${eOutBand} > ${eInBand})`
        );
        // Out-of-band bins including DC and Nyquist must remain strictly untouched
        assert.ok(Math.abs(frame.magL[0] - 0.25) < 1e-6);
        assert.ok(Math.abs(frame.magL[2] - 0.35) < 1e-6);
        assert.ok(Math.abs(frame.magL[K - 2] - 0.45) < 1e-6);
        assert.ok(Math.abs(frame.magL[K - 1] - 0.15) < 1e-6);
      }
    }
  }
});

test('M8.0 Smear: C0 continuity as freqWidth approaches 0 and complex history warm-up on mode switch', () => {
  const cfg = { sampleRate: 48000, fftSize: 1024, overlap: 4, windowType: 'hann', coherentGain: 0.5 };
  const frame = createSpectralFrameContext(cfg);
  const K = frame.numBins;

  const evalWidth = (fw: number) => {
    const f = createSpectralFrameContext(cfg);
    f.magL.fill(0);
    f.magL[30] = 5.0;
    const st = smearModule.prepare(cfg, f.shared, { amount: 1.0, mix: 1.0 });
    const p = {
      bypass: false,
      amount: 1.0,
      freqWidth: fw,
      lowWidth: 1.0,
      highWidth: 1.0,
      timeWidth: 0.0,
      direction: 'symmetric',
      kernel: 'box',
      transientProtection: 0,
      phaseMode: 'preserve',
      energyMode: 'energy',
      freqMin: 40,
      freqMax: 18000,
      mix: 1.0,
    };
    smearModule.process(f, st, p, { inStftLoop: false });
    return f.magL[31];
  };

  const atZero = evalWidth(0);
  const atTiny = evalWidth(0.001);
  const atSmall = evalWidth(0.01);
  assert.equal(atZero, 0);
  assert.ok(atTiny < 0.25, `Expected continuous small bleed near width=0, got ${atTiny}`);
  assert.ok(atSmall > atTiny);

  // Complex history lifecycle: switching from 'preserve' to 'coherentSpread' resets complexValidTaps cleanly
  const proc = new SpectralProcessor(48000, { fftSize: 1024, overlap: 4 });
  proc.setModuleParam('smear', 'bypass', false);
  proc.setModuleParam('smear', 'phaseMode', 'preserve');
  proc.setModuleParam('smear', 'timeWidth', 0.8);
  const inL = new Float32Array(2048).fill(0).map((_, i) => 0.3 * Math.sin((2 * Math.PI * 440 * i) / 48000));
  const outL = new Float32Array(2048);
  proc.processBlock([inL, inL], [outL, outL]);

  const sp = (proc.moduleStates.smear as any).persistent;
  assert.equal(sp.channels[0].complexValidTaps, 0);
  assert.ok(sp.channels[0].validTaps > 0);

  proc.setModuleParam('smear', 'phaseMode', 'coherentSpread');
  proc.processBlock([inL.subarray(0, 512), inL.subarray(0, 512)], [outL.subarray(0, 512), outL.subarray(0, 512)]);
  assert.ok(sp.channels[0].complexValidTaps >= 1 && sp.channels[0].complexValidTaps <= sp.channels[0].validTaps);

  // Newly energized silent bins in 'preserve' receive coherent accumulator phase (non-static)
  const st = smearModule.prepare(cfg, frame.shared, { amount: 1.0, mix: 1.0 });
  const pPres = {
    bypass: false,
    amount: 1.0,
    freqWidth: 0.6,
    lowWidth: 1.0,
    highWidth: 1.0,
    timeWidth: 0.0,
    direction: 'symmetric',
    kernel: 'box',
    transientProtection: 0,
    phaseMode: 'preserve',
    energyMode: 'energy',
    freqMin: 40,
    freqMax: 18000,
    mix: 1.0,
  };
  frame.magL.fill(0);
  frame.magL[30] = 5.0;
  smearModule.process(frame, st, pPres, { inStftLoop: false });
  const phFrame1 = frame.phaseL[31];
  frame.magL.fill(0);
  frame.magL[30] = 5.0;
  frame.phaseL.fill(0);
  smearModule.process(frame, st, pPres, { inStftLoop: false });
  const phFrame2 = frame.phaseL[31];
  assert.ok(Math.abs(phFrame2 - phFrame1) > 0.1, 'Newly energized bin phase must advance across frames rather than stay static');
});
