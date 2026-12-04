/**
 * Web Worker for Local Custom Audio Offline Rendering (M8.1 Part F).
 * Reuses SpectralProcessor via offline-renderer.js with zero duplicate DSP code.
 */

import { renderCaseCandidateOffline } from './offline-renderer.js';

const cancelledJobs = new Set();

self.addEventListener('message', (event) => {
  const msg = event.data;
  if (!msg || typeof msg !== 'object') return;

  if (msg.type === 'cancel') {
    if (msg.jobId) cancelledJobs.add(msg.jobId);
    return;
  }

  if (msg.type === 'render') {
    const { jobId, caseObj, candidates, left, right, sidechainLeft, sidechainRight, sampleRate } = msg;
    const results = [];
    const transferables = [];

    try {
      const totalCands = candidates.length;
      for (let i = 0; i < totalCands; i++) {
        if (cancelledJobs.has(jobId)) {
          self.postMessage({ type: 'cancelled', jobId });
          cancelledJobs.delete(jobId);
          return;
        }
        const cand = candidates[i];
        const rendered = renderCaseCandidateOffline({
          caseObj,
          candidate: cand,
          left,
          right,
          sidechainLeft: sidechainLeft || null,
          sidechainRight: sidechainRight || null,
          sampleRate,
          shouldCancel: () => cancelledJobs.has(jobId),
          onProgress: (candPct) => {
            const overall = Math.min(100, Math.round(((i + candPct / 100) / totalCands) * 100));
            self.postMessage({
              type: 'progress',
              jobId,
              candidateId: cand.id,
              candidateIndex: i,
              totalCandidates: totalCands,
              candidatePercent: candPct,
              overallPercent: overall,
            });
          },
        });

        if (rendered.cancelled) {
          self.postMessage({ type: 'cancelled', jobId });
          cancelledJobs.delete(jobId);
          return;
        }

        results.push({
          candidateId: rendered.candidateId,
          left: rendered.left,
          right: rendered.right,
          sampleRate: rendered.sampleRate,
          stft: rendered.stft,
          effectiveParams: rendered.effectiveParams,
          effectiveInternalPolicies: rendered.effectiveInternalPolicies,
          metrics: rendered.metrics,
        });
        transferables.push(rendered.left.buffer, rendered.right.buffer);
      }

      self.postMessage({ type: 'done', jobId, results }, transferables);
    } catch (err) {
      self.postMessage({
        type: 'error',
        jobId,
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      cancelledJobs.delete(jobId);
    }
  }
});
