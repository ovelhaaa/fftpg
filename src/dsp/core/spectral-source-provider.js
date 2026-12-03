/**
 * Spectral Source Provider — Unified Zero-Allocation Source Resolution (M4 Part D, M5 stereo integrity)
 *
 * Resolves independent spectral sources per module ('liveB', 'M1'..'M8') into
 * a caller-owned pre-allocated descriptor without allocating objects per frame.
 *
 * Strict integrity guarantees (M4 Sec 20 & Sec 23, M5 Sec 6):
 * - Never fabricates phase=0 for magnitude-only or envelope-only memories.
 * - Explicitly reports `hasPhase`, `hasInstantFreq`, `available`, `valid`, `silent`, `revision`.
 * - Exposes true independent stereo channels (`magnitudeR`, `phaseR`, `instantaneousFrequencyR`)
 *   when `channels === 2`, and mirrors mono references cleanly when `channels === 1`.
 */

import { MEMORY_SLOT_IDS } from './spectral-memory-bank.js';

export const SPECTRAL_SOURCE_IDS = Object.freeze(['liveB', ...MEMORY_SLOT_IDS, 'memSeq', 'loopOut']);

/**
 * Allocates a reusable source descriptor once during module prepare().
 */
export function createSpectralSourceDescriptor() {
  return {
    sourceId: 'liveB',
    sourceIdentity: 'liveB',
    isLiveSidechain: true,
    available: false,
    valid: false,
    silent: true,
    revision: 0,
    contentRevision: 0,
    transitionProgress: 1.0,
    transitioning: false,
    phaseCompatible: false,
    representation: 'complex',
    channels: 1,
    hasPhase: false,
    hasInstantFreq: false,
    magnitude: null,
    magnitudeR: null,
    phase: null,
    phaseR: null,
    instantaneousFrequency: null,
    instantaneousFrequencyR: null,
  };
}

/**
 * Populates `outDesc` in-place with the resolved spectral source for `sourceId`.
 * Strictly zero heap allocations.
 */
export function resolveSpectralSource(sourceId, frame, memoryBank, outDesc, memorySequencer = null) {
  const id = typeof sourceId === 'string' ? sourceId : 'liveB';
  outDesc.sourceId = id;

  if (id === 'memSeq') {
    outDesc.isLiveSidechain = false;
    const seqDesc =
      (memorySequencer && memorySequencer.outputDescriptor) ||
      (frame && frame.memorySequencerDescriptor) ||
      null;
    outDesc.sourceIdentity = seqDesc && seqDesc.sourceIdentity ? seqDesc.sourceIdentity : 'memSeq:none';
    outDesc.contentRevision = seqDesc ? (seqDesc.contentRevision ?? seqDesc.revision ?? 0) : 0;
    outDesc.transitionProgress = seqDesc && seqDesc.transitionProgress !== undefined ? seqDesc.transitionProgress : 1.0;
    outDesc.transitioning = Boolean(seqDesc && seqDesc.transitioning);
    outDesc.phaseCompatible = Boolean(seqDesc && seqDesc.phaseCompatible);
    if (!seqDesc || !seqDesc.valid) {
      outDesc.available = false;
      outDesc.valid = false;
      outDesc.silent = true;
      outDesc.revision = seqDesc ? seqDesc.revision : 0;
      outDesc.representation = seqDesc ? seqDesc.representation : 'magnitude';
      outDesc.channels = 1;
      outDesc.hasPhase = false;
      outDesc.hasInstantFreq = false;
      outDesc.magnitude = null;
      outDesc.magnitudeR = null;
      outDesc.phase = null;
      outDesc.phaseR = null;
      outDesc.instantaneousFrequency = null;
      outDesc.instantaneousFrequencyR = null;
      return outDesc;
    }
    outDesc.available = seqDesc.available;
    outDesc.valid = seqDesc.valid;
    outDesc.silent = seqDesc.silent;
    outDesc.revision = seqDesc.revision;
    outDesc.representation = seqDesc.representation;
    outDesc.channels = seqDesc.channels;
    outDesc.hasPhase = seqDesc.hasPhase;
    outDesc.hasInstantFreq = seqDesc.hasInstantFreq;
    outDesc.magnitude = seqDesc.magnitude;
    outDesc.magnitudeR = seqDesc.magnitudeR;
    outDesc.phase = seqDesc.phase;
    outDesc.phaseR = seqDesc.phaseR;
    outDesc.instantaneousFrequency = seqDesc.instantaneousFrequency;
    outDesc.instantaneousFrequencyR = seqDesc.instantaneousFrequencyR;
    return outDesc;
  }

  if (id === 'loopOut') {
    outDesc.isLiveSidechain = false;
    const loopDesc = (frame && frame.looperOutputDescriptor) || null;
    outDesc.sourceIdentity = loopDesc && loopDesc.sourceIdentity ? loopDesc.sourceIdentity : 'loopOut:empty';
    outDesc.contentRevision = loopDesc ? (loopDesc.contentRevision ?? loopDesc.revision ?? 0) : 0;
    outDesc.transitionProgress = 1.0;
    outDesc.transitioning = false;
    outDesc.phaseCompatible = Boolean(loopDesc && loopDesc.phaseCompatible);
    if (!loopDesc || !loopDesc.valid) {
      outDesc.available = false;
      outDesc.valid = false;
      outDesc.silent = true;
      outDesc.revision = loopDesc ? (loopDesc.revision || 0) : 0;
      outDesc.representation = loopDesc ? loopDesc.representation : 'complex';
      outDesc.channels = 2;
      outDesc.hasPhase = false;
      outDesc.hasInstantFreq = false;
      outDesc.magnitude = null;
      outDesc.magnitudeR = null;
      outDesc.phase = null;
      outDesc.phaseR = null;
      outDesc.instantaneousFrequency = null;
      outDesc.instantaneousFrequencyR = null;
      return outDesc;
    }
    outDesc.available = Boolean(loopDesc.available);
    outDesc.valid = Boolean(loopDesc.valid);
    outDesc.silent = Boolean(loopDesc.silent);
    outDesc.revision = loopDesc.revision || 0;
    outDesc.representation = loopDesc.representation || 'complex';
    outDesc.channels = loopDesc.channels || 2;
    outDesc.hasPhase = Boolean(loopDesc.hasPhase);
    outDesc.hasInstantFreq = Boolean(loopDesc.hasInstantFreq);
    outDesc.magnitude = loopDesc.magnitude;
    outDesc.magnitudeR = loopDesc.magnitudeR || loopDesc.magnitude;
    outDesc.phase = loopDesc.phase;
    outDesc.phaseR = loopDesc.phaseR || loopDesc.phase;
    outDesc.instantaneousFrequency = loopDesc.instantaneousFrequency || null;
    outDesc.instantaneousFrequencyR = loopDesc.instantaneousFrequencyR || null;
    return outDesc;
  }

  outDesc.sourceIdentity = id;
  outDesc.transitionProgress = 1.0;
  outDesc.transitioning = false;

  if (id === 'liveB') {
    const sc = frame && frame.sidechain;
    outDesc.isLiveSidechain = true;
    outDesc.available = Boolean(sc && sc.connected);
    outDesc.valid = Boolean(sc && sc.connected && sc.valid);
    outDesc.silent = Boolean(!sc || sc.silent);
    outDesc.revision = sc ? sc.frameIndex : -1;
    outDesc.contentRevision = outDesc.revision;
    outDesc.phaseCompatible = Boolean(sc && sc.valid);
    outDesc.representation = 'complex';
    outDesc.channels = 1;
    outDesc.hasPhase = Boolean(sc && sc.valid);
    outDesc.hasInstantFreq = false;
    outDesc.magnitude = sc ? sc.mag : null;
    outDesc.magnitudeR = sc ? sc.mag : null;
    outDesc.phase = sc ? sc.phase : null;
    outDesc.phaseR = sc ? sc.phase : null;
    outDesc.instantaneousFrequency = null;
    outDesc.instantaneousFrequencyR = null;
    return outDesc;
  }

  outDesc.isLiveSidechain = false;
  const slot = memoryBank ? memoryBank.getSlot(id) : null;
  if (!slot || !slot.occupied || !slot.valid) {
    outDesc.available = false;
    outDesc.valid = false;
    outDesc.silent = true;
    outDesc.revision = slot ? slot.revision : 0;
    outDesc.representation = slot ? slot.representation : 'magnitude';
    outDesc.channels = 1;
    outDesc.hasPhase = false;
    outDesc.hasInstantFreq = false;
    outDesc.magnitude = null;
    outDesc.magnitudeR = null;
    outDesc.phase = null;
    outDesc.phaseR = null;
    outDesc.instantaneousFrequency = null;
    outDesc.instantaneousFrequencyR = null;
    return outDesc;
  }

  const isStereo = slot.channels === 2;
  outDesc.available = true;
  outDesc.valid = true;
  outDesc.silent = slot.silent;
  outDesc.revision = slot.revision;
  outDesc.representation = slot.representation;
  outDesc.channels = slot.channels;
  outDesc.hasPhase = slot.hasPhase;
  outDesc.hasInstantFreq = slot.hasInstantFreq;
  outDesc.magnitude = slot.mag;
  outDesc.magnitudeR = isStereo ? slot.magR : slot.mag;
  outDesc.phase = slot.hasPhase ? slot.phase : null;
  outDesc.phaseR = slot.hasPhase ? (isStereo ? slot.phaseR : slot.phase) : null;
  outDesc.instantaneousFrequency = slot.hasInstantFreq ? slot.omegaInstant : null;
  outDesc.instantaneousFrequencyR = slot.hasInstantFreq
    ? (isStereo ? slot.omegaInstantR : slot.omegaInstant)
    : null;
  return outDesc;
}

/**
 * Checks whether a resolved source supports an operation that requires phase.
 */
export function isSourcePhaseCompatible(sourceDesc) {
  return Boolean(sourceDesc && sourceDesc.valid && sourceDesc.hasPhase && sourceDesc.phase);
}
