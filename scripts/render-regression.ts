/**
 * Offline Regression Rendering, Provenance & Comparison Harness for Spectral Lab (M1.1)
 *
 * Modes:
 *   --mode=baseline [--baseline-commit=3c033944b1860ac24b1ba3fbdebf0ee9a1b50a34]
 *   --mode=current
 *   --mode=compare [--baseline-manifest=...] [--current-manifest=...] [--public-dir=...] [--output=...]
 *   --mode=all
 *
 * Integrity guarantees (M1.1 Sec 8):
 *   - Never silently substitutes current working tree when --mode=baseline fails git lookup.
 *   - Never silently returns diff=0 or "Inalterado" when a WAV file is missing.
 *   - Never silently truncates mismatched frame lengths via Math.min().
 *   - Separates raw Float32 diffs (when .f32 exists for both sides) from PCM16 WAV diffs.
 *   - Renders dedicated M1.1 transition audition cases separately from the 24 baseline-compared cases.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createDspBundle } from '../src/dsp/dsp-core.js';
import { createSpectralLabWorkletProcessorClass } from '../src/dsp/worklet-loader.js';
import { FACTORY_PRESETS, LEGACY_M2_PRESET_IDS, buildFactoryMemoryAsset, createDefaultState, cloneState } from '../src/dsp/presets.js';
import { DEFAULT_PRNG_SEED, generateReferenceSignal } from '../src/dsp/fixtures.js';

export const SAMPLE_RATE = 48000;
export const DURATION_SEC = 2.0;
export const BLOCK_SIZE = 128;
export const FIXTURE_VERSION = 'fftpg-fixtures-v1';
export const DEFAULT_BASELINE_COMMIT = '3c033944b1860ac24b1ba3fbdebf0ee9a1b50a34';

export const PRIORITY_CASE_IDS = new Set([
  'preset-liquid-mirror-arp',
  'preset-broken-codec-lofi',
  'preset-shimmering-drone',
  'preset-tubular-bell-stretch',
  'mod-pitch',
  'mod-warp',
  'mod-vocoder-stereo',
  'mod-pan',
  'mod-blur',
  'mod-delay',
]);

function getArg(flag: string, fallback: string): string {
  const prefix = `--${flag}=`;
  const found = process.argv.find((a) => a.startsWith(prefix));
  return found ? found.slice(prefix.length) : fallback;
}

function hasFlag(flag: string): boolean {
  return process.argv.includes(`--${flag}`);
}

function sha256Short(buf: Buffer | string): string {
  return crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16);
}

function tryGitCommand(args: string[]): string | null {
  try {
    return execFileSync('git', args, { stdio: ['ignore', 'pipe', 'pipe'] }).toString('utf8').trim();
  } catch {
    return null;
  }
}

export interface DspFileHashEntry {
  path: string;
  sha256: string;
}

export interface DspProvenanceIdentity {
  mode: 'modular' | 'monolithic';
  dspCoreSha256: string;
  fileCount: number;
  files: DspFileHashEntry[];
}

const MODULAR_DSP_SUBDIRS = ['core', 'modulation', 'modules', 'registry', 'resources', 'runtime'];

export function computeWorkingTreeDspIdentity(dspRoot = path.resolve('src/dsp')): DspProvenanceIdentity {
  const relPaths: string[] = [];
  const facadePath = path.join(dspRoot, 'dsp-core.js');
  if (fs.existsSync(facadePath)) {
    relPaths.push('src/dsp/dsp-core.js');
  }
  for (const sub of MODULAR_DSP_SUBDIRS) {
    const dir = path.join(dspRoot, sub);
    if (!fs.existsSync(dir)) continue;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith('.js') && !entry.name.startsWith('_')) {
        relPaths.push(`src/dsp/${sub}/${entry.name}`);
      }
    }
  }
  relPaths.sort();

  const files: DspFileHashEntry[] = [];
  const composite = crypto.createHash('sha256');
  for (const rel of relPaths) {
    const full = path.resolve(rel);
    const buf = fs.readFileSync(full);
    const hash = sha256Short(buf);
    files.push({ path: rel, sha256: hash });
    composite.update(rel);
    composite.update('\0');
    composite.update(buf);
    composite.update('\0');
  }

  return {
    mode: files.length > 1 ? 'modular' : 'monolithic',
    dspCoreSha256: composite.digest('hex').slice(0, 16),
    fileCount: files.length,
    files,
  };
}

function getWorkingTreeProvenance(
  dspIdentity: DspProvenanceIdentity,
  dspCommitOverride: string | null = null
) {
  const harnessBuf = fs.readFileSync(path.resolve('scripts/render-regression.ts'));
  const harnessSha256 = sha256Short(harnessBuf);

  const headCommit = tryGitCommand(['rev-parse', 'HEAD']);
  const statusPorcelain = tryGitCommand(['status', '--porcelain']);
  const isDirtyWorkingTree = dspCommitOverride
    ? false
    : statusPorcelain === null
      ? null
      : statusPorcelain.length > 0;

  return {
    dspCommit: dspCommitOverride ?? headCommit,
    dspCoreSha256: dspIdentity.dspCoreSha256,
    dspProvenanceMode: dspIdentity.mode,
    dspFileCount: dspIdentity.fileCount,
    dspManifest: dspIdentity.files,
    harnessSha256,
    fixtureVersion: FIXTURE_VERSION,
    prngSeed: DEFAULT_PRNG_SEED,
    sampleRate: SAMPLE_RATE,
    durationSec: DURATION_SEC,
    blockSize: BLOCK_SIZE,
    nodeVersion: process.version,
    isDirtyWorkingTree,
  };
}

export function encodeStereoWav16(left: Float32Array, right: Float32Array, sampleRate: number): Buffer {
  const numFrames = left.length;
  const numChannels = 2;
  const bitsPerSample = 16;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const byteRate = sampleRate * blockAlign;
  const dataSize = numFrames * blockAlign;
  const buf = Buffer.alloc(44 + dataSize);

  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(numChannels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(byteRate, 28);
  buf.writeUInt16LE(blockAlign, 32);
  buf.writeUInt16LE(bitsPerSample, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);

  let offset = 44;
  for (let i = 0; i < numFrames; i++) {
    const sL = Number.isFinite(left[i]) ? Math.max(-1, Math.min(1, left[i])) : 0;
    const sR = Number.isFinite(right[i]) ? Math.max(-1, Math.min(1, right[i])) : 0;
    buf.writeInt16LE(Math.round(sL * 32767), offset);
    buf.writeInt16LE(Math.round(sR * 32767), offset + 2);
    offset += 4;
  }
  return buf;
}

export function decodeStereoWav16(filePath: string): {
  left: Float32Array;
  right: Float32Array;
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
} {
  const buf = fs.readFileSync(filePath);
  if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error(`Arquivo WAV inválido: ${filePath}`);
  }
  const channels = buf.readUInt16LE(22);
  const sampleRate = buf.readUInt32LE(24);
  const bitsPerSample = buf.readUInt16LE(34);
  const dataSize = buf.readUInt32LE(40);
  if (channels !== 2 || bitsPerSample !== 16) {
    throw new Error(`WAV esperado estéreo 16-bit, recebido ${channels}ch/${bitsPerSample}bit em ${filePath}`);
  }
  const numFrames = Math.floor(dataSize / 4);
  if (44 + numFrames * 4 > buf.length) {
    throw new Error(`WAV truncado em ${filePath}`);
  }
  const left = new Float32Array(numFrames);
  const right = new Float32Array(numFrames);
  let offset = 44;
  for (let i = 0; i < numFrames; i++) {
    left[i] = buf.readInt16LE(offset) / 32767;
    right[i] = buf.readInt16LE(offset + 2) / 32767;
    offset += 4;
  }
  return { left, right, sampleRate, channels, bitsPerSample };
}

export function encodeStereoFloat32(left: Float32Array, right: Float32Array, sampleRate: number): Buffer {
  const numFrames = left.length;
  // Header: magic 'F32S' (4B) + sampleRate u32 (4B) + channels u32 (4B) + numFrames u32 (4B) = 16 bytes
  const buf = Buffer.alloc(16 + numFrames * 8);
  buf.write('F32S', 0, 'ascii');
  buf.writeUInt32LE(sampleRate, 4);
  buf.writeUInt32LE(2, 8);
  buf.writeUInt32LE(numFrames, 12);
  let offset = 16;
  for (let i = 0; i < numFrames; i++) {
    buf.writeFloatLE(left[i], offset);
    buf.writeFloatLE(right[i], offset + 4);
    offset += 8;
  }
  return buf;
}

export function decodeStereoFloat32(filePath: string): {
  left: Float32Array;
  right: Float32Array;
  sampleRate: number;
  channels: number;
} {
  const buf = fs.readFileSync(filePath);
  if (buf.length < 16 || buf.toString('ascii', 0, 4) !== 'F32S') {
    throw new Error(`Arquivo Float32 inválido: ${filePath}`);
  }
  const sampleRate = buf.readUInt32LE(4);
  const channels = buf.readUInt32LE(8);
  const numFrames = buf.readUInt32LE(12);
  if (channels !== 2 || 16 + numFrames * 8 > buf.length) {
    throw new Error(`Arquivo Float32 truncado ou canais inválidos: ${filePath}`);
  }
  const left = new Float32Array(numFrames);
  const right = new Float32Array(numFrames);
  let offset = 16;
  for (let i = 0; i < numFrames; i++) {
    left[i] = buf.readFloatLE(offset);
    right[i] = buf.readFloatLE(offset + 4);
    offset += 8;
  }
  return { left, right, sampleRate, channels };
}

export interface RenderMetrics {
  peak: number;
  peakL: number;
  peakR: number;
  rms: number;
  rmsL: number;
  rmsR: number;
  rmsDb: number;
  crestFactorDb: number;
  spectralEnergy: number;
  stereoDiffRms: number;
  nanOrInfCount: number;
}

function computeAudioMetrics(left: Float32Array, right: Float32Array, Radix2FFT: any): RenderMetrics {
  const n = left.length;
  let peakL = 0;
  let peakR = 0;
  let sumSqL = 0;
  let sumSqR = 0;
  let sumDiffSq = 0;
  let nanOrInfCount = 0;

  for (let i = 0; i < n; i++) {
    const l = left[i];
    const r = right[i];
    if (!Number.isFinite(l)) {
      nanOrInfCount++;
    } else {
      const al = Math.abs(l);
      if (al > peakL) peakL = al;
      sumSqL += l * l;
    }
    if (!Number.isFinite(r)) {
      nanOrInfCount++;
    } else {
      const ar = Math.abs(r);
      if (ar > peakR) peakR = ar;
      sumSqR += r * r;
    }
    if (Number.isFinite(l) && Number.isFinite(r)) {
      const d = l - r;
      sumDiffSq += d * d;
    }
  }

  const rmsL = Math.sqrt(sumSqL / n);
  const rmsR = Math.sqrt(sumSqR / n);
  const rms = Math.sqrt((sumSqL + sumSqR) / (2 * n));
  const peak = Math.max(peakL, peakR);
  const rmsDb = rms > 1e-12 ? 20 * Math.log10(rms) : -120;
  const crestFactorDb = peak > 1e-12 && rms > 1e-12 ? 20 * Math.log10(peak / rms) : 0;
  const stereoDiffRms = Math.sqrt(sumDiffSq / n);

  const fftN = 2048;
  const fft = new Radix2FFT(fftN);
  const re = new Float32Array(fftN);
  const im = new Float32Array(fftN);
  const win = new Float32Array(fftN);
  for (let i = 0; i < fftN; i++) {
    win[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / fftN));
  }
  let spectralEnergySum = 0;
  let frames = 0;
  const step = 1024;
  for (let pos = 0; pos + fftN <= n; pos += step) {
    for (let i = 0; i < fftN; i++) {
      const l = Number.isFinite(left[pos + i]) ? left[pos + i] : 0;
      const r = Number.isFinite(right[pos + i]) ? right[pos + i] : 0;
      re[i] = 0.5 * (l + r) * win[i];
      im[i] = 0;
    }
    fft.forward(re, im);
    let frameE = 0;
    for (let k = 0; k <= fftN / 2; k++) {
      frameE += re[k] * re[k] + im[k] * im[k];
    }
    spectralEnergySum += frameE / (fftN * fftN);
    frames++;
  }

  return {
    peak: Number(peak.toFixed(6)),
    peakL: Number(peakL.toFixed(6)),
    peakR: Number(peakR.toFixed(6)),
    rms: Number(rms.toFixed(6)),
    rmsL: Number(rmsL.toFixed(6)),
    rmsR: Number(rmsR.toFixed(6)),
    rmsDb: Number(rmsDb.toFixed(2)),
    crestFactorDb: Number(crestFactorDb.toFixed(2)),
    spectralEnergy: Number((frames > 0 ? spectralEnergySum / frames : 0).toFixed(6)),
    stereoDiffRms: Number(stereoDiffRms.toFixed(6)),
    nanOrInfCount,
  };
}

function computeStereoBufferDiff(
  aLeft: Float32Array,
  aRight: Float32Array,
  bLeft: Float32Array,
  bRight: Float32Array
) {
  if (aLeft.length !== bLeft.length || aRight.length !== bRight.length || aLeft.length !== aRight.length) {
    throw new Error(
      `Comprimento incompatível: baseline=${aLeft.length} frames vs atual=${bLeft.length} frames`
    );
  }
  const len = aLeft.length;
  let maxAbsDiff = 0;
  let sumSq = 0;
  for (let i = 0; i < len; i++) {
    const dL = bLeft[i] - aLeft[i];
    const dR = bRight[i] - aRight[i];
    const absL = Math.abs(dL);
    const absR = Math.abs(dR);
    if (absL > maxAbsDiff) maxAbsDiff = absL;
    if (absR > maxAbsDiff) maxAbsDiff = absR;
    sumSq += dL * dL + dR * dR;
  }
  const diffRms = Math.sqrt(sumSq / (2 * len));
  const diffRmsDb = diffRms > 1e-12 ? 20 * Math.log10(diffRms) : -120;
  return {
    maxAbsDiff: Number(maxAbsDiff.toFixed(6)),
    diffRms: Number(diffRms.toFixed(6)),
    diffRmsDb: Number(diffRmsDb.toFixed(2)),
  };
}

interface RenderCase {
  id: string;
  name: string;
  category: 'preset' | 'module' | 'neutral';
  signalId: string;
  sidechainId?: string;
  state: any;
  expectedChangeNote: string;
}

function buildIsolatedModuleState(moduleId: string, overrides: Record<string, any>, globalOverrides: Record<string, any> = {}) {
  const st = createDefaultState();
  Object.assign(st.global, { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 }, globalOverrides);
  for (const id of Object.keys(st.modules)) {
    (st.modules as any)[id].bypass = id !== moduleId;
  }
  if (moduleId !== 'neutral' && (st.modules as any)[moduleId]) {
    Object.assign((st.modules as any)[moduleId], overrides);
  }
  return st;
}

function buildRenderCases(): RenderCase[] {
  const cases: RenderCase[] = [];

  cases.push({
    id: 'neutral-passthrough',
    name: 'Neutral Pass-Through (Bypass Total)',
    category: 'neutral',
    signalId: 'harmonicChords',
    state: buildIsolatedModuleState('neutral', {}, { dryWet: 0.5 }),
    expectedChangeNote: 'Inalterado (reconstrução neutra / Dry-Wet 50%)',
  });

  const presetSignalMap: Record<string, { signalId: string; sidechainId?: string; note: string }> = {
    'shimmering-drone': {
      signalId: 'harmonicChords',
      note: 'Estéreo sincronizado + suavização/continuidade em Pitch/Delay',
    },
    'dispersive-laser-delay': {
      signalId: 'syntheticPerc',
      note: 'Limiter radial C1 no Spectral Delay + estéreo sincronizado',
    },
    'additive-ghost': {
      signalId: 'harmonicChords',
      note: 'Estéreo sincronizado (L/R em lockstep)',
    },
    'broken-codec-lofi': {
      signalId: 'syntheticPerc',
      note: 'Estéreo sincronizado + PRNG independente por módulo e fase determinística',
    },
    'harmonic-noise-choir': {
      signalId: 'pinkNoise',
      note: 'Pan Drift compartilhado entre L/R + suavização por constante de tempo',
    },
    'stereo-bin-prism': {
      signalId: 'harmonicChords',
      note: 'Pan + Delay estéreo sincronizado (L/R) e limiter radial C1',
    },
    'glitch-frame-crusher': {
      signalId: 'syntheticPerc',
      note: 'Estéreo sincronizado preservando caráter glitch do Decimator/Phase',
    },
    'tubular-bell-stretch': {
      signalId: 'harmonicChords',
      note: 'Warp LFO sincronizado L/R + cold-start de fase corrigido',
    },
    'liquid-mirror-arp': {
      signalId: 'harmonicChords',
      note: 'Warp + Pan Drift sincronizados em lockstep L/R',
    },
    'daft-colono-classic': {
      signalId: 'syntheticPerc',
      sidechainId: 'sidechainCarrier',
      note: 'Vocoder estéreo-linkado + limiter radial C1 + sidechain sincronizado',
    },
    'robot-giant-formants': {
      signalId: 'decorrelatedStereo',
      sidechainId: 'sidechainCarrier',
      note: 'Correção de envelope Stereo Linked (L+R) no Vocoder + Pan sincronizado',
    },
    'phase-swap-hybrid': {
      signalId: 'harmonicChords',
      sidechainId: 'sidechainModulator',
      note: 'Sidechain sincronizado por frameIndex + limiter radial C1',
    },
  };

  const legacyPresets = FACTORY_PRESETS.filter((p) => LEGACY_M2_PRESET_IDS.includes(p.id));
  for (const preset of legacyPresets) {
    const map = presetSignalMap[preset.id] || {
      signalId: 'harmonicChords',
      note: 'Verificação geral de regressão',
    };
    cases.push({
      id: `preset-${preset.id}`,
      name: `Preset: ${preset.name}`,
      category: 'preset',
      signalId: map.signalId,
      sidechainId: map.sidechainId,
      state: cloneState(preset.state),
      expectedChangeNote: map.note,
    });
  }

  cases.push(
    {
      id: 'mod-filter',
      name: 'Módulo Isolado: Filter EQ',
      category: 'module',
      signalId: 'pinkNoise',
      state: buildIsolatedModuleState('filter', {
        curveDb: Array.from({ length: 64 }, (_, i) => (i < 16 || i > 48 ? -36 : 3)),
      }),
      expectedChangeNote: 'Inalterado (curva estática de filtro)',
    },
    {
      id: 'mod-quantizer',
      name: 'Módulo Isolado: Spectral Quantizer',
      category: 'module',
      signalId: 'pinkNoise',
      state: buildIsolatedModuleState('quantizer', { root: 0, scale: 'minor9', depth: 0.95, sharpness: 0.85 }),
      expectedChangeNote: 'Inalterado (tabela de ganho estática)',
    },
    {
      id: 'mod-blur',
      name: 'Módulo Isolado: Blur & Freeze',
      category: 'module',
      signalId: 'syntheticPerc',
      state: buildIsolatedModuleState('blur', { attack: 0.12, release: 0.75, freeze: false, phaseMode: 'propagate' }),
      expectedChangeNote: 'Estéreo sincronizado + cold-start consistente',
    },
    {
      id: 'mod-delay',
      name: 'Módulo Isolado: Spectral Delay',
      category: 'module',
      signalId: 'syntheticPerc',
      state: buildIsolatedModuleState('delay', {
        curve: Array.from({ length: 64 }, (_, i) => Number((0.08 + 0.55 * (i / 63)).toFixed(3))),
        feedback: 0.75,
        spread: 0.4,
        mix: 0.75,
      }),
      expectedChangeNote: 'Limiter radial C1 contínuo + invalidação O(1) de epoch',
    },
    {
      id: 'mod-pitch',
      name: 'Módulo Isolado: Pitch & Freq Shifter',
      category: 'module',
      signalId: 'multitone',
      state: buildIsolatedModuleState('pitch', { pitchSemitones: 7, freqShiftHz: 0, phaseLock: true }),
      expectedChangeNote: 'Correção de cold-start de fase (hasPrevPitchPhase)',
    },
    {
      id: 'mod-tracer',
      name: 'Módulo Isolado: Tracer Top-N',
      category: 'module',
      signalId: 'harmonicChords',
      state: buildIsolatedModuleState('tracer', { topN: 16, invert: false, contrast: 0.4 }),
      expectedChangeNote: 'Inalterado (processamento sem estado temporal)',
    },
    {
      id: 'mod-decimator',
      name: 'Módulo Isolado: Gate & Decimator',
      category: 'module',
      signalId: 'syntheticPerc',
      state: buildIsolatedModuleState('decimator', { gateThresh: 0.25, gateSmooth: 0.25, binGroup: 4, frameHold: 6 }),
      expectedChangeNote: 'Estéreo sincronizado (preservando caráter glitch)',
    },
    {
      id: 'mod-phase',
      name: 'Módulo Isolado: Phase Mangler',
      category: 'module',
      signalId: 'multitone',
      state: buildIsolatedModuleState('phase', { jitter: 0.3, crush: 3, zeroPhase: false }),
      expectedChangeNote: 'PRNG dedicado de Phase Mangler sincronizado por frame L/R',
    },
    {
      id: 'mod-pan',
      name: 'Módulo Isolado: Spectral Pan (Stereo)',
      category: 'module',
      signalId: 'multitone',
      state: buildIsolatedModuleState('pan', { mode: 'alternate', width: 1.0, rate: 0.25 }),
      expectedChangeNote: 'Suavização por constante de tempo + relógio estéreo sincronizado',
    },
    {
      id: 'mod-warp',
      name: 'Módulo Isolado: Stretch & Warp',
      category: 'module',
      signalId: 'multitone',
      state: buildIsolatedModuleState('warp', {
        mode: 'stretch',
        amount: 0.5,
        pivotHz: 440,
        lfoRate: 0.2,
        mix: 1.0,
        phaseMode: 'vocoder',
      }),
      expectedChangeNote: 'LFO compartilhado L/R + correção cold-start de fase (hasPrevWarpPhase)',
    },
    {
      id: 'mod-vocoder-stereo',
      name: 'Módulo Isolado: Vocoder Stereo Mod (R-Only)',
      category: 'module',
      signalId: 'rightOnly',
      sidechainId: 'sidechainCarrier',
      state: buildIsolatedModuleState(
        'vocoder',
        {
          mode: 'classic',
          routing: 'mainMod',
          bands: 24,
          formantShift: 0,
          release: 0.035,
          sibilance: 0.35,
          mix: 1.0,
        },
        { fftSize: 1024, overlap: 4 }
      ),
      expectedChangeNote:
        'CORREÇÃO ESPERADA: Baseline ficava mudo com modulador apenas em R; M1/M1.1 usa energia Stereo Linked L+R',
    }
  );

  return cases;
}

function renderCaseWithBundle(rc: RenderCase, bundle: { Radix2FFT: any; SpectralProcessor: any }) {
  const sig = generateReferenceSignal(rc.signalId, SAMPLE_RATE, DURATION_SEC, DEFAULT_PRNG_SEED);
  const scSig = rc.sidechainId
    ? generateReferenceSignal(rc.sidechainId, SAMPLE_RATE, DURATION_SEC, DEFAULT_PRNG_SEED + 77)
    : null;

  const totalSamples = sig.left.length;
  const outL = new Float32Array(totalSamples);
  const outR = new Float32Array(totalSamples);

  const engine = new bundle.SpectralProcessor(SAMPLE_RATE, rc.state.global);
  engine.applyFullState(rc.state);

  const inBlockL = new Float32Array(BLOCK_SIZE);
  const inBlockR = new Float32Array(BLOCK_SIZE);
  const scBlockL = new Float32Array(BLOCK_SIZE);
  const scBlockR = new Float32Array(BLOCK_SIZE);
  const outBlockL = new Float32Array(BLOCK_SIZE);
  const outBlockR = new Float32Array(BLOCK_SIZE);

  for (let offset = 0; offset < totalSamples; offset += BLOCK_SIZE) {
    const len = Math.min(BLOCK_SIZE, totalSamples - offset);
    inBlockL.fill(0);
    inBlockR.fill(0);
    inBlockL.set(sig.left.subarray(offset, offset + len), 0);
    inBlockR.set(sig.right.subarray(offset, offset + len), 0);

    const inCh = sig.isStereo ? [inBlockL.subarray(0, len), inBlockR.subarray(0, len)] : [inBlockL.subarray(0, len)];
    let scCh: Float32Array[] | null = null;
    if (scSig) {
      scBlockL.fill(0);
      scBlockR.fill(0);
      scBlockL.set(scSig.left.subarray(offset, offset + len), 0);
      scBlockR.set(scSig.right.subarray(offset, offset + len), 0);
      scCh = [scBlockL.subarray(0, len), scBlockR.subarray(0, len)];
    }

    const oL = outBlockL.subarray(0, len);
    const oR = outBlockR.subarray(0, len);
    oL.fill(0);
    oR.fill(0);

    engine.processBlock(inCh, [oL, oR], scCh);
    outL.set(oL, offset);
    outR.set(oR, offset);
  }

  return {
    outL,
    outR,
    sig,
    latencySamples: engine.latencySamples ?? rc.state.global.fftSize - 1,
    fftSize: engine.fftSize,
    overlap: engine.overlap,
    windowType: engine.windowType,
    metrics: computeAudioMetrics(outL, outR, bundle.Radix2FFT),
  };
}

function instantiateWorkletProcessor(initialConfig: any) {
  class MockAudioWorkletProcessor {
    port = {
      onmessage: null as any,
      postMessage: (_m: any) => {},
    };
  }
  const RegisteredCtor = createSpectralLabWorkletProcessorClass(
    MockAudioWorkletProcessor,
    () => SAMPLE_RATE
  );
  return new RegisteredCtor({ processorOptions: { initialConfig } });
}

function renderTransitionAuditionCases(Radix2FFT: any, transOutDir: string, origOutDir: string) {
  fs.mkdirSync(transOutDir, { recursive: true });
  const results: any[] = [];

  const transitionSpecs = [
    {
      id: 'transition-stft-512-to-4096',
      name: 'Transição M1.1: STFT 512 → 4096 ao vivo (t=0.8s)',
      signalId: 'harmonicChords',
      initialConfig: { fftSize: 512, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      expectedChangeNote:
        'Máquina de estados por relógio de amostras (FADE_OUT 10ms -> APPLY -> WARM_UP 4095 smp -> FADE_IN 12ms) sem clique nem pré-transiente.',
      setup: (proc: any) => {
        const st = buildIsolatedModuleState('pitch', { pitchSemitones: 5, phaseLock: true }, { fftSize: 512, overlap: 4, windowType: 'hann', dryWet: 1.0 });
        proc.engine.applyFullState(st);
      },
      onBlock: (proc: any, blockIndex: number) => {
        if (blockIndex === 300) {
          // t = 0.80s at 48k/128
          proc.port.onmessage({
            data: {
              type: 'configure',
              transactionId: 10,
              config: { fftSize: 4096, overlap: 4, windowType: 'hann' },
            },
          });
        }
      },
    },
    {
      id: 'transition-delay-short-bypass',
      name: 'Transição M1.1: Delay Bypass Curto (50ms) sem eco residual',
      signalId: 'syntheticPerc',
      initialConfig: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      expectedChangeNote:
        'Bypass do Spectral Delay por apenas 50ms invalida imediatamente o histórico via epoch O(1), impedindo retorno de ecos antigos ao religar.',
      setup: (proc: any) => {
        const st = buildIsolatedModuleState(
          'delay',
          {
            curve: Array.from({ length: 64 }, () => 0.45),
            feedback: 0.88,
            spread: 0.25,
            mix: 0.85,
          },
          { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 }
        );
        proc.engine.applyFullState(st);
      },
      onBlock: (proc: any, blockIndex: number) => {
        // Bypass at t=0.8s (block 300), re-enable 50ms later (block 319)
        if (blockIndex === 300) {
          proc.port.onmessage({ data: { type: 'param', moduleId: 'delay', key: 'bypass', value: true } });
        } else if (blockIndex === 319) {
          proc.port.onmessage({ data: { type: 'param', moduleId: 'delay', key: 'bypass', value: false } });
        }
      },
    },
    {
      id: 'transition-preset-recall-same-stft',
      name: 'Transição M1.1: Troca de Preset (mesmo STFT, t=0.9s)',
      signalId: 'harmonicChords',
      initialConfig: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 0.85 },
      expectedChangeNote:
        'Troca de Shimmering Drone → Stereo Bin Prism com mesmo STFT (2048/4x/hann) usando micro-fade anti-clique (6ms/8ms) e latência zero extra.',
      setup: (proc: any) => {
        const p1 = FACTORY_PRESETS.find((p) => p.id === 'shimmering-drone')!;
        proc.engine.applyFullState(cloneState(p1.state));
      },
      onBlock: (proc: any, blockIndex: number) => {
        if (blockIndex === 338) {
          // t ~ 0.90s
          const p2 = FACTORY_PRESETS.find((p) => p.id === 'stereo-bin-prism')!;
          proc.port.onmessage({
            data: {
              type: 'fullState',
              transactionId: 11,
              state: cloneState(p2.state),
              statePolicy: 'RESET',
            },
          });
        }
      },
    },
  ];

  for (const spec of transitionSpecs) {
    const sig = generateReferenceSignal(spec.signalId, SAMPLE_RATE, DURATION_SEC, DEFAULT_PRNG_SEED);
    const totalSamples = sig.left.length;
    const outL = new Float32Array(totalSamples);
    const outR = new Float32Array(totalSamples);

    const proc = instantiateWorkletProcessor(spec.initialConfig);
    spec.setup(proc);

    const inL = new Float32Array(BLOCK_SIZE);
    const inR = new Float32Array(BLOCK_SIZE);
    const oL = new Float32Array(BLOCK_SIZE);
    const oR = new Float32Array(BLOCK_SIZE);

    let blockIndex = 0;
    for (let offset = 0; offset < totalSamples; offset += BLOCK_SIZE) {
      spec.onBlock(proc, blockIndex++);
      const len = Math.min(BLOCK_SIZE, totalSamples - offset);
      inL.fill(0);
      inR.fill(0);
      inL.set(sig.left.subarray(offset, offset + len), 0);
      inR.set(sig.right.subarray(offset, offset + len), 0);
      oL.fill(0);
      oR.fill(0);

      proc.process(
        [[inL.subarray(0, len), inR.subarray(0, len)]],
        [[oL.subarray(0, len), oR.subarray(0, len)]]
      );
      outL.set(oL.subarray(0, len), offset);
      outR.set(oR.subarray(0, len), offset);
    }

    const wavRelPath = `regression-audio/transitions/${spec.id}.wav`;
    fs.writeFileSync(path.join(transOutDir, `${spec.id}.wav`), encodeStereoWav16(outL, outR, SAMPLE_RATE));

    const origRelPath = `regression-audio/original/${spec.signalId}.wav`;
    const origFullPath = path.join(origOutDir, `${spec.signalId}.wav`);
    if (!fs.existsSync(origFullPath)) {
      fs.writeFileSync(origFullPath, encodeStereoWav16(sig.left, sig.right, SAMPLE_RATE));
    }

    results.push({
      id: spec.id,
      name: spec.name,
      category: 'transition',
      priority: true,
      status: 'ok',
      signalId: spec.signalId,
      signalDescription: sig.description,
      sidechainId: null,
      config: {
        sampleRate: SAMPLE_RATE,
        fftSize: spec.initialConfig.fftSize,
        overlap: spec.initialConfig.overlap,
        windowType: spec.initialConfig.windowType,
        dryWet: spec.initialConfig.dryWet,
        latencySamples: spec.initialConfig.fftSize - 1,
      },
      baselineWavPath: null,
      currentWavPath: wavRelPath,
      originalWavPath: origRelPath,
      baselineMetrics: null,
      currentMetrics: computeAudioMetrics(outL, outR, Radix2FFT),
      delta: null,
      float32Diff: null,
      comparisonPrecision: 'transition-only',
      classification: 'Caso de Transição M1.1 (Audição Direta)',
      expectedChangeNote: spec.expectedChangeNote,
    });
  }

  return results;
}

const M3_AUDITION_DURATION_SEC = 8.0;

function renderM3CreativeAuditionCases(
  bundle: { Radix2FFT: any; SpectralProcessor: any },
  m3OutDir: string,
  origOutDir: string
) {
  fs.mkdirSync(m3OutDir, { recursive: true });
  const results: any[] = [];

  const specs: Array<{
    id: string;
    name: string;
    signalId: string;
    sidechainId?: string;
    note: string;
    configure: (engine: any) => void;
    onProgress?: (engine: any, tNorm: number) => void;
  }> = [
    // Spectral Math comparisons (Sec 54)
    {
      id: 'm3-math-add',
      name: 'M3 Math: Add (Magnitude)',
      signalId: 'musicalArpStrings',
      sidechainId: 'organFormantChoir',
      note: 'Soma espectral de magnitudes A + gB·B (compare com Complex Add).',
      configure: (e) => {
        const st = buildIsolatedModuleState('math', { operation: 'add', amount: 0.85, normalization: 'energyMatch' });
        e.applyFullState(st);
      },
    },
    {
      id: 'm3-math-complex-add',
      name: 'M3 Math: Complex Add (ZA + ZB)',
      signalId: 'musicalArpStrings',
      sidechainId: 'organFormantChoir',
      note: 'Soma complexa ZA + gB·ZB (equivalente espectral à mistura linear com interação de fase).',
      configure: (e) => {
        const st = buildIsolatedModuleState('math', { operation: 'complexAdd', amount: 0.85, normalization: 'energyMatch', phaseMode: 'complex' });
        e.applyFullState(st);
      },
    },
    {
      id: 'm3-math-multiply',
      name: 'M3 Math: Multiply / Cross Mask',
      signalId: 'musicalArpStrings',
      sidechainId: 'organFormantChoir',
      note: 'B como máscara espectral normalizada [0, 1] sobre A (compare com Geometric Mean e Inverse Mask).',
      configure: (e) => {
        const st = buildIsolatedModuleState('math', { operation: 'multiply', amount: 1.0, normalization: 'mask01', outputComp: true });
        e.applyFullState(st);
      },
    },
    {
      id: 'm3-math-geometric-mean',
      name: 'M3 Math: Geometric Mean (Harmonic Intersection)',
      signalId: 'musicalArpStrings',
      sidechainId: 'organFormantChoir',
      note: 'Interseção harmônica suave √(A·B) com sweep lento de Amount.',
      configure: (e) => {
        const st = buildIsolatedModuleState('math', { operation: 'geometricMean', amount: 0.0, normalization: 'energyMatch', outputComp: true });
        e.applyFullState(st);
      },
      onProgress: (e, t) => e.setModuleParam('math', 'amount', Math.sin(Math.PI * t)),
    },
    {
      id: 'm3-math-subtract',
      name: 'M3 Math: Subtract (Ghost Subtraction)',
      signalId: 'musicalArpStrings',
      sidechainId: 'organFormantChoir',
      note: 'Remove energia de A nas regiões dominadas por B (compare com Difference).',
      configure: (e) => {
        const st = buildIsolatedModuleState('math', { operation: 'subtract', amount: 0.95, normalization: 'energyMatch' });
        e.applyFullState(st);
      },
    },
    {
      id: 'm3-math-difference',
      name: 'M3 Math: Difference (|A − B|)',
      signalId: 'musicalArpStrings',
      sidechainId: 'organFormantChoir',
      note: 'Destaca diferenças absolutas entre A e B.',
      configure: (e) => {
        const st = buildIsolatedModuleState('math', { operation: 'difference', amount: 0.95, normalization: 'energyMatch' });
        e.applyFullState(st);
      },
    },
    {
      id: 'm3-math-inverse-mask',
      name: 'M3 Math: Inverse Mask (Negative Choir)',
      signalId: 'musicalArpStrings',
      sidechainId: 'organFormantChoir',
      note: 'Máscara inversa A × (1 − Bnorm) abrindo espaços complementares.',
      configure: (e) => {
        const st = buildIsolatedModuleState('math', { operation: 'inverseMask', amount: 0.95, normalization: 'mask01' });
        e.applyFullState(st);
      },
    },
    {
      id: 'm3-math-complex-multiply',
      name: 'M3 Math: Complex Multiply (Spectral Ring)',
      signalId: 'musicalArpStrings',
      sidechainId: 'organFormantChoir',
      note: 'Multiplicação complexa ZA × ZBnorm com características metálicas/aneladas.',
      configure: (e) => {
        const st = buildIsolatedModuleState('math', { operation: 'complexMultiply', amount: 0.9, normalization: 'mask01', phaseMode: 'complex', outputComp: true });
        e.applyFullState(st);
      },
    },

    // Spectral Morph comparisons (Sec 54, with 0 -> 1 -> 0 Morph sweep!)
    {
      id: 'm3-morph-linear-sweep',
      name: 'M3 Morph: Linear Magnitude (Sweep 0→1→0)',
      signalId: 'musicalArpStrings',
      sidechainId: 'organFormantChoir',
      note: 'Interpolação linear de magnitude com varredura contínua 0→1→0 (compare com Log e Power).',
      configure: (e) => {
        const st = buildIsolatedModuleState('morph', { mode: 'linear', morph: 0.0, normalization: 'energyMatch', phaseMode: 'energyWeighted' });
        e.applyFullState(st);
      },
      onProgress: (e, t) => e.setModuleParam('morph', 'morph', Math.sin(Math.PI * t)),
    },
    {
      id: 'm3-morph-log-sweep',
      name: 'M3 Morph: Logarithmic Magnitude (Sweep 0→1→0)',
      signalId: 'musicalArpStrings',
      sidechainId: 'organFormantChoir',
      note: 'Interpolação geométrica (log) com varredura 0→1→0 — realça regiões comuns.',
      configure: (e) => {
        const st = buildIsolatedModuleState('morph', { mode: 'log', morph: 0.0, normalization: 'energyMatch', phaseMode: 'energyWeighted', outputComp: true });
        e.applyFullState(st);
      },
      onProgress: (e, t) => e.setModuleParam('morph', 'morph', Math.sin(Math.PI * t)),
    },
    {
      id: 'm3-morph-power-sweep',
      name: 'M3 Morph: Power Morph (Sweep 0→1→0)',
      signalId: 'musicalArpStrings',
      sidechainId: 'organFormantChoir',
      note: 'Interpolação no domínio de potência √((1-m)A² + mB²) com varredura 0→1→0.',
      configure: (e) => {
        const st = buildIsolatedModuleState('morph', { mode: 'power', morph: 0.0, normalization: 'energyMatch', phaseMode: 'energyWeighted' });
        e.applyFullState(st);
      },
      onProgress: (e, t) => e.setModuleParam('morph', 'morph', Math.sin(Math.PI * t)),
    },
    {
      id: 'm3-morph-envelope-sweep',
      name: 'M3 Morph: Envelope Morph (Glass to Choir, Sweep)',
      signalId: 'musicalArpStrings',
      sidechainId: 'organFormantChoir',
      note: 'Transfere envelope/formantes de B sobre a estrutura harmônica fina de A.',
      configure: (e) => {
        const st = buildIsolatedModuleState('morph', { mode: 'envelope', morph: 0.0, normalization: 'energyMatch', phaseMode: 'phaseA', envResolution: 24, envSmooth: 2, outputComp: true });
        e.applyFullState(st);
      },
      onProgress: (e, t) => e.setModuleParam('morph', 'morph', Math.sin(Math.PI * t)),
    },
    {
      id: 'm3-morph-detail-sweep',
      name: 'M3 Morph: Detail Morph (Sweep 0→1→0)',
      signalId: 'musicalArpStrings',
      sidechainId: 'organFormantChoir',
      note: 'Preserva o envelope de A enquanto interpola detalhes residuais de B.',
      configure: (e) => {
        const st = buildIsolatedModuleState('morph', { mode: 'detail', morph: 0.0, normalization: 'energyMatch', phaseMode: 'energyWeighted', envResolution: 16, envSmooth: 2, outputComp: true });
        e.applyFullState(st);
      },
      onProgress: (e, t) => e.setModuleParam('morph', 'morph', Math.sin(Math.PI * t)),
    },

    // Spectral Contrast comparisons (Sec 54)
    {
      id: 'm3-contrast-enhance',
      name: 'M3 Contrast: Enhance Peaks (Harmonic Microscope)',
      signalId: 'percTextureCombo',
      note: 'Expande contraste entre picos harmônicos e vales em torno do envelope local (compare com Flatten).',
      configure: (e) => {
        const st = buildIsolatedModuleState('contrast', { mode: 'enhancePeaks', amount: 0.85, contrast: 2.2, width: 0.45, stereoMode: 'linked', outputComp: true });
        e.applyFullState(st);
      },
    },
    {
      id: 'm3-contrast-flatten',
      name: 'M3 Contrast: Flatten (Spectral Fog)',
      signalId: 'percTextureCombo',
      note: 'Comprime contraste espectral aproximando bins do envelope local.',
      configure: (e) => {
        const st = buildIsolatedModuleState('contrast', { mode: 'flatten', amount: 0.9, contrast: 2.6, width: 0.65, stereoMode: 'linked', outputComp: true });
        e.applyFullState(st);
      },
    },
    {
      id: 'm3-contrast-excavate',
      name: 'M3 Contrast: Excavate (Vales Profundos)',
      signalId: 'percTextureCombo',
      note: 'Atenua regiões abaixo da referência espectral (compare com Reveal Details).',
      configure: (e) => {
        const st = buildIsolatedModuleState('contrast', { mode: 'excavate', amount: 0.9, contrast: 2.3, width: 0.45, threshold: 1.1, stereoMode: 'linked', outputComp: true });
        e.applyFullState(st);
      },
    },
    {
      id: 'm3-contrast-reveal',
      name: 'M3 Contrast: Reveal Details (Buried Details)',
      signalId: 'percTextureCombo',
      note: 'Eleva componentes espectrais discretos com gate contra ruído em silêncio.',
      configure: (e) => {
        const st = buildIsolatedModuleState('contrast', { mode: 'revealDetails', amount: 0.85, contrast: 2.0, width: 0.55, maxGain: 2.8, stereoMode: 'linked', outputComp: true });
        e.applyFullState(st);
      },
    },
  ];

  const writtenOrig = new Set<string>();

  for (const spec of specs) {
    const sig = generateReferenceSignal(spec.signalId, SAMPLE_RATE, M3_AUDITION_DURATION_SEC, DEFAULT_PRNG_SEED);
    const scSig = spec.sidechainId
      ? generateReferenceSignal(spec.sidechainId, SAMPLE_RATE, M3_AUDITION_DURATION_SEC, DEFAULT_PRNG_SEED + 77)
      : null;

    const totalSamples = sig.left.length;
    const outL = new Float32Array(totalSamples);
    const outR = new Float32Array(totalSamples);

    const engine = new bundle.SpectralProcessor(SAMPLE_RATE, { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 });
    spec.configure(engine);

    const inL = new Float32Array(BLOCK_SIZE);
    const inR = new Float32Array(BLOCK_SIZE);
    const scL = new Float32Array(BLOCK_SIZE);
    const scR = new Float32Array(BLOCK_SIZE);
    const oL = new Float32Array(BLOCK_SIZE);
    const oR = new Float32Array(BLOCK_SIZE);

    for (let offset = 0; offset < totalSamples; offset += BLOCK_SIZE) {
      if (spec.onProgress) {
        spec.onProgress(engine, offset / totalSamples);
      }
      const len = Math.min(BLOCK_SIZE, totalSamples - offset);
      inL.fill(0);
      inR.fill(0);
      inL.set(sig.left.subarray(offset, offset + len), 0);
      inR.set(sig.right.subarray(offset, offset + len), 0);
      let scArg: Float32Array[] | null = null;
      if (scSig) {
        scL.fill(0);
        scR.fill(0);
        scL.set(scSig.left.subarray(offset, offset + len), 0);
        scR.set(scSig.right.subarray(offset, offset + len), 0);
        scArg = [scL.subarray(0, len), scR.subarray(0, len)];
      }
      oL.fill(0);
      oR.fill(0);
      engine.processBlock([inL.subarray(0, len), inR.subarray(0, len)], [oL.subarray(0, len), oR.subarray(0, len)], scArg);
      outL.set(oL.subarray(0, len), offset);
      outR.set(oR.subarray(0, len), offset);
    }

    const wavRelPath = `regression-audio/m3/${spec.id}.wav`;
    fs.writeFileSync(path.join(m3OutDir, `${spec.id}.wav`), encodeStereoWav16(outL, outR, SAMPLE_RATE));

    const origKey = `${spec.signalId}-8s`;
    const origRelPath = `regression-audio/original/${origKey}.wav`;
    if (!writtenOrig.has(origKey)) {
      fs.writeFileSync(path.join(origOutDir, `${origKey}.wav`), encodeStereoWav16(sig.left, sig.right, SAMPLE_RATE));
      writtenOrig.add(origKey);
    }

    let scRelPath: string | null = null;
    if (scSig && spec.sidechainId) {
      const scKey = `${spec.sidechainId}-8s`;
      scRelPath = `regression-audio/original/${scKey}.wav`;
      if (!writtenOrig.has(scKey)) {
        fs.writeFileSync(path.join(origOutDir, `${scKey}.wav`), encodeStereoWav16(scSig.left, scSig.right, SAMPLE_RATE));
        writtenOrig.add(scKey);
      }
    }

    results.push({
      id: spec.id,
      name: spec.name,
      category: 'm3-creative',
      priority: false,
      status: 'ok',
      signalId: spec.signalId,
      signalDescription: `${sig.description} (8.0s)`,
      sidechainId: spec.sidechainId || null,
      config: {
        sampleRate: SAMPLE_RATE,
        fftSize: 2048,
        overlap: 4,
        windowType: 'hann',
        dryWet: 1.0,
        latencySamples: 2047,
      },
      // Slot 2 plays isolated Sidechain B when available for direct A/B/Effect audition
      baselineWavPath: scRelPath,
      currentWavPath: wavRelPath,
      originalWavPath: origRelPath,
      baselineMetrics: null,
      currentMetrics: computeAudioMetrics(outL, outR, bundle.Radix2FFT),
      delta: null,
      float32Diff: null,
      comparisonPrecision: 'm3-creative-audition',
      classification: 'M3 — Creative Spectral Operations (Audição Direta)',
      expectedChangeNote: spec.note,
    });
  }

  return results;
}

const M4_AUDITION_DURATION_SEC = 12.0;

function renderM4AuditionCases(
  bundle: { Radix2FFT: any; SpectralProcessor: any },
  m4OutDir: string,
  origOutDir: string
) {
  fs.mkdirSync(m4OutDir, { recursive: true });
  const results: any[] = [];

  const specs: Array<{
    id: string;
    name: string;
    signalId: string;
    note: string;
    configure: (engine: any) => void;
    onProgress?: (engine: any, tSec: number, state: any) => void;
    silenceAfterSec?: number;
  }> = [
    {
      id: 'm4-bloom-accumulated-chord',
      name: 'M4 Bloom: 4-Note Accumulated Chord (Max Infinite)',
      signalId: 'musicalArpStrings',
      note: 'Sequência de notas formando progressivamente um acorde sustentado em Max Bloom Infinite.',
      configure: (e) => {
        const st = buildIsolatedModuleState('bloom', { mode: 'max', infinite: true, mix: 0.8, captureGain: 0.9, threshold: 0.02 });
        e.applyFullState(st);
      },
      silenceAfterSec: 7.0,
    },
    {
      id: 'm4-bloom-energy-cathedral',
      name: 'M4 Bloom: Infinite Cathedral (Energy + Diffusion + Damping)',
      signalId: 'musicalArpStrings',
      note: 'Energy Bloom saturante com difusão O(K) e damping de agudos T60=12s (compare com Max Bloom).',
      configure: (e) => {
        const st = buildIsolatedModuleState('bloom', { mode: 'energy', infinite: false, decay: 12.0, diffusion: 0.42, damping: 0.6, mix: 0.82, phaseMode: 'diffuse' });
        e.applyFullState(st);
      },
      silenceAfterSec: 6.0,
    },
    {
      id: 'm4-bloom-soft-harmonic',
      name: 'M4 Bloom: Harmonic Garden (Soft / Harmonic Scale)',
      signalId: 'percTextureCombo',
      note: 'Harmonic Bloom acumulando seletivamente componentes da escala Dórica em nuvem tonal.',
      configure: (e) => {
        const st = buildIsolatedModuleState('bloom', { mode: 'harmonic', scale: 'dorian', root: 0, decay: 10.0, diffusion: 0.2, mix: 0.8 });
        e.applyFullState(st);
      },
    },
    {
      id: 'm4-freeze-coherent-sustain',
      name: 'M4 Selective Freeze: Coherent Full Sustain (After Silence)',
      signalId: 'musicalArpStrings',
      note: 'Captura em t=1.5s seguida de silêncio na entrada a partir de t=4s — textura congelada coerente estável.',
      configure: (e) => {
        const st = buildIsolatedModuleState('selectiveFreeze', { selectMode: 'full', phaseMode: 'coherent', hold: true, amount: 0.95, decay: 0.0 });
        e.applyFullState(st);
      },
      onProgress: (e, tSec, s) => {
        if (!s.captured && tSec >= 1.5) {
          e.triggerSelectiveFreezeCapture();
          s.captured = true;
        }
      },
      silenceAfterSec: 4.0,
    },
    {
      id: 'm4-freeze-band-fundamentals',
      name: 'M4 Selective Freeze: Band Freeze (Lows Frozen, Highs Live)',
      signalId: 'musicalArpStrings',
      note: 'Congela somente graves/fundamentais (40–420 Hz) enquanto o arpejo agudo continua ao vivo.',
      configure: (e) => {
        const st = buildIsolatedModuleState('selectiveFreeze', { selectMode: 'band', phaseMode: 'coherent', freqMin: 40, freqMax: 420, hold: true, amount: 0.9 });
        e.applyFullState(st);
      },
    },
    {
      id: 'm4-freeze-diffuse-vs-peak',
      name: 'M4 Selective Freeze: Diffuse Peak Freeze',
      signalId: 'musicalArpStrings',
      note: 'Peak Freeze com evolução difusa controlada (compare com Coherent).',
      configure: (e) => {
        const st = buildIsolatedModuleState('selectiveFreeze', { selectMode: 'peak', phaseMode: 'diffuse', diffusion: 0.5, threshold: 1.3, hold: true, amount: 0.9 });
        e.applyFullState(st);
      },
      silenceAfterSec: 5.0,
    },
    {
      id: 'm4-memory-organ-imprint',
      name: 'M4 Memory: Organ Imprint (Envelope M1 → Morph)',
      signalId: 'musicalArpStrings',
      note: 'Envelope de órgão em M1 transferindo assinatura tímbrica sobre A sem sidechain ao vivo (0 FFT de B).',
      configure: (e) => {
        e.importMemoryAsset('M1', buildFactoryMemoryAsset('organEnvelope', 2048, SAMPLE_RATE));
        const st = buildIsolatedModuleState('morph', { source: 'M1', mode: 'envelope', morph: 0.78, normalization: 'energyMatch', outputComp: true });
        e.applyFullState(st);
      },
    },
    {
      id: 'm4-memory-dual-slots',
      name: 'M4 Memory: Math(M1) + Morph(M3) Dual Independent Slots',
      signalId: 'musicalArpStrings',
      note: 'Math consumindo M1 (Organ) e Morph consumindo M3 (Vocal Formants) simultaneamente sem sidechain ao vivo.',
      configure: (e) => {
        e.importMemoryAsset('M1', buildFactoryMemoryAsset('organEnvelope', 2048, SAMPLE_RATE));
        e.importMemoryAsset('M3', buildFactoryMemoryAsset('vocalFormants', 2048, SAMPLE_RATE));
        const st = createDefaultState();
        for (const id of Object.keys(st.modules)) (st.modules as any)[id].bypass = id !== 'math' && id !== 'morph';
        st.modules.math.source = 'M1';
        st.modules.math.operation = 'multiply';
        st.modules.math.amount = 0.65;
        st.modules.morph.source = 'M3';
        st.modules.morph.mode = 'envelope';
        st.modules.morph.morph = 0.62;
        e.applyFullState(st);
      },
    },
    {
      id: 'm4-memory-live-capture-recycle',
      name: 'M4 Memory: Live Peak Capture M2 → Negative Memory (Inverse Mask)',
      signalId: 'musicalArpStrings',
      note: 'Captura Peak (1.5s) do acorde inicial em M2 e aplica Inverse Mask sobre o restante da progressão.',
      configure: (e) => {
        const st = buildIsolatedModuleState('math', { source: 'M2', operation: 'inverseMask', amount: 0.9, normalization: 'mask01' });
        e.applyFullState(st);
        e.requestMemoryCapture('M2', { capturePoint: 'inputA', captureMode: 'peak', representation: 'magnitude', durationSec: 1.5 });
      },
    },
  ];

  const writtenOrig = new Set<string>();

  for (const spec of specs) {
    const sig = generateReferenceSignal(spec.signalId, SAMPLE_RATE, M4_AUDITION_DURATION_SEC, DEFAULT_PRNG_SEED);
    const totalSamples = sig.left.length;
    const outL = new Float32Array(totalSamples);
    const outR = new Float32Array(totalSamples);

    const engine = new bundle.SpectralProcessor(SAMPLE_RATE, { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 });
    spec.configure(engine);

    const inL = new Float32Array(BLOCK_SIZE);
    const inR = new Float32Array(BLOCK_SIZE);
    const oL = new Float32Array(BLOCK_SIZE);
    const oR = new Float32Array(BLOCK_SIZE);
    const progState: any = {};

    for (let offset = 0; offset < totalSamples; offset += BLOCK_SIZE) {
      const tSec = offset / SAMPLE_RATE;
      if (spec.onProgress) spec.onProgress(engine, tSec, progState);
      const len = Math.min(BLOCK_SIZE, totalSamples - offset);
      inL.fill(0);
      inR.fill(0);
      if (!spec.silenceAfterSec || tSec < spec.silenceAfterSec) {
        inL.set(sig.left.subarray(offset, offset + len), 0);
        inR.set(sig.right.subarray(offset, offset + len), 0);
      }
      oL.fill(0);
      oR.fill(0);
      engine.processBlock([inL.subarray(0, len), inR.subarray(0, len)], [oL.subarray(0, len), oR.subarray(0, len)], null);
      outL.set(oL.subarray(0, len), offset);
      outR.set(oR.subarray(0, len), offset);
    }

    const wavRelPath = `regression-audio/m4/${spec.id}.wav`;
    fs.writeFileSync(path.join(m4OutDir, `${spec.id}.wav`), encodeStereoWav16(outL, outR, SAMPLE_RATE));

    const origKey = `${spec.signalId}-12s`;
    const origRelPath = `regression-audio/original/${origKey}.wav`;
    if (!writtenOrig.has(origKey)) {
      fs.writeFileSync(path.join(origOutDir, `${origKey}.wav`), encodeStereoWav16(sig.left, sig.right, SAMPLE_RATE));
      writtenOrig.add(origKey);
    }

    results.push({
      id: spec.id,
      name: spec.name,
      category: 'm4-memory-bloom',
      priority: false,
      status: 'ok',
      signalId: spec.signalId,
      signalDescription: `${sig.description} (12.0s)`,
      sidechainId: null,
      config: {
        sampleRate: SAMPLE_RATE,
        fftSize: 2048,
        overlap: 4,
        windowType: 'hann',
        dryWet: 1.0,
        latencySamples: 2047,
      },
      baselineWavPath: null,
      currentWavPath: wavRelPath,
      originalWavPath: origRelPath,
      baselineMetrics: null,
      currentMetrics: computeAudioMetrics(outL, outR, bundle.Radix2FFT),
      delta: null,
      float32Diff: null,
      comparisonPrecision: 'm4-audition',
      classification: 'M4 — Memory, Freeze & Bloom (Audição Direta)',
      expectedChangeNote: spec.note,
    });
  }

  return results;
}

const M5_AUDITION_DURATION_SEC = 15.0;

function renderM5AuditionCases(
  bundle: { Radix2FFT: any; SpectralProcessor: any },
  m5OutDir: string,
  origOutDir: string
) {
  fs.mkdirSync(m5OutDir, { recursive: true });
  const results: any[] = [];

  const specs: Array<{
    id: string;
    name: string;
    signalId: string;
    note: string;
    configure: (engine: any) => void;
  }> = [
    {
      id: 'm5-res-modal-percussion',
      name: 'M5 Resonator: Modal Percussion (Transient → Minor 9 Chord)',
      signalId: 'percTextureCombo',
      note: 'Ataques percussivos excitando acorde Minor 9 sustentado (compare com Spectral Quantizer).',
      configure: (e) => {
        const st = createDefaultState();
        for (const id of Object.keys(st.modules)) (st.modules as any)[id].bypass = id !== 'resonator';
        Object.assign(st.modules.resonator, {
          mode: 'chord', root: 2, octave: 3, chord: 'minor9', resonance: 0.88, decay: 4.0,
          excitation: 'transient', exciteGain: 1.5, partials: 24, damping: 0.35, spread: 0.65, mix: 0.78,
        });
        e.applyFullState(st);
      },
    },
    {
      id: 'm5-res-sympathetic-guitar',
      name: 'M5 Resonator: Sympathetic Harmonic Strings (A2 = 110 Hz)',
      signalId: 'musicalArpStrings',
      note: 'Cordas simpáticas harmônicas excitadas dinamicamente pelas notas do arpejo.',
      configure: (e) => {
        const st = createDefaultState();
        for (const id of Object.keys(st.modules)) (st.modules as any)[id].bypass = id !== 'resonator';
        Object.assign(st.modules.resonator, {
          mode: 'harmonic', root: 9, octave: 2, resonance: 0.85, decay: 4.8,
          excitation: 'direct', exciteGain: 1.3, partials: 20, damping: 0.35, spread: 0.4, mix: 0.7,
        });
        e.applyFullState(st);
      },
    },
    {
      id: 'm5-res-inharmonic-bells',
      name: 'M5 Resonator: Inharmonic Glass Bells (Metallic Series)',
      signalId: 'percTextureCombo',
      note: 'Série inarmônica metálica/cristalina transformando transientes em sinos sustentados.',
      configure: (e) => {
        const st = createDefaultState();
        for (const id of Object.keys(st.modules)) (st.modules as any)[id].bypass = id !== 'resonator';
        Object.assign(st.modules.resonator, {
          mode: 'inharmonic', root: 4, octave: 3, resonance: 0.9, decay: 5.5,
          excitation: 'broadband', exciteGain: 1.2, partials: 18, harmonicTilt: 0.25, damping: 0.2, inharmonicity: 0.55, spread: 0.5, mix: 0.72,
        });
        e.applyFullState(st);
      },
    },
    {
      id: 'm5-res-captured-memory',
      name: 'M5 Resonator: Captured Instrument (Memory Slot M4)',
      signalId: 'percTextureCombo',
      note: 'Memory Resonator extraindo modos sub-bin da assinatura Crystalline Bell em M4.',
      configure: (e) => {
        e.importMemoryAsset('M4', buildFactoryMemoryAsset('crystallineBell', 2048, SAMPLE_RATE), { isFactory: true });
        const st = createDefaultState();
        for (const id of Object.keys(st.modules)) (st.modules as any)[id].bypass = id !== 'resonator';
        Object.assign(st.modules.resonator, {
          mode: 'memory', memorySlot: 'M4', resonance: 0.85, decay: 4.2,
          excitation: 'broadband', exciteGain: 1.3, partials: 20, damping: 0.3, spread: 0.45, mix: 0.75,
        });
        e.applyFullState(st);
      },
    },
    {
      id: 'm5-rev-spectral-cathedral',
      name: 'M5 Diffusion Reverb: Spectral Cathedral (4-Layer FDN Cloud)',
      signalId: 'musicalArpStrings',
      note: 'Reverberação espectral FDN de 4 camadas com difusão progressiva e cauda longa (9.5s).',
      configure: (e) => {
        const st = createDefaultState();
        for (const id of Object.keys(st.modules)) (st.modules as any)[id].bypass = id !== 'diffusionReverb';
        Object.assign(st.modules.diffusionReverb, {
          mode: 'cloud', architecture: 'multiLayer', mix: 0.62, decay: 9.5, size: 0.9,
          density: 0.85, diffusion: 0.6, damping: 0.42, attack: 0.35, preDelay: 0.04, modulation: 0.32, width: 0.85,
        });
        e.applyFullState(st);
      },
    },
    {
      id: 'm5-rev-glass-atmosphere',
      name: 'M5 Diffusion Reverb: Glass Atmosphere (Bright Phase Dispersion)',
      signalId: 'percTextureCombo',
      note: 'Modo Glass brilhante com dispersão de fase organizada e baixa atenuação de agudos.',
      configure: (e) => {
        const st = createDefaultState();
        for (const id of Object.keys(st.modules)) (st.modules as any)[id].bypass = id !== 'diffusionReverb';
        Object.assign(st.modules.diffusionReverb, {
          mode: 'glass', architecture: 'multiLayer', mix: 0.58, decay: 6.5, size: 0.72,
          density: 0.75, diffusion: 0.38, damping: 0.15, attack: 0.2, preDelay: 0.025, modulation: 0.22, width: 0.78,
        });
        e.applyFullState(st);
      },
    },
    {
      id: 'm5-rev-compact-chamber',
      name: 'M5 Diffusion Reverb: Compact Architecture (1-Frame O(K) Chamber)',
      signalId: 'percTextureCombo',
      note: 'Arquitetura Compact O(K) para comparação direta com a versão Multi-Layer.',
      configure: (e) => {
        const st = createDefaultState();
        for (const id of Object.keys(st.modules)) (st.modules as any)[id].bypass = id !== 'diffusionReverb';
        Object.assign(st.modules.diffusionReverb, {
          mode: 'harmonicSpace', architecture: 'compact', mix: 0.5, decay: 2.2, size: 0.4,
          density: 0.65, diffusion: 0.3, damping: 0.45, attack: 0.08, preDelay: 0.01, modulation: 0.15, width: 0.6,
        });
        e.applyFullState(st);
      },
    },
    {
      id: 'm5-fbm-ascending-cascade',
      name: 'M5 Feedback Matrix: Ascending Octave Cascade',
      signalId: 'musicalArpStrings',
      note: 'Energia espectral migrando progressivamente para oitavas superiores com estabilidade garantida.',
      configure: (e) => {
        const st = createDefaultState();
        for (const id of Object.keys(st.modules)) (st.modules as any)[id].bypass = id !== 'feedbackMatrix';
        Object.assign(st.modules.feedbackMatrix, {
          mode: 'octaveCascade', feedback: 0.84, transfer: 0.65, interval: 12,
          diffusion: 0.2, damping: 0.25, excitation: 0.9, maxEnergy: 1.4, phaseMode: 'propagate', mix: 0.62,
        });
        e.applyFullState(st);
      },
    },
    {
      id: 'm5-fbm-cyclic-orbit',
      name: 'M5 Feedback Matrix: Cyclic Spectral Orbit (16 Bands)',
      signalId: 'percTextureCombo',
      note: 'Ciclos contínuos de realimentação orbitando energia entre 16 bandas espectrais.',
      configure: (e) => {
        const st = createDefaultState();
        for (const id of Object.keys(st.modules)) (st.modules as any)[id].bypass = id !== 'feedbackMatrix';
        Object.assign(st.modules.feedbackMatrix, {
          mode: 'cyclic', feedback: 0.86, transfer: 0.72, interval: 6,
          diffusion: 0.22, damping: 0.3, excitation: 0.85, maxEnergy: 1.5, phaseMode: 'diffuse', mix: 0.65,
        });
        e.applyFullState(st);
      },
    },
    {
      id: 'm5-fbm-mirror-structure',
      name: 'M5 Feedback Matrix: Mirror Cascade around 1 kHz',
      signalId: 'musicalArpStrings',
      note: 'Redistribuição espelhada em frequência logarítmica em torno de 1 kHz.',
      configure: (e) => {
        const st = createDefaultState();
        for (const id of Object.keys(st.modules)) (st.modules as any)[id].bypass = id !== 'feedbackMatrix';
        Object.assign(st.modules.feedbackMatrix, {
          mode: 'mirror', feedback: 0.82, transfer: 0.68, center: 1000,
          diffusion: 0.25, damping: 0.35, excitation: 0.85, maxEnergy: 1.4, phaseMode: 'propagate', mix: 0.62,
        });
        e.applyFullState(st);
      },
    },
    {
      id: 'm5-combo-harmonic-cathedral',
      name: 'M5 Combo: Harmonic Cathedral (Resonator → Bloom → Diffusion Reverb)',
      signalId: 'musicalArpStrings',
      note: 'Cadeia combinada transformando arpejo em ressonâncias afinadas, nuvem Bloom e catedral espectral.',
      configure: (e) => {
        const preset = FACTORY_PRESETS.find((p) => p.id === 'm5-harmonic-cathedral')!;
        e.applyFullState(cloneState(preset.state));
      },
    },
    {
      id: 'm5-combo-spectral-regenerator',
      name: 'M5 Combo: Spectral Regenerator (Feedback Matrix → Resonator → Reverb)',
      signalId: 'percTextureCombo',
      note: 'Redistribuição harmônica + ressonância modal + espaço difuso regenerativo.',
      configure: (e) => {
        const preset = FACTORY_PRESETS.find((p) => p.id === 'm5-spectral-regenerator')!;
        e.applyFullState(cloneState(preset.state));
      },
    },
  ];

  for (const spec of specs) {
    const sig = generateReferenceSignal(spec.signalId, SAMPLE_RATE, M5_AUDITION_DURATION_SEC, DEFAULT_PRNG_SEED);
    const totalSamples = sig.left.length;
    const outL = new Float32Array(totalSamples);
    const outR = new Float32Array(totalSamples);

    const engine = new bundle.SpectralProcessor(SAMPLE_RATE, {
      fftSize: 2048,
      overlap: 4,
      windowType: 'hann',
      dryWet: 1.0,
    });
    spec.configure(engine);

    const blockSize = 128;
    for (let pos = 0; pos < totalSamples; pos += blockSize) {
      const q = Math.min(blockSize, totalSamples - pos);
      engine.processBlock(
        [sig.left.subarray(pos, pos + q), sig.right.subarray(pos, pos + q)],
        [outL.subarray(pos, pos + q), outR.subarray(pos, pos + q)]
      );
    }

    const wavRelPath = `regression-audio/m5/${spec.id}.wav`;
    fs.writeFileSync(path.join(m5OutDir, `${spec.id}.wav`), encodeStereoWav16(outL, outR, SAMPLE_RATE));

    const origKey = `${spec.signalId}-15s`;
    const origRelPath = `regression-audio/original/${origKey}.wav`;
    const origAbsPath = path.join(origOutDir, `${origKey}.wav`);
    if (!fs.existsSync(origAbsPath)) {
      fs.writeFileSync(origAbsPath, encodeStereoWav16(sig.left, sig.right, SAMPLE_RATE));
    }

    results.push({
      id: spec.id,
      name: spec.name,
      category: 'm5-resonance-space',
      priority: false,
      status: 'ok',
      signalId: spec.signalId,
      signalLabel: sig.description,
      signalDescription: sig.description,
      durationSec: M5_AUDITION_DURATION_SEC,
      config: {
        sampleRate: SAMPLE_RATE,
        fftSize: 2048,
        overlap: 4,
        windowType: 'hann',
        dryWet: 1.0,
        latencySamples: 2047,
      },
      baselineWavPath: null,
      currentWavPath: wavRelPath,
      originalWavPath: origRelPath,
      baselineMetrics: null,
      currentMetrics: computeAudioMetrics(outL, outR, bundle.Radix2FFT),
      delta: null,
      float32Diff: null,
      comparisonPrecision: 'm5-audition',
      classification: 'M5 — Spectral Resonance & Space (Audição Direta)',
      expectedChangeNote: spec.note,
    });
  }

  return results;
}

const M6_AUDITION_DURATION_SEC = 18.0;

interface TimedEngineEvent {
  timeSec: number;
  action: (engine: any) => void;
}

function renderWithTimedEvents(
  engine: any,
  sigL: Float32Array,
  sigR: Float32Array,
  scL: Float32Array | null,
  scR: Float32Array | null,
  events: TimedEngineEvent[],
  sampleRate = SAMPLE_RATE,
  blockSize = 128
): { outL: Float32Array; outR: Float32Array } {
  const totalSamples = sigL.length;
  const outL = new Float32Array(totalSamples);
  const outR = new Float32Array(totalSamples);
  const sortedEvents = events.slice().sort((a, b) => a.timeSec - b.timeSec);
  let evtIdx = 0;

  for (let pos = 0; pos < totalSamples; pos += blockSize) {
    const q = Math.min(blockSize, totalSamples - pos);
    const blockStartSec = pos / sampleRate;
    const blockEndSec = (pos + q) / sampleRate;
    while (evtIdx < sortedEvents.length && sortedEvents[evtIdx].timeSec < blockEndSec) {
      if (sortedEvents[evtIdx].timeSec >= blockStartSec || pos === 0) {
        sortedEvents[evtIdx].action(engine);
      }
      evtIdx++;
    }
    const scChans = scL && scR ? [scL.subarray(pos, pos + q), scR.subarray(pos, pos + q)] : null;
    engine.processBlock(
      [sigL.subarray(pos, pos + q), sigR.subarray(pos, pos + q)],
      [outL.subarray(pos, pos + q), outR.subarray(pos, pos + q)],
      scChans
    );
  }
  return { outL, outR };
}

function applyPresetWithFactoryAssets(engine: any, presetId: string, sampleRate = SAMPLE_RATE) {
  const preset = FACTORY_PRESETS.find((p) => p.id === presetId)!;
  const cloned = cloneState(preset.state);
  engine.applyFullState(cloned);
  if (preset.factoryMemorySlots && typeof engine.importMemoryAsset === 'function') {
    const fftSize = cloned.global.fftSize || 2048;
    for (const [slotId, kind] of Object.entries(preset.factoryMemorySlots)) {
      engine.importMemoryAsset(slotId, buildFactoryMemoryAsset(kind, fftSize, sampleRate), { isFactory: true });
    }
  }
  return cloned;
}

function renderM6AuditionCases(bundle: { Radix2FFT: any; SpectralProcessor: any }, m6OutDir: string, origOutDir: string) {
  fs.mkdirSync(m6OutDir, { recursive: true });
  fs.mkdirSync(origOutDir, { recursive: true });

  const specs: Array<{
    id: string;
    name: string;
    signalId: string;
    sidechainId?: string;
    note: string;
    configure: (e: any) => any;
    events: TimedEngineEvent[];
  }> = [
    {
      id: 'm6-01-lfo-free-sync-warp',
      name: 'M6.1 Demo 01: LFO Sync vs Free BPM Sweep (Pulse Gate & Shimmer)',
      signalId: 'musicalArpStrings',
      note: 'LFO 1 sincronizado mudando andamento no compasso (110 -> 136 BPM) preservando fase sem descontinuidade.',
      configure: (e) => applyPresetWithFactoryAssets(e, 'm61-pulse-gate-shimmer'),
      events: [
        { timeSec: 6.0, action: (e) => e.transport.setBpm(136) },
        { timeSec: 12.0, action: (e) => e.transport.setBpm(98) },
      ],
    },
    {
      id: 'm6-02-step-seq-morph-arp',
      name: 'M6.1 Demo 02: Spectral Step Sequencer Arpeggiator',
      signalId: 'organFormantChoir',
      note: 'Step Sequencer 1 em 1/8 alternando posições espectrais de Morph com Delay sincronizado em 1/8d.',
      configure: (e) => applyPresetWithFactoryAssets(e, 'm6-spectral-arpeggiator'),
      events: [
        { timeSec: 9.0, action: (e) => e.applyModulationState({ transport: { bpm: 132 } }, { mode: 'patch' }) },
      ],
    },
    {
      id: 'm6-03-memseq-cadence',
      name: 'M6.1 Demo 03: Spectral Memory Sequencer (M1→M2→M3 Envelope Morph)',
      signalId: 'harmonicChords',
      note: 'Sequenciação contínua de 3 retratos no Memory Bank via fonte virtual memSeq sem FFT de sidechain extra.',
      configure: (e) => applyPresetWithFactoryAssets(e, 'm61-memseq-morph-cadence'),
      events: [
        { timeSec: 8.0, action: (e) => e.applyModulationState({ memorySequencer: { transitionMode: 'magnitudeMorph' } }, { mode: 'patch' }) },
      ],
    },
    {
      id: 'm6-04-macro-sculpture-sweep',
      name: 'M6.1 Demo 04: Performance Macro Morph & Space Sweep',
      signalId: 'organFormantChoir',
      note: 'Varrimento manual automatizado no tempo do Macro 1 de 0%→100%→20% em unidades físicas reais.',
      configure: (e) => applyPresetWithFactoryAssets(e, 'm61-macro-morph-sculpture'),
      events: [
        { timeSec: 2.0, action: (e) => e.macroEngine.setValue('macro1', 0.15, false) },
        { timeSec: 6.0, action: (e) => e.macroEngine.setValue('macro1', 0.92, false) },
        { timeSec: 11.0, action: (e) => e.macroEngine.setValue('macro1', 0.45, false) },
        { timeSec: 14.5, action: (e) => e.macroEngine.setValue('macro1', 0.98, false) },
      ],
    },
    {
      id: 'm6-05-env-ducking-reverb',
      name: 'M6.1 Demo 05: Envelope Follower Inverted Ducking Reverb',
      signalId: 'percTextureCombo',
      note: 'Envelope 1 invertido reduz Mix do Reverb durante ataques e abre a cauda nos espaços silenciosos.',
      configure: (e) => applyPresetWithFactoryAssets(e, 'm61-envelope-ducking-reverb'),
      events: [],
    },
    {
      id: 'm6-06-flux-oneshot-bloom',
      name: 'M6.1 Demo 06: Spectral Flux One-Shot & Trigger Bloom',
      signalId: 'syntheticPerc',
      note: 'Ataques percussivos acima do threshold disparam LFO One-Shot (returnRest) sobre Infinite Bloom.',
      configure: (e) => applyPresetWithFactoryAssets(e, 'm61-oneshot-transient-bloom'),
      events: [
        { timeSec: 10.0, action: (e) => e.triggerEngine.fireManual() },
      ],
    },
    {
      id: 'm6-07-swing-step-warp-arp',
      name: 'M6.1 Demo 07: Swing + Glide Step Sequencer (Stretch/Warp)',
      signalId: 'musicalArpStrings',
      note: 'Swing de 35% livre de deriva + Glide sobre Stretch & Warp e Quantizer em Minor9.',
      configure: (e) => applyPresetWithFactoryAssets(e, 'm61-swing-step-filter-arp'),
      events: [],
    },
    {
      id: 'm6-08-flatness-phase-cloud',
      name: 'M6.1 Demo 08: Spectral Flatness Dynamic Phase & Pan Cloud',
      signalId: 'percTextureCombo',
      note: 'Descritor Spectral Flatness abre difusão de fase e largura estéreo somente em segmentos ruidosos.',
      configure: (e) => applyPresetWithFactoryAssets(e, 'm61-spectral-flatness-phase-cloud'),
      events: [],
    },
    {
      id: 'm6-09-quadrature-pan-morph',
      name: 'M6.1 Demo 09: Quadrature LFO 1/2 Pan & Morph Orbit',
      signalId: 'harmonicChords',
      note: 'Dois LFOs em quadratura (0° e 90°) orbitando Morph A↔B e Panorama estéreo em 3/4.',
      configure: (e) => applyPresetWithFactoryAssets(e, 'm6-quadrature-pan-morph'),
      events: [],
    },
    {
      id: 'm6-10-live-performance-rig',
      name: 'M6.1 Demo 10: Live MIDI/Macro Performance Rig (FFT 1024)',
      signalId: 'musicalArpStrings',
      note: 'Template de performance ao vivo combinando Resonator + Delay Sync + Reverb + eventos simulados MIDI CC71/CC74.',
      configure: (e) => applyPresetWithFactoryAssets(e, 'm61-harmonic-midi-performance-rig'),
      events: [
        { timeSec: 4.0, action: (e) => e.handleMidiControlEvent({ type: 'cc', channel: 1, controller: 71, value: 0.88 }) },
        { timeSec: 8.5, action: (e) => e.handleMidiControlEvent({ type: 'cc', channel: 1, controller: 74, value: 0.92 }) },
        { timeSec: 13.0, action: (e) => e.handleMidiControlEvent({ type: 'cc', channel: 1, controller: 71, value: 0.32 }) },
      ],
    },
  ];

  const results = [];
  for (const spec of specs) {
    const sig = generateReferenceSignal(spec.signalId, SAMPLE_RATE, M6_AUDITION_DURATION_SEC, DEFAULT_PRNG_SEED);
    const sc = spec.sidechainId
      ? generateReferenceSignal(spec.sidechainId, SAMPLE_RATE, M6_AUDITION_DURATION_SEC, DEFAULT_PRNG_SEED)
      : null;

    const engine = new bundle.SpectralProcessor(SAMPLE_RATE, {
      fftSize: 2048,
      overlap: 4,
      windowType: 'hann',
      dryWet: 1.0,
    });
    const st = spec.configure(engine);
    const fftSize = st?.global?.fftSize || 2048;
    const overlap = st?.global?.overlap || 4;

    const { outL, outR } = renderWithTimedEvents(
      engine,
      sig.left,
      sig.right,
      sc ? sc.left : null,
      sc ? sc.right : null,
      spec.events,
      SAMPLE_RATE,
      128
    );

    const wavRelPath = `regression-audio/m6/${spec.id}.wav`;
    fs.writeFileSync(path.join(m6OutDir, `${spec.id}.wav`), encodeStereoWav16(outL, outR, SAMPLE_RATE));

    const origKey = `${spec.signalId}-18s`;
    const origRelPath = `regression-audio/original/${origKey}.wav`;
    const origAbsPath = path.join(origOutDir, `${origKey}.wav`);
    if (!fs.existsSync(origAbsPath)) {
      fs.writeFileSync(origAbsPath, encodeStereoWav16(sig.left, sig.right, SAMPLE_RATE));
    }

    results.push({
      id: spec.id,
      name: spec.name,
      category: 'm6-modulation-sequencing',
      priority: false,
      status: 'ok',
      signalId: spec.signalId,
      signalLabel: sig.description,
      signalDescription: sig.description,
      durationSec: M6_AUDITION_DURATION_SEC,
      config: {
        sampleRate: SAMPLE_RATE,
        fftSize,
        overlap,
        windowType: st?.global?.windowType || 'hann',
        dryWet: st?.global?.dryWet ?? 1.0,
        latencySamples: fftSize - 1,
      },
      baselineWavPath: null,
      currentWavPath: wavRelPath,
      originalWavPath: origRelPath,
      baselineMetrics: null,
      currentMetrics: computeAudioMetrics(outL, outR, bundle.Radix2FFT),
      delta: null,
      float32Diff: null,
      comparisonPrecision: 'm6-audition',
      classification: 'M6.1 — Modulação & Sequenciação (Audição Direta)',
      expectedChangeNote: spec.note,
    });
  }
  return results;
}

const M7_AUDITION_DURATION_SEC = 16;

function renderM7AuditionCases(bundle: { Radix2FFT: any; SpectralProcessor: any }, m7OutDir: string, origOutDir: string) {
  fs.mkdirSync(m7OutDir, { recursive: true });
  fs.mkdirSync(origOutDir, { recursive: true });

  const specs: Array<{
    id: string;
    name: string;
    signalId: string;
    note: string;
    configure: (e: any) => any;
    events: TimedEngineEvent[];
  }> = [
    {
      id: 'm7-01-granulator-cloud',
      name: 'M7 Demo 01: Spectral Granulator (Nuvem Estéreo)',
      signalId: 'harmonicChords',
      note: 'Granulator capturando continuamente na Spectral Timeline (Standard 2.0s Mag+Phase+Omega) com difusão estéreo.',
      configure: (e) => applyPresetWithFactoryAssets(e, 'm7-granular-cloud'),
      events: [],
    },
    {
      id: 'm7-02-granulator-sync-hold',
      name: 'M7 Demo 02: Granulator Sync + Hold History',
      signalId: 'musicalArpStrings',
      note: 'Disparo de grãos em 1/8 no Global Transport com travamento temporal via Hold History entre 6s e 11s.',
      configure: (e) => applyPresetWithFactoryAssets(e, 'm7-rhythmic-grain-pulse'),
      events: [
        { timeSec: 6.0, action: (e) => e.setModuleParam('granulator', 'holdHistory', true) },
        { timeSec: 11.0, action: (e) => e.setModuleParam('granulator', 'holdHistory', false) },
      ],
    },
    {
      id: 'm7-03-looper-tape-1x',
      name: 'M7 Demo 03: Spectral Looper 1× + Overdub',
      signalId: 'musicalArpStrings',
      note: 'Looper espectral em 1 compasso @ 120 BPM: REC em 0.2s, reprodução fiel em 1x e OVD aditivo limitado entre 7.5s e 12s.',
      configure: (e) => applyPresetWithFactoryAssets(e, 'm7-spectral-tape-loop'),
      events: [
        { timeSec: 0.2, action: (e) => e.sendLooperCommand('record') },
        { timeSec: 7.5, action: (e) => e.sendLooperCommand('overdub') },
        { timeSec: 12.0, action: (e) => e.sendLooperCommand('play') },
      ],
    },
    {
      id: 'm7-04-looper-reverse-half',
      name: 'M7 Demo 04: Spectral Looper 0.5× Reverso + Reverb',
      signalId: 'harmonicChords',
      note: 'Leitura reversa em meia velocidade com costura cossenoidal (36 ms) alimentando Diffusion Reverb.',
      configure: (e) => applyPresetWithFactoryAssets(e, 'm7-halfspeed-ghost-loop'),
      events: [
        { timeSec: 0.2, action: (e) => e.sendLooperCommand('record') },
      ],
    },
    {
      id: 'm7-05-smear-transient-safe',
      name: 'M7 Demo 05: Spectral Smear com Proteção de Transientes',
      signalId: 'percTextureCombo',
      note: 'Borramento O(K) Triangle em frequência e 8 taps causais preservando ataques percussivos via Spectral Flux.',
      configure: (e) => applyPresetWithFactoryAssets(e, 'm7-transient-safe-smear'),
      events: [],
    },
    {
      id: 'm7-06-scrambler-evolving',
      name: 'M7 Demo 06: Spectral Scrambler (Band Shuffle Sync + Reseed)',
      signalId: 'harmonicChords',
      note: 'Permutação bijetiva em bandas logarítmicas evoluindo a cada 1/2 compasso + Reseed manual em 8s.',
      configure: (e) => applyPresetWithFactoryAssets(e, 'm7-evolving-band-shuffle'),
      events: [
        { timeSec: 8.0, action: (e) => e.reseedScrambler(9001) },
      ],
    },
    {
      id: 'm7-07-harmonizer-chord-formant',
      name: 'M7 Demo 07: Spectral Harmonizer 4 Vozes (Formant Preserve)',
      signalId: 'organFormantChoir',
      note: 'Harmonizador Phase Vocoder 4 vozes de análise única compartilhada com preservação de formantes em 85%.',
      configure: (e) => applyPresetWithFactoryAssets(e, 'm7-formant-vocal-choir'),
      events: [
        { timeSec: 8.0, action: (e) => e.setModuleParam('harmonizer', 'mode', 'chordStack') },
      ],
    },
    {
      id: 'm7-08-chain-looper-granulator',
      name: 'M7 Cadeia 08: Spectral Looper → Granulator (loopOut)',
      signalId: 'musicalArpStrings',
      note: 'Barramento loopOut sem FFT extra: Looper grava 2s e alimenta diretamente o Granulator (+12 st) + Diffusion Reverb.',
      configure: (e) => applyPresetWithFactoryAssets(e, 'm7-loop-into-granulator'),
      events: [
        { timeSec: 0.2, action: (e) => e.sendLooperCommand('record') },
      ],
    },
    {
      id: 'm7-09-chain-harmonizer-smear-reverb',
      name: 'M7 Cadeia 09: Harmonizer → Smear → Diffusion Reverb',
      signalId: 'musicalArpStrings',
      note: 'Cadeia prioritária shimmer sem FFT intermediária: Harmonizer (+7/+12) → Smear Ascendente → Diffusion Reverb.',
      configure: (e) => applyPresetWithFactoryAssets(e, 'm7-shimmer-harmonizer-chain'),
      events: [],
    },
    {
      id: 'm7-10-chain-scrambler-smear-resonator',
      name: 'M7 Cadeia 10: Scrambler → Smear → Resonator (Multi-transform)',
      signalId: 'percTextureCombo',
      note: 'Permutação bijetiva Kaleidoscope → Smear líquido → Harmonic Resonator em Minor 9.',
      configure: (e) => {
        const st = applyPresetWithFactoryAssets(e, 'm7-kaleidoscope-scramble');
        e.setChainOrder(['scrambler', 'smear', 'resonator', ...e.chainOrder.filter((x: string) => !['scrambler', 'smear', 'resonator'].includes(x))]);
        e.setModuleParam('smear', 'bypass', false);
        e.setModuleParam('smear', 'amount', 0.45);
        e.setModuleParam('smear', 'mix', 0.6);
        e.setModuleParam('resonator', 'bypass', false);
        e.setModuleParam('resonator', 'mode', 'chord');
        e.setModuleParam('resonator', 'chord', 'minor9');
        e.setModuleParam('resonator', 'mix', 0.42);
        return st;
      },
      events: [],
    },
  ];

  const results = [];
  for (const spec of specs) {
    const sig = generateReferenceSignal(spec.signalId, SAMPLE_RATE, M7_AUDITION_DURATION_SEC, DEFAULT_PRNG_SEED);
    const engine = new bundle.SpectralProcessor(SAMPLE_RATE, {
      fftSize: 2048,
      overlap: 4,
      windowType: 'hann',
      dryWet: 1.0,
    });
    const st = spec.configure(engine);
    const fftSize = st?.global?.fftSize || 2048;
    const overlap = st?.global?.overlap || 4;

    const { outL, outR } = renderWithTimedEvents(
      engine,
      sig.left,
      sig.right,
      null,
      null,
      spec.events,
      SAMPLE_RATE,
      128
    );

    const wavRelPath = `regression-audio/m7/${spec.id}.wav`;
    fs.writeFileSync(path.join(m7OutDir, `${spec.id}.wav`), encodeStereoWav16(outL, outR, SAMPLE_RATE));

    const origKey = `${spec.signalId}-16s`;
    const origRelPath = `regression-audio/original/${origKey}.wav`;
    const origAbsPath = path.join(origOutDir, `${origKey}.wav`);
    if (!fs.existsSync(origAbsPath)) {
      fs.writeFileSync(origAbsPath, encodeStereoWav16(sig.left, sig.right, SAMPLE_RATE));
    }

    results.push({
      id: spec.id,
      name: spec.name,
      category: 'm7-spectral-time-transformation',
      priority: spec.id.includes('-chain-'),
      status: 'ok',
      signalId: spec.signalId,
      signalLabel: sig.description,
      signalDescription: sig.description,
      durationSec: M7_AUDITION_DURATION_SEC,
      config: {
        sampleRate: SAMPLE_RATE,
        fftSize,
        overlap,
        windowType: st?.global?.windowType || 'hann',
        dryWet: st?.global?.dryWet ?? 1.0,
        latencySamples: fftSize - 1,
      },
      baselineWavPath: null,
      currentWavPath: wavRelPath,
      originalWavPath: origRelPath,
      baselineMetrics: null,
      currentMetrics: computeAudioMetrics(outL, outR, bundle.Radix2FFT),
      delta: null,
      float32Diff: null,
      comparisonPrecision: 'm7-audition',
      classification: 'M7 — Tempo & Transformação Espectral (Audição Direta)',
      expectedChangeNote: spec.note,
    });
  }
  return results;
}

function classifyDifference(
  caseId: string,
  rmsDeltaDb: number,
  maxAbsDiff: number,
  diffRmsDb: number
): string {
  if (maxAbsDiff < 1e-4 || diffRmsDb < -75) {
    return 'Inalterado / Ruído Numérico';
  }
  if (
    caseId === 'mod-vocoder-stereo' ||
    caseId.includes('vocoder') ||
    caseId === 'preset-robot-giant-formants' ||
    caseId === 'preset-daft-colono-classic' ||
    caseId === 'preset-phase-swap-hybrid'
  ) {
    return 'Mudança Esperada por Correção de Bug (Sidechain/Vocoder Stereo Linked)';
  }
  if (
    caseId.includes('delay') ||
    caseId === 'preset-dispersive-laser-delay' ||
    caseId === 'preset-stereo-bin-prism'
  ) {
    return 'Mudança Esperada por Correção de Bug (Limiter C1 / Estéreo Sincronizado)';
  }
  if (
    caseId.includes('pan') ||
    caseId.includes('warp') ||
    caseId.includes('pitch') ||
    caseId.includes('blur') ||
    caseId.includes('drone') ||
    caseId.includes('choir') ||
    caseId.includes('bell') ||
    caseId.includes('mirror')
  ) {
    return 'Mudança Esperada por Correção de Bug / Continuidade de Fase e Estéreo';
  }
  if (Math.abs(rmsDeltaDb) < 1.5) {
    return 'Mudança de Suavização / Sincronização Estéreo';
  }
  return 'Investigação Necessária';
}

async function loadDspBundleFromGitCommit(commitRef: string): Promise<{
  bundle: { Radix2FFT: any; SpectralProcessor: any };
  dspIdentity: DspProvenanceIdentity;
  resolvedCommit: string;
}> {
  const resolvedCommit = tryGitCommand(['rev-parse', '--verify', commitRef]);
  if (!resolvedCommit) {
    throw new Error(
      `Não foi possível resolver o commit git "${commitRef}". Verifique se está em um clone git válido com histórico contendo o baseline.`
    );
  }

  const treeListRaw = tryGitCommand(['ls-tree', '-r', '--name-only', resolvedCommit, 'src/dsp']) || '';
  const allGitDspFiles = treeListRaw
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s.endsWith('.js') && !path.basename(s).startsWith('_'));

  const isModularCommit = allGitDspFiles.includes('src/dsp/runtime/spectral-processor.js');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fftpg-baseline-'));
  try {
    if (!isModularCommit) {
      let rawCode: string;
      try {
        rawCode = execFileSync('git', ['show', `${resolvedCommit}:src/dsp/dsp-core.js`], {
          stdio: ['ignore', 'pipe', 'pipe'],
          maxBuffer: 16 * 1024 * 1024,
        }).toString('utf8');
      } catch (err: any) {
        throw new Error(
          `Falha ao extrair src/dsp/dsp-core.js do commit ${resolvedCommit}: ${err?.message || err}`
        );
      }
      const tmpFile = path.join(tmpDir, 'dsp-core-baseline.mjs');
      fs.writeFileSync(tmpFile, rawCode, 'utf8');
      const mod = await import(`${pathToFileURL(tmpFile).href}?t=${Date.now()}`);
      if (typeof mod.createDspBundle !== 'function') {
        throw new Error(`Commit ${resolvedCommit}: src/dsp/dsp-core.js não exporta createDspBundle()`);
      }
      const buf = Buffer.from(rawCode, 'utf8');
      const hash = sha256Short(buf);
      return {
        bundle: mod.createDspBundle(),
        dspIdentity: {
          mode: 'monolithic',
          dspCoreSha256: hash,
          fileCount: 1,
          files: [{ path: 'src/dsp/dsp-core.js', sha256: hash }],
        },
        resolvedCommit,
      };
    }

    // Modular commit (M2+): materialize all relevant src/dsp/*.js files and hash deterministically
    const relevantFiles = allGitDspFiles
      .filter(
        (p) =>
          p === 'src/dsp/dsp-core.js' ||
          MODULAR_DSP_SUBDIRS.some((sub) => p.startsWith(`src/dsp/${sub}/`))
      )
      .sort();

    fs.writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify({ type: 'module' }));
    const manifestEntries: DspFileHashEntry[] = [];
    const composite = crypto.createHash('sha256');

    for (const rel of relevantFiles) {
      const buf = execFileSync('git', ['show', `${resolvedCommit}:${rel}`], {
        stdio: ['ignore', 'pipe', 'pipe'],
        maxBuffer: 16 * 1024 * 1024,
      });
      const dest = path.join(tmpDir, rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, buf);

      const hash = sha256Short(buf);
      manifestEntries.push({ path: rel, sha256: hash });
      composite.update(rel);
      composite.update('\0');
      composite.update(buf);
      composite.update('\0');
    }

    const entryFile = path.join(tmpDir, 'src/dsp/dsp-core.js');
    const mod = await import(`${pathToFileURL(entryFile).href}?t=${Date.now()}`);
    if (typeof mod.createDspBundle !== 'function') {
      throw new Error(`Commit ${resolvedCommit}: src/dsp/dsp-core.js não exporta createDspBundle()`);
    }
    return {
      bundle: mod.createDspBundle(),
      dspIdentity: {
        mode: 'modular',
        dspCoreSha256: composite.digest('hex').slice(0, 16),
        fileCount: manifestEntries.length,
        files: manifestEntries,
      },
      resolvedCommit,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function runRenderLabel(
  label: 'baseline' | 'current',
  options: { baselineCommit?: string; allowDirtyBaseline?: boolean } = {}
) {
  let bundle: { Radix2FFT: any; SpectralProcessor: any };
  let dspIdentity: DspProvenanceIdentity;
  let dspCommitOverride: string | null = null;

  if (label === 'baseline') {
    const commitRef = options.baselineCommit || DEFAULT_BASELINE_COMMIT;
    if (options.allowDirtyBaseline) {
      dspIdentity = computeWorkingTreeDspIdentity();
      bundle = createDspBundle();
      dspCommitOverride = null;
    } else {
      const loaded = await loadDspBundleFromGitCommit(commitRef);
      bundle = loaded.bundle;
      dspIdentity = loaded.dspIdentity;
      dspCommitOverride = loaded.resolvedCommit;
    }
  } else {
    dspIdentity = computeWorkingTreeDspIdentity();
    bundle = createDspBundle();
  }

  const audioOutDir = path.resolve('public/regression-audio', label);
  const origOutDir = path.resolve('public/regression-audio/original');
  const regDir = path.resolve('regression');

  fs.mkdirSync(audioOutDir, { recursive: true });
  fs.mkdirSync(origOutDir, { recursive: true });
  fs.mkdirSync(regDir, { recursive: true });

  const provenance = getWorkingTreeProvenance(dspIdentity, dspCommitOverride);
  const cases = buildRenderCases();
  const writtenOriginals = new Set<string>();
  const entries: any[] = [];

  for (const rc of cases) {
    const res = renderCaseWithBundle(rc, bundle);
    const wavRelPath = `regression-audio/${label}/${rc.id}.wav`;
    const f32RelPath = `regression-audio/${label}/${rc.id}.f32`;

    fs.writeFileSync(path.join(audioOutDir, `${rc.id}.wav`), encodeStereoWav16(res.outL, res.outR, SAMPLE_RATE));
    fs.writeFileSync(path.join(audioOutDir, `${rc.id}.f32`), encodeStereoFloat32(res.outL, res.outR, SAMPLE_RATE));

    const origRelPath = `regression-audio/original/${rc.signalId}.wav`;
    if (!writtenOriginals.has(rc.signalId)) {
      fs.writeFileSync(
        path.join(origOutDir, `${rc.signalId}.wav`),
        encodeStereoWav16(res.sig.left, res.sig.right, SAMPLE_RATE)
      );
      writtenOriginals.add(rc.signalId);
    }

    entries.push({
      id: rc.id,
      name: rc.name,
      category: rc.category,
      priority: PRIORITY_CASE_IDS.has(rc.id),
      signalId: rc.signalId,
      signalDescription: res.sig.description,
      sidechainId: rc.sidechainId || null,
      wavPath: wavRelPath,
      f32Path: f32RelPath,
      originalWavPath: origRelPath,
      config: {
        sampleRate: SAMPLE_RATE,
        fftSize: res.fftSize,
        overlap: res.overlap,
        windowType: res.windowType,
        dryWet: rc.state.global.dryWet,
        latencySamples: res.latencySamples,
      },
      metrics: res.metrics,
      expectedChangeNote: rc.expectedChangeNote,
    });
  }

  let transitionCases: any[] = [];
  let m3CreativeCases: any[] = [];
  let m4MemoryCases: any[] = [];
  let m5ResonanceSpaceCases: any[] = [];
  let m6ModulationCases: any[] = [];
  let m7TemporalCases: any[] = [];
  if (label === 'current') {
    transitionCases = renderTransitionAuditionCases(
      bundle.Radix2FFT,
      path.resolve('public/regression-audio/transitions'),
      origOutDir
    );
    m3CreativeCases = renderM3CreativeAuditionCases(
      bundle,
      path.resolve('public/regression-audio/m3'),
      origOutDir
    );
    m4MemoryCases = renderM4AuditionCases(
      bundle,
      path.resolve('public/regression-audio/m4'),
      origOutDir
    );
    m5ResonanceSpaceCases = renderM5AuditionCases(
      bundle,
      path.resolve('public/regression-audio/m5'),
      origOutDir
    );
    m6ModulationCases = renderM6AuditionCases(
      bundle,
      path.resolve('public/regression-audio/m6'),
      origOutDir
    );
    m7TemporalCases = renderM7AuditionCases(
      bundle,
      path.resolve('public/regression-audio/m7'),
      origOutDir
    );
  }

  const manifest = {
    schemaVersion: 'm1.1-regression-manifest-v2',
    label,
    generatedAt: new Date().toISOString(),
    ...provenance,
    gitCommit: provenance.dspCommit,
    totalCases: entries.length,
    cases: entries,
    transitionCases,
    m3CreativeCases,
    m4MemoryCases,
    m5ResonanceSpaceCases,
    m6ModulationCases,
    m7TemporalCases,
  };

  const manifestPath = path.join(regDir, `${label}-metrics.json`);
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  fs.writeFileSync(
    path.resolve('public/regression-audio', `${label}-metrics.json`),
    JSON.stringify(manifest, null, 2)
  );

  console.log(
    `[render:regression] Rendered "${label}" (${entries.length} regression cases${
      transitionCases.length ? ` + ${transitionCases.length} transition cases` : ''
    }, dspCoreSha256=${provenance.dspCoreSha256}, commit=${provenance.dspCommit || 'none'}) -> ${manifestPath}`
  );
}

export function compareManifests(options: {
  baselineManifestPath: string;
  currentManifestPath: string;
  publicDir: string;
  outputPath?: string;
  publicOutputPath?: string;
}) {
  if (!fs.existsSync(options.baselineManifestPath)) {
    throw new Error(`Manifesto baseline ausente: ${options.baselineManifestPath}`);
  }
  if (!fs.existsSync(options.currentManifestPath)) {
    throw new Error(`Manifesto current ausente: ${options.currentManifestPath}`);
  }

  const baseline = JSON.parse(fs.readFileSync(options.baselineManifestPath, 'utf8'));
  const current = JSON.parse(fs.readFileSync(options.currentManifestPath, 'utf8'));

  const compatibilityErrors: string[] = [];
  if (baseline.sampleRate !== current.sampleRate) {
    compatibilityErrors.push(
      `sampleRate incompatível: baseline=${baseline.sampleRate} vs current=${current.sampleRate}`
    );
  }
  if (baseline.durationSec !== current.durationSec) {
    compatibilityErrors.push(
      `durationSec incompatível: baseline=${baseline.durationSec} vs current=${current.durationSec}`
    );
  }
  if (baseline.prngSeed !== current.prngSeed) {
    compatibilityErrors.push(
      `prngSeed incompatível: baseline=${baseline.prngSeed} vs current=${current.prngSeed}`
    );
  }
  if (baseline.blockSize && current.blockSize && baseline.blockSize !== current.blockSize) {
    compatibilityErrors.push(
      `blockSize incompatível: baseline=${baseline.blockSize} vs current=${current.blockSize}`
    );
  }

  const baseById = new Map<string, any>((baseline.cases || []).map((c: any) => [c.id, c]));
  const currCases: any[] = current.cases || [];

  const comparisons: any[] = [];
  let float32AvailableCount = 0;
  let hasErrors = compatibilityErrors.length > 0;

  for (const curr of currCases) {
    const base = baseById.get(curr.id);
    if (!base) {
      hasErrors = true;
      compatibilityErrors.push(`Caso "${curr.id}" ausente no manifesto baseline.`);
      comparisons.push({
        id: curr.id,
        name: curr.name,
        category: curr.category,
        priority: PRIORITY_CASE_IDS.has(curr.id),
        status: 'missing',
        errorMessage: 'Caso ausente no manifesto baseline.',
        signalId: curr.signalId,
        signalDescription: curr.signalDescription,
        sidechainId: curr.sidechainId,
        config: curr.config,
        baselineWavPath: null,
        currentWavPath: curr.wavPath,
        originalWavPath: curr.originalWavPath,
        baselineMetrics: null,
        currentMetrics: curr.metrics,
        delta: { rmsDeltaDb: null, peakDeltaDb: null, maxAbsDiff: null, diffRms: null, diffRmsDb: null },
        float32Diff: null,
        comparisonPrecision: 'unavailable',
        classification: 'Erro: Caso Ausente no Baseline',
        expectedChangeNote: curr.expectedChangeNote,
      });
      continue;
    }

    // Check per-case config compatibility
    const cfgMismatches: string[] = [];
    for (const key of ['sampleRate', 'fftSize', 'overlap', 'windowType', 'dryWet']) {
      if (base.config?.[key] !== curr.config?.[key]) {
        cfgMismatches.push(`${key}: baseline=${base.config?.[key]} vs current=${curr.config?.[key]}`);
      }
    }
    if (base.signalId !== curr.signalId) {
      cfgMismatches.push(`signalId: baseline=${base.signalId} vs current=${curr.signalId}`);
    }

    const baseWavFile = path.resolve(options.publicDir, base.wavPath);
    const currWavFile = path.resolve(options.publicDir, curr.wavPath);

    if (!fs.existsSync(baseWavFile) || !fs.existsSync(currWavFile)) {
      hasErrors = true;
      const missingFiles = [];
      if (!fs.existsSync(baseWavFile)) missingFiles.push(base.wavPath);
      if (!fs.existsSync(currWavFile)) missingFiles.push(curr.wavPath);
      const errMsg = `Arquivo WAV ausente: ${missingFiles.join(', ')}`;
      compatibilityErrors.push(`${curr.id}: ${errMsg}`);
      const rmsDeltaDb =
        base.metrics && curr.metrics
          ? Number((curr.metrics.rmsDb - base.metrics.rmsDb).toFixed(2))
          : null;
      const peakDeltaDb =
        base.metrics && curr.metrics && curr.metrics.peak > 1e-12 && base.metrics.peak > 1e-12
          ? Number((20 * Math.log10(curr.metrics.peak / base.metrics.peak)).toFixed(2))
          : null;
      comparisons.push({
        id: curr.id,
        name: curr.name,
        category: curr.category,
        priority: PRIORITY_CASE_IDS.has(curr.id),
        status: 'missing',
        errorMessage: errMsg,
        signalId: curr.signalId,
        signalDescription: curr.signalDescription,
        sidechainId: curr.sidechainId,
        config: curr.config,
        baselineWavPath: base.wavPath,
        currentWavPath: curr.wavPath,
        originalWavPath: curr.originalWavPath,
        baselineMetrics: base.metrics,
        currentMetrics: curr.metrics,
        delta: { rmsDeltaDb, peakDeltaDb, maxAbsDiff: null, diffRms: null, diffRmsDb: null },
        float32Diff: null,
        comparisonPrecision: 'unavailable',
        classification: 'Erro: WAV Ausente',
        expectedChangeNote: curr.expectedChangeNote,
      });
      continue;
    }

    if (cfgMismatches.length > 0) {
      hasErrors = true;
      const errMsg = `Configuração incompatível (${cfgMismatches.join('; ')})`;
      compatibilityErrors.push(`${curr.id}: ${errMsg}`);
      comparisons.push({
        id: curr.id,
        name: curr.name,
        category: curr.category,
        priority: PRIORITY_CASE_IDS.has(curr.id),
        status: 'incompatible',
        errorMessage: errMsg,
        signalId: curr.signalId,
        signalDescription: curr.signalDescription,
        sidechainId: curr.sidechainId,
        config: curr.config,
        baselineWavPath: base.wavPath,
        currentWavPath: curr.wavPath,
        originalWavPath: curr.originalWavPath,
        baselineMetrics: base.metrics,
        currentMetrics: curr.metrics,
        delta: { rmsDeltaDb: null, peakDeltaDb: null, maxAbsDiff: null, diffRms: null, diffRmsDb: null },
        float32Diff: null,
        comparisonPrecision: 'unavailable',
        classification: 'Erro: Configuração Incompatível',
        expectedChangeNote: curr.expectedChangeNote,
      });
      continue;
    }

    let wavDiff: { maxAbsDiff: number; diffRms: number; diffRmsDb: number };
    try {
      const bBuf = decodeStereoWav16(baseWavFile);
      const cBuf = decodeStereoWav16(currWavFile);
      if (bBuf.sampleRate !== cBuf.sampleRate) {
        throw new Error(`WAV sampleRate incompatível: baseline=${bBuf.sampleRate} vs atual=${cBuf.sampleRate}`);
      }
      wavDiff = computeStereoBufferDiff(bBuf.left, bBuf.right, cBuf.left, cBuf.right);
    } catch (err: any) {
      hasErrors = true;
      const errMsg = err?.message || String(err);
      compatibilityErrors.push(`${curr.id}: ${errMsg}`);
      comparisons.push({
        id: curr.id,
        name: curr.name,
        category: curr.category,
        priority: PRIORITY_CASE_IDS.has(curr.id),
        status: 'incompatible',
        errorMessage: errMsg,
        signalId: curr.signalId,
        signalDescription: curr.signalDescription,
        sidechainId: curr.sidechainId,
        config: curr.config,
        baselineWavPath: base.wavPath,
        currentWavPath: curr.wavPath,
        originalWavPath: curr.originalWavPath,
        baselineMetrics: base.metrics,
        currentMetrics: curr.metrics,
        delta: { rmsDeltaDb: null, peakDeltaDb: null, maxAbsDiff: null, diffRms: null, diffRmsDb: null },
        float32Diff: null,
        comparisonPrecision: 'unavailable',
        classification: 'Erro: WAV Incompatível',
        expectedChangeNote: curr.expectedChangeNote,
      });
      continue;
    }

    // Raw Float32 comparison when .f32 exists for both baseline and current
    let float32Diff: { maxAbsDiff: number; diffRms: number; diffRmsDb: number } | null = null;
    const baseF32Rel = base.f32Path || base.wavPath.replace(/\.wav$/i, '.f32');
    const currF32Rel = curr.f32Path || curr.wavPath.replace(/\.wav$/i, '.f32');
    const baseF32File = path.resolve(options.publicDir, baseF32Rel);
    const currF32File = path.resolve(options.publicDir, currF32Rel);

    if (fs.existsSync(baseF32File) && fs.existsSync(currF32File)) {
      const bf32 = decodeStereoFloat32(baseF32File);
      const cf32 = decodeStereoFloat32(currF32File);
      float32Diff = computeStereoBufferDiff(bf32.left, bf32.right, cf32.left, cf32.right);
      float32AvailableCount++;
    }

    const rmsDeltaDb = Number((curr.metrics.rmsDb - base.metrics.rmsDb).toFixed(2));
    const peakDeltaDb =
      curr.metrics.peak > 1e-12 && base.metrics.peak > 1e-12
        ? Number((20 * Math.log10(curr.metrics.peak / base.metrics.peak)).toFixed(2))
        : 0;

    const primaryDiff = float32Diff || wavDiff;
    const classification = classifyDifference(
      curr.id,
      rmsDeltaDb,
      primaryDiff.maxAbsDiff,
      primaryDiff.diffRmsDb
    );

    comparisons.push({
      id: curr.id,
      name: curr.name,
      category: curr.category,
      priority: PRIORITY_CASE_IDS.has(curr.id),
      status: 'ok',
      errorMessage: null,
      signalId: curr.signalId,
      signalDescription: curr.signalDescription,
      sidechainId: curr.sidechainId,
      config: curr.config,
      baselineWavPath: base.wavPath,
      currentWavPath: curr.wavPath,
      originalWavPath: curr.originalWavPath,
      baselineMetrics: base.metrics,
      currentMetrics: curr.metrics,
      delta: {
        rmsDeltaDb,
        peakDeltaDb,
        maxAbsDiff: wavDiff.maxAbsDiff,
        diffRms: wavDiff.diffRms,
        diffRmsDb: wavDiff.diffRmsDb,
      },
      float32Diff,
      comparisonPrecision: float32Diff ? 'float32' : 'pcm16-fallback',
      classification,
      expectedChangeNote: curr.expectedChangeNote,
    });
  }

  // Also check if baseline had cases missing from current
  for (const base of baseline.cases || []) {
    if (!currCases.some((c: any) => c.id === base.id)) {
      hasErrors = true;
      compatibilityErrors.push(`Caso "${base.id}" presente no baseline mas ausente no current.`);
    }
  }

  const comparisonPrecision =
    comparisons.length > 0 && float32AvailableCount === comparisons.length ? 'float32' : 'pcm16-fallback';

  const report = {
    schemaVersion: 'm1.1-comparison-v2',
    generatedAt: new Date().toISOString(),
    comparisonPrecision,
    baselineSha256: baseline.dspCoreSha256,
    currentSha256: current.dspCoreSha256,
    baselineGeneratedAt: baseline.generatedAt,
    currentGeneratedAt: current.generatedAt,
    baselineProvenance: {
      dspCommit: baseline.dspCommit ?? baseline.gitCommit ?? null,
      dspCoreSha256: baseline.dspCoreSha256 ?? null,
      harnessSha256: baseline.harnessSha256 ?? null,
      fixtureVersion: baseline.fixtureVersion ?? 'fftpg-fixtures-v1',
      prngSeed: baseline.prngSeed,
      sampleRate: baseline.sampleRate,
      durationSec: baseline.durationSec,
      blockSize: baseline.blockSize,
      nodeVersion: baseline.nodeVersion ?? null,
      isDirtyWorkingTree: baseline.isDirtyWorkingTree ?? null,
    },
    currentProvenance: {
      dspCommit: current.dspCommit ?? current.gitCommit ?? null,
      dspCoreSha256: current.dspCoreSha256 ?? null,
      harnessSha256: current.harnessSha256 ?? null,
      fixtureVersion: current.fixtureVersion ?? FIXTURE_VERSION,
      prngSeed: current.prngSeed,
      sampleRate: current.sampleRate,
      durationSec: current.durationSec,
      blockSize: current.blockSize,
      nodeVersion: current.nodeVersion ?? process.version,
      isDirtyWorkingTree: current.isDirtyWorkingTree ?? null,
    },
    sampleRate: current.sampleRate,
    durationSec: current.durationSec,
    prngSeed: current.prngSeed,
    totalCases: comparisons.length,
    compatibilityErrors,
    ok: !hasErrors,
    cases: comparisons,
    transitionCases: Array.isArray(current.transitionCases) ? current.transitionCases : [],
    m3CreativeCases: Array.isArray(current.m3CreativeCases) ? current.m3CreativeCases : [],
    m4MemoryCases: Array.isArray(current.m4MemoryCases) ? current.m4MemoryCases : [],
    m5ResonanceSpaceCases: Array.isArray(current.m5ResonanceSpaceCases) ? current.m5ResonanceSpaceCases : [],
    m6ModulationCases: Array.isArray(current.m6ModulationCases) ? current.m6ModulationCases : [],
    m7TemporalCases: Array.isArray(current.m7TemporalCases) ? current.m7TemporalCases : [],
  };

  if (options.outputPath) {
    fs.mkdirSync(path.dirname(options.outputPath), { recursive: true });
    fs.writeFileSync(options.outputPath, JSON.stringify(report, null, 2));
  }
  if (options.publicOutputPath) {
    fs.mkdirSync(path.dirname(options.publicOutputPath), { recursive: true });
    fs.writeFileSync(options.publicOutputPath, JSON.stringify(report, null, 2));
  }

  return report;
}

async function main() {
  const modeArg = getArg('mode', '');
  const labelArg = getArg('label', '');
  const mode = modeArg || (labelArg === 'baseline' ? 'baseline' : labelArg ? 'current' : 'current');
  const baselineCommit = getArg('baseline-commit', DEFAULT_BASELINE_COMMIT);
  const allowDirtyBaseline = hasFlag('allow-dirty-baseline');

  if (mode === 'baseline') {
    await runRenderLabel('baseline', { baselineCommit, allowDirtyBaseline });
    return;
  }

  if (mode === 'current') {
    await runRenderLabel('current');
    // If legacy --label=current was used and baseline exists, also refresh comparison cleanly
    if (labelArg && !modeArg && fs.existsSync(path.resolve('regression/baseline-metrics.json'))) {
      const report = compareManifests({
        baselineManifestPath: path.resolve('regression/baseline-metrics.json'),
        currentManifestPath: path.resolve('regression/current-metrics.json'),
        publicDir: path.resolve('public'),
        outputPath: path.resolve('regression/comparison.json'),
        publicOutputPath: path.resolve('public/regression-audio/comparison.json'),
      });
      if (!report.ok) {
        console.error('[render:regression] ERROS na comparação:', report.compatibilityErrors);
        process.exit(1);
      }
    }
    return;
  }

  if (mode === 'compare') {
    const baselineManifestPath = path.resolve(getArg('baseline-manifest', 'regression/baseline-metrics.json'));
    const currentManifestPath = path.resolve(getArg('current-manifest', 'regression/current-metrics.json'));
    const publicDir = path.resolve(getArg('public-dir', 'public'));
    const outputPath = path.resolve(getArg('output', 'regression/comparison.json'));
    const publicOutputPath =
      getArg('output', '') !== ''
        ? undefined
        : path.resolve('public/regression-audio/comparison.json');

    const report = compareManifests({
      baselineManifestPath,
      currentManifestPath,
      publicDir,
      outputPath,
      publicOutputPath,
    });
    console.log(
      `[render:regression] Compare complete (${report.totalCases} cases, precision=${report.comparisonPrecision}, ok=${report.ok}) -> ${outputPath}`
    );
    if (!report.ok) {
      console.error('[render:regression] Compatibility/integrity errors:');
      for (const e of report.compatibilityErrors) {
        console.error(`  - ${e}`);
      }
      process.exit(1);
    }
    return;
  }

  if (mode === 'all') {
    await runRenderLabel('baseline', { baselineCommit, allowDirtyBaseline });
    await runRenderLabel('current');
    const report = compareManifests({
      baselineManifestPath: path.resolve('regression/baseline-metrics.json'),
      currentManifestPath: path.resolve('regression/current-metrics.json'),
      publicDir: path.resolve('public'),
      outputPath: path.resolve('regression/comparison.json'),
      publicOutputPath: path.resolve('public/regression-audio/comparison.json'),
    });
    console.log(
      `[render:regression] All complete (${report.totalCases} cases, precision=${report.comparisonPrecision}, ok=${report.ok})`
    );
    if (!report.ok) {
      console.error('[render:regression] Compatibility/integrity errors:', report.compatibilityErrors);
      process.exit(1);
    }
    return;
  }

  throw new Error(`Modo desconhecido "${mode}". Use --mode=baseline|current|compare|all.`);
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  main().catch((err) => {
    console.error(`[render:regression] FATAL: ${err?.message || err}`);
    process.exit(1);
  });
}
