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
import { createSpectralLabWorkletProcessorClass, getWorkletModuleUrl } from './worklet-loader.js';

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

  // 5. Blur & Freeze smoothly crossfades (~3 frames) and locks magnitude on freeze
  const bMag = new Float32Array(numBins).fill(2.0);
  const bPhase = new Float32Array(numBins).fill(0.5);
  engine.setModuleParam('blur', 'attack', 0);
  engine.setModuleParam('blur', 'release', 0);
  engine.setModuleParam('blur', 'freeze', false);
  engine.applyBlurFreeze(bMag, bPhase, numBins, ch0);
  engine.setModuleParam('blur', 'freeze', true);
  // 3 frames complete the click-free freeze crossfade
  for (let f = 0; f < 3; f++) {
    const fInMag = new Float32Array(numBins).fill(2.0);
    const fInPhase = new Float32Array(numBins).fill(0.5);
    engine.applyBlurFreeze(fInMag, fInPhase, numBins, ch0);
  }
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

test('Pitch Shifter (+12 st and -12 st, phaseLock On & Off) shifts sine peaks cleanly without holes or NaN', () => {
  const sr = 48000;
  const N = 1024;
  const fft = new Radix2FFT(N);

  const cases = [
    { semi: 12, phaseLock: true, srcBin: 24, expectedBin: 48 },
    { semi: -12, phaseLock: true, srcBin: 48, expectedBin: 24 },
    { semi: 12, phaseLock: false, srcBin: 24, expectedBin: 48 },
    { semi: -12, phaseLock: false, srcBin: 48, expectedBin: 24 },
  ];

  for (const c of cases) {
    const engine = new SpectralProcessor(sr, { fftSize: N, overlap: 4, windowType: 'hann', dryWet: 1.0 });
    for (const id of Object.keys(engine.params)) {
      engine.setModuleParam(id, 'bypass', id !== 'pitch');
    }
    engine.setModuleParam('pitch', 'pitchSemitones', c.semi);
    engine.setModuleParam('pitch', 'freqShiftHz', 0);
    engine.setModuleParam('pitch', 'phaseLock', c.phaseLock);

    const freqHz = (c.srcBin * sr) / N;
    const totalBlocks = 36;
    const blockSize = 128;
    const totalSamples = totalBlocks * blockSize;
    const output = new Float32Array(totalSamples);

    for (let b = 0; b < totalBlocks; b++) {
      const inBlock = new Float32Array(blockSize);
      for (let i = 0; i < blockSize; i++) {
        const t = b * blockSize + i;
        inBlock[i] = 0.4 * Math.sin((2 * Math.PI * freqHz * t) / sr);
      }
      const outL = new Float32Array(blockSize);
      const outR = new Float32Array(blockSize);
      engine.processBlock([inBlock], [outL, outR]);
      output.set(outL, b * blockSize);
    }

    // Check finite samples and preserved energy after warm-up
    const tailStart = totalSamples - N;
    const re = new Float32Array(N);
    const im = new Float32Array(N);
    let energy = 0;
    for (let n = 0; n < N; n++) {
      const s = output[tailStart + n];
      assert.ok(Number.isFinite(s), `Non-finite output for semi=${c.semi}, phaseLock=${c.phaseLock}`);
      energy += s * s;
      const w = 0.5 * (1 - Math.cos((2 * Math.PI * n) / N));
      re[n] = s * w;
    }
    const rms = Math.sqrt(energy / N);
    assert.ok(rms > 0.08, `Energy collapsed for semi=${c.semi}, phaseLock=${c.phaseLock}: rms=${rms}`);

    fft.forward(re, im);
    let peakBin = 0;
    let peakVal = -1;
    for (let k = 1; k < N / 2; k++) {
      const m = Math.hypot(re[k], im[k]);
      if (m > peakVal) {
        peakVal = m;
        peakBin = k;
      }
    }
    assert.ok(
      Math.abs(peakBin - c.expectedBin) <= 1,
      `Expected peak near bin ${c.expectedBin} for semi=${c.semi} phaseLock=${c.phaseLock}, got bin ${peakBin}`
    );

    // For phaseLock: false pitch-up (+12 st), also confirm pull-mapping leaves no zero-bin holes on broadband input
    if (!c.phaseLock && c.semi === 12) {
      const numBins = engine.numBins!;
      const flatMag = new Float32Array(numBins).fill(1.0);
      const flatPhase = new Float32Array(numBins).fill(0.25);
      engine.applyPitchFreqShift(flatMag, flatPhase, numBins, engine.channels![0]);
      for (let k = 2; k < numBins - 2; k++) {
        assert.ok(flatMag[k] > 0.99, `Unexpected spectral hole at bin ${k} during pitch-up pull mapping`);
      }
    }
  }
});

test('Spectral Delay with high feedback (0.85) remains numerically stable and bounded by complex soft-cap', () => {
  const sr = 48000;
  const N = 1024;
  const engine = new SpectralProcessor(sr, { fftSize: N, overlap: 4, windowType: 'hann', dryWet: 1.0 });
  const numBins = engine.numBins!;
  const ch0 = engine.channels![0];
  const magCap = N * 2.0;

  engine.setModuleParam('delay', 'bypass', false);
  engine.setModuleParam('delay', 'curve', new Array(64).fill(0.02));
  engine.setModuleParam('delay', 'spread', 0);
  engine.setModuleParam('delay', 'feedback', 0.85);
  engine.setModuleParam('delay', 'mix', 0.85);

  // Drive intensely over 120 frames to trigger complex soft-cap saturation
  const testPhase = 0.73;
  let lastMag = 0;
  let lastPhase = 0;
  for (let frame = 0; frame < 120; frame++) {
    const mag = new Float32Array(numBins).fill(N * 0.8);
    const phase = new Float32Array(numBins).fill(testPhase);
    engine.applySpectralDelay(mag, phase, numBins, ch0);
    for (let k = 0; k < numBins; k++) {
      assert.ok(Number.isFinite(mag[k]) && Number.isFinite(phase[k]), `NaN/Inf in Spectral Delay frame ${frame} bin ${k}`);
      assert.ok(mag[k] <= magCap * 1.15, `Magnitude exceeded soft-cap bound: ${mag[k]} > ${magCap}`);
    }
    lastMag = mag[20];
    lastPhase = phase[20];
  }

  assert.ok(lastMag > 0 && lastMag <= magCap, `Expected bounded high-feedback magnitude, got ${lastMag}`);
  // Phase angle should remain coherent (aligned with constant driving phase)
  assert.ok(Math.abs(lastPhase - testPhase) < 1e-3, `Complex soft-cap drifted phase: ${lastPhase} vs ${testPhase}`);
});

test('Blur/Freeze cold-start in propagate mode yields coherent, finite phase progression without jumps', () => {
  const sr = 48000;
  const N = 1024;
  const engine = new SpectralProcessor(sr, { fftSize: N, overlap: 4, windowType: 'hann', dryWet: 1.0 });
  for (const id of Object.keys(engine.params)) {
    engine.setModuleParam(id, 'bypass', id !== 'blur');
  }
  // Enable freeze IMMEDIATELY from cold start (hasPrevBlurPhase === false)
  engine.setModuleParam('blur', 'attack', 0.0);
  engine.setModuleParam('blur', 'release', 0.0);
  engine.setModuleParam('blur', 'freeze', true);
  engine.setModuleParam('blur', 'phaseMode', 'propagate');

  const ch0 = engine.channels![0];
  const numBins = engine.numBins!;
  const omega = engine.omega!;
  assert.equal(ch0.hasPrevBlurPhase, false);

  // First cold-start frozen frame should capture omega[k] as safe phase delta fallback
  const m0 = new Float32Array(numBins).fill(1.5);
  const p0 = new Float32Array(numBins).fill(0.4);
  engine.applyBlurFreeze(m0, p0, numBins, ch0);
  assert.ok(Math.abs(ch0.frozenPhaseDelta[12] - omega[12]) < 1e-6, 'Cold-start freeze should fall back to omega[k]');

  // 1) True cold-start STFT blocks (freeze active on frame 0 with partial Hann window) -> finite & non-silent
  const engineCold = new SpectralProcessor(sr, { fftSize: N, overlap: 4, windowType: 'hann', dryWet: 1.0 });
  for (const id of Object.keys(engineCold.params)) {
    engineCold.setModuleParam(id, 'bypass', id !== 'blur');
  }
  engineCold.setModuleParam('blur', 'freeze', true);
  engineCold.setModuleParam('blur', 'phaseMode', 'propagate');

  let coldMax = 0;
  for (let b = 0; b < 16; b++) {
    const inBlock = new Float32Array(128);
    for (let i = 0; i < 128; i++) {
      inBlock[i] = 0.35 * Math.sin((2 * Math.PI * 440 * (b * 128 + i)) / sr);
    }
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);
    engineCold.processBlock([inBlock], [outL, outR]);
    for (let i = 0; i < 128; i++) {
      assert.ok(Number.isFinite(outL[i]), 'Cold-start freeze produced NaN/Infinity');
      const a = Math.abs(outL[i]);
      if (a > coldMax) coldMax = a;
    }
  }
  assert.ok(coldMax > 0.01 && coldMax < 1.0, `Unexpected frame-0 cold-start freeze output level: ${coldMax}`);

  // 2) Bypass -> Freeze transition (verifies prevBlurPhase & envMag sync while bypassed + 3-frame crossfade)
  const engineBypass = new SpectralProcessor(sr, { fftSize: N, overlap: 4, windowType: 'hann', dryWet: 1.0 });
  for (const id of Object.keys(engineBypass.params)) {
    engineBypass.setModuleParam(id, 'bypass', true);
  }
  engineBypass.setModuleParam('blur', 'attack', 0.5);
  engineBypass.setModuleParam('blur', 'phaseMode', 'propagate');

  let sampleIdx = 0;
  const runSineBlocks = (blocks: number) => {
    let peak = 0;
    for (let b = 0; b < blocks; b++) {
      const inBlock = new Float32Array(128);
      for (let i = 0; i < 128; i++) {
        inBlock[i] = 0.35 * Math.sin((2 * Math.PI * 440 * sampleIdx++) / sr);
      }
      const outL = new Float32Array(128);
      const outR = new Float32Array(128);
      engineBypass.processBlock([inBlock], [outL, outR]);
      for (let i = 0; i < 128; i++) {
        assert.ok(Number.isFinite(outL[i]), 'Bypass-to-freeze produced NaN/Infinity');
        const a = Math.abs(outL[i]);
        if (a > peak) peak = a;
      }
    }
    return peak;
  };

  // Warm up with blur bypassed
  runSineBlocks(16);
  assert.equal(engineBypass.channels![0].hasPrevBlurPhase, true, 'prevBlurPhase must stay synced while bypassed');
  // Un-bypass and freeze simultaneously, then feed silence -> frozen tone must sustain strongly
  engineBypass.setModuleParam('blur', 'bypass', false);
  engineBypass.setModuleParam('blur', 'freeze', true);
  runSineBlocks(6);

  let frozenPeak = 0;
  const silence = new Float32Array(128);
  for (let b = 0; b < 12; b++) {
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);
    engineBypass.processBlock([silence], [outL, outR]);
    for (let i = 0; i < 128; i++) {
      assert.ok(Number.isFinite(outL[i]));
      const a = Math.abs(outL[i]);
      if (a > frozenPeak) frozenPeak = a;
    }
  }
  assert.ok(frozenPeak > 0.15 && frozenPeak < 0.6, `Expected coherent sustained freeze level, got ${frozenPeak}`);
});

test('Modular AudioWorklet processor instantiates cleanly and presets serialize/validate safely', () => {
  const workletUrl = getWorkletModuleUrl();
  assert.ok(typeof workletUrl === 'string' && workletUrl.includes('processor.js'));
  class MockBase {
    port = { onmessage: null as any, postMessage: (_m: any) => {} };
  }
  const WorkletCtor = createSpectralLabWorkletProcessorClass(MockBase, () => 48000);
  const proc = new WorkletCtor({ processorOptions: { initialConfig: { fftSize: 1024, overlap: 4, windowType: 'hann' } } });
  assert.equal(proc.engine.fftSize, 1024);

  // Filter curve helpers
  const inv = invertFilterCurve([0, -60, -30]);
  assert.deepEqual(inv, [-60, 0, -30]);
  const sm = smoothCurve([0, -60, 0], -60, 6);
  assert.equal(sm[1], -30);

  // Preset JSON round-trip for all factory presets (77 legacy + 18 M7 = 95)
  assert.equal(FACTORY_PRESETS.length, 95);
  for (const preset of FACTORY_PRESETS) {
    const json = serializePresetJson(preset.state);
    const restored = parseAndValidatePresetJson(json);
    assert.deepEqual(restored.chainOrder, preset.state.chainOrder);
    assert.equal(restored.global.fftSize, preset.state.global.fftSize);
    assert.equal(restored.modules.filter.curveDb.length, 64);
    assert.equal(restored.modules.delay.curve.length, 64);
    assert.equal(restored.modules.pan.curvePan.length, 64);
    assert.ok(restored.modules.warp, 'Restored preset must contain warp module');
    assert.ok(restored.modules.vocoder, 'Restored preset must contain vocoder module');
  }

  // Rejects malformed JSON
  assert.throws(() => parseAndValidatePresetJson('{ bad json'));
  assert.throws(() => parseAndValidatePresetJson('{}'));
  const defJson = serializePresetJson(createDefaultState());
  assert.equal(parseAndValidatePresetJson(defJson).global.windowType, 'hann');
});

test('Spectral Quantizer passes in-scale bins near 1.0 and attenuates off-scale bins proportionally to depth', () => {
  const sr = 48000;
  const N = 4096; // High bin resolution (~11.72 Hz/bin)
  const engine = new SpectralProcessor(sr, { fftSize: N, overlap: 4, windowType: 'hann', dryWet: 1.0 });
  const numBins = engine.numBins!;
  const binHz = sr / N;

  // Root = A (9), scale = fifthOctave ([0, 7] -> A and E only)
  engine.setModuleParam('quantizer', 'bypass', false);
  engine.setModuleParam('quantizer', 'root', 9);
  engine.setModuleParam('quantizer', 'scale', 'fifthOctave');
  engine.setModuleParam('quantizer', 'sharpness', 0.9);
  engine.setModuleParam('quantizer', 'depth', 0.9);

  // Bin closest to A6 (1760 Hz -> bin 150 = 1757.81 Hz, ~2 cents from exact A6) -> in scale
  const binA6 = Math.round(1760 / binHz);
  // Bin closest to C7 (~2093 Hz, 3 semitones away from A / 4 from E) -> clearly off scale
  const binC7 = Math.round(2093 / binHz);

  const mag = new Float32Array(numBins).fill(1.0);
  engine.applyQuantizer(mag, numBins);

  assert.ok(mag[binA6] > 0.95, `In-scale bin A6 should have gain near 1.0, got ${mag[binA6]}`);
  // At depth = 0.9, far off-scale bin should approach (1 - depth) = 0.1
  assert.ok(mag[binC7] < 0.15, `Off-scale bin C7 should be attenuated near 0.1, got ${mag[binC7]}`);

  // Reducing depth to 0.4 should proportionally raise the off-scale floor near 0.6
  engine.setModuleParam('quantizer', 'depth', 0.4);
  const magHalf = new Float32Array(numBins).fill(1.0);
  engine.applyQuantizer(magHalf, numBins);
  assert.ok(
    magHalf[binC7] > 0.55 && magHalf[binC7] < 0.65,
    `Off-scale attenuation should scale proportionally with depth (0.4 -> ~0.6), got ${magHalf[binC7]}`
  );
  assert.ok(magHalf[binA6] > 0.97, `In-scale bin should remain near 1.0 at depth=0.4, got ${magHalf[binA6]}`);

  // Verify sharpness narrows passband around a slightly detuned bin (~0.3 semitones from A6)
  engine.setModuleParam('quantizer', 'depth', 1.0);
  engine.setModuleParam('quantizer', 'sharpness', 0.15);
  const magWide = new Float32Array(numBins).fill(1.0);
  engine.applyQuantizer(magWide, numBins);

  engine.setModuleParam('quantizer', 'sharpness', 0.95);
  const magSharp = new Float32Array(numBins).fill(1.0);
  engine.applyQuantizer(magSharp, numBins);
  assert.ok(
    magSharp[binA6 + 3] < magWide[binA6 + 3] * 0.5,
    `Higher sharpness should significantly narrow bin selectivity (${magSharp[binA6 + 3]} vs ${magWide[binA6 + 3]})`
  );
});

test('Spectral Pan converts mono input into distinct L/R stereo output with equal-power conservation', () => {
  const sr = 48000;
  const N = 1024;
  const engine = new SpectralProcessor(sr, { fftSize: N, overlap: 4, windowType: 'hann', dryWet: 1.0 });
  for (const id of Object.keys(engine.params)) {
    engine.setModuleParam(id, 'bypass', id !== 'pan');
  }

  // Hard pan Left on low/mid bands and Hard pan Right on high bands
  const panCurve = new Array(64).fill(0).map((_, i) => (i < 32 ? -1.0 : 1.0));
  engine.setModuleParam('pan', 'mode', 'curve');
  engine.setModuleParam('pan', 'width', 1.0);
  engine.setModuleParam('pan', 'curvePan', panCurve);

  // Feed a mono dual-tone signal: 300 Hz (low -> hard L) + 4000 Hz (high -> hard R)
  const blockSize = 128;
  const totalBlocks = 48;
  let energyL = 0;
  let energyR = 0;
  let diffEnergy = 0;
  let inputEnergy = 0;

  const startMeasureBlock = 20; // after STFT latency & pan smoother convergence
  for (let b = 0; b < totalBlocks; b++) {
    const monoIn = new Float32Array(blockSize);
    for (let i = 0; i < blockSize; i++) {
      const t = b * blockSize + i;
      monoIn[i] =
        0.25 * Math.sin((2 * Math.PI * 300 * t) / sr) +
        0.25 * Math.sin((2 * Math.PI * 4000 * t) / sr);
    }
    const outL = new Float32Array(blockSize);
    const outR = new Float32Array(blockSize);
    // Explicitly pass MONO input [monoIn] with STEREO output [outL, outR]
    engine.processBlock([monoIn], [outL, outR]);

    for (let i = 0; i < blockSize; i++) {
      assert.ok(Number.isFinite(outL[i]) && Number.isFinite(outR[i]), 'Spectral Pan produced NaN/Infinity');
      if (b >= startMeasureBlock) {
        energyL += outL[i] * outL[i];
        energyR += outR[i] * outR[i];
        const d = outL[i] - outR[i];
        diffEnergy += d * d;
        inputEnergy += monoIn[i] * monoIn[i];
      }
    }
  }

  assert.ok(diffEnergy > 0.5, `Expected distinct L and R stereo channels from mono input, got diffEnergy=${diffEnergy}`);
  // Equal-power law: (E_L + E_R) / 2 should closely match mono input energy E_in
  const avgStereoPower = (energyL + energyR) / 2;
  const ratio = avgStereoPower / inputEnergy;
  assert.ok(
    ratio > 0.88 && ratio < 1.12,
    `Equal-power conservation violated: avgStereoPower/inputEnergy = ${ratio}`
  );
});

test('Gate & Decimator stays numerically stable and transforms frames with frameHold, binGroup, and gateThresh', () => {
  const sr = 48000;
  const N = 1024;
  const engine = new SpectralProcessor(sr, { fftSize: N, overlap: 4, windowType: 'hann', dryWet: 1.0 });
  for (const id of Object.keys(engine.params)) {
    engine.setModuleParam(id, 'bypass', id !== 'decimator');
  }
  engine.setModuleParam('decimator', 'frameHold', 6);
  engine.setModuleParam('decimator', 'binGroup', 4);
  engine.setModuleParam('decimator', 'gateThresh', 0.35);
  engine.setModuleParam('decimator', 'gateSmooth', 0.4);

  const numBins = engine.numBins!;
  const ch0 = engine.channels![0];

  // Unit check: binGroup=4 equalizes adjacent 4-bin groups, gate attenuates quiet bins
  const m1 = new Float32Array(numBins).fill(0.05);
  m1[9] = 4.0; // strong peak inside group [9, 10, 11, 12]
  engine.applyDecimator(m1, numBins, ch0);
  assert.ok(Math.abs(m1[9] - m1[10]) < 1e-6 && Math.abs(m1[11] - m1[12]) < 1e-6, 'binGroup should average adjacent bins');
  assert.ok(m1[50] < 0.04, `Quiet bin below gateThresh should be attenuated, got ${m1[50]}`);

  // Next frame (counter=1 < frameHold=6) should hold previous spectrum even if input changes
  const m2 = new Float32Array(numBins).fill(0.0);
  engine.applyDecimator(m2, numBins, ch0);
  assert.ok(m2[9] > 0.5, `frameHold should retain held bin magnitude on subsequent frame, got ${m2[9]}`);

  // Full STFT block stability check
  let maxOut = 0;
  for (let b = 0; b < 32; b++) {
    const inBlock = new Float32Array(128);
    for (let i = 0; i < 128; i++) {
      const t = b * 128 + i;
      inBlock[i] = 0.35 * Math.sin((2 * Math.PI * 520 * t) / sr) + 0.1 * Math.sin((2 * Math.PI * 2100 * t) / sr);
    }
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);
    engine.processBlock([inBlock], [outL, outR]);
    for (let i = 0; i < 128; i++) {
      assert.ok(Number.isFinite(outL[i]) && Number.isFinite(outR[i]), 'Decimator produced NaN/Infinity');
      const a = Math.abs(outL[i]);
      if (a > maxOut) maxOut = a;
    }
  }
  assert.ok(maxOut > 0.05 && maxOut < 1.0, `Unexpected Decimator output level: ${maxOut}`);
});

test('Backwards compatibility: v1 JSON preset with only 6 modules migrates cleanly to 11 modules', () => {
  const legacyV1Preset = {
    version: 1,
    presetName: 'Legacy v1 Patch',
    global: {
      fftSize: 2048,
      overlap: 4,
      windowType: 'blackman',
      dryWet: 0.75,
    },
    chainOrder: ['pitch', 'filter', 'delay', 'blur', 'tracer', 'phase'],
    modules: {
      filter: { bypass: false, curveDb: new Array(64).fill(-3) },
      blur: { bypass: false, attack: 0.2, release: 0.8, freeze: false, phaseMode: 'propagate' },
      delay: { bypass: true, curve: new Array(64).fill(0.3), feedback: 0.5, spread: 0.1, mix: 0.5 },
      pitch: { bypass: false, pitchSemitones: 5, freqShiftHz: -20, phaseLock: true },
      tracer: { bypass: true, topN: 16, invert: true, contrast: 0.3 },
      phase: { bypass: true, jitter: 0.1, crush: 4, zeroPhase: false },
    },
  };

  const migrated = parseAndValidatePresetJson(JSON.stringify(legacyV1Preset));
  assert.equal(migrated.presetName, 'Legacy v1 Patch');
  assert.equal(migrated.global.windowType, 'blackman');
  assert.equal(migrated.global.dryWet, 0.75);
  assert.equal(migrated.chainOrder.length, 24);
  // Original 6-module ordering preserved at front, 5 M2 + 3 M3 + 2 M4 modules appended at end
  assert.deepEqual(migrated.chainOrder.slice(0, 6), ['pitch', 'filter', 'delay', 'blur', 'tracer', 'phase']);
  assert.deepEqual(migrated.chainOrder.slice(6), ['quantizer', 'decimator', 'pan', 'warp', 'vocoder', 'math', 'morph', 'contrast', 'selectiveFreeze', 'bloom', 'resonator', 'diffusionReverb', 'feedbackMatrix', 'granulator', 'looper', 'smear', 'scrambler', 'harmonizer']);

  // Existing v1 module params preserved
  assert.equal(migrated.modules.pitch.pitchSemitones, 5);
  assert.equal(migrated.modules.blur.phaseMode, 'propagate');

  // New modules safely initialized in bypass: true
  assert.equal(migrated.modules.quantizer.bypass, true);
  assert.equal(migrated.modules.decimator.bypass, true);
  assert.equal(migrated.modules.pan.bypass, true);
  assert.equal(migrated.modules.pan.curvePan.length, 64);
  assert.equal(migrated.modules.warp.bypass, true);
  assert.equal(migrated.modules.vocoder.bypass, true);
  assert.equal(migrated.modules.math.bypass, true);
  assert.equal(migrated.modules.morph.bypass, true);
  assert.equal(migrated.modules.contrast.bypass, true);
});

test('Spectral Stretch & Warp neutrality: active with amount=0 preserves signal with zero NaN and zero frequency shift', () => {
  const sr = 48000;
  const N = 1024;
  const fft = new Radix2FFT(N);
  const engine = new SpectralProcessor(sr, { fftSize: N, overlap: 4, windowType: 'hann', dryWet: 1.0 });

  for (const id of Object.keys(engine.params)) {
    engine.setModuleParam(id, 'bypass', id !== 'warp');
  }
  engine.setModuleParam('warp', 'mode', 'stretch');
  engine.setModuleParam('warp', 'amount', 0.0);
  engine.setModuleParam('warp', 'pivotHz', 440);
  engine.setModuleParam('warp', 'lfoRate', 0.0);
  engine.setModuleParam('warp', 'mix', 1.0);
  engine.setModuleParam('warp', 'phaseMode', 'vocoder');

  const srcBin = 16;
  const freqHz = (srcBin * sr) / N;
  const blockSize = 128;
  const totalBlocks = 32;
  const totalSamples = totalBlocks * blockSize;
  const inputAll = new Float32Array(totalSamples);
  const outputAll = new Float32Array(totalSamples);

  for (let i = 0; i < totalSamples; i++) {
    inputAll[i] = 0.4 * Math.sin((2 * Math.PI * freqHz * i) / sr);
  }

  for (let b = 0; b < totalBlocks; b++) {
    const start = b * blockSize;
    const inCh = inputAll.subarray(start, start + blockSize);
    const outL = new Float32Array(blockSize);
    const outR = new Float32Array(blockSize);
    engine.processBlock([inCh], [outL, outR]);
    outputAll.set(outL, start);
  }

  const latency = engine.latencySamples ?? (N - 1);
  let maxErr = 0;
  for (let i = N + 256; i < totalSamples; i++) {
    assert.ok(Number.isFinite(outputAll[i]), `Non-finite neutral warp sample at ${i}`);
    const err = Math.abs(outputAll[i] - inputAll[i - latency]);
    if (err > maxErr) maxErr = err;
  }
  assert.ok(maxErr < 1e-4, `Neutral warp (amount=0) altered signal: maxErr=${maxErr}`);

  // Confirm dominant spectral peak stays at srcBin
  const re = new Float32Array(N);
  const im = new Float32Array(N);
  const tailStart = totalSamples - N;
  for (let n = 0; n < N; n++) {
    re[n] = outputAll[tailStart + n] * (0.5 * (1 - Math.cos((2 * Math.PI * n) / N)));
  }
  fft.forward(re, im);
  let peakBin = 0;
  let peakVal = -1;
  for (let k = 1; k < N / 2; k++) {
    const m = Math.hypot(re[k], im[k]);
    if (m > peakVal) {
      peakVal = m;
      peakBin = k;
    }
  }
  assert.equal(peakBin, srcBin, `Expected neutral peak at bin ${srcBin}, got ${peakBin}`);
});

test('Spectral Stretch & Warp pivot stretch anchors 440 Hz and stretches 880 Hz above 1000 Hz', () => {
  const sr = 48000;
  const N = 2048;
  const fft = new Radix2FFT(N);

  const measurePeakHz = (inputHz: number) => {
    const engine = new SpectralProcessor(sr, { fftSize: N, overlap: 4, windowType: 'hann', dryWet: 1.0 });
    for (const id of Object.keys(engine.params)) {
      engine.setModuleParam(id, 'bypass', id !== 'warp');
    }
    engine.setModuleParam('warp', 'mode', 'stretch');
    engine.setModuleParam('warp', 'pivotHz', 440);
    engine.setModuleParam('warp', 'amount', 0.6);
    engine.setModuleParam('warp', 'lfoRate', 0.0);
    engine.setModuleParam('warp', 'mix', 1.0);
    engine.setModuleParam('warp', 'phaseMode', 'vocoder');

    const blockSize = 128;
    const totalBlocks = 64;
    const totalSamples = totalBlocks * blockSize;
    const output = new Float32Array(totalSamples);

    for (let b = 0; b < totalBlocks; b++) {
      const inBlock = new Float32Array(blockSize);
      for (let i = 0; i < blockSize; i++) {
        const t = b * blockSize + i;
        inBlock[i] = 0.4 * Math.sin((2 * Math.PI * inputHz * t) / sr);
      }
      const outL = new Float32Array(blockSize);
      const outR = new Float32Array(blockSize);
      engine.processBlock([inBlock], [outL, outR]);
      output.set(outL, b * blockSize);
    }

    const tailStart = totalSamples - N;
    const re = new Float32Array(N);
    const im = new Float32Array(N);
    let energy = 0;
    for (let n = 0; n < N; n++) {
      const s = output[tailStart + n];
      assert.ok(Number.isFinite(s), `Non-finite stretch output for ${inputHz} Hz`);
      energy += s * s;
      re[n] = s * (0.5 * (1 - Math.cos((2 * Math.PI * n) / N)));
    }
    assert.ok(Math.sqrt(energy / N) > 0.05, `Stretch output energy collapsed for ${inputHz} Hz`);

    fft.forward(re, im);
    let peakBin = 0;
    let peakVal = -1;
    for (let k = 1; k < N / 2; k++) {
      const m = Math.hypot(re[k], im[k]);
      if (m > peakVal) {
        peakVal = m;
        peakBin = k;
      }
    }
    return (peakBin * sr) / N;
  };

  const peak440 = measurePeakHz(440);
  assert.ok(
    Math.abs(peak440 - 440) <= 30,
    `Pivot sine at 440 Hz should remain anchored around 440 Hz, got ${peak440.toFixed(1)} Hz`
  );

  const peak880 = measurePeakHz(880);
  assert.ok(
    peak880 > 1000,
    `880 Hz harmonic with pivot=440 Hz and amount=0.6 should stretch above 1000 Hz, got ${peak880.toFixed(1)} Hz`
  );
});

test('Spectral Stretch & Warp Wave and Mirror (Log & Linear) with LFO stay finite and bounded in vocoder & raw modes', () => {
  const sr = 48000;
  const N = 1024;
  const configs = [
    { mode: 'wave', amount: 0.75, phaseMode: 'vocoder' },
    { mode: 'wave', amount: -0.65, phaseMode: 'raw' },
    { mode: 'mirror', amount: 0.85, phaseMode: 'vocoder' }, // Log Mirror
    { mode: 'mirror', amount: 0.85, phaseMode: 'raw' }, // Log Mirror raw
    { mode: 'mirror', amount: -0.85, phaseMode: 'vocoder' }, // Linear Mirror
    { mode: 'mirror', amount: -0.85, phaseMode: 'raw' }, // Linear Mirror raw
  ];

  for (const cfg of configs) {
    const engine = new SpectralProcessor(sr, { fftSize: N, overlap: 4, windowType: 'hann', dryWet: 1.0 });
    for (const id of Object.keys(engine.params)) {
      engine.setModuleParam(id, 'bypass', id !== 'warp');
    }
    engine.setModuleParam('warp', 'mode', cfg.mode);
    engine.setModuleParam('warp', 'amount', cfg.amount);
    engine.setModuleParam('warp', 'pivotHz', 660);
    engine.setModuleParam('warp', 'lfoRate', 0.9);
    engine.setModuleParam('warp', 'mix', 0.8);
    engine.setModuleParam('warp', 'phaseMode', cfg.phaseMode);

    const blockSize = 128;
    const totalBlocks = 48;
    let energySum = 0;
    let measuredSamples = 0;
    let maxPeak = 0;

    for (let b = 0; b < totalBlocks; b++) {
      const inBlock = new Float32Array(blockSize);
      for (let i = 0; i < blockSize; i++) {
        const t = b * blockSize + i;
        inBlock[i] =
          0.22 * Math.sin((2 * Math.PI * 330 * t) / sr) +
          0.18 * Math.sin((2 * Math.PI * 660 * t) / sr) +
          0.14 * Math.sin((2 * Math.PI * 1320 * t) / sr);
      }
      const outL = new Float32Array(blockSize);
      const outR = new Float32Array(blockSize);
      engine.processBlock([inBlock], [outL, outR]);

      for (let i = 0; i < blockSize; i++) {
        const s = outL[i];
        assert.ok(
          Number.isFinite(s) && Number.isFinite(outR[i]),
          `Non-finite output in mode=${cfg.mode} amount=${cfg.amount} phaseMode=${cfg.phaseMode}`
        );
        const absS = Math.abs(s);
        if (absS > maxPeak) maxPeak = absS;
        if (b >= 16) {
          energySum += s * s;
          measuredSamples++;
        }
      }
    }

    const rms = Math.sqrt(energySum / measuredSamples);
    assert.ok(
      rms > 0.03 && rms < 0.9 && maxPeak <= 1.0,
      `Controlled energy check failed for mode=${cfg.mode} amount=${cfg.amount} phaseMode=${cfg.phaseMode}: rms=${rms}, maxPeak=${maxPeak}`
    );
    assert.ok(engine.channels![0].warpLfoPhase !== 0, 'LFO phase should advance when lfoRate > 0');
  }
});

test('Backwards compatibility: pre-warp v2 JSON preset (9 modules without warp) migrates cleanly to 11 modules', () => {
  const preWarpJson = {
    version: 2,
    presetName: 'Legacy v2 Without Warp',
    global: {
      fftSize: 2048,
      overlap: 4,
      windowType: 'hann',
      dryWet: 0.9,
    },
    chainOrder: ['quantizer', 'filter', 'blur', 'delay', 'pitch', 'tracer', 'decimator', 'phase', 'pan'],
    modules: {
      filter: { bypass: false, curveDb: new Array(64).fill(0) },
      quantizer: { bypass: false, root: 2, scale: 'dorian', depth: 0.8, sharpness: 0.7 },
      blur: { bypass: true, attack: 0.1, release: 0.5, freeze: false, phaseMode: 'random' },
      delay: { bypass: true, curve: new Array(64).fill(0.25), feedback: 0.4, spread: 0, mix: 0.5 },
      pitch: { bypass: true, pitchSemitones: 0, freqShiftHz: 0, phaseLock: true },
      tracer: { bypass: true, topN: 24, invert: false, contrast: 0 },
      decimator: { bypass: true, gateThresh: 0, gateSmooth: 0.5, binGroup: 1, frameHold: 1 },
      phase: { bypass: true, jitter: 0, crush: 0, zeroPhase: false },
      pan: { bypass: false, mode: 'alternate', width: 0.9, rate: 0.3, curvePan: new Array(64).fill(0) },
    },
  };

  const migrated = parseAndValidatePresetJson(JSON.stringify(preWarpJson));
  assert.equal(migrated.presetName, 'Legacy v2 Without Warp');
  assert.equal(migrated.chainOrder.length, 24);
  assert.deepEqual(migrated.chainOrder.slice(9), ['warp', 'vocoder', 'math', 'morph', 'contrast', 'selectiveFreeze', 'bloom', 'resonator', 'diffusionReverb', 'feedbackMatrix', 'granulator', 'looper', 'smear', 'scrambler', 'harmonizer']);
  assert.deepEqual(migrated.chainOrder.slice(0, 9), preWarpJson.chainOrder);

  // Preserved existing settings
  assert.equal(migrated.modules.quantizer.bypass, false);
  assert.equal(migrated.modules.quantizer.scale, 'dorian');
  assert.equal(migrated.modules.pan.mode, 'alternate');

  // Newly added modules safely defaulted in bypass
  assert.equal(migrated.modules.warp.bypass, true);
  assert.equal(migrated.modules.warp.mode, 'stretch');
  assert.equal(migrated.modules.warp.amount, 0);
  assert.equal(migrated.modules.warp.pivotHz, 440);
  assert.equal(migrated.modules.warp.lfoRate, 0);
  assert.equal(migrated.modules.warp.mix, 1);
  assert.equal(migrated.modules.warp.phaseMode, 'vocoder');
  assert.equal(migrated.modules.vocoder.bypass, true);
});

test('Dual-Input processBlock backwards compatibility without sidechainChannels argument', () => {
  const sr = 48000;
  const N = 1024;
  const engine = new SpectralProcessor(sr, { fftSize: N, overlap: 4, windowType: 'hann', dryWet: 1.0 });
  for (const id of Object.keys(engine.params)) {
    engine.setModuleParam(id, 'bypass', true);
  }

  let peakOut = 0;
  for (let b = 0; b < 24; b++) {
    const inBlock = new Float32Array(128);
    for (let i = 0; i < 128; i++) {
      inBlock[i] = 0.4 * Math.sin((2 * Math.PI * 440 * (b * 128 + i)) / sr);
    }
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);
    // Call with only 2 arguments (omitting sidechainChannels)
    engine.processBlock([inBlock], [outL, outR]);
    for (let i = 0; i < 128; i++) {
      assert.ok(Number.isFinite(outL[i]) && Number.isFinite(outR[i]), '2-arg processBlock produced NaN/Inf');
      const a = Math.abs(outL[i]);
      if (a > peakOut) peakOut = a;
    }
  }
  const frame = engine.consumeVisualFrame();
  assert.ok(peakOut > 0.35, `Expected clean pass-through output, got peakOut=${peakOut}`);
  assert.equal(frame.peakSc, 0, 'Omitted sidechain should report peakSc === 0');
});

test('Vocoder Classic performs real modulation: silent modulator silences carrier; 1000 Hz modulator focuses energy near 1000 Hz', () => {
  const sr = 48000;
  const N = 1024;
  const fft = new Radix2FFT(N);

  // Helper: rich broadband harmonic sawtooth chord carrier
  const makeCarrierSample = (t: number) => {
    const freqs = [130.81, 196.0, 261.63];
    let s = 0;
    for (let f = 0; f < freqs.length; f++) {
      const ph = ((t * freqs[f]) / sr) % 1;
      s += (2 * ph - 1) * 0.22;
    }
    return s;
  };

  // Part A: Silent modulator (Main A) + Active carrier (Sidechain B) -> near-zero output
  const engSilent = new SpectralProcessor(sr, { fftSize: N, overlap: 4, windowType: 'hann', dryWet: 1.0 });
  for (const id of Object.keys(engSilent.params)) {
    engSilent.setModuleParam(id, 'bypass', id !== 'vocoder');
  }
  engSilent.setModuleParam('vocoder', 'mode', 'classic');
  engSilent.setModuleParam('vocoder', 'routing', 'mainMod');
  engSilent.setModuleParam('vocoder', 'bands', 24);
  engSilent.setModuleParam('vocoder', 'formantShift', 0);
  engSilent.setModuleParam('vocoder', 'release', 0.035);
  engSilent.setModuleParam('vocoder', 'sibilance', 0.4);
  engSilent.setModuleParam('vocoder', 'mix', 1.0);

  let silentEnergy = 0;
  for (let b = 0; b < 32; b++) {
    const modBlock = new Float32Array(128); // silence
    const carBlock = new Float32Array(128);
    for (let i = 0; i < 128; i++) {
      carBlock[i] = makeCarrierSample(b * 128 + i);
    }
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);
    engSilent.processBlock([modBlock], [outL, outR], [carBlock]);
    if (b >= 16) {
      for (let i = 0; i < 128; i++) {
        assert.ok(Number.isFinite(outL[i]), 'Silent-modulator vocoder produced NaN');
        silentEnergy += outL[i] * outL[i];
      }
    }
  }
  const silentRms = Math.sqrt(silentEnergy / (16 * 128));
  assert.ok(silentRms < 1e-4, `Silent modulator must yield near-zero vocoder output, got rms=${silentRms}`);

  // Part B: 1000 Hz sine modulator (Main A) + broadband sawtooth carrier (Sidechain B) -> energy focused near 1000 Hz
  const engMod = new SpectralProcessor(sr, { fftSize: N, overlap: 4, windowType: 'hann', dryWet: 1.0 });
  for (const id of Object.keys(engMod.params)) {
    engMod.setModuleParam(id, 'bypass', id !== 'vocoder');
  }
  engMod.setModuleParam('vocoder', 'mode', 'classic');
  engMod.setModuleParam('vocoder', 'routing', 'mainMod');
  engMod.setModuleParam('vocoder', 'bands', 24);
  engMod.setModuleParam('vocoder', 'formantShift', 0);
  engMod.setModuleParam('vocoder', 'release', 0.035);
  engMod.setModuleParam('vocoder', 'sibilance', 0.0);
  engMod.setModuleParam('vocoder', 'mix', 1.0);

  const totalBlocks = 40;
  const totalSamples = totalBlocks * 128;
  const outputAll = new Float32Array(totalSamples);
  for (let b = 0; b < totalBlocks; b++) {
    const modBlock = new Float32Array(128);
    const carBlock = new Float32Array(128);
    for (let i = 0; i < 128; i++) {
      const t = b * 128 + i;
      modBlock[i] = 0.55 * Math.sin((2 * Math.PI * 1000 * t) / sr);
      carBlock[i] = makeCarrierSample(t);
    }
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);
    engMod.processBlock([modBlock], [outL, outR], [carBlock]);
    outputAll.set(outL, b * 128);
  }

  const tailStart = totalSamples - N;
  const re = new Float32Array(N);
  const im = new Float32Array(N);
  let rmsSum = 0;
  for (let n = 0; n < N; n++) {
    const s = outputAll[tailStart + n];
    assert.ok(Number.isFinite(s), 'Active vocoder produced NaN/Infinity');
    rmsSum += s * s;
    re[n] = s * (0.5 * (1 - Math.cos((2 * Math.PI * n) / N)));
  }
  const activeRms = Math.sqrt(rmsSum / N);
  assert.ok(activeRms > 0.03, `Expected audible modulated vocoder output, got rms=${activeRms}`);

  fft.forward(re, im);
  let near1kEnergy = 0;
  let totalBandEnergy = 0;
  const binHz = sr / N;
  for (let k = 1; k < N / 2; k++) {
    const m2 = re[k] * re[k] + im[k] * im[k];
    const hz = k * binHz;
    totalBandEnergy += m2;
    if (hz >= 750 && hz <= 1300) {
      near1kEnergy += m2;
    }
  }
  const concentration = near1kEnergy / (totalBandEnergy + 1e-12);
  assert.ok(
    concentration > 0.65,
    `Expected vocoder output energy concentrated near 1000 Hz (>65%), got ${(concentration * 100).toFixed(1)}%`
  );
  const visFrame = engMod.consumeVisualFrame();
  assert.ok(visFrame.peakSc > 0.2, `Expected non-zero peakSc telemetry, got ${visFrame.peakSc}`);
});

test('Vocoder Formant Shift (+6 / -6 st) shifts spectral centroid and Sibilance preserves HF noise energy', () => {
  const sr = 48000;
  const N = 1024;
  const fft = new Radix2FFT(N);
  const binHz = sr / N;

  const runFormantCase = (formantShift: number) => {
    const engine = new SpectralProcessor(sr, { fftSize: N, overlap: 4, windowType: 'hann', dryWet: 1.0 });
    for (const id of Object.keys(engine.params)) {
      engine.setModuleParam(id, 'bypass', id !== 'vocoder');
    }
    engine.setModuleParam('vocoder', 'mode', 'classic');
    engine.setModuleParam('vocoder', 'routing', 'mainMod');
    engine.setModuleParam('vocoder', 'bands', 24);
    engine.setModuleParam('vocoder', 'formantShift', formantShift);
    engine.setModuleParam('vocoder', 'release', 0.025);
    engine.setModuleParam('vocoder', 'sibilance', 0.0);
    engine.setModuleParam('vocoder', 'mix', 1.0);

    const totalBlocks = 36;
    const output = new Float32Array(totalBlocks * 128);
    for (let b = 0; b < totalBlocks; b++) {
      const modBlock = new Float32Array(128);
      const carBlock = new Float32Array(128);
      for (let i = 0; i < 128; i++) {
        const t = b * 128 + i;
        modBlock[i] = 0.55 * Math.sin((2 * Math.PI * 1000 * t) / sr);
        // Broadband harmonic carrier (sawtooth at 110 Hz)
        const ph = ((t * 110) / sr) % 1;
        carBlock[i] = (2 * ph - 1) * 0.45;
      }
      const outL = new Float32Array(128);
      const outR = new Float32Array(128);
      engine.processBlock([modBlock], [outL, outR], [carBlock]);
      output.set(outL, b * 128);
    }

    const tailStart = output.length - N;
    const re = new Float32Array(N);
    const im = new Float32Array(N);
    for (let n = 0; n < N; n++) {
      const s = output[tailStart + n];
      assert.ok(Number.isFinite(s), `Non-finite output for formantShift=${formantShift}`);
      re[n] = s * (0.5 * (1 - Math.cos((2 * Math.PI * n) / N)));
    }
    fft.forward(re, im);
    let weightedHz = 0;
    let magSum = 0;
    for (let k = 1; k < N / 2; k++) {
      const m = Math.hypot(re[k], im[k]);
      weightedHz += k * binHz * m;
      magSum += m;
    }
    return weightedHz / (magSum + 1e-12);
  };

  const centroidDown = runFormantCase(-6);
  const centroidUp = runFormantCase(6);
  assert.ok(
    centroidUp > centroidDown * 1.4,
    `Formant Shift +6 st (${centroidUp.toFixed(0)} Hz) should sit significantly above -6 st (${centroidDown.toFixed(0)} Hz)`
  );

  // Sibilance test: high-frequency sibilant modulator (> 5 kHz) with sibilance=0.8 preserves strong HF energy
  const engSib = new SpectralProcessor(sr, { fftSize: N, overlap: 4, windowType: 'hann', dryWet: 1.0 });
  for (const id of Object.keys(engSib.params)) {
    engSib.setModuleParam(id, 'bypass', id !== 'vocoder');
  }
  engSib.setModuleParam('vocoder', 'mode', 'classic');
  engSib.setModuleParam('vocoder', 'routing', 'mainMod');
  engSib.setModuleParam('vocoder', 'bands', 24);
  engSib.setModuleParam('vocoder', 'formantShift', 0);
  engSib.setModuleParam('vocoder', 'release', 0.025);
  engSib.setModuleParam('vocoder', 'sibilance', 0.8);
  engSib.setModuleParam('vocoder', 'mix', 1.0);

  let seed = 1337;
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed / 0xffffffff) * 2 - 1;
  };

  let prevNoise = 0;
  const sibBlocks = 36;
  const sibOut = new Float32Array(sibBlocks * 128);
  for (let b = 0; b < sibBlocks; b++) {
    const modBlock = new Float32Array(128);
    const carBlock = new Float32Array(128);
    for (let i = 0; i < 128; i++) {
      const t = b * 128 + i;
      // High-pass differentiated noise (sibilant "sss" energy)
      const white = nextRand();
      modBlock[i] = (white - prevNoise) * 0.32;
      prevNoise = white;
      // Low-frequency tone carrier (little HF energy on its own -> sibilance injector must supply HF air)
      carBlock[i] = 0.4 * Math.sin((2 * Math.PI * 220 * t) / sr);
    }
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);
    engSib.processBlock([modBlock], [outL, outR], [carBlock]);
    sibOut.set(outL, b * 128);
  }

  const tailStart = sibOut.length - N;
  const re = new Float32Array(N);
  const im = new Float32Array(N);
  for (let n = 0; n < N; n++) {
    const s = sibOut[tailStart + n];
    assert.ok(Number.isFinite(s), 'Sibilance vocoder produced NaN/Infinity');
    re[n] = s * (0.5 * (1 - Math.cos((2 * Math.PI * n) / N)));
  }
  fft.forward(re, im);
  let hfEnergy = 0;
  for (let k = Math.round(3200 / binHz); k < N / 2; k++) {
    hfEnergy += re[k] * re[k] + im[k] * im[k];
  }
  assert.ok(hfEnergy > 1.0, `Expected preserved HF sibilance energy (> 3.2 kHz), got ${hfEnergy}`);
});

test('Vocoder Raw and Phase Swap modes stay numerically stable and pre-vocoder 10-module JSON migrates cleanly', () => {
  const sr = 48000;
  const N = 1024;
  const cases = [
    { mode: 'raw', routing: 'mainMod', mix: 1.0 },
    { mode: 'raw', routing: 'sidechainMod', mix: 0.8 },
    { mode: 'phaseSwap', routing: 'mainMod', mix: 1.0 },
    { mode: 'phaseSwap', routing: 'sidechainMod', mix: 0.85 },
  ];

  for (const cfg of cases) {
    const engine = new SpectralProcessor(sr, { fftSize: N, overlap: 4, windowType: 'hann', dryWet: 1.0 });
    for (const id of Object.keys(engine.params)) {
      engine.setModuleParam(id, 'bypass', id !== 'vocoder');
    }
    engine.setModuleParam('vocoder', 'mode', cfg.mode);
    engine.setModuleParam('vocoder', 'routing', cfg.routing);
    engine.setModuleParam('vocoder', 'mix', cfg.mix);

    let energySum = 0;
    let maxPeak = 0;
    let count = 0;

    for (let b = 0; b < 36; b++) {
      const mainBlock = new Float32Array(128);
      const scBlock = new Float32Array(128);
      for (let i = 0; i < 128; i++) {
        const t = b * 128 + i;
        mainBlock[i] =
          0.25 * Math.sin((2 * Math.PI * 330 * t) / sr) +
          0.2 * Math.sin((2 * Math.PI * 990 * t) / sr);
        const ph = ((t * 165) / sr) % 1;
        scBlock[i] = (2 * ph - 1) * 0.35;
      }
      const outL = new Float32Array(128);
      const outR = new Float32Array(128);
      engine.processBlock([mainBlock], [outL, outR], [scBlock]);

      for (let i = 0; i < 128; i++) {
        assert.ok(
          Number.isFinite(outL[i]) && Number.isFinite(outR[i]),
          `Non-finite output in vocoder mode=${cfg.mode} routing=${cfg.routing}`
        );
        const a = Math.abs(outL[i]);
        if (a > maxPeak) maxPeak = a;
        if (b >= 16) {
          energySum += outL[i] * outL[i];
          count++;
        }
      }
    }

    const rms = Math.sqrt(energySum / count);
    assert.ok(
      rms > 0.02 && maxPeak <= 1.0,
      `Vocoder mode=${cfg.mode} routing=${cfg.routing} stability failed: rms=${rms}, maxPeak=${maxPeak}`
    );
  }

  // Pre-vocoder 10-module JSON backwards compatibility
  const preVocoderJson = {
    version: 2,
    presetName: 'Legacy 10-Module With Warp',
    global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 },
    chainOrder: ['filter', 'quantizer', 'blur', 'delay', 'pitch', 'tracer', 'decimator', 'phase', 'pan', 'warp'],
    modules: {
      filter: { bypass: true, curveDb: new Array(64).fill(0) },
      quantizer: { bypass: true, root: 0, scale: 'minorPentatonic', depth: 0.85, sharpness: 0.65 },
      blur: { bypass: true, attack: 0.05, release: 0.45, freeze: false, phaseMode: 'random' },
      delay: { bypass: true, curve: new Array(64).fill(0.25), feedback: 0.45, spread: 0, mix: 0.65 },
      pitch: { bypass: true, pitchSemitones: 0, freqShiftHz: 0, phaseLock: true },
      tracer: { bypass: true, topN: 24, invert: false, contrast: 0 },
      decimator: { bypass: true, gateThresh: 0, gateSmooth: 0.5, binGroup: 1, frameHold: 1 },
      phase: { bypass: true, jitter: 0, crush: 0, zeroPhase: false },
      pan: { bypass: true, mode: 'curve', width: 0.85, rate: 0.25, curvePan: new Array(64).fill(0) },
      warp: { bypass: false, mode: 'stretch', amount: 0.5, pivotHz: 440, lfoRate: 0.1, mix: 1.0, phaseMode: 'vocoder' },
    },
  };

  const migrated = parseAndValidatePresetJson(JSON.stringify(preVocoderJson));
  assert.equal(migrated.chainOrder.length, 24);
  assert.deepEqual(migrated.chainOrder.slice(10), ['vocoder', 'math', 'morph', 'contrast', 'selectiveFreeze', 'bloom', 'resonator', 'diffusionReverb', 'feedbackMatrix', 'granulator', 'looper', 'smear', 'scrambler', 'harmonizer'], 'Missing vocoder + M3/M4/M5/M7 modules must be appended at end');
  assert.equal(migrated.modules.resonator.bypass, true);
  assert.equal(migrated.modules.diffusionReverb.bypass, true);
  assert.equal(migrated.modules.feedbackMatrix.bypass, true);
  assert.equal(migrated.modules.selectiveFreeze.bypass, true);
  assert.equal(migrated.modules.bloom.bypass, true);
  assert.equal(migrated.modules.math.bypass, true);
  assert.equal(migrated.modules.morph.bypass, true);
  assert.equal(migrated.modules.contrast.bypass, true);
  assert.equal(migrated.modules.warp.bypass, false);
  assert.equal(migrated.modules.vocoder.bypass, true);
  assert.equal(migrated.modules.vocoder.mode, 'classic');
  assert.equal(migrated.modules.vocoder.routing, 'mainMod');
  assert.equal(migrated.modules.vocoder.bands, 24);
  assert.equal(migrated.modules.vocoder.formantShift, 0);
  assert.equal(migrated.modules.vocoder.release, 0.035);
  assert.equal(migrated.modules.vocoder.sibilance, 0.4);
  assert.equal(migrated.modules.vocoder.mix, 1.0);
});
