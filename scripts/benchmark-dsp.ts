/**
 * Offline Node.js DSP Benchmark Suite for Spectral Lab (M1.1 / Sec 12)
 *
 * IMPORTANT: These measurements run offline in Node.js (V8 main thread), NOT inside
 * a real browser AudioWorklet real-time audio thread. Use them as reproducible relative
 * performance indicators and variability bounds across milestones, never as absolute
 * browser real-time AudioWorklet CPU guarantees.
 *
 * Usage:
 *   npx tsx scripts/benchmark-dsp.ts --label=m1-1 --runs=5
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { createDspBundle } from '../src/dsp/dsp-core.js';
import { SpectralTimeline } from '../src/dsp/core/spectral-timeline.js';
import { createSpectralLabWorkletProcessorClass } from '../src/dsp/worklet-loader.js';
import { FACTORY_PRESETS, buildFactoryMemoryAsset, createDefaultState, cloneState } from '../src/dsp/presets.js';
import { DEFAULT_PRNG_SEED, generateReferenceSignal } from '../src/dsp/fixtures.js';

const { SpectralProcessor } = createDspBundle();

function getArg(flag: string, fallback: string): string {
  const prefix = `--${flag}=`;
  const found = process.argv.find((a) => a.startsWith(prefix));
  return found ? found.slice(prefix.length) : fallback;
}

function estimateTypedArrayBytes(obj: any, seen = new WeakSet()): number {
  if (!obj || typeof obj !== 'object') return 0;
  if (seen.has(obj)) return 0;
  seen.add(obj);

  if (ArrayBuffer.isView(obj)) {
    return obj.byteLength;
  }
  let total = 0;
  if (Array.isArray(obj)) {
    for (let i = 0; i < obj.length; i++) {
      total += estimateTypedArrayBytes(obj[i], seen);
    }
    return total;
  }
  for (const key of Object.keys(obj)) {
    total += estimateTypedArrayBytes(obj[key], seen);
  }
  return total;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor(sorted.length * p));
  return sorted[idx];
}

function computeStats(values: number[]) {
  if (values.length === 0) return { mean: 0, stddev: 0, cvPct: 0 };
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  let sq = 0;
  for (let i = 0; i < values.length; i++) {
    const d = values[i] - mean;
    sq += d * d;
  }
  const stddev = Math.sqrt(sq / values.length);
  const cvPct = mean > 1e-9 ? (stddev / mean) * 100 : 0;
  return { mean, stddev, cvPct };
}

interface BenchScenario {
  id: string;
  name: string;
  sampleRate: number;
  fftSize: number;
  overlap: number;
  useSidechain: boolean;
  setup: (engine: any) => void;
  EngineCtor?: any;
}

function buildIsolated(moduleId: string, overrides: Record<string, any> = {}) {
  return (engine: any) => {
    const st = createDefaultState();
    st.global.fftSize = engine.fftSize;
    st.global.overlap = engine.overlap;
    for (const id of Object.keys(st.modules)) {
      (st.modules as any)[id].bypass = id !== moduleId;
    }
    if (moduleId !== 'neutral' && (st.modules as any)[moduleId]) {
      Object.assign((st.modules as any)[moduleId], overrides);
    }
    engine.applyFullState(st);
  };
}

function runScenarioOnce(sc: BenchScenario, warmupBlocks = 48, measureBlocks = 360) {
  const blockSize = 128;
  const initT0 = performance.now();
  const Ctor = sc.EngineCtor || SpectralProcessor;
  const engine = new Ctor(sc.sampleRate, {
    fftSize: sc.fftSize,
    overlap: sc.overlap,
    windowType: 'hann',
    dryWet: 1.0,
  });
  sc.setup(engine);
  const initMs = performance.now() - initT0;
  const memoryBytes = estimateTypedArrayBytes(engine);

  const totalSamples = (warmupBlocks + measureBlocks) * blockSize;
  const sig = generateReferenceSignal(
    'harmonicChords',
    sc.sampleRate,
    totalSamples / sc.sampleRate + 0.05,
    DEFAULT_PRNG_SEED
  );
  const scSig = sc.useSidechain
    ? generateReferenceSignal(
        'sidechainCarrier',
        sc.sampleRate,
        totalSamples / sc.sampleRate + 0.05,
        DEFAULT_PRNG_SEED + 77
      )
    : null;

  const inL = new Float32Array(blockSize);
  const inR = new Float32Array(blockSize);
  const scL = new Float32Array(blockSize);
  const scR = new Float32Array(blockSize);
  const outL = new Float32Array(blockSize);
  const outR = new Float32Array(blockSize);

  const timesMs: number[] = [];

  for (let b = 0; b < warmupBlocks + measureBlocks; b++) {
    const off = b * blockSize;
    inL.set(sig.left.subarray(off, off + blockSize));
    inR.set(sig.right.subarray(off, off + blockSize));
    let scArg: Float32Array[] | null = null;
    if (scSig) {
      scL.set(scSig.left.subarray(off, off + blockSize));
      scR.set(scSig.right.subarray(off, off + blockSize));
      scArg = [scL, scR];
    }

    const t0 = performance.now();
    engine.processBlock([inL, inR], [outL, outR], scArg);
    const dt = performance.now() - t0;

    if (b >= warmupBlocks) {
      timesMs.push(dt);
    }
  }

  return { initMs, memoryBytes, timesMs };
}

function runScenarioRepeated(sc: BenchScenario, runs: number) {
  const blockSize = 128;
  const budgetMs = (blockSize / sc.sampleRate) * 1000;
  const perRunMeans: number[] = [];
  const allTimes: number[] = [];
  let initMsSum = 0;
  let memoryBytes = 0;

  for (let r = 0; r < runs; r++) {
    const res = runScenarioOnce(sc);
    initMsSum += res.initMs;
    memoryBytes = res.memoryBytes;
    const runMean = res.timesMs.reduce((a, b) => a + b, 0) / res.timesMs.length;
    perRunMeans.push(runMean);
    for (let i = 0; i < res.timesMs.length; i++) {
      allTimes.push(res.timesMs[i]);
    }
  }

  const runStats = computeStats(perRunMeans);
  const sorted = allTimes.slice().sort((a, b) => a - b);
  const p50Ms = percentile(sorted, 0.5);
  const p95Ms = percentile(sorted, 0.95);
  const p99Ms = percentile(sorted, 0.99);
  const worstMs = sorted[sorted.length - 1];

  const budgetPctMean = (runStats.mean / budgetMs) * 100;
  const budgetPctP95 = (p95Ms / budgetMs) * 100;
  const budgetPctP99 = (p99Ms / budgetMs) * 100;

  return {
    id: sc.id,
    name: sc.name,
    sampleRate: sc.sampleRate,
    fftSize: sc.fftSize,
    overlap: sc.overlap,
    runs,
    budgetMs: Number(budgetMs.toFixed(4)),
    initMs: Number((initMsSum / runs).toFixed(3)),
    memoryBytes,
    memoryMB: Number((memoryBytes / (1024 * 1024)).toFixed(3)),
    meanMs: Number(runStats.mean.toFixed(4)),
    stddevMs: Number(runStats.stddev.toFixed(4)),
    cvPct: Number(runStats.cvPct.toFixed(2)),
    p50Ms: Number(p50Ms.toFixed(4)),
    p95Ms: Number(p95Ms.toFixed(4)),
    p99Ms: Number(p99Ms.toFixed(4)),
    worstMs: Number(worstMs.toFixed(4)),
    budgetPctMean: Number(budgetPctMean.toFixed(2)),
    budgetPctP95: Number(budgetPctP95.toFixed(2)),
    budgetPctP99: Number(budgetPctP99.toFixed(2)),
    exceedsBudgetAtP95: budgetPctP95 > 100,
    exceedsBudgetAtP99: budgetPctP99 > 100,
  };
}

function measureReconfigOverhead(runs: number) {
  const configs = [
    { fftSize: 512, overlap: 2, windowType: 'hann' },
    { fftSize: 1024, overlap: 4, windowType: 'blackman' },
    { fftSize: 2048, overlap: 4, windowType: 'hann' },
    { fftSize: 4096, overlap: 8, windowType: 'hann' },
    { fftSize: 2048, overlap: 8, windowType: 'rectangular' },
  ];

  const engine = new SpectralProcessor(48000, { fftSize: 2048, overlap: 4, windowType: 'hann' });
  const results = [];
  for (const cfg of configs) {
    const samples: number[] = [];
    let mem = 0;
    for (let r = 0; r < runs; r++) {
      const t0 = performance.now();
      engine.configure(cfg.fftSize, cfg.overlap, cfg.windowType);
      samples.push(performance.now() - t0);
      mem = estimateTypedArrayBytes(engine);
    }
    const stats = computeStats(samples);
    results.push({
      ...cfg,
      reconfigMeanMs: Number(stats.mean.toFixed(3)),
      reconfigStddevMs: Number(stats.stddev.toFixed(3)),
      reconfigMaxMs: Number(Math.max(...samples).toFixed(3)),
      memoryBytes: mem,
      memoryMB: Number((mem / (1024 * 1024)).toFixed(3)),
    });
  }
  return results;
}

function summarizeSamplesMs(samples: number[]) {
  const sorted = samples.slice().sort((a, b) => a - b);
  const stats = computeStats(samples);
  return {
    samples: samples.length,
    meanMs: Number(stats.mean.toFixed(4)),
    p95Ms: Number(percentile(sorted, 0.95).toFixed(4)),
    maxMs: Number(sorted[sorted.length - 1].toFixed(4)),
  };
}

function measureCriticalOperations(runs: number) {
  const fftSize = 2048;
  const overlap = 4;
  const sampleRate = 48000;
  const numBins = (fftSize >> 1) + 1;
  const hopsPerSec = sampleRate / (fftSize / overlap);
  const iters = Math.max(10, runs * 6);
  const blockSize = 128;
  const inL = new Float32Array(blockSize);
  const inR = new Float32Array(blockSize);
  const outL = new Float32Array(blockSize);
  const outR = new Float32Array(blockSize);
  for (let i = 0; i < blockSize; i++) {
    inL[i] = 0.25 * Math.sin((2 * Math.PI * 440 * i) / sampleRate);
    inR[i] = 0.2 * Math.sin((2 * Math.PI * 554.37 * i) / sampleRate);
  }

  const timeOp = (fn: () => void, n = iters) => {
    // Warm-up once
    fn();
    const samples: number[] = [];
    for (let i = 0; i < n; i++) {
      const t0 = performance.now();
      fn();
      samples.push(performance.now() - t0);
    }
    return summarizeSamplesMs(samples);
  };

  // 1. Logical Clear vs Physical Reset across Compact / Standard / Extended timelines
  const clearBench: Record<string, any> = {};
  const magTmp = new Float32Array(numBins).fill(0.5);
  const phTmp = new Float32Array(numBins);
  for (const prof of [
    { id: 'compact', sec: 1.0, channels: 1 },
    { id: 'standard', sec: 4.0, channels: 2 },
    { id: 'extended', sec: 8.0, channels: 2 },
  ]) {
    const maxFrames = Math.max(8, Math.ceil(prof.sec * hopsPerSec));
    const tl = new SpectralTimeline({ maxFrames, numBins, channels: prof.channels, representation: 'magPhaseIf', sampleRate, fftSize, overlap });
    tl.writeFramePolar(magTmp, phTmp, prof.channels > 1 ? magTmp : null, prof.channels > 1 ? phTmp : null);
    const logical = timeOp(() => tl.clear(), iters);
    const physical = timeOp(() => tl.physicalReset(), Math.max(5, runs * 2));
    clearBench[prof.id] = {
      maxFrames,
      memoryBytes: estimateTypedArrayBytes(tl),
      logicalClear: logical,
      physicalReset: physical,
    };
  }

  // 2. Timeline Import Asset (standard 2ch magPhaseIf payload)
  const srcTl = new SpectralTimeline({ maxFrames: 64, numBins, channels: 2, representation: 'magPhaseIf', sampleRate, fftSize, overlap });
  for (let f = 0; f < 32; f++) {
    srcTl.writeFramePolar(magTmp, phTmp, magTmp, phTmp);
  }
  const exportedAsset = srcTl.exportAsset();
  const dstTl = new SpectralTimeline({ maxFrames: 64, numBins, channels: 2, representation: 'magPhaseIf', sampleRate, fftSize, overlap });
  const importAsset = timeOp(() => {
    dstTl.importAsset(exportedAsset);
  }, iters);

  // 3. Engine-level operations
  const proc = new SpectralProcessor(sampleRate, { fftSize, overlap, windowType: 'hann', masterLimiterEnabled: false });
  const st = createDefaultState();
  for (const id of Object.keys(st.modules)) (st.modules as any)[id].bypass = true;
  proc.applyFullState(st);

  // Warm-up looper & granulator timelines
  proc.setModuleParam('looper', 'bypass', false);
  proc.setModuleParam('looper', 'lengthMode', 'fixedSec');
  proc.setModuleParam('looper', 'fixedLengthSec', 0.5);
  proc.sendLooperCommand('record');
  for (let b = 0; b < 240; b++) proc.processBlock([inL, inR], [outL, outR]);
  proc.sendLooperCommand('play');
  for (let b = 0; b < 12; b++) proc.processBlock([inL, inR], [outL, outR]);

  const looperWrapSeam = timeOp(() => {
    const ls = proc.moduleStates.looper.persistent;
    ls.playHead = Math.max(0, ls.recordedFrames - 1.2);
    proc.processBlock([inL, inR], [outL, outR]);
  }, iters);

  proc.sendLooperCommand('overdub');
  const looperOverdubBlock = timeOp(() => {
    proc.processBlock([inL, inR], [outL, outR]);
  }, iters);

  const profileOrder = ['compact', 'standard', 'extended', 'compact'];
  let profIdx = 0;
  const profileChange = timeOp(() => {
    const next = profileOrder[profIdx % profileOrder.length];
    profIdx++;
    proc.setModuleParam('looper', 'capacityProfile', next);
    proc.processBlock([inL, inR], [outL, outR]);
  }, Math.max(8, runs * 2));

  // Granulator spawn & voice stealing
  proc.setModuleParam('looper', 'bypass', true);
  proc.setModuleParam('granulator', 'bypass', false);
  proc.setModuleParam('granulator', 'capacityProfile', 'compact');
  proc.setModuleParam('granulator', 'density', 60);
  for (let b = 0; b < 32; b++) proc.processBlock([inL, inR], [outL, outR]);

  const granulatorSpawn = timeOp(() => {
    proc.requestGranulatorSpawn();
    proc.processBlock([inL, inR], [outL, outR]);
  }, iters);

  const granulatorVoiceStealing = timeOp(() => {
    // Rapidly fire multiple spawns to exercise release pool stealing
    for (let k = 0; k < 6; k++) proc.requestGranulatorSpawn();
    proc.processBlock([inL, inR], [outL, outR]);
  }, iters);

  // Scrambler reseed & phase mode change & Harmonizer voice activation
  proc.setModuleParam('granulator', 'bypass', true);
  proc.setModuleParam('scrambler', 'bypass', false);
  let seedCtr = 10;
  const scramblerReseed = timeOp(() => {
    proc.reseedScrambler(seedCtr++);
    proc.processBlock([inL, inR], [outL, outR]);
  }, iters);

  proc.setModuleParam('smear', 'bypass', false);
  const phaseModes = ['coherentSpread', 'preserveInput', 'diffuse'] as const;
  let phIdx = 0;
  const phaseModeChange = timeOp(() => {
    const nextMode = phaseModes[phIdx % phaseModes.length];
    phIdx++;
    proc.setModuleParam('smear', 'phaseMode', nextMode);
    proc.processBlock([inL, inR], [outL, outR]);
  }, iters);

  proc.setModuleParam('harmonizer', 'bypass', false);
  let harmActive = false;
  const harmonizerVoiceActivation = timeOp(() => {
    harmActive = !harmActive;
    proc.setModuleParam('harmonizer', 'v1Enabled', harmActive);
    proc.setModuleParam('harmonizer', 'v2Enabled', harmActive);
    proc.setModuleParam('harmonizer', 'v3Enabled', harmActive);
    proc.setModuleParam('harmonizer', 'v4Enabled', harmActive);
    proc.processBlock([inL, inR], [outL, outR]);
  }, iters);

  const presetA = FACTORY_PRESETS.find((p) => p.id === 'm7-granular-cloud')!;
  const presetB = FACTORY_PRESETS.find((p) => p.id === 'm7-shimmer-harmonizer-chain')!;
  let flip = false;
  const fullPresetRecall = timeOp(() => {
    flip = !flip;
    proc.applyFullState(cloneState((flip ? presetA : presetB).state));
  }, Math.max(8, runs * 2));

  return {
    timelineClearByProfile: clearBench,
    timelineImportAsset: importAsset,
    profileChange,
    looperOverdubBlock,
    looperWrapSeam,
    granulatorSpawn,
    granulatorVoiceStealing,
    scramblerReseed,
    harmonizerVoiceActivation,
    phaseModeChange,
    fullPresetRecall,
  };
}

function measureWorkletTransitionOverhead() {
  class MockAudioWorkletProcessor {
    port = { onmessage: null as any, postMessage: (_m: any) => {} };
  }
  const RegisteredCtor = createSpectralLabWorkletProcessorClass(MockAudioWorkletProcessor, () => 48000);

  const proc = new RegisteredCtor({
    processorOptions: { initialConfig: { fftSize: 2048, overlap: 4, windowType: 'hann' } },
  });
  const blockSize = 128;
  const inL = new Float32Array(blockSize);
  const inR = new Float32Array(blockSize);
  const outL = new Float32Array(blockSize);
  const outR = new Float32Array(blockSize);
  for (let i = 0; i < blockSize; i++) {
    inL[i] = 0.4 * Math.sin((2 * Math.PI * 440 * i) / 48000);
    inR[i] = 0.4 * Math.cos((2 * Math.PI * 440 * i) / 48000);
  }

  // Warmup
  for (let i = 0; i < 40; i++) {
    proc.process([[inL, inR]], [[outL, outR]]);
  }

  // Measure steady RUNNING state
  const steadyTimes: number[] = [];
  for (let i = 0; i < 200; i++) {
    const t0 = performance.now();
    proc.process([[inL, inR]], [[outL, outR]]);
    steadyTimes.push(performance.now() - t0);
  }

  // Measure transition (same-STFT fullState + STFT 2048->4096)
  const transitionTimes: number[] = [];
  proc.port.onmessage({
    data: {
      type: 'configure',
      transactionId: 1,
      config: { fftSize: 4096, overlap: 4, windowType: 'hann' },
    },
  });
  for (let i = 0; i < 80; i++) {
    const t0 = performance.now();
    proc.process([[inL, inR]], [[outL, outR]]);
    transitionTimes.push(performance.now() - t0);
  }

  const sStats = computeStats(steadyTimes);
  const tSorted = transitionTimes.slice().sort((a, b) => a - b);
  const tStats = computeStats(transitionTimes);

  return {
    steadyRunningMeanMs: Number(sStats.mean.toFixed(4)),
    transitionBlockMeanMs: Number(tStats.mean.toFixed(4)),
    transitionBlockP95Ms: Number(percentile(tSorted, 0.95).toFixed(4)),
    transitionBlockMaxMs: Number(tSorted[tSorted.length - 1].toFixed(4)),
  };
}

function hashDspSourceTree(rootDir: string): string {
  const files: string[] = [];
  function walk(dir: string) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && entry.name.endsWith('.js')) {
        files.push(full);
      }
    }
  }
  walk(rootDir);
  files.sort();
  const h = crypto.createHash('sha256');
  for (const f of files) {
    h.update(path.relative(rootDir, f).replace(/\\/g, '/'));
    h.update('\0');
    h.update(fs.readFileSync(f));
    h.update('\0');
  }
  return h.digest('hex').slice(0, 16);
}

async function loadProcessorFromCommit(commitRef: string): Promise<{ SpectralProcessor: any; cleanup: () => void } | null> {
  let tmpDir: string | null = null;
  try {
    const resolved = execFileSync('git', ['rev-parse', '--verify', commitRef], { encoding: 'utf8' }).trim();
    const treeList = execFileSync('git', ['ls-tree', '-r', '--name-only', resolved, 'src/dsp'], { encoding: 'utf8' })
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((s) => s.endsWith('.js') && !path.basename(s).startsWith('_'));
    if (!treeList.includes('src/dsp/runtime/spectral-processor.js')) return null;

    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fftpg-bench-git-'));
    for (const relPath of treeList) {
      const content = execFileSync('git', ['show', `${resolved}:${relPath}`]);
      const dest = path.join(tmpDir, relPath);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, content);
    }
    const mod = await import(pathToFileURL(path.join(tmpDir, 'src/dsp/dsp-core.js')).href);
    const bundle = mod.createDspBundle();
    const dirToRm = tmpDir;
    return {
      SpectralProcessor: bundle.SpectralProcessor,
      cleanup: () => fs.rmSync(dirToRm, { recursive: true, force: true }),
    };
  } catch {
    if (tmpDir) {
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
    return null;
  }
}

async function runFourWayCriticalComparison(runs: number) {
  const compareConfigs = [1024, 2048];
  const entries: any[] = [];

  let m5Loader: { SpectralProcessor: any; cleanup: () => void } | null = null;
  try {
    m5Loader = await loadProcessorFromCommit('b24b77e');
  } catch {
    m5Loader = null;
  }

  let m6PartAArtifact: any = null;
  const partAPath = path.resolve('regression/benchmark-m6-partA-after.json');
  if (fs.existsSync(partAPath)) {
    try {
      m6PartAArtifact = JSON.parse(fs.readFileSync(partAPath, 'utf8'));
    } catch {
      m6PartAArtifact = null;
    }
  }

  const setupCathedral = (engine: any, fftSize: number, withModulation: boolean) => {
    const preset = FACTORY_PRESETS.find((p) => p.id === 'm5-harmonic-cathedral')!;
    const st = cloneState(preset.state);
    st.global.fftSize = fftSize;
    st.global.overlap = 4;
    if (withModulation) {
      st.modulation = {
        transport: { bpm: 120, playing: true, timeSignatureNumerator: 4, timeSignatureDenominator: 4 },
        lfos: [
          { id: 'lfo1', enabled: true, waveform: 'sine', rateMode: 'sync', division: '1/4', depth: 0.7, polarity: 'bipolar' },
          { id: 'lfo2', enabled: true, waveform: 'triangle', rateMode: 'free', rateHz: 0.35, depth: 0.5, polarity: 'unipolar' },
        ],
        envelopes: [
          { id: 'env1', enabled: true, source: 'inputA', detector: 'rms', attackMs: 12, releaseMs: 160, sensitivity: 1.5 },
        ],
        spectralSources: { source: 'inputA', smoothingMs: 20 },
        macros: [
          {
            id: 'macro1',
            name: 'Macro 1',
            value: 0.6,
            defaultValue: 0.5,
            smoothingMs: 15,
            assignments: [{ destinationId: 'diffusionReverb.mix', min: 0.3, max: 0.75, invert: false, curve: 'linear' }],
          },
        ],
        routes: [
          { id: 'r1', enabled: true, sourceId: 'lfo1', destinationId: 'resonator.resonance', depth: 0.25, polarity: 'bipolar', combineMode: 'additive' },
          { id: 'r2', enabled: true, sourceId: 'lfo2', destinationId: 'bloom.mix', depth: 0.2, polarity: 'unipolar', combineMode: 'additive' },
          { id: 'r3', enabled: true, sourceId: 'spectralCentroid', destinationId: 'diffusionReverb.diffusion', depth: 0.35, polarity: 'unipolar', combineMode: 'additive' },
          { id: 'r4', enabled: true, sourceId: 'env1', destinationId: 'bloom.decay', depth: 0.2, polarity: 'unipolar', combineMode: 'additive' },
        ],
      };
    }
    engine.applyFullState(st);
  };

  try {
    for (const fftSize of compareConfigs) {
      const m5Bench = m5Loader
        ? runScenarioRepeated(
            {
              id: `cmp-m5-n${fftSize}`,
              name: `M5 (b24b77e) Res+Bloom+Rev N=${fftSize}`,
              sampleRate: 48000,
              fftSize,
              overlap: 4,
              useSidechain: false,
              EngineCtor: m5Loader.SpectralProcessor,
              setup: (e) => setupCathedral(e, fftSize, false),
            },
            runs
          )
        : null;

      const m61Unmod = runScenarioRepeated(
        {
          id: `cmp-m61-unmod-n${fftSize}`,
          name: `M6.1 Unmodulated Res+Bloom+Rev N=${fftSize}`,
          sampleRate: 48000,
          fftSize,
          overlap: 4,
          useSidechain: false,
          setup: (e) => setupCathedral(e, fftSize, false),
        },
        runs
      );

      const m61Mod = runScenarioRepeated(
        {
          id: `cmp-m61-mod-n${fftSize}`,
          name: `M6.1 Modulated Res+Bloom+Rev N=${fftSize}`,
          sampleRate: 48000,
          fftSize,
          overlap: 4,
          useSidechain: false,
          setup: (e) => setupCathedral(e, fftSize, true),
        },
        runs
      );

      const preservedScenario =
        fftSize === 2048 && m6PartAArtifact && Array.isArray(m6PartAArtifact.scenarios)
          ? m6PartAArtifact.scenarios.find((s: any) => s.id === 'm5-combo-res-bloom-rev') || null
          : null;

      entries.push({
        fftSize,
        overlap: 4,
        sampleRate: 48000,
        m5CommitB24b77e: m5Bench,
        m6PartAPreservedArtifact: preservedScenario
          ? {
              note: 'Historical preserved artifact from regression/benchmark-m6-partA-after.json (measured in prior session)',
              meanMs: preservedScenario.meanMs,
              p95Ms: preservedScenario.p95Ms,
              p99Ms: preservedScenario.p99Ms,
            }
          : null,
        m61Unmodulated: m61Unmod,
        m61Modulated: m61Mod,
      });
    }
  } finally {
    if (m5Loader) m5Loader.cleanup();
  }

  return {
    provenanceNote:
      'M5 (b24b77e), M6.1 Unmodulated, and M6.1 Modulated ran in the same Node.js session. M6.0 Part A column is explicitly cited from preserved regression/benchmark-m6-partA-after.json (N=2048).',
    configs: entries,
  };
}

async function main() {
  const label = getArg('label', 'm1-1');
  const runs = Math.max(1, parseInt(getArg('runs', '5'), 10) || 5);
  const dspCoreSha256 = hashDspSourceTree(path.resolve('src/dsp'));

  const scenarios: BenchScenario[] = [
    { id: 'neutral-44k', name: 'Neutral Chain (44.1 kHz, N=2048, ov=4)', sampleRate: 44100, fftSize: 2048, overlap: 4, useSidechain: false, setup: buildIsolated('neutral') },
    { id: 'neutral-48k', name: 'Neutral Chain (48 kHz, N=2048, ov=4)', sampleRate: 48000, fftSize: 2048, overlap: 4, useSidechain: false, setup: buildIsolated('neutral') },
    { id: 'neutral-96k', name: 'Neutral Chain (96 kHz, N=2048, ov=4)', sampleRate: 96000, fftSize: 2048, overlap: 4, useSidechain: false, setup: buildIsolated('neutral') },

    { id: 'iso-filter', name: 'Isolated: Filter EQ', sampleRate: 48000, fftSize: 2048, overlap: 4, useSidechain: false, setup: buildIsolated('filter') },
    { id: 'iso-quantizer', name: 'Isolated: Quantizer', sampleRate: 48000, fftSize: 2048, overlap: 4, useSidechain: false, setup: buildIsolated('quantizer', { depth: 0.9, sharpness: 0.8 }) },
    { id: 'iso-blur', name: 'Isolated: Blur & Freeze', sampleRate: 48000, fftSize: 2048, overlap: 4, useSidechain: false, setup: buildIsolated('blur', { attack: 0.2, release: 0.8, phaseMode: 'propagate' }) },
    { id: 'iso-delay-hi-fb', name: 'Isolated: Spectral Delay (FB 0.85)', sampleRate: 48000, fftSize: 2048, overlap: 4, useSidechain: false, setup: buildIsolated('delay', { feedback: 0.85, mix: 0.8, spread: 0.4 }) },
    { id: 'iso-pitch', name: 'Isolated: Pitch & Freq (+7 st, phaseLock)', sampleRate: 48000, fftSize: 2048, overlap: 4, useSidechain: false, setup: buildIsolated('pitch', { pitchSemitones: 7, freqShiftHz: 15, phaseLock: true }) },
    { id: 'iso-tracer', name: 'Isolated: Tracer Top-N (24)', sampleRate: 48000, fftSize: 2048, overlap: 4, useSidechain: false, setup: buildIsolated('tracer', { topN: 24, contrast: 0.4 }) },
    { id: 'iso-decimator', name: 'Isolated: Gate & Decimator', sampleRate: 48000, fftSize: 2048, overlap: 4, useSidechain: false, setup: buildIsolated('decimator', { gateThresh: 0.25, binGroup: 4, frameHold: 6 }) },
    { id: 'iso-phase', name: 'Isolated: Phase Mangler', sampleRate: 48000, fftSize: 2048, overlap: 4, useSidechain: false, setup: buildIsolated('phase', { jitter: 0.3, crush: 3 }) },
    { id: 'iso-pan', name: 'Isolated: Spectral Pan (Drift)', sampleRate: 48000, fftSize: 2048, overlap: 4, useSidechain: false, setup: buildIsolated('pan', { mode: 'drift', width: 1.0, rate: 0.3 }) },
    { id: 'iso-warp', name: 'Isolated: Stretch & Warp', sampleRate: 48000, fftSize: 2048, overlap: 4, useSidechain: false, setup: buildIsolated('warp', { mode: 'stretch', amount: 0.55, lfoRate: 0.25 }) },
    { id: 'iso-vocoder', name: 'Isolated: Vocoder Classic + Sidechain B', sampleRate: 48000, fftSize: 1024, overlap: 4, useSidechain: true, setup: buildIsolated('vocoder', { mode: 'classic', routing: 'mainMod', bands: 24 }) },

    // --- M3 Creative Spectral Operations Benchmarks (Sec 57) ---
    { id: 'm3-math-mag', name: 'M3 Math: Magnitude (Geometric Mean + SC)', sampleRate: 48000, fftSize: 2048, overlap: 4, useSidechain: true, setup: buildIsolated('math', { operation: 'geometricMean', amount: 1.0, normalization: 'energyMatch' }) },
    { id: 'm3-math-complex', name: 'M3 Math: Complex (Complex Multiply + SC)', sampleRate: 48000, fftSize: 2048, overlap: 4, useSidechain: true, setup: buildIsolated('math', { operation: 'complexMultiply', amount: 1.0, normalization: 'mask01', phaseMode: 'complex' }) },
    { id: 'm3-morph-linear', name: 'M3 Morph: Linear (+ SC)', sampleRate: 48000, fftSize: 2048, overlap: 4, useSidechain: true, setup: buildIsolated('morph', { mode: 'linear', morph: 0.5, phaseMode: 'energyWeighted' }) },
    { id: 'm3-morph-log', name: 'M3 Morph: Logarithmic (+ SC)', sampleRate: 48000, fftSize: 2048, overlap: 4, useSidechain: true, setup: buildIsolated('morph', { mode: 'log', morph: 0.5, phaseMode: 'energyWeighted' }) },
    { id: 'm3-morph-envelope', name: 'M3 Morph: Envelope (+ SC)', sampleRate: 48000, fftSize: 2048, overlap: 4, useSidechain: true, setup: buildIsolated('morph', { mode: 'envelope', morph: 0.65, envResolution: 24, envSmooth: 2 }) },
    { id: 'm3-morph-detail', name: 'M3 Morph: Detail (+ SC)', sampleRate: 48000, fftSize: 2048, overlap: 4, useSidechain: true, setup: buildIsolated('morph', { mode: 'detail', morph: 0.65, envResolution: 24, envSmooth: 2 }) },
    { id: 'm3-contrast-enhance', name: 'M3 Contrast: Enhance Peaks (Linked)', sampleRate: 48000, fftSize: 2048, overlap: 4, useSidechain: false, setup: buildIsolated('contrast', { mode: 'enhancePeaks', amount: 0.85, contrast: 2.1, stereoMode: 'linked' }) },
    { id: 'm3-contrast-reveal', name: 'M3 Contrast: Reveal Details (Linked)', sampleRate: 48000, fftSize: 2048, overlap: 4, useSidechain: false, setup: buildIsolated('contrast', { mode: 'revealDetails', amount: 0.85, contrast: 1.9, stereoMode: 'linked' }) },

    // M3 FFT / Overlap / SampleRate matrix
    { id: 'm3-morph-env-n512-ov2', name: 'M3 Morph Envelope (48k, N=512, ov=2)', sampleRate: 48000, fftSize: 512, overlap: 2, useSidechain: true, setup: buildIsolated('morph', { mode: 'envelope', morph: 0.65 }) },
    { id: 'm3-morph-env-n1024-ov4', name: 'M3 Morph Envelope (48k, N=1024, ov=4)', sampleRate: 48000, fftSize: 1024, overlap: 4, useSidechain: true, setup: buildIsolated('morph', { mode: 'envelope', morph: 0.65 }) },
    { id: 'm3-morph-env-n4096-ov4', name: 'M3 Morph Envelope (48k, N=4096, ov=4)', sampleRate: 48000, fftSize: 4096, overlap: 4, useSidechain: true, setup: buildIsolated('morph', { mode: 'envelope', morph: 0.65 }) },
    { id: 'm3-contrast-ov8', name: 'M3 Contrast Enhance (48k, N=2048, ov=8)', sampleRate: 48000, fftSize: 2048, overlap: 8, useSidechain: false, setup: buildIsolated('contrast', { mode: 'enhancePeaks', amount: 0.85, contrast: 2.1 }) },
    { id: 'm3-morph-env-44k', name: 'M3 Morph Envelope (44.1k, N=2048, ov=4)', sampleRate: 44100, fftSize: 2048, overlap: 4, useSidechain: true, setup: buildIsolated('morph', { mode: 'envelope', morph: 0.65 }) },
    { id: 'm3-morph-env-96k', name: 'M3 Morph Envelope (96k, N=2048, ov=4)', sampleRate: 96000, fftSize: 2048, overlap: 4, useSidechain: true, setup: buildIsolated('morph', { mode: 'envelope', morph: 0.65 }) },

    // M3 Combos (shared single Sidechain B FFT!)
    {
      id: 'm3-combo-math-morph',
      name: 'M3 Combo: Math + Morph (Shared 1x SC FFT)',
      sampleRate: 48000,
      fftSize: 2048,
      overlap: 4,
      useSidechain: true,
      setup: (engine) => {
        const st = createDefaultState();
        for (const id of Object.keys(st.modules)) (st.modules as any)[id].bypass = !['math', 'morph'].includes(id);
        engine.applyFullState(st);
      },
    },
    {
      id: 'm3-combo-math-morph-vocoder',
      name: 'M3 Combo: Math + Morph + Vocoder (Shared 1x SC FFT)',
      sampleRate: 48000,
      fftSize: 2048,
      overlap: 4,
      useSidechain: true,
      setup: (engine) => {
        const st = createDefaultState();
        for (const id of Object.keys(st.modules)) (st.modules as any)[id].bypass = !['math', 'morph', 'vocoder'].includes(id);
        engine.applyFullState(st);
      },
    },
    {
      id: 'm3-combo-math-morph-contrast',
      name: 'M3 Combo: Math + Morph + Contrast (48 kHz)',
      sampleRate: 48000,
      fftSize: 2048,
      overlap: 4,
      useSidechain: true,
      setup: (engine) => {
        const st = createDefaultState();
        for (const id of Object.keys(st.modules)) (st.modules as any)[id].bypass = !['math', 'morph', 'contrast'].includes(id);
        engine.applyFullState(st);
      },
    },

    {
      id: 'combo-pitch-warp',
      name: 'Combo: Pitch + Warp (48 kHz)',
      sampleRate: 48000,
      fftSize: 2048,
      overlap: 4,
      useSidechain: false,
      setup: (engine) => {
        const st = createDefaultState();
        for (const id of Object.keys(st.modules)) (st.modules as any)[id].bypass = id !== 'pitch' && id !== 'warp';
        st.modules.pitch.pitchSemitones = 5;
        st.modules.warp.amount = 0.45;
        st.modules.warp.lfoRate = 0.3;
        engine.applyFullState(st);
      },
    },
    {
      id: 'combo-pan-delay-vocoder',
      name: 'Combo: Pan + Delay + Vocoder (48 kHz)',
      sampleRate: 48000,
      fftSize: 2048,
      overlap: 4,
      useSidechain: true,
      setup: (engine) => {
        const st = createDefaultState();
        for (const id of Object.keys(st.modules)) (st.modules as any)[id].bypass = !['pan', 'delay', 'vocoder'].includes(id);
        st.modules.delay.feedback = 0.7;
        st.modules.pan.mode = 'drift';
        st.modules.vocoder.mode = 'classic';
        engine.applyFullState(st);
      },
    },
    // --- M4 Memory, Selective Freeze & Infinite Bloom Benchmarks ---
    {
      id: 'm4-memory-bank-full',
      name: 'M4 Memory Bank: All 8 Slots Populated (Neutral)',
      sampleRate: 48000,
      fftSize: 2048,
      overlap: 4,
      useSidechain: false,
      setup: (engine) => {
        buildIsolated('neutral')(engine);
        const kinds = ['organEnvelope', 'harmonicChordMask', 'vocalFormants', 'crystallineBell'];
        for (let i = 0; i < 8; i++) {
          engine.importMemoryAsset(`M${i + 1}`, buildFactoryMemoryAsset(kinds[i % kinds.length], engine.fftSize, engine.sampleRate));
        }
      },
    },
    {
      id: 'm4-math-memory-m1',
      name: 'M4 Math: Memory M1 (0x Live SC FFT)',
      sampleRate: 48000,
      fftSize: 2048,
      overlap: 4,
      useSidechain: false,
      setup: (engine) => {
        engine.importMemoryAsset('M1', buildFactoryMemoryAsset('harmonicChordMask', engine.fftSize, engine.sampleRate));
        buildIsolated('math', { source: 'M1', operation: 'geometricMean', amount: 1.0, normalization: 'energyMatch' })(engine);
      },
    },
    {
      id: 'm4-morph-memory-m1',
      name: 'M4 Morph: Envelope Memory M1 (0x Live SC FFT)',
      sampleRate: 48000,
      fftSize: 2048,
      overlap: 4,
      useSidechain: false,
      setup: (engine) => {
        engine.importMemoryAsset('M1', buildFactoryMemoryAsset('organEnvelope', engine.fftSize, engine.sampleRate));
        buildIsolated('morph', { source: 'M1', mode: 'envelope', morph: 0.65, envResolution: 24, envSmooth: 2 })(engine);
      },
    },
    {
      id: 'm4-freeze-coherent',
      name: 'M4 Selective Freeze: Coherent (Full)',
      sampleRate: 48000,
      fftSize: 2048,
      overlap: 4,
      useSidechain: false,
      setup: (engine) => {
        buildIsolated('selectiveFreeze', { selectMode: 'full', phaseMode: 'coherent', hold: true, amount: 0.95 })(engine);
      },
    },
    {
      id: 'm4-freeze-diffuse',
      name: 'M4 Selective Freeze: Diffuse (Peak)',
      sampleRate: 48000,
      fftSize: 2048,
      overlap: 4,
      useSidechain: false,
      setup: (engine) => {
        buildIsolated('selectiveFreeze', { selectMode: 'peak', phaseMode: 'diffuse', diffusion: 0.5, hold: true, amount: 0.9 })(engine);
      },
    },
    {
      id: 'm4-bloom-max',
      name: 'M4 Bloom: Max Infinite (No Diffusion)',
      sampleRate: 48000,
      fftSize: 2048,
      overlap: 4,
      useSidechain: false,
      setup: buildIsolated('bloom', { mode: 'max', infinite: true, diffusion: 0, mix: 0.8 }),
    },
    {
      id: 'm4-bloom-energy',
      name: 'M4 Bloom: Energy (No Diffusion)',
      sampleRate: 48000,
      fftSize: 2048,
      overlap: 4,
      useSidechain: false,
      setup: buildIsolated('bloom', { mode: 'energy', infinite: false, decay: 12, diffusion: 0, damping: 0.4, mix: 0.8 }),
    },
    {
      id: 'm4-bloom-diffusion',
      name: 'M4 Bloom: Energy + O(K) Diffusion + Damping',
      sampleRate: 48000,
      fftSize: 2048,
      overlap: 4,
      useSidechain: false,
      setup: buildIsolated('bloom', { mode: 'energy', infinite: false, decay: 12, diffusion: 0.5, damping: 0.5, mix: 0.8 }),
    },
    {
      id: 'm4-combo-bloom-math-morph',
      name: 'M4 Combo: Bloom + Math(M1) + Morph(M2)',
      sampleRate: 48000,
      fftSize: 2048,
      overlap: 4,
      useSidechain: false,
      setup: (engine) => {
        engine.importMemoryAsset('M1', buildFactoryMemoryAsset('harmonicChordMask', engine.fftSize, engine.sampleRate));
        engine.importMemoryAsset('M2', buildFactoryMemoryAsset('organEnvelope', engine.fftSize, engine.sampleRate));
        const st = createDefaultState();
        for (const id of Object.keys(st.modules)) (st.modules as any)[id].bypass = !['bloom', 'math', 'morph'].includes(id);
        st.modules.math.source = 'M1';
        st.modules.morph.source = 'M2';
        st.modules.bloom.mode = 'energy';
        st.modules.bloom.diffusion = 0.35;
        engine.applyFullState(st);
      },
    },
    { id: 'm4-bloom-n512-ov2', name: 'M4 Bloom Energy+Diff (48k, N=512, ov=2)', sampleRate: 48000, fftSize: 512, overlap: 2, useSidechain: false, setup: buildIsolated('bloom', { mode: 'energy', diffusion: 0.4, damping: 0.5 }) },
    { id: 'm4-bloom-n1024-ov4', name: 'M4 Bloom Energy+Diff (48k, N=1024, ov=4)', sampleRate: 48000, fftSize: 1024, overlap: 4, useSidechain: false, setup: buildIsolated('bloom', { mode: 'energy', diffusion: 0.4, damping: 0.5 }) },
    { id: 'm4-bloom-n4096-ov4', name: 'M4 Bloom Energy+Diff (48k, N=4096, ov=4)', sampleRate: 48000, fftSize: 4096, overlap: 4, useSidechain: false, setup: buildIsolated('bloom', { mode: 'energy', diffusion: 0.4, damping: 0.5 }) },
    { id: 'm4-bloom-ov8', name: 'M4 Bloom Energy+Diff (48k, N=2048, ov=8)', sampleRate: 48000, fftSize: 2048, overlap: 8, useSidechain: false, setup: buildIsolated('bloom', { mode: 'energy', diffusion: 0.4, damping: 0.5 }) },
    { id: 'm4-bloom-44k', name: 'M4 Bloom Energy+Diff (44.1k, N=2048, ov=4)', sampleRate: 44100, fftSize: 2048, overlap: 4, useSidechain: false, setup: buildIsolated('bloom', { mode: 'energy', diffusion: 0.4, damping: 0.5 }) },
    { id: 'm4-bloom-96k', name: 'M4 Bloom Energy+Diff (96k, N=2048, ov=4)', sampleRate: 96000, fftSize: 2048, overlap: 4, useSidechain: false, setup: buildIsolated('bloom', { mode: 'energy', diffusion: 0.4, damping: 0.5 }) },

    // --- M5 Spectral Resonance & Space Scenarios ---
    {
      id: 'm5-resonator-harmonic-16',
      name: 'M5 Resonator: Harmonic (16 modes, 48k, N=2048, ov=4)',
      sampleRate: 48000,
      fftSize: 2048,
      overlap: 4,
      useSidechain: false,
      setup: buildIsolated('resonator', { mode: 'harmonic', partials: 16, mix: 0.7 }),
    },
    {
      id: 'm5-resonator-chord-64',
      name: 'M5 Resonator: Chord (Max 64 modes, 48k, N=2048, ov=4)',
      sampleRate: 48000,
      fftSize: 2048,
      overlap: 4,
      useSidechain: false,
      setup: buildIsolated('resonator', { mode: 'chord', chord: 'minor9', partials: 64, mix: 0.7 }),
    },
    {
      id: 'm5-resonator-memory',
      name: 'M5 Resonator: Memory Slot M4 (20 modes, 48k, N=2048, ov=4)',
      sampleRate: 48000,
      fftSize: 2048,
      overlap: 4,
      useSidechain: false,
      setup: (engine) => {
        engine.importMemoryAsset('M4', buildFactoryMemoryAsset('crystallineBell', engine.fftSize, engine.sampleRate));
        buildIsolated('resonator', { mode: 'memory', memorySlot: 'M4', partials: 20, mix: 0.7 })(engine);
      },
    },
    {
      id: 'm5-reverb-compact',
      name: 'M5 Diffusion Reverb: Compact (1-frame O(K), 48k, N=2048, ov=4)',
      sampleRate: 48000,
      fftSize: 2048,
      overlap: 4,
      useSidechain: false,
      setup: buildIsolated('diffusionReverb', { architecture: 'compact', mode: 'cloud', mix: 0.6 }),
    },
    {
      id: 'm5-reverb-multilayer',
      name: 'M5 Diffusion Reverb: Multi-Layer FDN (48k, N=2048, ov=4)',
      sampleRate: 48000,
      fftSize: 2048,
      overlap: 4,
      useSidechain: false,
      setup: buildIsolated('diffusionReverb', { architecture: 'multiLayer', mode: 'cloud', mix: 0.6 }),
    },
    {
      id: 'm5-feedback-matrix-cyclic',
      name: 'M5 Feedback Matrix: Cyclic Structured (48k, N=2048, ov=4)',
      sampleRate: 48000,
      fftSize: 2048,
      overlap: 4,
      useSidechain: false,
      setup: buildIsolated('feedbackMatrix', { mode: 'cyclic', feedback: 0.85, transfer: 0.7, mix: 0.6 }),
    },
    {
      id: 'm5-combo-res-bloom-rev',
      name: 'M5 Combo: Resonator + Bloom + Diffusion Reverb (48k, N=2048, ov=4)',
      sampleRate: 48000,
      fftSize: 2048,
      overlap: 4,
      useSidechain: false,
      setup: (engine) => {
        const preset = FACTORY_PRESETS.find((p) => p.id === 'm5-harmonic-cathedral')!;
        engine.applyFullState(cloneState(preset.state));
      },
    },
    {
      id: 'm5-combo-fbm-rev',
      name: 'M5 Combo: Feedback Matrix + Diffusion Reverb (48k, N=2048, ov=4)',
      sampleRate: 48000,
      fftSize: 2048,
      overlap: 4,
      useSidechain: false,
      setup: (engine) => {
        const st = createDefaultState();
        for (const id of Object.keys(st.modules)) (st.modules as any)[id].bypass = !['feedbackMatrix', 'diffusionReverb'].includes(id);
        engine.applyFullState(st);
      },
    },
    { id: 'm5-rev-n512-ov2', name: 'M5 Reverb Multi-Layer (48k, N=512, ov=2)', sampleRate: 48000, fftSize: 512, overlap: 2, useSidechain: false, setup: buildIsolated('diffusionReverb', { architecture: 'multiLayer' }) },
    { id: 'm5-rev-n1024-ov4', name: 'M5 Reverb Multi-Layer (48k, N=1024, ov=4)', sampleRate: 48000, fftSize: 1024, overlap: 4, useSidechain: false, setup: buildIsolated('diffusionReverb', { architecture: 'multiLayer' }) },
    { id: 'm5-rev-n4096-ov4', name: 'M5 Reverb Multi-Layer (48k, N=4096, ov=4)', sampleRate: 48000, fftSize: 4096, overlap: 4, useSidechain: false, setup: buildIsolated('diffusionReverb', { architecture: 'multiLayer' }) },
    { id: 'm5-rev-ov8', name: 'M5 Reverb Multi-Layer (48k, N=2048, ov=8)', sampleRate: 48000, fftSize: 2048, overlap: 8, useSidechain: false, setup: buildIsolated('diffusionReverb', { architecture: 'multiLayer' }) },
    { id: 'm5-rev-44k', name: 'M5 Reverb Multi-Layer (44.1k, N=2048, ov=4)', sampleRate: 44100, fftSize: 2048, overlap: 4, useSidechain: false, setup: buildIsolated('diffusionReverb', { architecture: 'multiLayer' }) },
    { id: 'm5-rev-96k', name: 'M5 Reverb Multi-Layer (96k, N=2048, ov=4)', sampleRate: 96000, fftSize: 2048, overlap: 4, useSidechain: false, setup: buildIsolated('diffusionReverb', { architecture: 'multiLayer' }) },

    {
      id: 'all-19-active-48k',
      name: 'Stress: All 19 Modules Active (48 kHz, N=2048, ov=4)',
      sampleRate: 48000,
      fftSize: 2048,
      overlap: 4,
      useSidechain: true,
      setup: (engine) => {
        const st = createDefaultState();
        for (const id of Object.keys(st.modules)) (st.modules as any)[id].bypass = false;
        st.modules.pitch.pitchSemitones = 4;
        st.modules.warp.amount = 0.35;
        st.modules.delay.feedback = 0.65;
        engine.applyFullState(st);
      },
    },
    {
      id: 'all-19-active-96k',
      name: 'Stress: All 19 Modules Active (96 kHz, N=2048, ov=4)',
      sampleRate: 96000,
      fftSize: 2048,
      overlap: 4,
      useSidechain: true,
      setup: (engine) => {
        const st = createDefaultState();
        for (const id of Object.keys(st.modules)) (st.modules as any)[id].bypass = false;
        st.modules.pitch.pitchSemitones = 4;
        st.modules.warp.amount = 0.35;
        st.modules.delay.feedback = 0.65;
        engine.applyFullState(st);
      },
    },
  ];

  for (const presetId of ['shimmering-drone', 'harmonic-noise-choir', 'tubular-bell-stretch', 'daft-colono-classic', 'robot-giant-formants', 'm61-pulse-gate-shimmer', 'm61-memseq-morph-cadence', 'm61-harmonic-midi-performance-rig']) {
    const preset = FACTORY_PRESETS.find((p) => p.id === presetId);
    if (!preset) continue;
    const isVoc = presetId.includes('daft') || presetId.includes('robot');
    scenarios.push({
      id: `preset-${preset.id}`,
      name: `Preset: ${preset.name}`,
      sampleRate: 48000,
      fftSize: preset.state.global.fftSize,
      overlap: preset.state.global.overlap,
      useSidechain: isVoc,
      setup: (engine) => {
        if (preset.factoryMemorySlots) {
          for (const [slotId, kind] of Object.entries(preset.factoryMemorySlots)) {
            engine.importMemoryAsset(slotId, buildFactoryMemoryAsset(kind, preset.state.global.fftSize, 48000), { isFactory: true });
          }
        }
        engine.applyFullState(cloneState(preset.state));
      },
    });
  }

  // Dedicated M6.1 Modulation Stress Scenarios
  scenarios.push(
    {
      id: 'm61-mod-matrix-4lfos-2envs-spectral',
      name: 'M6.1 Modulation: 4 LFOs + 2 Envs + Spectral Sources + 8 Routes (N=2048)',
      sampleRate: 48000,
      fftSize: 2048,
      overlap: 4,
      useSidechain: false,
      setup: (engine) => {
        const st: any = createDefaultState();
        st.modules.delay.bypass = false;
        st.modules.pan.bypass = false;
        st.modules.contrast.bypass = false;
        st.modulation = {
          transport: { bpm: 120, playing: true },
          lfos: [
            { id: 'lfo1', enabled: true, waveform: 'sine', rateMode: 'sync', division: '1/4', depth: 0.7 },
            { id: 'lfo2', enabled: true, waveform: 'triangle', rateMode: 'free', rateHz: 0.8, depth: 0.6 },
            { id: 'lfo3', enabled: true, waveform: 'pulse', rateMode: 'sync', division: '1/8', depth: 0.5 },
            { id: 'lfo4', enabled: true, waveform: 'smoothRandom', rateMode: 'free', rateHz: 0.4, depth: 0.5 },
          ],
          envelopes: [
            { id: 'env1', enabled: true, source: 'inputA', detector: 'rms' },
            { id: 'env2', enabled: true, source: 'output', detector: 'peak' },
          ],
          spectralSources: { source: 'inputA' },
          routes: [
            { id: 'r1', enabled: true, sourceId: 'lfo1', destinationId: 'delay.mix', depth: 0.4 },
            { id: 'r2', enabled: true, sourceId: 'lfo2', destinationId: 'delay.feedback', depth: 0.3 },
            { id: 'r3', enabled: true, sourceId: 'lfo3', destinationId: 'pan.width', depth: 0.4 },
            { id: 'r4', enabled: true, sourceId: 'lfo4', destinationId: 'contrast.amount', depth: 0.35 },
            { id: 'r5', enabled: true, sourceId: 'env1', destinationId: 'delay.spread', depth: 0.3 },
            { id: 'r6', enabled: true, sourceId: 'spectralCentroid', destinationId: 'pan.rate', depth: 0.3 },
            { id: 'r7', enabled: true, sourceId: 'spectralFlux', destinationId: 'global.dryWet', depth: 0.2 },
            { id: 'r8', enabled: true, sourceId: 'env2', destinationId: 'lfo1.depth', depth: 0.25 },
          ],
        };
        engine.applyFullState(st);
      },
    },
    {
      id: 'm61-combo-res-bloom-rev-n1024-unmod',
      name: 'M6.1 Critical Chain Unmodulated (48k, N=1024, ov=4)',
      sampleRate: 48000,
      fftSize: 1024,
      overlap: 4,
      useSidechain: false,
      setup: (engine) => {
        const preset = FACTORY_PRESETS.find((p) => p.id === 'm5-harmonic-cathedral')!;
        const st = cloneState(preset.state);
        st.global.fftSize = 1024;
        engine.applyFullState(st);
      },
    },

    // M7 Individual Module Benchmarks
    { id: 'm7-granulator-compact', name: 'M7 Granulator Compact (48k, N=2048, ov=4)', sampleRate: 48000, fftSize: 2048, overlap: 4, useSidechain: false, setup: buildIsolated('granulator', { capacityProfile: 'compact' }) },
    { id: 'm7-granulator-standard', name: 'M7 Granulator Standard (48k, N=2048, ov=4)', sampleRate: 48000, fftSize: 2048, overlap: 4, useSidechain: false, setup: buildIsolated('granulator', { capacityProfile: 'standard' }) },
    { id: 'm7-granulator-extended', name: 'M7 Granulator Extended (48k, N=2048, ov=4)', sampleRate: 48000, fftSize: 2048, overlap: 4, useSidechain: false, setup: buildIsolated('granulator', { capacityProfile: 'extended' }) },
    {
      id: 'm7-looper-standard-play',
      name: 'M7 Spectral Looper Standard Playing (48k, N=2048, ov=4)',
      sampleRate: 48000,
      fftSize: 2048,
      overlap: 4,
      useSidechain: false,
      setup: (engine) => {
        buildIsolated('looper', { capacityProfile: 'standard', lengthMode: 'fixedSec', fixedLengthSec: 1.0 })(engine);
        engine.sendLooperCommand('record');
        const tmpIn = new Float32Array(128).fill(0.2);
        const tmpOut = new Float32Array(128);
        for (let b = 0; b < 420; b++) engine.processBlock([tmpIn, tmpIn], [tmpOut, tmpOut]);
      },
    },
    { id: 'm7-smear-gaussian', name: 'M7 Spectral Smear Gaussian (48k, N=2048, ov=4)', sampleRate: 48000, fftSize: 2048, overlap: 4, useSidechain: false, setup: buildIsolated('smear', { kernel: 'gaussian', amount: 0.65, timeWidth: 0.55 }) },
    { id: 'm7-scrambler-bandshuffle', name: 'M7 Spectral Scrambler BandShuffle (48k, N=2048, ov=4)', sampleRate: 48000, fftSize: 2048, overlap: 4, useSidechain: false, setup: buildIsolated('scrambler', { mode: 'bandShuffle', evolution: 'free', rate: 1.0 }) },
    { id: 'm7-harmonizer-2v', name: 'M7 Harmonizer 2 Voices (48k, N=2048, ov=4)', sampleRate: 48000, fftSize: 2048, overlap: 4, useSidechain: false, setup: buildIsolated('harmonizer', { v1Enabled: true, v2Enabled: true, v3Enabled: false, v4Enabled: false, formantPreserve: 0 }) },
    { id: 'm7-harmonizer-4v-formant', name: 'M7 Harmonizer 4 Voices + Formants (48k, N=2048, ov=4)', sampleRate: 48000, fftSize: 2048, overlap: 4, useSidechain: false, setup: buildIsolated('harmonizer', { mode: 'chordStack', chordPreset: 'major', v1Enabled: true, v2Enabled: true, v3Enabled: true, v4Enabled: true, formantPreserve: 0.85 }) },

    // M7 Priority Chains + 24-Module Full Stress
    {
      id: 'm7-chain-looper-granulator',
      name: 'M7 Chain 1: Looper -> Granulator loopOut (48k, N=2048)',
      sampleRate: 48000,
      fftSize: 2048,
      overlap: 4,
      useSidechain: false,
      setup: (engine) => {
        const preset = FACTORY_PRESETS.find((p) => p.id === 'm7-loop-into-granulator')!;
        engine.applyFullState(cloneState(preset.state));
        engine.sendLooperCommand('record');
        const tmpIn = new Float32Array(128).fill(0.2);
        const tmpOut = new Float32Array(128);
        for (let b = 0; b < 800; b++) engine.processBlock([tmpIn, tmpIn], [tmpOut, tmpOut]);
      },
    },
    {
      id: 'm7-chain-harmonizer-smear-reverb',
      name: 'M7 Chain 2: Harmonizer -> Smear -> Diffusion Reverb (48k, N=2048)',
      sampleRate: 48000,
      fftSize: 2048,
      overlap: 4,
      useSidechain: false,
      setup: (engine) => {
        const preset = FACTORY_PRESETS.find((p) => p.id === 'm7-shimmer-harmonizer-chain')!;
        engine.applyFullState(cloneState(preset.state));
      },
    },
    {
      id: 'm7-chain-scrambler-smear',
      name: 'M7 Chain 3: Scrambler -> Smear (48k, N=2048)',
      sampleRate: 48000,
      fftSize: 2048,
      overlap: 4,
      useSidechain: false,
      setup: (engine) => {
        const st = createDefaultState();
        for (const id of Object.keys(st.modules)) (st.modules as any)[id].bypass = !['scrambler', 'smear'].includes(id);
        engine.applyFullState(st);
      },
    },
    {
      id: 'm7-chain-granulator-resonator',
      name: 'M7 Chain 4: Granulator -> Resonator (48k, N=2048)',
      sampleRate: 48000,
      fftSize: 2048,
      overlap: 4,
      useSidechain: false,
      setup: (engine) => {
        const st = createDefaultState();
        for (const id of Object.keys(st.modules)) (st.modules as any)[id].bypass = !['granulator', 'resonator'].includes(id);
        engine.applyFullState(st);
      },
    },
    {
      id: 'm7-chain-looper-morph',
      name: 'M7 Chain 5: Looper -> Morph loopOut (48k, N=2048)',
      sampleRate: 48000,
      fftSize: 2048,
      overlap: 4,
      useSidechain: false,
      setup: (engine) => {
        const st = createDefaultState();
        for (const id of Object.keys(st.modules)) (st.modules as any)[id].bypass = !['looper', 'morph'].includes(id);
        st.modules.looper.lengthMode = 'fixedSec';
        st.modules.looper.fixedLengthSec = 1.0;
        st.modules.morph.source = 'loopOut';
        engine.applyFullState(st);
        engine.sendLooperCommand('record');
        const tmpIn = new Float32Array(128).fill(0.2);
        const tmpOut = new Float32Array(128);
        for (let b = 0; b < 420; b++) engine.processBlock([tmpIn, tmpIn], [tmpOut, tmpOut]);
      },
    },
    ...( [1024, 2048] as const ).flatMap((n) => [
      {
        id: `m8-chain-harm-gran-bloom-rev-n${n}`,
        name: `M8 Priority Chain 1: Harmonizer->Granulator->Bloom->Reverb (48k, N=${n})`,
        sampleRate: 48000,
        fftSize: n,
        overlap: 4,
        useSidechain: false,
        setup: (engine: any) => {
          const st = createDefaultState();
          st.global.fftSize = n;
          st.global.overlap = 4;
          for (const id of Object.keys(st.modules)) (st.modules as any)[id].bypass = !['harmonizer', 'granulator', 'bloom', 'diffusionReverb'].includes(id);
          st.modules.granulator.capacityProfile = 'standard';
          engine.applyFullState(st);
          const tmpIn = new Float32Array(128).fill(0.15);
          const tmpOut = new Float32Array(128);
          for (let b = 0; b < 64; b++) engine.processBlock([tmpIn, tmpIn], [tmpOut, tmpOut]);
        },
      },
      {
        id: `m8-chain-looper-morph-smear-n${n}`,
        name: `M8 Priority Chain 2: Looper->Morph->Smear (48k, N=${n})`,
        sampleRate: 48000,
        fftSize: n,
        overlap: 4,
        useSidechain: false,
        setup: (engine: any) => {
          const st = createDefaultState();
          st.global.fftSize = n;
          st.global.overlap = 4;
          for (const id of Object.keys(st.modules)) (st.modules as any)[id].bypass = !['looper', 'morph', 'smear'].includes(id);
          st.modules.looper.lengthMode = 'fixedSec';
          st.modules.looper.fixedLengthSec = 1.0;
          st.modules.morph.source = 'loopOut';
          engine.applyFullState(st);
          engine.sendLooperCommand('record');
          const tmpIn = new Float32Array(128).fill(0.2);
          const tmpOut = new Float32Array(128);
          for (let b = 0; b < 420; b++) engine.processBlock([tmpIn, tmpIn], [tmpOut, tmpOut]);
        },
      },
      {
        id: `m8-chain-scrambler-smear-delay-n${n}`,
        name: `M8 Priority Chain 3: Scrambler->Smear->Delay (48k, N=${n})`,
        sampleRate: 48000,
        fftSize: n,
        overlap: 4,
        useSidechain: false,
        setup: (engine: any) => {
          const st = createDefaultState();
          st.global.fftSize = n;
          st.global.overlap = 4;
          for (const id of Object.keys(st.modules)) (st.modules as any)[id].bypass = !['scrambler', 'smear', 'delay'].includes(id);
          engine.applyFullState(st);
        },
      },
      {
        id: `m8-chain-resonator-bloom-rev-n${n}`,
        name: `M8 Priority Chain 4: Resonator->Bloom->Reverb (48k, N=${n})`,
        sampleRate: 48000,
        fftSize: n,
        overlap: 4,
        useSidechain: false,
        setup: (engine: any) => {
          const st = createDefaultState();
          st.global.fftSize = n;
          st.global.overlap = 4;
          for (const id of Object.keys(st.modules)) (st.modules as any)[id].bypass = !['resonator', 'bloom', 'diffusionReverb'].includes(id);
          engine.applyFullState(st);
        },
      },
    ]),
    {
      id: 'all-24-active-48k',
      name: 'Stress: All 24 Modules Active (48 kHz, N=2048, ov=4)',
      sampleRate: 48000,
      fftSize: 2048,
      overlap: 4,
      useSidechain: true,
      setup: (engine) => {
        const st = createDefaultState();
        for (const id of Object.keys(st.modules)) (st.modules as any)[id].bypass = false;
        st.modules.pitch.pitchSemitones = 4;
        st.modules.warp.amount = 0.35;
        st.modules.delay.feedback = 0.65;
        st.modules.granulator.capacityProfile = 'compact';
        st.modules.looper.capacityProfile = 'compact';
        engine.applyFullState(st);
      },
    }
  );

  const results = scenarios.map((sc) => runScenarioRepeated(sc, runs));
  const reconfig = measureReconfigOverhead(runs);
  const workletTransition = measureWorkletTransitionOverhead();
  const criticalOperations = measureCriticalOperations(runs);
  const fourWayComparison = await runFourWayCriticalComparison(runs);

  const m2AttentionFlags = results
    .filter((r) => r.exceedsBudgetAtP95 || r.exceedsBudgetAtP99)
    .map((r) => ({
      id: r.id,
      name: r.name,
      budgetMs: r.budgetMs,
      p95Ms: r.p95Ms,
      p99Ms: r.p99Ms,
      budgetPctP95: r.budgetPctP95,
      budgetPctP99: r.budgetPctP99,
      note: 'P95/P99 offline excedeu budget de bloco — insumo explícito para otimização na M2/WASM.',
    }));

  const report = {
    schemaVersion: 'm1.1-benchmark-v2',
    label,
    runsPerScenario: runs,
    environment: 'Node.js offline benchmark (V8 main thread — NOT real browser AudioWorklet real-time audio thread)',
    nodeVersion: process.version,
    platform: `${process.platform}/${process.arch}`,
    generatedAt: new Date().toISOString(),
    dspCoreSha256,
    scenarios: results,
    reconfigOverhead: reconfig,
    workletTransitionOverhead: workletTransition,
    criticalOperations,
    fourWayComparison,
    m2AttentionFlags,
  };

  const regDir = path.resolve('regression');
  fs.mkdirSync(regDir, { recursive: true });
  const outPath = path.join(regDir, `benchmark-${label}.json`);
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2));

  console.log(`\n[benchmark:dsp] ${label} (Node.js offline, runs=${runs}, sha256=${dspCoreSha256})`);
  console.log('Scenario'.padEnd(50) + 'Mean±SD(ms)     P95(ms)   P99(ms)   Budget%   Mem(MB)');
  for (const r of results) {
    console.log(
      r.name.slice(0, 48).padEnd(50) +
        `${r.meanMs.toFixed(3)}±${r.stddevMs.toFixed(3)}`.padEnd(16) +
        r.p95Ms.toFixed(3).padEnd(10) +
        r.p99Ms.toFixed(3).padEnd(10) +
        `${r.budgetPctMean.toFixed(1)}%`.padEnd(10) +
        r.memoryMB.toFixed(2)
    );
  }
  console.log(`Worklet Transition Overhead: steady=${workletTransition.steadyRunningMeanMs}ms, transitionMean=${workletTransition.transitionBlockMeanMs}ms, transitionMax=${workletTransition.transitionBlockMaxMs}ms`);
  console.log(`M2 Attention Flags: ${m2AttentionFlags.length}`);
  console.log(`Saved -> ${outPath}`);
}

main();
