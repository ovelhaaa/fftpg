/**
 * Web Worker for Local Custom Audio Offline Rendering (M8.1 Part F).
 * Reuses SpectralProcessor via offline-renderer.js with zero duplicate DSP code.
 * Cancellation terminates the worker directly from CustomAuditionController.
 */

import { renderCaseCandidateOffline } from './offline-renderer.js';

self.addEventListener('message', (event) => {
  const msg = event.data;
  if (!msg || typeof msg !== 'object') return;

  if (msg.type === 'render') {
    const { jobId, caseObj, candidates, left, right, sidechainLeft, sidechainRight, sampleRate } = msg;
    const results = [];
    const transferables = [];

    try {
      const totalCands = candidates.length;
      for (let i = 0; i < totalCands; i++) {
        const cand = candidates[i];
        const rendered = renderCaseCandidateOffline({
          caseObj,
          candidate: cand,
          left,
          right,
          sidechainLeft: sidechainLeft || null,
          sidechainRight: sidechainRight || null,
          sampleRate,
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

        results.push({
          candidateId: rendered.candidateId,
          left: rendered.left,
          right: rendered.right,
          sampleRate: rendered.sampleRate,
          stft: rendered.stft,
          initialEffectiveParams: rendered.initialEffectiveParams,
          initialEffectiveInternalPolicies: rendered.initialEffectiveInternalPolicies,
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
    }
  }
});
