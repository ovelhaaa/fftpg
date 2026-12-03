/**
 * Spectral Source Provider — Unified Zero-Allocation Source Resolution (M4 Part D)
 *
 * Resolves independent spectral sources per module ('liveB', 'M1'..'M8') into
 * a caller-owned pre-allocated descriptor without allocating objects per frame.
 *
 * Strict integrity guarantees (M4 Sec 20 & Sec 23):
 * - Never fabricates phase=0 for magnitude-only or envelope-only memories.
 * - Explicitly reports `hasPhase`, `hasInstantFreq`, `available`, `valid`, `silent`, `revision`.
 * - Allows Math, Morph, and Vocoder to consume completely independent sources simultaneously.
 */

import { MEMORY_SLOT_IDS } from './spectral-memory-bank.js';

export const SPECTRAL_SOURCE_IDS = Object.freeze(['liveB', ...MEMORY_SLOT_IDS]);

/**
 * Allocates a reusable source descriptor once during module prepare().
 */
export function createSpectralSourceDescriptor() {
  return {
    sourceId: 'liveB',
    isLiveSidechain: true,
    available: false,
    valid: false,
    silent: true,
    revision: 0,
    representation: 'complex',
    channels: 1,
    hasPhase: false,
    hasInstantFreq: false,
    magnitude: null,
    magnitudeR: null,
    phase: null,
    instantaneousFrequency: null,
  };
}

/**
 * Populates `outDesc` in-place with the resolved spectral source for `sourceId`.
 * Strictly zero heap allocations.
 */
export function resolveSpectralSource(sourceId, frame, memoryBank, outDesc) {
  const id = typeof sourceId === 'string' ? sourceId : 'liveB';
  outDesc.sourceId = id;

  if (id === 'liveB') {
    const sc = frame && frame.sidechain;
    outDesc.isLiveSidechain = true;
    outDesc.available = Boolean(sc && sc.connected);
    outDesc.valid = Boolean(sc && sc.connected && sc.valid);
    outDesc.silent = Boolean(!sc || sc.silent);
    outDesc.revision = sc ? sc.frameIndex : -1;
    outDesc.representation = 'complex';
    outDesc.channels = 1;
    outDesc.hasPhase = Boolean(sc && sc.valid);
    outDesc.hasInstantFreq = false;
    outDesc.magnitude = sc ? sc.mag : null;
    outDesc.magnitudeR = sc ? sc.mag : null;
    outDesc.phase = sc ? sc.phase : null;
    outDesc.instantaneousFrequency = null;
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
    outDesc.instantaneousFrequency = null;
    return outDesc;
  }

  outDesc.available = true;
  outDesc.valid = true;
  outDesc.silent = slot.silent;
  outDesc.revision = slot.revision;
  outDesc.representation = slot.representation;
  outDesc.channels = slot.channels;
  outDesc.hasPhase = slot.hasPhase;
  outDesc.hasInstantFreq = slot.hasInstantFreq;
  outDesc.magnitude = slot.mag;
  outDesc.magnitudeR = slot.channels === 2 ? slot.magR : slot.mag;
  outDesc.phase = slot.hasPhase ? slot.phase : null;
  outDesc.instantaneousFrequency = slot.hasInstantFreq ? slot.omegaInstant : null;
  return outDesc;
}

/**
 * Checks whether a resolved source supports an operation that requires phase.
 */
export function isSourcePhaseCompatible(sourceDesc) {
  return Boolean(sourceDesc && sourceDesc.valid && sourceDesc.hasPhase && sourceDesc.phase);
}
