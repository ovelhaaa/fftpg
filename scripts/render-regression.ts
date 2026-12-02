/**
 * Offline Regression Rendering & Metrics Harness for Spectral Lab (M1.1)
 *
 * Usage:
 *   npx tsx scripts/render-regression.ts --label=baseline
 *   npx tsx scripts/render-regression.ts --label=current
 *
 * Outputs:
 *   - Stereo 16-bit PCM WAVs under public/regression-audio/<label>/ (gitignored, reproducible)
 *   - Original Dry reference WAVs under public/regression-audio/original/
 *   - Objective metrics manifest under regression/<label>-metrics.json (and public/regression-audio/)
 *   - Comparison report under regression/comparison.json when both baseline and current exist
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execSync } from 'node:child_process';
import { createDspBundle } from '../src/dsp/dsp-core.js';
import { FACTORY_PRESETS, createDefaultState, cloneState } from '../src/dsp/presets.js';
import { DEFAULT_PRNG_SEED, generateReferenceSignal } from '../src/dsp/fixtures.js';

const { Radix2FFT, SpectralProcessor } = createDspBundle();

const SAMPLE_RATE = 48000;
const DURATION_SEC = 2.0;
const BLOCK_SIZE = 128;

function getArg(flag: string, fallback: string): string {
  const prefix = `--${flag}=`;
  const found = process.argv.find((a) => a.startsWith(prefix));
  return found ? found.slice(prefix.length) : fallback;
}

function getSourceHash(): { dspCoreSha256: string; gitCommit: string | null } {
  const coreBuf = fs.readFileSync(path.resolve('src/dsp/dsp-core.js'));
  const dspCoreSha256 = crypto.createHash('sha256').update(coreBuf).digest('hex').slice(0, 16);
  let gitCommit: string | null = null;
  try {
    gitCommit = execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim();
  } catch {
    gitCommit = null;
  }
  return { dspCoreSha256, gitCommit };
}

function encodeStereoWav16(left: Float32Array, right: Float32Array, sampleRate: number): Buffer {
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
  buf.writeUInt32LE(16, 16); // PCM chunk size
  buf.writeUInt16LE(1, 20); // PCM format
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

function decodeStereoWav16(filePath: string): { left: Float32Array; right: Float32Array } {
  const buf = fs.readFileSync(filePath);
  const dataSize = buf.readUInt32LE(40);
  const numFrames = dataSize / 4;
  const left = new Float32Array(numFrames);
  const right = new Float32Array(numFrames);
  let offset = 44;
  for (let i = 0; i < numFrames; i++) {
    left[i] = buf.readInt16LE(offset) / 32767;
    right[i] = buf.readInt16LE(offset + 2) / 32767;
    offset += 4;
  }
  return { left, right };
}

interface RenderMetrics {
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

function computeAudioMetrics(left: Float32Array, right: Float32Array): RenderMetrics {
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

  // Spectral energy via Hann-windowed 2048-point FFTs stepped across signal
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

  // 1. Neutral pass-through
  cases.push({
    id: 'neutral-passthrough',
    name: 'Neutral Pass-Through (Bypass Total)',
    category: 'neutral',
    signalId: 'harmonicChords',
    state: buildIsolatedModuleState('neutral', {}, { dryWet: 0.5 }),
    expectedChangeNote: 'Inalterado (reconstrução neutra / Dry-Wet 50%)',
  });

  // 2. All 12 factory presets with matching deterministic input signals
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
      note: 'Estéreo sincronizado + fase/pitch determinísticos',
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

  for (const preset of FACTORY_PRESETS) {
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

  // 3. Isolated module configurations (all 11 modules)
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
      expectedChangeNote: 'Limiter radial C1 contínuo + gerenciamento de epoch',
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
      expectedChangeNote: 'Ordem de chamadas RNG estéreo sincronizada por frame',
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
      state: buildIsolatedModuleState('vocoder', {
        mode: 'classic',
        routing: 'mainMod',
        bands: 24,
        formantShift: 0,
        release: 0.035,
        sibilance: 0.35,
        mix: 1.0,
      }, { fftSize: 1024, overlap: 4 }),
      expectedChangeNote: 'CORREÇÃO ESPERADA: Baseline ficava mudo com modulador apenas em R; M1 usa energia Stereo Linked L+R',
    }
  );

  return cases;
}

function renderCase(rc: RenderCase) {
  const sig = generateReferenceSignal(rc.signalId, SAMPLE_RATE, DURATION_SEC, DEFAULT_PRNG_SEED);
  const scSig = rc.sidechainId
    ? generateReferenceSignal(rc.sidechainId, SAMPLE_RATE, DURATION_SEC, DEFAULT_PRNG_SEED + 77)
    : null;

  const totalSamples = sig.left.length;
  const outL = new Float32Array(totalSamples);
  const outR = new Float32Array(totalSamples);

  const engine = new SpectralProcessor(SAMPLE_RATE, rc.state.global);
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
    latencySamples: engine.latencySamples ?? (rc.state.global.fftSize - 1),
    fftSize: engine.fftSize,
    overlap: engine.overlap,
    windowType: engine.windowType,
    metrics: computeAudioMetrics(outL, outR),
  };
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
  if (caseId === 'mod-vocoder-stereo' || caseId.includes('vocoder') || caseId === 'preset-robot-giant-formants' || caseId === 'preset-daft-colono-classic' || caseId === 'preset-phase-swap-hybrid') {
    return 'Mudança Esperada por Correção de Bug (Sidechain/Vocoder Stereo Linked)';
  }
  if (caseId.includes('delay') || caseId === 'preset-dispersive-laser-delay' || caseId === 'preset-stereo-bin-prism') {
    return 'Mudança Esperada por Correção de Bug (Limiter C1 / Estéreo Sincronizado)';
  }
  if (caseId.includes('pan') || caseId.includes('warp') || caseId.includes('pitch') || caseId.includes('blur') || caseId.includes('drone') || caseId.includes('choir') || caseId.includes('bell') || caseId.includes('mirror')) {
    return 'Mudança Esperada por Correção de Bug / Continuidade de Fase e Estéreo';
  }
  if (Math.abs(rmsDeltaDb) < 1.5) {
    return 'Mudança de Suavização / Sincronização Estéreo';
  }
  return 'Investigação Necessária';
}

function main() {
  const label = getArg('label', 'current');
  const audioOutDir = path.resolve('public/regression-audio', label);
  const origOutDir = path.resolve('public/regression-audio/original');
  const regDir = path.resolve('regression');

  fs.mkdirSync(audioOutDir, { recursive: true });
  fs.mkdirSync(origOutDir, { recursive: true });
  fs.mkdirSync(regDir, { recursive: true });

  const { dspCoreSha256, gitCommit } = getSourceHash();
  const cases = buildRenderCases();
  const writtenOriginals = new Set<string>();

  const entries: any[] = [];

  for (const rc of cases) {
    const res = renderCase(rc);
    const wavRelPath = `regression-audio/${label}/${rc.id}.wav`;
    fs.writeFileSync(path.join(audioOutDir, `${rc.id}.wav`), encodeStereoWav16(res.outL, res.outR, SAMPLE_RATE));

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
      signalId: rc.signalId,
      signalDescription: res.sig.description,
      sidechainId: rc.sidechainId || null,
      wavPath: wavRelPath,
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

  const manifest = {
    label,
    generatedAt: new Date().toISOString(),
    prngSeed: DEFAULT_PRNG_SEED,
    sampleRate: SAMPLE_RATE,
    durationSec: DURATION_SEC,
    blockSize: BLOCK_SIZE,
    dspCoreSha256,
    gitCommit,
    totalCases: entries.length,
    cases: entries,
  };

  const manifestPath = path.join(regDir, `${label}-metrics.json`);
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  fs.writeFileSync(path.resolve('public/regression-audio', `${label}-metrics.json`), JSON.stringify(manifest, null, 2));

  console.log(`[render:regression] Captured "${label}" (${entries.length} cases, dsp-core sha256=${dspCoreSha256}) -> ${manifestPath}`);

  // Check if baseline exists and we are rendering current -> generate comparison report
  const baselinePath = path.join(regDir, 'baseline-metrics.json');
  if (label !== 'baseline' && fs.existsSync(baselinePath)) {
    const baseline = JSON.parse(fs.readFileSync(baselinePath, 'utf8'));
    const baseById = new Map<string, any>(baseline.cases.map((c: any) => [c.id, c]));
    const comparisons: any[] = [];

    for (const curr of entries) {
      const base = baseById.get(curr.id);
      if (!base) continue;

      const baseWavFile = path.resolve('public', base.wavPath);
      const currWavFile = path.resolve('public', curr.wavPath);
      let maxAbsDiff = 0;
      let diffRms = 0;
      let diffRmsDb = -120;

      if (fs.existsSync(baseWavFile) && fs.existsSync(currWavFile)) {
        const bBuf = decodeStereoWav16(baseWavFile);
        const cBuf = decodeStereoWav16(currWavFile);
        const len = Math.min(bBuf.left.length, cBuf.left.length);
        let sumSq = 0;
        for (let i = 0; i < len; i++) {
          const dL = cBuf.left[i] - bBuf.left[i];
          const dR = cBuf.right[i] - bBuf.right[i];
          const aL = Math.abs(dL);
          const aR = Math.abs(dR);
          if (aL > maxAbsDiff) maxAbsDiff = aL;
          if (aR > maxAbsDiff) maxAbsDiff = aR;
          sumSq += dL * dL + dR * dR;
        }
        diffRms = Math.sqrt(sumSq / (2 * len));
        diffRmsDb = diffRms > 1e-12 ? 20 * Math.log10(diffRms) : -120;
      }

      const rmsDeltaDb = Number((curr.metrics.rmsDb - base.metrics.rmsDb).toFixed(2));
      const peakDeltaDb =
        curr.metrics.peak > 1e-12 && base.metrics.peak > 1e-12
          ? Number((20 * Math.log10(curr.metrics.peak / base.metrics.peak)).toFixed(2))
          : 0;
      const classification = classifyDifference(curr.id, rmsDeltaDb, maxAbsDiff, diffRmsDb);

      comparisons.push({
        id: curr.id,
        name: curr.name,
        category: curr.category,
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
          maxAbsDiff: Number(maxAbsDiff.toFixed(6)),
          diffRms: Number(diffRms.toFixed(6)),
          diffRmsDb: Number(diffRmsDb.toFixed(2)),
        },
        classification,
        expectedChangeNote: curr.expectedChangeNote,
      });
    }

    const comparisonReport = {
      generatedAt: new Date().toISOString(),
      baselineSha256: baseline.dspCoreSha256,
      currentSha256: dspCoreSha256,
      baselineGeneratedAt: baseline.generatedAt,
      currentGeneratedAt: manifest.generatedAt,
      sampleRate: SAMPLE_RATE,
      durationSec: DURATION_SEC,
      prngSeed: DEFAULT_PRNG_SEED,
      totalCases: comparisons.length,
      cases: comparisons,
    };

    const compPath = path.join(regDir, 'comparison.json');
    fs.writeFileSync(compPath, JSON.stringify(comparisonReport, null, 2));
    fs.writeFileSync(path.resolve('public/regression-audio/comparison.json'), JSON.stringify(comparisonReport, null, 2));
    console.log(`[render:regression] Generated before/after comparison (${comparisons.length} cases) -> ${compPath}`);
  }
}

main();
