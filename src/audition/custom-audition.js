/**
 * Custom Audio Audition Controller (M8.1 Part F).
 *
 * Allows the user to load their own WAV/FLAC/MP3/OGG recordings locally,
 * trim an excerpt (up to 20s), choose an evaluation case & candidates,
 * render via Web Worker (using SpectralProcessor), and compare Dry / A / B / C.
 */

import { MAX_CUSTOM_RENDER_SEC } from './offline-renderer.js';
import { generateReferenceSignal } from '../dsp/fixtures.js';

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
  }

  async decodeLocalFile(file) {
    if (!file) throw new Error('Nenhum arquivo selecionado');
    const ctx = this.getAudioContext();
    const arrayBuffer = await file.arrayBuffer();
    const audioBuffer = await ctx.decodeAudioData(arrayBuffer);
    return audioBuffer;
  }

  async loadMainAudioFile(file) {
    const audioBuffer = await this.decodeLocalFile(file);
    this.sourceFileName = file.name;
    this.sourceBuffer = audioBuffer;
    return {
      fileName: file.name,
      durationSec: audioBuffer.duration,
      sampleRate: audioBuffer.sampleRate,
      channels: audioBuffer.numberOfChannels,
    };
  }

  async loadSidechainAudioFile(file) {
    const audioBuffer = await this.decodeLocalFile(file);
    this.sidechainFileName = file.name;
    this.sidechainBuffer = audioBuffer;
    return {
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
    if (this.activeWorker) {
      try {
        this.activeWorker.postMessage({ type: 'cancel', jobId: this.activeJobId });
      } catch {
        // ignore
      }
      this.activeWorker.terminate();
      this.activeWorker = null;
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
      const worker = new Worker(new URL('./offline-render-worker.js', import.meta.url), { type: 'module' });
      this.activeWorker = worker;

      worker.addEventListener('message', (ev) => {
        const msg = ev.data;
        if (!msg || msg.jobId !== jobId) return;

        if (msg.type === 'progress') {
          this.onProgress(msg);
        } else if (msg.type === 'cancelled') {
          worker.terminate();
          if (this.activeWorker === worker) this.activeWorker = null;
          reject(new Error('Renderização cancelada.'));
        } else if (msg.type === 'error') {
          worker.terminate();
          if (this.activeWorker === worker) this.activeWorker = null;
          reject(new Error(msg.error || 'Erro no Web Worker'));
        } else if (msg.type === 'done') {
          worker.terminate();
          if (this.activeWorker === worker) this.activeWorker = null;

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
              effectiveParams: r.effectiveParams,
            })),
          ];

          resolve({
            caseObj: {
              ...caseObj,
              caseId: `custom::${caseObj.caseId}`,
              fixture: `custom:${this.sourceFileName || 'audio'}`,
              durationSec: excerpt.durationSec,
              candidates: selectedCandidates,
            },
            decodedEntries,
            results: msg.results,
          });
        }
      });

      worker.addEventListener('error', (err) => {
        worker.terminate();
        if (this.activeWorker === worker) this.activeWorker = null;
        reject(new Error(err.message || 'Falha no Web Worker de renderização'));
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
    });
  }
}
