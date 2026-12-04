/**
 * Deterministic M8.1 Musical Audition Asset Generator & Verifier.
 *
 * Usage:
 *   tsx scripts/render-m8-1-audition.ts
 *   tsx scripts/render-m8-1-audition.ts --verify-only
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

import { validateAuditionManifest } from '../src/audition/manifest-validator.js';
import { renderCaseCandidateOffline } from '../src/audition/offline-renderer.js';
import { computeActiveAudioMetrics, commonExportGain } from '../src/audition/loudness.js';
import { generateReferenceSignal, MUSICAL_FIXTURE_METADATA } from '../src/dsp/fixtures.js';

const MANIFEST_SRC = path.resolve('regression/m8-1-audition-manifest.json');
const PUBLIC_ROOT = path.resolve('public');
const OUT_REL_DIR = 'audition-m8-1';
const OUT_DIR = path.join(PUBLIC_ROOT, OUT_REL_DIR);
const GENERATED_MANIFEST_PATH = path.join(OUT_DIR, 'manifest.generated.json');

function sha256File(filePath: string): string {
  const buf = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16);
}

function computeDspCoreHash(): string {
  const dspRoot = path.resolve('src/dsp');
  const subdirs = ['core', 'modulation', 'modules', 'registry', 'resources', 'runtime'];
  const rels: string[] = [];
  if (fs.existsSync(path.join(dspRoot, 'dsp-core.js'))) rels.push('src/dsp/dsp-core.js');
  for (const sub of subdirs) {
    const dir = path.join(dspRoot, sub);
    if (!fs.existsSync(dir)) continue;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith('.js') && !entry.name.startsWith('_')) {
        rels.push(`src/dsp/${sub}/${entry.name}`);
      }
    }
  }
  rels.sort();
  const h = crypto.createHash('sha256');
  for (const rel of rels) {
    h.update(rel);
    h.update('\0');
    h.update(fs.readFileSync(path.resolve(rel)));
    h.update('\0');
  }
  return h.digest('hex').slice(0, 16);
}

function computeInputFingerprint(): string {
  const trackedInputs = [
    'regression/m8-1-audition-manifest.json',
    'src/dsp/fixtures.js',
    'src/dsp/core/audition-settings.js',
    'src/audition/manifest-validator.js',
    'src/audition/offline-renderer.js',
    'src/audition/loudness.js',
    'scripts/render-m8-1-audition.ts',
  ];
  const h = crypto.createHash('sha256');
  h.update(`dspCore:${computeDspCoreHash()}\0`);
  for (const rel of trackedInputs) {
    h.update(rel);
    h.update('\0');
    h.update(fs.readFileSync(path.resolve(rel)));
    h.update('\0');
  }
  return h.digest('hex').slice(0, 16);
}

function tryGitShortSha(): string {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { stdio: ['ignore', 'pipe', 'pipe'] }).toString('utf8').trim();
  } catch {
    return 'unknown';
  }
}

function writeStereoWavPcm16(filePath: string, left: Float32Array, right: Float32Array, sampleRate: number, gain = 1) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const numFrames = left.length;
  const numChannels = 2;
  const bytesPerSample = 2;
  const dataSize = numFrames * numChannels * bytesPerSample;
  const buf = Buffer.allocUnsafe(44 + dataSize);

  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(numChannels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * numChannels * bytesPerSample, 28);
  buf.writeUInt16LE(numChannels * bytesPerSample, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataSize, 40);

  let offset = 44;
  for (let i = 0; i < numFrames; i++) {
    const l = left[i] * gain;
    const r = right[i] * gain;
    if (!Number.isFinite(l) || !Number.isFinite(r) || Math.abs(l) > 1 || Math.abs(r) > 1) {
      throw new Error(`Non-finite or clipped PCM export: ${filePath}, sample ${i}`);
    }
    const il = l < 0 ? Math.round(l * 32768) : Math.round(l * 32767);
    const ir = r < 0 ? Math.round(r * 32768) : Math.round(r * 32767);
    buf.writeInt16LE(Math.max(-32768, Math.min(32767, il)), offset);
    buf.writeInt16LE(Math.max(-32768, Math.min(32767, ir)), offset + 2);
    offset += 4;
  }

  fs.writeFileSync(filePath, buf);
}

function verifyWavFile(filePath: string, expectedSha256?: string | null): boolean {
  if (!fs.existsSync(filePath)) return false;
  const stat = fs.statSync(filePath);
  if (stat.size < 44) return false;
  const buf = fs.readFileSync(filePath);
  if (buf.length < 44) return false;
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    return false;
  }

  let hasFmt = false;
  let hasData = false;
  let offset = 12;
  while (offset + 8 <= buf.length) {
    const chunkId = buf.toString('ascii', offset, offset + 4);
    const chunkSize = buf.readUInt32LE(offset + 4);
    const payloadStart = offset + 8;
    const payloadEnd = payloadStart + chunkSize;
    if (payloadEnd > buf.length) return false;

    if (chunkId === 'fmt ') {
      if (chunkSize < 16) return false;
      const audioFormat = buf.readUInt16LE(payloadStart);
      const numChannels = buf.readUInt16LE(payloadStart + 2);
      const sampleRate = buf.readUInt32LE(payloadStart + 4);
      const byteRate = buf.readUInt32LE(payloadStart + 8);
      const blockAlign = buf.readUInt16LE(payloadStart + 12);
      const bitsPerSample = buf.readUInt16LE(payloadStart + 14);
      if (audioFormat !== 1 || numChannels !== 2 || bitsPerSample !== 16 || sampleRate < 8000) {
        return false;
      }
      if (blockAlign !== 4 || byteRate !== sampleRate * 4) return false;
      hasFmt = true;
    } else if (chunkId === 'data') {
      if (chunkSize === 0 || chunkSize % 4 !== 0) return false;
      hasData = true;
    }

    offset = payloadEnd + (chunkSize & 1);
  }

  if (!hasFmt || !hasData) return false;
  if (expectedSha256) {
    const actualSha = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16);
    if (actualSha !== expectedSha256) return false;
  }
  return true;
}

function verifyGeneratedManifest(baseDir = PUBLIC_ROOT) {
  const manifestPath = path.join(baseDir, OUT_REL_DIR, 'manifest.generated.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Missing generated manifest: ${manifestPath}`);
  }
  const gen = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

  const currentDspSha = computeDspCoreHash();
  if (gen.dspCoreSha256 !== currentDspSha) {
    throw new Error(
      `Generated manifest dspCoreSha256 mismatch (expected ${currentDspSha}, got ${gen.dspCoreSha256}); run npm run render:m8-1`
    );
  }
  const currentFingerprint = computeInputFingerprint();
  if (gen.inputFingerprint !== currentFingerprint) {
    throw new Error(
      `Generated manifest inputFingerprint mismatch (expected ${currentFingerprint}, got ${gen.inputFingerprint}); run npm run render:m8-1`
    );
  }

  const expectedShaByRel = new Map<string, string>();
  const digestErrors: string[] = [];
  if (Array.isArray(gen.cases)) {
    for (const c of gen.cases) {
      if (!c || typeof c !== 'object') continue;
      if (typeof c.dryAudioPath === 'string') {
        if (typeof c.dryAudioSha256 !== 'string' || !c.dryAudioSha256) {
          digestErrors.push(`${c.caseId ?? 'unknown'}: missing dryAudioSha256`);
        } else {
          const prev = expectedShaByRel.get(c.dryAudioPath);
          if (prev && prev !== c.dryAudioSha256) {
            digestErrors.push(`${c.dryAudioPath}: conflicting dryAudioSha256 digests`);
          }
          expectedShaByRel.set(c.dryAudioPath, c.dryAudioSha256);
        }
      }
      if (Array.isArray(c.candidates)) {
        for (const cand of c.candidates) {
          if (!cand || typeof cand !== 'object') continue;
          if (typeof cand.audioPath === 'string') {
            if (typeof cand.audioSha256 !== 'string' || !cand.audioSha256) {
              digestErrors.push(`${c.caseId ?? 'unknown'}/${cand.id ?? 'unknown'}: missing audioSha256`);
            } else {
              const prev = expectedShaByRel.get(cand.audioPath);
              if (prev && prev !== cand.audioSha256) {
                digestErrors.push(`${cand.audioPath}: conflicting audioSha256 digests`);
              }
              expectedShaByRel.set(cand.audioPath, cand.audioSha256);
            }
          }
        }
      }
    }
  }
  if (digestErrors.length > 0) {
    throw new Error(`Generated manifest digest validation failed:\n${digestErrors.join('\n')}`);
  }

  const val = validateAuditionManifest(gen, {
    assetExists: (rel: string) => {
      if (rel.startsWith('/') || rel.includes('..')) return false;
      const expectedSha = expectedShaByRel.get(rel);
      if (!expectedSha) return false;
      return verifyWavFile(path.join(baseDir, rel), expectedSha);
    },
  });
  if (!val.valid) {
    throw new Error(`Generated manifest validation failed:\n${val.errors.join('\n')}`);
  }
  return { manifest: gen, coverage: val.coverage };
}

function main() {
  const verifyOnly = process.argv.includes('--verify-only');
  if (verifyOnly) {
    const { manifest, coverage } = verifyGeneratedManifest(PUBLIC_ROOT);
    console.log(
      `[verify:m8-1] PASS — ${coverage?.totalCases} cases, ${coverage?.coveredModules.length}/24 modules, ${coverage?.coveredRounds.length}/8 rounds (dspSha=${manifest.dspCoreSha256})`
    );
    return;
  }

  const tStart = performance.now();
  const srcManifest = JSON.parse(fs.readFileSync(MANIFEST_SRC, 'utf8'));
  const validation = validateAuditionManifest(srcManifest);
  if (!validation.valid) {
    console.error('[render:m8-1] STRICT MANIFEST VALIDATION FAILED:');
    for (const err of validation.errors) console.error('  -', err);
    process.exit(1);
  }

  // Clean previous generated M8.1 folder for deterministic output
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const dspCoreSha256 = computeDspCoreHash();
  const inputFingerprint = computeInputFingerprint();
  const sourceCommit = tryGitShortSha();

  const dryCache = new Map<string, { left: Float32Array; right: Float32Array; metrics: any }>();
  const dryExports = new Map<string, { relPath: string; sha256: string }>();
  const scCache = new Map<string, { left: Float32Array; right: Float32Array }>();

  let totalBytes = 0;
  let wavCount = 0;

  const generatedCases = [];
  for (let i = 0; i < srcManifest.cases.length; i++) {
    const c = srcManifest.cases[i];
    const sr = c.stft.sampleRate;
    const dryKey = `${c.fixture}_${c.durationSec}s_${sr}_${c.seed}`;
    let dryEntry = dryCache.get(dryKey);
    if (!dryEntry) {
      const sig = generateReferenceSignal(c.fixture, sr, c.durationSec, c.seed);
      dryEntry = {
        left: sig.left,
        right: sig.right,
        metrics: computeActiveAudioMetrics(sig.left, sig.right, sr),
      };
      dryCache.set(dryKey, dryEntry);
    }

    let scSig: { left: Float32Array; right: Float32Array } | null = null;
    if (c.sidechainFixture) {
      const scKey = `${c.sidechainFixture}_${c.durationSec}s_${sr}_${c.seed}`;
      scSig = scCache.get(scKey) || null;
      if (!scSig) {
        const genSc = generateReferenceSignal(c.sidechainFixture, sr, c.durationSec, c.seed);
        scSig = { left: genSc.left, right: genSc.right };
        scCache.set(scKey, scSig);
      }
    }

    const genCandidates = [];
    const rendered = [];
    for (const cand of c.candidates) {
      if (cand.stft?.sampleRate !== undefined && cand.stft.sampleRate !== sr) {
        throw new Error(`Candidate ${c.caseId}/${cand.id} sampleRate (${cand.stft.sampleRate}) does not match case sampleRate (${sr})`);
      }
      const res = renderCaseCandidateOffline({
        caseObj: c,
        candidate: cand,
        left: dryEntry.left,
        right: dryEntry.right,
        sidechainLeft: scSig ? scSig.left : null,
        sidechainRight: scSig ? scSig.right : null,
        sampleRate: sr,
      });
      if (res.cancelled || !res.left || !res.right) {
        throw new Error(`Unexpected cancellation rendering ${c.caseId}/${cand.id}`);
      }
      rendered.push({ cand, res });
    }
    const exportGain = commonExportGain([dryEntry.metrics.peakLinear, ...rendered.map(({ res }) => res.metrics.peakLinear)]);
    const exportGainDb = 20 * Math.log10(exportGain);
    const dryExportKey = `${dryKey}_g${exportGain.toPrecision(17)}`;
    let dryExport = dryExports.get(dryExportKey);
    if (!dryExport) {
      const dryRel = `${OUT_REL_DIR}/dry/${dryExportKey}.wav`;
      const dryAbs = path.join(PUBLIC_ROOT, dryRel);
      writeStereoWavPcm16(dryAbs, dryEntry.left, dryEntry.right, sr, exportGain);
      totalBytes += fs.statSync(dryAbs).size;
      wavCount++;
      dryExport = { relPath: dryRel, sha256: sha256File(dryAbs) };
      dryExports.set(dryExportKey, dryExport);
    }
    for (const { cand, res } of rendered) {
      const candRel = `${OUT_REL_DIR}/cases/${c.caseId}/${cand.id}.wav`;
      const candAbs = path.join(PUBLIC_ROOT, candRel);
      writeStereoWavPcm16(candAbs, res.left, res.right, res.sampleRate!, exportGain);
      totalBytes += fs.statSync(candAbs).size;
      wavCount++;

      genCandidates.push({
        ...cand,
        audioPath: candRel,
        audioSha256: sha256File(candAbs),
        initialEffectiveParams: res.initialEffectiveParams,
        initialEffectiveInternalPolicies: res.initialEffectiveInternalPolicies,
        effectiveParams: res.effectiveParams,
        effectiveInternalPolicies: res.effectiveInternalPolicies,
        metrics: res.metrics,
      });
    }

    generatedCases.push({
      ...c,
      fixtureMeta: (MUSICAL_FIXTURE_METADATA as any)[c.fixture] || { id: c.fixture, provenance: 'synthetic', license: 'CC0 / generated' },
      dryAudioPath: dryExport.relPath,
      dryAudioSha256: dryExport.sha256,
      dryMetrics: dryEntry.metrics,
      pcmExportGain: exportGain,
      pcmExportGainDb: exportGainDb,
      metricsLevelReference: 'unattenuated-render-before-pcm-export',
      candidates: genCandidates,
      humanEvaluation: { status: 'pending' },
    });
  }

  const generatedManifest = {
    schemaVersion: srcManifest.schemaVersion,
    manifestVersion: srcManifest.manifestVersion,
    generatedAt: new Date().toISOString(),
    sourceCommit,
    dspCoreSha256,
    inputFingerprint,
    algorithmRevision: srcManifest.algorithmRevision,
    note: srcManifest.note,
    humanEvaluation: { status: 'pending', listener: null, sessionDate: null, notes: null },
    rounds: srcManifest.rounds,
    cases: generatedCases,
  };

  fs.writeFileSync(GENERATED_MANIFEST_PATH, JSON.stringify(generatedManifest, null, 2));
  verifyGeneratedManifest(PUBLIC_ROOT);

  const elapsedSec = ((performance.now() - tStart) / 1000).toFixed(2);
  const mb = (totalBytes / (1024 * 1024)).toFixed(2);
  console.log(
    `[render:m8-1] PASS — Rendered ${wavCount} WAVs (${mb} MB) across ${generatedCases.length} cases (24 modules, 8 rounds) in ${elapsedSec}s`
  );
}

main();
