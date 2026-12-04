/**
 * Shared Deterministic Offline DSP Renderer (reuses SpectralProcessor directly).
 * Used identically by:
 * - Browser Web Worker (src/audition/offline-render-worker.js) for Custom Audio Audition
 * - Build/CLI asset generator (scripts/render-m8-1-audition.ts) for GitHub Pages WAVs
 * - Automated qualification tests (src/audition/m8-1-custom-render.test.ts)
 */

import { SpectralProcessor } from '../dsp/runtime/spectral-processor.js';
import { VALID_MODULE_IDS } from '../dsp/registry/parameter-schema.js';
import { analyzeChainResources } from '../dsp/resources/resource-model.js';
import { resolveCandidateModuleOverrides } from './manifest-validator.js';
import { computeActiveAudioMetrics } from './loudness.js';

export const MAX_CUSTOM_RENDER_SEC = 20;
export const OFFLINE_BLOCK_SIZE = 128;

function applyDeterministicSeed(proc, seed) {
  const s = (Number.isInteger(seed) && seed > 0 ? seed : 1337) >>> 0;
  const paramSeed = (s % 65534) + 1;
  for (const modId of VALID_MODULE_IDS) {
    if (modId === 'scrambler' || modId === 'granulator') continue;
    const st = proc.moduleStates[modId];
    if (!st || !st.persistent) continue;
    if ('rngState' in st.persistent) {
      st.persistent.rngState = (s ^ (modId.length * 2654435761)) >>> 0 || 1;
    }
  }
  if (proc.effectiveParams.scrambler) {
    proc.setModuleParam('scrambler', 'seed', paramSeed);
  }
  if (proc.effectiveParams.granulator) {
    proc.setModuleParam('granulator', 'seed', paramSeed);
  }
}

function dispatchTemporalEvent(proc, ev) {
  if (!ev || typeof ev !== 'object') return;
  switch (ev.type) {
    case 'looperCommand':
      proc.sendLooperCommand(ev.command);
      break;
    case 'selectiveFreezeCapture':
      proc.triggerSelectiveFreezeCapture();
      break;
    case 'scramblerReseed':
      proc.reseedScrambler();
      break;
    case 'granulatorHold':
      proc.setModuleParam('granulator', 'holdHistory', Boolean(ev.hold));
      break;
    case 'paramChange':
      proc.setModuleParam(ev.moduleId, ev.key, ev.value);
      break;
    case 'memoryCapture': {
      const slotId = ev.slotId || 'M1';
      const capturePoint = ev.source ?? 'inputA';
      if (!['inputA', 'inputB', 'output'].includes(capturePoint)) {
        throw new Error(`Unsupported memoryCapture source "${String(capturePoint)}"`);
      }
      if (typeof proc.requestMemoryCapture !== 'function') {
        throw new Error('SpectralProcessor.requestMemoryCapture is unavailable for memoryCapture event');
      }
      const ok = proc.requestMemoryCapture(slotId, { capturePoint });
      if (!ok) {
        throw new Error(`memoryCapture failed for slot "${slotId}" (source="${capturePoint}")`);
      }
      break;
    }
    default:
      break;
  }
}

function computePercentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)));
  return sorted[idx];
}

/**
 * @param {object} opts
 * @param {any} opts.caseObj
 * @param {any} opts.candidate
 * @param {Float32Array} opts.left
 * @param {Float32Array} opts.right
 * @param {Float32Array|null} [opts.sidechainLeft]
 * @param {Float32Array|null} [opts.sidechainRight]
 * @param {number} [opts.sampleRate]
 * @param {((pct: number) => void)|null} [opts.onProgress]
 * @param {(() => boolean)|null} [opts.shouldCancel]
 */
export function renderCaseCandidateOffline({
  caseObj,
  candidate,
  left,
  right,
  sidechainLeft = null,
  sidechainRight = null,
  sampleRate = 48000,
  onProgress = null,
  shouldCancel = null,
}) {
  const stft = {
    sampleRate,
    fftSize: candidate.stft?.fftSize || caseObj.stft?.fftSize || 2048,
    overlap: candidate.stft?.overlap || caseObj.stft?.overlap || 4,
    windowType: candidate.stft?.windowType ?? caseObj.stft?.windowType ?? 'hann',
  };

  const proc = new SpectralProcessor(stft.sampleRate, {
    fftSize: stft.fftSize,
    overlap: stft.overlap,
    windowType: stft.windowType,
    masterLimiterEnabled: false,
    paramSmoothingEnabled: false,
  });

  // Bypass all modules first so only the target module / chain is active
  for (const modId of VALID_MODULE_IDS) {
    proc.setModuleParam(modId, 'bypass', true);
  }
  if (Array.isArray(caseObj.chain) && caseObj.chain.length > 0) {
    const rest = VALID_MODULE_IDS.filter((id) => !caseObj.chain.includes(id));
    proc.setChainOrder([...caseObj.chain, ...rest]);
  }

  const { errors, overrides, internalPolicies, activeModuleIds } = resolveCandidateModuleOverrides(caseObj, candidate);
  if (errors.length > 0) {
    throw new Error(`Invalid candidate "${candidate.id}": ${errors.join('; ')}`);
  }

  const seed = candidate.seed ?? caseObj.seed ?? 1337;
  applyDeterministicSeed(proc, seed);

  for (const [modId, modParams] of Object.entries(overrides)) {
    for (const [key, val] of Object.entries(modParams)) {
      const ok = proc.setModuleParam(modId, key, val);
      if (!ok) {
        throw new Error(`SpectralProcessor rejected "${modId}.${key}"=${JSON.stringify(val)}`);
      }
    }
  }

  for (const [modId, polObj] of Object.entries(internalPolicies)) {
    const st = proc.moduleStates[modId];
    if (st && st.persistent) {
      for (const [pk, pv] of Object.entries(polObj)) {
        st.persistent[pk] = pv;
      }
    }
  }
  if (overrides.scrambler || proc.effectiveParams.scrambler) {
    proc.resetModuleState?.('scrambler');
  }
  if (overrides.granulator || proc.effectiveParams.granulator) {
    proc.resetModuleState?.('granulator');
  }

  const snapshotEffective = () => {
    const params = {};
    const policies = {};
    for (const modId of new Set([...activeModuleIds, ...Object.keys(overrides)])) {
      params[modId] = structuredClone(proc.effectiveParams[modId]);
      if (modId === 'granulator' && proc.moduleStates.granulator?.persistent) {
        policies.granulator = { normStrategy: proc.moduleStates.granulator.persistent.normStrategy };
      }
      if (modId === 'smear' && proc.moduleStates.smear?.persistent) {
        policies.smear = { energyPolicy: proc.moduleStates.smear.persistent.energyPolicy };
      }
    }
    return { params, policies };
  };
  const initialSnapshot = snapshotEffective();

  proc.transport.setBpm(120);
  proc.transport.start();

  const totalSamples = left.length;
  const outL = new Float32Array(totalSamples);
  const outR = new Float32Array(totalSamples);
  const bOutL = new Float32Array(OFFLINE_BLOCK_SIZE);
  const bOutR = new Float32Array(OFFLINE_BLOCK_SIZE);

  const rawEvents = (candidate.events ?? caseObj.events ?? [])
    .map((ev, idx) => ({
      ...ev,
      idx,
      samplePos: Math.max(0, Math.min(totalSamples - 1, Math.round((ev.timeSec || 0) * stft.sampleRate))),
    }))
    .sort((a, b) => (a.samplePos - b.samplePos) || (a.idx - b.idx));

  let evIdx = 0;
  const blockTimesMs = [];
  const totalBlocks = Math.ceil(totalSamples / OFFLINE_BLOCK_SIZE);
  let blockIndex = 0;

  for (let pos = 0; pos < totalSamples; pos += OFFLINE_BLOCK_SIZE) {
    if (shouldCancel && shouldCancel()) {
      return { cancelled: true, candidateId: candidate.id };
    }

    const blockEnd = Math.min(totalSamples, pos + OFFLINE_BLOCK_SIZE);
    let cursor = pos;
    while (cursor < blockEnd) {
      while (evIdx < rawEvents.length && rawEvents[evIdx].samplePos <= cursor) {
        dispatchTemporalEvent(proc, rawEvents[evIdx]);
        evIdx++;
      }
      const nextEvSample = evIdx < rawEvents.length ? rawEvents[evIdx].samplePos : blockEnd;
      const segEnd = Math.min(blockEnd, nextEvSample);
      const segLen = segEnd - cursor;
      const inPair = [left.subarray(cursor, segEnd), right.subarray(cursor, segEnd)];
      const scPair = sidechainLeft
        ? [sidechainLeft.subarray(cursor, segEnd), (sidechainRight || sidechainLeft).subarray(cursor, segEnd)]
        : null;

      const t0 = performance.now();
      proc.processBlock(inPair, [bOutL.subarray(0, segLen), bOutR.subarray(0, segLen)], scPair);
      const dt = performance.now() - t0;
      blockTimesMs.push(dt);

      outL.set(bOutL.subarray(0, segLen), cursor);
      outR.set(bOutR.subarray(0, segLen), cursor);
      cursor = segEnd;
    }

    blockIndex++;
    if (onProgress && (blockIndex % 48 === 0 || blockEnd >= totalSamples)) {
      onProgress(Math.min(100, Math.round((blockIndex / totalBlocks) * 100)));
    }
  }

  if (evIdx < rawEvents.length) {
    throw new Error(`Undispatched temporal events remaining (${rawEvents.length - evIdx})`);
  }

  const finalSnapshot = snapshotEffective();
  const effectiveParams = finalSnapshot.params;
  const effectiveInternalPolicies = finalSnapshot.policies;

  const audioMetrics = computeActiveAudioMetrics(outL, outR, stft.sampleRate);
  const resReport = analyzeChainResources(
    { sampleRate: stft.sampleRate, fftSize: stft.fftSize, overlap: stft.overlap, windowType: stft.windowType },
    { global: stft, chainOrder: proc.chainOrder, modules: proc.params },
    { processor: proc }
  );

  const sortedTimes = blockTimesMs.slice().sort((a, b) => a - b);
  const meanProcessingMs = blockTimesMs.reduce((a, b) => a + b, 0) / Math.max(1, blockTimesMs.length);
  const p95ProcessingMs = computePercentile(sortedTimes, 0.95);
  const p99ProcessingMs = computePercentile(sortedTimes, 0.99);

  return {
    cancelled: false,
    candidateId: candidate.id,
    left: outL,
    right: outR,
    sampleRate: stft.sampleRate,
    stft,
    initialEffectiveParams: initialSnapshot.params,
    initialEffectiveInternalPolicies: initialSnapshot.policies,
    effectiveParams,
    effectiveInternalPolicies,
    metrics: {
      ...audioMetrics,
      latencySamples: proc.latencySamples,
      latencyMs: (proc.latencySamples / stft.sampleRate) * 1000,
      hopSamples: Math.round(stft.fftSize / stft.overlap),
      framesPerSec: stft.sampleRate / (stft.fftSize / stft.overlap),
      memoryAllocatedBytes: resReport.memory.runtimeAllocatedBytes,
      memoryProjectedBytes: resReport.memory.projectedTotalBytes,
      meanProcessingMs,
      p95ProcessingMs,
      p99ProcessingMs,
    },
  };
}
