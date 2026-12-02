/**
 * Offline Node.js DSP Benchmark Suite for Spectral Lab (M1.1 / Sec 13.2)
 *
 * IMPORTANT: These measurements run offline in Node.js (V8 main thread), NOT inside
 * a real browser AudioWorklet real-time audio thread. Use them as reproducible relative
 * performance and regression indicators across M1 changes, not as absolute browser CPU claims.
 *
 * Usage:
 *   npx tsx scripts/benchmark-dsp.ts --label=baseline
 *   npx tsx scripts/benchmark-dsp.ts --label=current
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { createDspBundle } from '../src/dsp/dsp-core.js';
import { FACTORY_PRESETS, createDefaultState, cloneState } from '../src/dsp/presets.js';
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

interface BenchScenario {
  id: string;
  name: string;
  sampleRate: number;
  fftSize: number;
  overlap: number;
  useSidechain: boolean;
  setup: (engine: any) => void;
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

function runScenario(sc: BenchScenario, warmupBlocks = 48, measureBlocks = 400) {
  const blockSize = 128;
  const budgetMs = (blockSize / sc.sampleRate) * 1000;

  const initT0 = performance.now();
  const engine = new SpectralProcessor(sc.sampleRate, {
    fftSize: sc.fftSize,
    overlap: sc.overlap,
    windowType: 'hann',
    dryWet: 1.0,
  });
  sc.setup(engine);
  const initMs = performance.now() - initT0;

  const memoryBytes = estimateTypedArrayBytes(engine);

  const totalSamples = (warmupBlocks + measureBlocks) * blockSize;
  const sig = generateReferenceSignal('harmonicChords', sc.sampleRate, totalSamples / sc.sampleRate + 0.05, DEFAULT_PRNG_SEED);
  const scSig = sc.useSidechain
    ? generateReferenceSignal('sidechainCarrier', sc.sampleRate, totalSamples / sc.sampleRate + 0.05, DEFAULT_PRNG_SEED + 77)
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

  const sorted = timesMs.slice().sort((a, b) => a - b);
  const meanMs = timesMs.reduce((a, b) => a + b, 0) / timesMs.length;
  const p50Ms = percentile(sorted, 0.5);
  const p95Ms = percentile(sorted, 0.95);
  const p99Ms = percentile(sorted, 0.99);
  const worstMs = sorted[sorted.length - 1];

  return {
    id: sc.id,
    name: sc.name,
    sampleRate: sc.sampleRate,
    fftSize: sc.fftSize,
    overlap: sc.overlap,
    budgetMs: Number(budgetMs.toFixed(4)),
    initMs: Number(initMs.toFixed(3)),
    memoryBytes,
    memoryMB: Number((memoryBytes / (1024 * 1024)).toFixed(3)),
    meanMs: Number(meanMs.toFixed(4)),
    p50Ms: Number(p50Ms.toFixed(4)),
    p95Ms: Number(p95Ms.toFixed(4)),
    p99Ms: Number(p99Ms.toFixed(4)),
    worstMs: Number(worstMs.toFixed(4)),
    budgetPctMean: Number(((meanMs / budgetMs) * 100).toFixed(2)),
    budgetPctP95: Number(((p95Ms / budgetMs) * 100).toFixed(2)),
    budgetPctP99: Number(((p99Ms / budgetMs) * 100).toFixed(2)),
  };
}

function measureReconfigOverhead() {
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
    const t0 = performance.now();
    engine.configure(cfg.fftSize, cfg.overlap, cfg.windowType);
    const dt = performance.now() - t0;
    const mem = estimateTypedArrayBytes(engine);
    results.push({
      ...cfg,
      reconfigMs: Number(dt.toFixed(3)),
      memoryBytes: mem,
      memoryMB: Number((mem / (1024 * 1024)).toFixed(3)),
    });
  }
  return results;
}

function main() {
  const label = getArg('label', 'current');
  const coreBuf = fs.readFileSync(path.resolve('src/dsp/dsp-core.js'));
  const dspCoreSha256 = crypto.createHash('sha256').update(coreBuf).digest('hex').slice(0, 16);

  const scenarios: BenchScenario[] = [
    // Neutral across 3 sample rates
    { id: 'neutral-44k', name: 'Neutral Chain (44.1 kHz, N=2048, ov=4)', sampleRate: 44100, fftSize: 2048, overlap: 4, useSidechain: false, setup: buildIsolated('neutral') },
    { id: 'neutral-48k', name: 'Neutral Chain (48 kHz, N=2048, ov=4)', sampleRate: 48000, fftSize: 2048, overlap: 4, useSidechain: false, setup: buildIsolated('neutral') },
    { id: 'neutral-96k', name: 'Neutral Chain (96 kHz, N=2048, ov=4)', sampleRate: 96000, fftSize: 2048, overlap: 4, useSidechain: false, setup: buildIsolated('neutral') },

    // All 11 isolated modules at 48 kHz, N=2048, ov=4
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

    // Heavy combinations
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
    {
      id: 'all-11-active-48k',
      name: 'Stress: All 11 Modules Active (48 kHz, N=2048, ov=4)',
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
      id: 'all-11-active-96k',
      name: 'Stress: All 11 Modules Active (96 kHz, N=2048, ov=4)',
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

  // Representative factory presets
  for (const presetId of ['shimmering-drone', 'harmonic-noise-choir', 'tubular-bell-stretch', 'daft-colono-classic', 'robot-giant-formants']) {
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
      setup: (engine) => engine.applyFullState(cloneState(preset.state)),
    });
  }

  const results = scenarios.map((sc) => runScenario(sc));
  const reconfig = measureReconfigOverhead();

  const report = {
    label,
    environment: 'Node.js offline benchmark (NOT browser AudioWorklet real-time thread)',
    nodeVersion: process.version,
    platform: `${process.platform}/${process.arch}`,
    generatedAt: new Date().toISOString(),
    dspCoreSha256,
    scenarios: results,
    reconfigOverhead: reconfig,
  };

  const regDir = path.resolve('regression');
  fs.mkdirSync(regDir, { recursive: true });
  const outPath = path.join(regDir, `benchmark-${label}.json`);
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2));

  console.log(`\n[benchmark:dsp] ${label} (Node.js offline, sha256=${dspCoreSha256})`);
  console.log('Scenario'.padEnd(50) + 'Mean(ms)  P95(ms)   P99(ms)   Worst(ms)  Budget%  Mem(MB)');
  for (const r of results) {
    console.log(
      r.name.slice(0, 48).padEnd(50) +
        r.meanMs.toFixed(4).padEnd(10) +
        r.p95Ms.toFixed(4).padEnd(10) +
        r.p99Ms.toFixed(4).padEnd(10) +
        r.worstMs.toFixed(4).padEnd(11) +
        `${r.budgetPctMean.toFixed(1)}%`.padEnd(9) +
        r.memoryMB.toFixed(2)
    );
  }
  console.log(`Saved -> ${outPath}`);
}

main();
