/**
 * Custom Audio Audition Controller (M8.1 Part F).
 *
 * Allows the user to load their own WAV/FLAC/MP3/OGG recordings locally,
 * trim an excerpt (up to 20s), choose an evaluation case & candidates,
 * render via Web Worker (using SpectralProcessor), and compare Dry / A / B / C.
 */

import { MAX_CUSTOM_RENDER_SEC } from './offline-renderer.js';
import { generateReferenceSignal } from '../dsp/fixtures.js';

// Hash only local decoded samples and metadata; no network or file upload.
export async function hashAuditionContent(metadata, arrays = []) {
  const header = new TextEncoder().encode(JSON.stringify(metadata));
  const bytes = new Uint8Array(4 + header.length + arrays.reduce((n, a) => n + a.byteLength, 0));
  new DataView(bytes.buffer).setUint32(0, header.length, true);
  bytes.set(header, 4);
  let offset = 4 + header.length;
  for (const a of arrays) {
    bytes.set(new Uint8Array(a.buffer, a.byteOffset, a.byteLength), offset);
    offset += a.byteLength;
  }
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

export class CustomAuditionController {
  constructor(options = {}) {
    this.getAudioContext = options.getAudioContext;
    this.onProgress = options.onProgress || (() => {});
    this.onStatus = options.onStatus || (() => {});

    this.sourceFileName = null;
    this.sourceBuffer = null; // decoded AudioBuffer
    this.sidechainFileName = null;
    this.sidechainBuffer = null;

    this.activeWorker = null;
    this.activeJobId = 0;
    this.activeJobFinish = null;
    this.mainLoadGen = 0;
    this.sidechainLoadGen = 0;
    this.createWorker = options.createWorker || (() => new Worker(new URL('./offline-render-worker.js', import.meta.url), { type: 'module' }));
  }

  async decodeLocalFile(file) {
    if (!file) throw new Error('Nenhum arquivo selecionado');
    const ctx = this.getAudioContext();
    const arrayBuffer = await file.arrayBuffer();
    const audioBuffer = await ctx.decodeAudioData(arrayBuffer);
    return audioBuffer;
  }

  async loadMainAudioFile(file) {
    const gen = ++this.mainLoadGen;
    const audioBuffer = await this.decodeLocalFile(file);
    if (gen !== this.mainLoadGen) {
      return { superseded: true };
    }
    this.sourceFileName = file.name;
    this.sourceBuffer = audioBuffer;
    return {
      superseded: false,
      fileName: file.name,
      durationSec: audioBuffer.duration,
      sampleRate: audioBuffer.sampleRate,
      channels: audioBuffer.numberOfChannels,
    };
  }

  async loadSidechainAudioFile(file) {
    const gen = ++this.sidechainLoadGen;
    const audioBuffer = await this.decodeLocalFile(file);
    if (gen !== this.sidechainLoadGen) {
      return { superseded: true };
    }
    this.sidechainFileName = file.name;
    this.sidechainBuffer = audioBuffer;
    return {
      superseded: false,
      fileName: file.name,
      durationSec: audioBuffer.duration,
      sampleRate: audioBuffer.sampleRate,
      channels: audioBuffer.numberOfChannels,
    };
  }

  /**
   * Checks explicit preparation requirements for cases needing Input B, Looper capture, or events.
   */
  getPreparationStatus(caseObj) {
    if (!caseObj) return { ready: false, warnings: ['Selecione um caso de avaliação.'], needsSidechain: false };
    const warnings = [];
    const needsSidechain = Boolean(caseObj.sidechainFixture);
    const hasLooper = caseObj.module === 'looper' || (Array.isArray(caseObj.chain) && caseObj.chain.includes('looper'));
    const hasFreezeCapture = Array.isArray(caseObj.events) && caseObj.events.some((e) => e.type === 'selectiveFreezeCapture');

    if (!this.sourceBuffer) {
      warnings.push('Carregue um arquivo de áudio (WAV, FLAC, MP3, OGG) para iniciar.');
    }
    if (needsSidechain && !this.sidechainBuffer) {
      warnings.push(
        `Este caso (${caseObj.module || caseObj.chain?.join('+')}) usa Entrada B / Sidechain (${caseObj.sidechainFixture}). Sem arquivo B próprio, será utilizado o fixture sintético "${caseObj.sidechainFixture}".`
      );
    }
    if (hasLooper) {
      warnings.push('Caso de Looper: o trecho selecionado será gravado automaticamente a partir de 0.2s e reproduzido em seguida.');
    }
    if (hasFreezeCapture) {
      warnings.push('Caso de Selective Freeze: capturas automáticas ocorrerão nos instantes configurados no caso.');
    }

    return {
      ready: Boolean(this.sourceBuffer),
      needsSidechain,
      hasCustomSidechain: Boolean(this.sidechainBuffer),
      warnings,
    };
  }

  extractExcerpt(audioBuffer, startSec, endSec) {
    const sr = audioBuffer.sampleRate;
    const s = Math.max(0, Math.min(audioBuffer.duration - 0.1, startSec));
    const cappedEnd = Math.min(audioBuffer.duration, Math.max(s + 0.5, Math.min(endSec, s + MAX_CUSTOM_RENDER_SEC)));
    const startSample = Math.floor(s * sr);
    const numSamples = Math.max(256, Math.floor((cappedEnd - s) * sr));
    const ch0 = audioBuffer.getChannelData(0);
    const ch1 = audioBuffer.numberOfChannels > 1 ? audioBuffer.getChannelData(1) : ch0;

    const left = new Float32Array(numSamples);
    const right = new Float32Array(numSamples);
    left.set(ch0.subarray(startSample, startSample + numSamples));
    right.set(ch1.subarray(startSample, startSample + numSamples));
    return { left, right, sampleRate: sr, durationSec: numSamples / sr, startSec: s, endSec: s + numSamples / sr };
  }

  cancelRender() {
    if (this.activeJobFinish) {
      this.activeJobFinish(new Error('Renderização cancelada pelo usuário.'));
      this.onStatus('Renderização cancelada pelo usuário.');
      return true;
    }
    return false;
  }

  renderComparison({ caseObj, candidateIds, startSec = 0, endSec = 10 }) {
    if (!this.sourceBuffer) {
      return Promise.reject(new Error('Nenhum arquivo de áudio carregado para Custom Audition.'));
    }
    if (!caseObj || !Array.isArray(candidateIds) || candidateIds.length === 0) {
      return Promise.reject(new Error('Selecione pelo menos um candidato para renderizar.'));
    }

    this.cancelRender();
    const jobId = ++this.activeJobId;
    const sourceFileName = this.sourceFileName;
    const excerpt = this.extractExcerpt(this.sourceBuffer, startSec, endSec);
    const selectedCandidates = caseObj.candidates.filter((c) => candidateIds.includes(c.id));
    if (selectedCandidates.length === 0) {
      return Promise.reject(new Error('Nenhum candidato válido selecionado.'));
    }

    let scLeft = null;
    let scRight = null;
    if (caseObj.sidechainFixture) {
      if (this.sidechainBuffer) {
        const scEx = this.extractExcerpt(this.sidechainBuffer, 0, excerpt.durationSec);
        scLeft = new Float32Array(excerpt.left.length);
        scRight = new Float32Array(excerpt.right.length);
        scLeft.set(scEx.left.subarray(0, Math.min(scEx.left.length, scLeft.length)));
        scRight.set(scEx.right.subarray(0, Math.min(scEx.right.length, scRight.length)));
      } else {
        const scGen = generateReferenceSignal(caseObj.sidechainFixture, excerpt.sampleRate, excerpt.durationSec, caseObj.seed || 1337);
        scLeft = scGen.left.subarray(0, excerpt.left.length);
        scRight = scGen.right.subarray(0, excerpt.right.length);
      }
    }

    return new Promise((resolve, reject) => {
      const worker = this.createWorker();
      this.activeWorker = worker;
      let settled = false;
      const finish = (error, value = undefined) => {
        if (settled) return;
        settled = true;
        worker.terminate();
        if (this.activeWorker === worker) {
          this.activeWorker = null;
          this.activeJobFinish = null;
        }
        if (error) reject(error);
        else resolve(value);
      };
      this.activeJobFinish = finish;
      worker.addEventListener('message', async (ev) => {
        const msg = ev.data;
        if (settled || !msg || msg.jobId !== jobId) return;
        try {

        if (msg.type === 'progress') {
          this.onProgress(msg);
        } else if (msg.type === 'cancelled') {
          finish(new Error('Renderização cancelada.'));
        } else if (msg.type === 'error') {
          finish(new Error(msg.error || 'Erro no Web Worker'));
        } else if (msg.type === 'done') {
          const ctx = this.getAudioContext();
          const makeAudioBuffer = (l, r, sr) => {
            const ab = ctx.createBuffer(2, l.length, sr);
            ab.copyToChannel(l, 0);
            ab.copyToChannel(r, 1);
            return ab;
          };

          const dryBuf = makeAudioBuffer(excerpt.left, excerpt.right, excerpt.sampleRate);
          const decodedEntries = [
            { id: 'dry', audioBuffer: dryBuf },
            ...msg.results.map((r) => ({
              id: r.candidateId,
              audioBuffer: makeAudioBuffer(r.left, r.right, r.sampleRate),
              metrics: r.metrics,
              initialEffectiveParams: r.initialEffectiveParams,
              initialEffectiveInternalPolicies: r.initialEffectiveInternalPolicies,
              effectiveParams: r.effectiveParams,
            })),
          ];

          const excerptMeta = { sampleRate: excerpt.sampleRate, startSec: excerpt.startSec, endSec: excerpt.endSec };
          const dryHash = await hashAuditionContent(excerptMeta, [excerpt.left, excerpt.right]);
          const sidechainHash = scLeft && scRight
            ? await hashAuditionContent({ sampleRate: excerpt.sampleRate }, [scLeft, scRight]) : null;
          const actualCandidates = await Promise.all(msg.results.map(async r => {
            const original = selectedCandidates.find(c => c.id === r.candidateId);
            const { audioPath, audioSha256, metrics, effectiveParams, effectiveInternalPolicies, ...candidate } = original;
            return {
              ...candidate, stft: r.stft, effectiveParams: r.effectiveParams,
              effectiveInternalPolicies: r.effectiveInternalPolicies, metrics: r.metrics,
              audioSha256: await hashAuditionContent({ sampleRate: r.sampleRate }, [r.left, r.right]),
            };
          }));
          const sessionHash = await hashAuditionContent({
            caseId: caseObj.caseId, dryHash, sidechainHash, excerptMeta,
            candidates: actualCandidates.map(c => ({
              id: c.id, stft: c.stft, effectiveParams: c.effectiveParams,
              effectiveInternalPolicies: c.effectiveInternalPolicies, audioSha256: c.audioSha256,
              seed: c.seed ?? caseObj.seed, events: c.events ?? caseObj.events ?? [],
            })),
          });
          if (settled) return;
          const { dryAudioPath, dryAudioSha256, dryMetrics, ...caseMetadata } = caseObj;
          finish(null, {
            caseObj: {
              ...caseMetadata, caseId: `custom::${caseObj.caseId}::${sessionHash}`,
              fixture: `custom:${sourceFileName || 'audio'}`,
              stft: { ...caseObj.stft, sampleRate: excerpt.sampleRate },
              durationSec: excerpt.durationSec, dryAudioSha256: dryHash,
              customSource: { ...excerptMeta, dryHash, sidechainHash, sessionHash },
              candidates: actualCandidates,
            },
            decodedEntries,
            results: msg.results,
          });
        }
        } catch (err) {
          finish(err instanceof Error ? err : new Error(String(err)));
        }
      });

      worker.addEventListener('error', (err) => {
        finish(new Error(err.message || 'Falha no Web Worker de renderização'));
      });

      const leftCopy = excerpt.left.slice();
      const rightCopy = excerpt.right.slice();
      const transfer = [leftCopy.buffer, rightCopy.buffer];
      let scLCopy = null;
      let scRCopy = null;
      if (scLeft && scRight) {
        scLCopy = scLeft.slice();
        scRCopy = scRight.slice();
        transfer.push(scLCopy.buffer, scRCopy.buffer);
      }

      try {
      worker.postMessage(
        {
          type: 'render',
          jobId,
          caseObj,
          candidates: selectedCandidates,
          left: leftCopy,
          right: rightCopy,
          sidechainLeft: scLCopy,
          sidechainRight: scRCopy,
          sampleRate: excerpt.sampleRate,
        },
        transfer
      );
      } catch (err) {
        finish(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }
}
