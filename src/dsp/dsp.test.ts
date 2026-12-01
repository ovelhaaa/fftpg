import test from 'node:test';
import assert from 'node:assert/strict';
import { createDspBundle } from './dsp-core.js';
import {
  FACTORY_PRESETS,
  createDefaultState,
  invertFilterCurve,
  parseAndValidatePresetJson,
  serializePresetJson,
  smoothCurve,
} from './presets.js';
import { buildWorkletSource } from './worklet-loader.js';

const { Radix2FFT, createWindowPair, SpectralProcessor, softClip } = createDspBundle();

test('Radix-2 FFT & IFFT accurately transforms impulse and sine waves across all FFT sizes', () => {
  for (const N of [512, 1024, 2048, 4096]) {
    const fft = new Radix2FFT(N);
    const re = new Float32Array(N);
    const im = new Float32Array(N);

    // 1. Unit impulse at n=0 -> flat magnitude = 1 across all bins
    re[0] = 1;
    fft.forward(re, im);
    for (let k = 0; k < N; k++) {
      const mag = Math.hypot(re[k], im[k]);
      assert.ok(Math.abs(mag - 1) < 1e-4, `Impulse bin ${k} failed for N=${N}: ${mag}`);
    }

    // 2. Pure cosine at exact bin 17 -> round-trip reconstruction RMSE < 1e-5
    const orig = new Float32Array(N);
    const kBin = 17;
    for (let n = 0; n < N; n++) {
      const s = 0.7 * Math.cos((2 * Math.PI * kBin * n) / N);
      orig[n] = s;
      re[n] = s;
      im[n] = 0;
    }

    fft.forward(re, im);
    const peakMag = Math.hypot(re[kBin], im[kBin]);
    assert.ok(Math.abs(peakMag - 0.35 * N) < 1e-2, `Peak bin mismatch for N=${N}: ${peakMag}`);

    fft.inverse(re, im);
    let errSq = 0;
    for (let n = 0; n < N; n++) {
      const diff = re[n] - orig[n];
      errSq += diff * diff;
    }
    const rmse = Math.sqrt(errSq / N);
    assert.ok(rmse < 1e-5, `IFFT round-trip RMSE too high for N=${N}: ${rmse}`);
  }
});

test('COLA normalization yields exact unity gain across all 36 (FFT Size x Overlap x Window) combinations', () => {
  const fftSizes = [512, 1024, 2048, 4096];
  const overlaps = [2, 4, 8];
  const windows = ['hann', 'blackman', 'rectangular'];

  for (const N of fftSizes) {
    for (const ov of overlaps) {
      const hop = N / ov;
      for (const winType of windows) {
        const { winA, winS } = createWindowPair(N, ov, winType);
        for (let p = 0; p < hop; p++) {
          let sum = 0;
          for (let k = 0; k < ov; k++) {
            const idx = p + k * hop;
            sum += winA[idx] * winS[idx];
          }
          assert.ok(
            Math.abs(sum - 1.0) < 1e-5,
            `COLA unity failed for N=${N}, ov=${ov}, win=${winType} at p=${p}: ${sum}`
          );
        }
      }
    }
  }
});

test('STFT neutral pass-through and latency-compensated Dry/Wet 50% mix have zero comb-filtering', () => {
  const sr = 48000;
  const N = 1024;
  const engine = new SpectralProcessor(sr, { fftSize: N, overlap: 4, windowType: 'hann', dryWet: 0.5 });
  // Ensure all modules are bypassed
  for (const id of Object.keys(engine.params)) {
    engine.setModuleParam(id, 'bypass', true);
  }

  const totalBlocks = 40;
  const blockSize = 128;
  const totalSamples = totalBlocks * blockSize;
  const inputAll = new Float32Array(totalSamples);
  const outputAll = new Float32Array(totalSamples);

  // Complex multi-tone signal inside linear knee (< 0.85)
  for (let i = 0; i < totalSamples; i++) {
    inputAll[i] =
      0.25 * Math.sin((2 * Math.PI * 440 * i) / sr) +
      0.2 * Math.sin((2 * Math.PI * 1760 * i) / sr) +
      0.15 * Math.sin((2 * Math.PI * 6123 * i) / sr);
  }

  for (let b = 0; b < totalBlocks; b++) {
    const start = b * blockSize;
    const inCh = inputAll.subarray(start, start + blockSize);
    const outL = new Float32Array(blockSize);
    const outR = new Float32Array(blockSize);
    engine.processBlock([inCh], [outL, outR]);
    outputAll.set(outL, start);
  }

  // Compare after initial N-sample latency warm-up
  const latency = engine.latencySamples ?? (N - 1);
  let maxErr = 0;
  for (let i = N + 256; i < totalSamples; i++) {
    const expected = inputAll[i - latency];
    const err = Math.abs(outputAll[i] - expected);
    if (err > maxErr) maxErr = err;
  }
  assert.ok(maxErr < 1e-4, `Dry/Wet latency mismatch or COLA error detected: maxErr=${maxErr}`);
});

test('Soft-clipper preserves unity inside [-0.85, 0.85] and strictly limits extreme peaks', () => {
  assert.equal(softClip(0.5), 0.5);
  assert.equal(softClip(-0.85), -0.85);
  assert.ok(softClip(10) < 1.0 && softClip(10) > 0.95);
  assert.ok(softClip(-10) > -1.0 && softClip(-10) < -0.95);
  assert.equal(softClip(Number.NaN), 0);
});

test('All 6 spectral modules operate cleanly and measurably transform magnitudes/phases', () => {
  const sr = 48000;
  const N = 1024;
  const engine = new SpectralProcessor(sr, { fftSize: N, overlap: 4, windowType: 'hann', dryWet: 1.0 });
  const numBins = engine.numBins!;
  const ch0 = engine.channels![0];
  const binDelayFrames = engine.binDelayFrames!;

  // 1. Filter: cut all 64 bands to -60 dB (-inf) -> output must be silent
  engine.setModuleParam('filter', 'bypass', false);
  engine.setModuleParam('filter', 'curveDb', new Array(64).fill(-60));
  const mag = new Float32Array(numBins).fill(1.0);
  engine.applyFilter(mag, numBins);
  assert.equal(mag[50], 0);

  // 2. Spectral Tracer Top-N: keeps exactly N bins; Invert keeps all except N bins
  const tracerMag = new Float32Array(numBins);
  for (let k = 0; k < numBins; k++) tracerMag[k] = k + 1;
  engine.setModuleParam('tracer', 'topN', 5);
  engine.setModuleParam('tracer', 'invert', false);
  engine.setModuleParam('tracer', 'contrast', 0);
  engine.applySpectralTracer(tracerMag, numBins);
  let nonZero = 0;
  for (let k = 0; k < numBins; k++) if (tracerMag[k] > 0) nonZero++;
  assert.equal(nonZero, 5);

  const invMag = new Float32Array(numBins);
  for (let k = 0; k < numBins; k++) invMag[k] = k + 1;
  engine.setModuleParam('tracer', 'invert', true);
  engine.applySpectralTracer(invMag, numBins);
  let invNonZero = 0;
  for (let k = 0; k < numBins; k++) if (invMag[k] > 0) invNonZero++;
  assert.equal(invNonZero, numBins - 5);

  // 3. Phase Mangler: Zero Phase zeroes every bin; Phase Crush quantizes to pi/2
  const ph = new Float32Array(numBins).fill(1.23);
  engine.setModuleParam('phase', 'zeroPhase', true);
  engine.applyPhaseMangler(ph, numBins);
  assert.equal(ph[10], 0);

  ph.fill(1.23);
  engine.setModuleParam('phase', 'zeroPhase', false);
  engine.setModuleParam('phase', 'jitter', 0);
  engine.setModuleParam('phase', 'crush', 2); // step = pi/2 (~1.5708)
  engine.applyPhaseMangler(ph, numBins);
  assert.ok(Math.abs(ph[10] - Math.PI / 2) < 1e-5);

  // 4. Pitch & Freq Shifter: +12 semitones doubles peak bin index
  const pMag = new Float32Array(numBins);
  const pPhase = new Float32Array(numBins);
  pMag[20] = 10.0;
  engine.setModuleParam('pitch', 'pitchSemitones', 12);
  engine.setModuleParam('pitch', 'freqShiftHz', 0);
  engine.setModuleParam('pitch', 'phaseLock', true);
  engine.applyPitchFreqShift(pMag, pPhase, numBins, ch0);
  assert.ok(pMag[40] > 9.9 && pMag[20] === 0, `Expected bin 20 to shift to bin 40, got ${pMag[40]}`);

  // 5. Blur & Freeze locks magnitude on freeze
  const bMag = new Float32Array(numBins).fill(2.0);
  const bPhase = new Float32Array(numBins).fill(0.5);
  engine.setModuleParam('blur', 'attack', 0);
  engine.setModuleParam('blur', 'release', 0);
  engine.setModuleParam('blur', 'freeze', false);
  engine.applyBlurFreeze(bMag, bPhase, numBins, ch0);
  engine.setModuleParam('blur', 'freeze', true);
  engine.applyBlurFreeze(bMag, bPhase, numBins, ch0);
  const silentMag = new Float32Array(numBins).fill(0.0);
  engine.applyBlurFreeze(silentMag, bPhase, numBins, ch0);
  assert.ok(Math.abs(silentMag[15] - 2.0) < 1e-5, 'Frozen magnitude should hold at 2.0');

  // 6. Spectral Delay buffers and recalls frames cleanly
  engine.setModuleParam('delay', 'curve', new Array(64).fill(0.05));
  engine.setModuleParam('delay', 'spread', 0);
  engine.setModuleParam('delay', 'feedback', 0.5);
  engine.setModuleParam('delay', 'mix', 1.0);
  const dFrames = binDelayFrames[10];
  assert.ok(dFrames > 0, 'Delay frames should be > 0 for non-zero curve');
  const dMag = new Float32Array(numBins);
  const dPhase = new Float32Array(numBins);
  dMag[10] = 5.0;
  engine.applySpectralDelay(dMag, dPhase, numBins, ch0);
  for (let f = 1; f < dFrames; f++) {
    const zMag = new Float32Array(numBins);
    const zPhase = new Float32Array(numBins);
    engine.applySpectralDelay(zMag, zPhase, numBins, ch0);
  }
  const recallMag = new Float32Array(numBins);
  const recallPhase = new Float32Array(numBins);
  engine.applySpectralDelay(recallMag, recallPhase, numBins, ch0);
  assert.ok(Math.abs(recallMag[10] - 5.0) < 1e-4, `Expected delayed bin 10 = 5.0, got ${recallMag[10]}`);
});

test('Worklet source code compiles cleanly as valid JS and presets serialize/validate safely', () => {
  const src = buildWorkletSource();
  assert.ok(src.includes("registerProcessor('spectral-lab-processor'"));
  // Syntax check using Function constructor
  assert.doesNotThrow(() => new Function(src));

  // Filter curve helpers
  const inv = invertFilterCurve([0, -60, -30]);
  assert.deepEqual(inv, [-60, 0, -30]);
  const sm = smoothCurve([0, -60, 0], -60, 6);
  assert.equal(sm[1], -30);

  // Preset JSON round-trip for all 4 factory presets
  assert.equal(FACTORY_PRESETS.length, 4);
  for (const preset of FACTORY_PRESETS) {
    const json = serializePresetJson(preset.state);
    const restored = parseAndValidatePresetJson(json);
    assert.deepEqual(restored.chainOrder, preset.state.chainOrder);
    assert.equal(restored.global.fftSize, preset.state.global.fftSize);
    assert.equal(restored.modules.filter.curveDb.length, 64);
    assert.equal(restored.modules.delay.curve.length, 64);
  }

  // Rejects malformed JSON
  assert.throws(() => parseAndValidatePresetJson('{ bad json'));
  assert.throws(() => parseAndValidatePresetJson('{}'));
  const defJson = serializePresetJson(createDefaultState());
  assert.equal(parseAndValidatePresetJson(defJson).global.windowType, 'hann');
});
