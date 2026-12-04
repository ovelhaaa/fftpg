/**
 * Spectral Looper Module (id: 'looper') — M7 Part D
 *
 * Transport-aware spectral-domain looper built on SpectralTimeline:
 * - Explicit state machine: EMPTY, ARMED, RECORDING, PLAYING, STOPPED, OVERDUBBING
 * - Quantized event commands (immediate, subdivision, beat, bar) with error logging
 * - Free, Fixed-Second, and Musical-Length recording with explicit capacity checking
 *   (never silently truncates a musical loop that exceeds allocated capacity)
 * - Forward, Reverse, and Ping-Pong playback with 0.25x..4.0x speed
 * - Dual-read cosine Seam Crossfade at loop boundaries
 * - 5 bounded Overdub modes: replace, magMix, energy, complex, max
 * - Publishes pre-allocated 'loopOut' descriptor for SpectralSourceProvider
 * - Lazy control-rate allocation when active (zero Timeline RAM while bypassed)
 *
 * Pure ES module, zero DOM/Web Audio/Node dependencies, zero hot-path allocations.
 */

import { TWO_PI, HALF_PI, clamp, wrapPhase, finiteOr, resolveValidIf, enforceRealBinPhase, softLimitMagnitude } from '../core/math.js';
import { DEFAULT_RNG_SEEDS, stepXorshift32 } from '../core/prng.js';
import { SPECTRAL_REPRESENTATIONS } from '../core/spectral-frame.js';
import { STATE_POLICIES } from '../runtime/state-lifecycle.js';
import { clampSafeMagnitude, computeSpectralRms } from '../core/spectral-normalization.js';
import {
  SpectralTimeline,
  TIMELINE_CAPACITY_PROFILES,
  TIMELINE_READ_OK,
  computeTimelineMaxFrames,
} from '../core/spectral-timeline.js';
import { MUSICAL_DIVISIONS, divisionToBeats } from '../modulation/transport.js';

const F32 = Float32Array.BYTES_PER_ELEMENT;

export const LOOPER_STATES = Object.freeze({
  EMPTY: 'EMPTY',
  ARMED: 'ARMED',
  RECORDING: 'RECORDING',
  PLAYING: 'PLAYING',
  STOPPED: 'STOPPED',
  OVERDUBBING: 'OVERDUBBING',
});

export const LOOPER_PROFILES = Object.freeze({
  compact: Object.freeze({ durationSec: 1.0, channels: 1, representation: 'magPhaseIf' }),
  standard: Object.freeze({ durationSec: 4.0, channels: 2, representation: 'magPhaseIf' }),
  extended: Object.freeze({ durationSec: 8.0, channels: 2, representation: 'magPhaseIf' }),
});

export const LOOPER_LENGTH_MODES = Object.freeze(['free', 'fixedSec', 'musical']);
export const LOOPER_MUSICAL_LENGTHS = Object.freeze(['1beat', '2beats', '1bar', '2bars', '4bars']);
export const LOOPER_QUANTIZE_MODES = Object.freeze(['immediate', 'subdivision', 'beat', 'bar']);
export const LOOPER_DIRECTIONS = Object.freeze(['forward', 'reverse', 'pingPong']);
export const LOOPER_OVERDUB_MODES = Object.freeze(['replace', 'magMix', 'energy', 'complex', 'max']);
export const LOOPER_PITCH_MODES = Object.freeze(['phasePropagate', 'sourcePhase', 'diffuse']);
export const LOOPER_SEAM_MODES = Object.freeze(['fixedDuration', 'overlappingHeads', 'legacy']);

export const LOOPER_PARAM_SPECS = Object.freeze({
  bypass: Object.freeze({
    type: 'boolean',
    default: true,
    unit: null,
    mutability: 'topological',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: true,
  }),
  capacityProfile: Object.freeze({
    type: 'enum',
    values: TIMELINE_CAPACITY_PROFILES,
    default: 'standard',
    unit: null,
    mutability: 'structural',
    smoothing: null,
    affectsResources: true,
    requiresReset: true,
    isTopological: false,
  }),
  lengthMode: Object.freeze({
    type: 'enum',
    values: LOOPER_LENGTH_MODES,
    default: 'free',
    unit: null,
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  fixedLengthSec: Object.freeze({
    type: 'number',
    min: 0.25,
    max: 8.0,
    default: 2.0,
    unit: 's',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  musicalLength: Object.freeze({
    type: 'enum',
    values: LOOPER_MUSICAL_LENGTHS,
    default: '1bar',
    unit: null,
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  quantize: Object.freeze({
    type: 'enum',
    values: LOOPER_QUANTIZE_MODES,
    default: 'immediate',
    unit: null,
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  quantizeDivision: Object.freeze({
    type: 'enum',
    values: MUSICAL_DIVISIONS,
    default: '1/4',
    unit: null,
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  speed: Object.freeze({
    type: 'number',
    min: 0.25,
    max: 4.0,
    default: 1.0,
    unit: 'x',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  direction: Object.freeze({
    type: 'enum',
    values: LOOPER_DIRECTIONS,
    default: 'forward',
    unit: null,
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  seamMs: Object.freeze({
    type: 'number',
    min: 0,
    max: 250,
    default: 35,
    unit: 'ms',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  seamMode: Object.freeze({
    type: 'enum',
    values: LOOPER_SEAM_MODES,
    default: 'fixedDuration',
    unit: null,
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  overdubMode: Object.freeze({
    type: 'enum',
    values: LOOPER_OVERDUB_MODES,
    default: 'energy',
    unit: null,
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  overdubGain: Object.freeze({
    type: 'number',
    min: 0,
    max: 1.5,
    default: 0.75,
    unit: 'ratio',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  feedback: Object.freeze({
    type: 'number',
    min: 0,
    max: 0.98,
    default: 0.85,
    unit: 'ratio',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  pitchMode: Object.freeze({
    type: 'enum',
    values: LOOPER_PITCH_MODES,
    default: 'phasePropagate',
    unit: null,
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  loopStart: Object.freeze({
    type: 'number',
    min: 0,
    max: 0.9,
    default: 0.0,
    unit: 'ratio',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  loopEnd: Object.freeze({
    type: 'number',
    min: 0.1,
    max: 1.0,
    default: 1.0,
    unit: 'ratio',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  mix: Object.freeze({
    type: 'number',
    min: 0,
    max: 1,
    default: 0.85,
    unit: 'ratio',
    mutability: 'realtime',
    smoothing: { kind: 'frame-exponential', tauMs: 18 },
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
});

export const looperDescriptor = Object.freeze({
  id: 'looper',
  name: 'Spectral Looper',
  shortName: 'Looper',
  category: 'time-spectral',
  accentColor: '#06b6d4',
  version: '1.0.0',
  inputs: Object.freeze(['mainStereo']),
  outputs: Object.freeze(['mainStereo', 'loopOut']),
  domain: SPECTRAL_REPRESENTATIONS.POLAR,
  preferredRepresentation: SPECTRAL_REPRESENTATIONS.POLAR,
  stereoMode: 'independent-per-channel',
  stateful: true,
  stochastic: false,
  usesSidechain: false,
  usesTimeline: true,
  latencyFrames: 0,
  resetOnBypass: false,
  resetOnReorder: false,
  supportedBackends: Object.freeze(['js-audioworklet', 'js-offline']),
  compilerSuitability: 'configurable',
  embeddedClassification: 'memoryIntensive',
  parameters: LOOPER_PARAM_SPECS,
});

function getProfileConfig(profileName) {
  return LOOPER_PROFILES[profileName] || LOOPER_PROFILES.standard;
}

function nextRand(state) {
  state.persistent.rngState = stepXorshift32(state.persistent.rngState);
  return (state.persistent.rngState >>> 0) / 4294967296;
}

function allocateLooperResources(state, profileName) {
  const meta = state.meta;
  const prof = getProfileConfig(profileName);
  const maxFrames = computeTimelineMaxFrames(meta.sampleRate, meta.hopSize, prof.durationSec, 8, 16384);
  const numBins = meta.numBins;

  state.persistent.timeline = new SpectralTimeline({
    fftSize: meta.fftSize,
    overlap: meta.overlap,
    sampleRate: meta.sampleRate,
    windowType: meta.windowType,
    representation: prof.representation,
    channels: prof.channels,
    maxFrames,
    captureOrigin: 'looper',
  });
  state.persistent.profile = profileName;
  state.persistent.allocated = true;

  if (!state.persistent.synthPhaseL || state.persistent.synthPhaseL.length !== numBins) {
    state.persistent.synthPhaseL = new Float32Array(numBins);
    state.persistent.synthPhaseR = new Float32Array(numBins);
    state.persistent.outMagL = new Float32Array(numBins);
    state.persistent.outMagR = new Float32Array(numBins);
    state.persistent.outPhaseL = new Float32Array(numBins);
    state.persistent.outPhaseR = new Float32Array(numBins);
    state.persistent.outIfL = new Float32Array(numBins);
    state.persistent.outIfR = new Float32Array(numBins);
    state.persistent.seamTailMagL = new Float32Array(numBins);
    state.persistent.seamTailMagR = new Float32Array(numBins);
    state.persistent.seamTailPhaseL = new Float32Array(numBins);
    state.persistent.seamTailPhaseR = new Float32Array(numBins);
    state.persistent.seamTailIfL = new Float32Array(numBins);
    state.persistent.seamTailIfR = new Float32Array(numBins);

    state.scratch = {
      tmpMagL: new Float32Array(numBins),
      tmpPhaseL: new Float32Array(numBins),
      tmpIfL: new Float32Array(numBins),
      tmpMagR: new Float32Array(numBins),
      tmpPhaseR: new Float32Array(numBins),
      tmpIfR: new Float32Array(numBins),
      seamMagL: new Float32Array(numBins),
      seamPhaseL: new Float32Array(numBins),
      seamIfL: new Float32Array(numBins),
      seamMagR: new Float32Array(numBins),
      seamPhaseR: new Float32Array(numBins),
      seamIfR: new Float32Array(numBins),
      overdubMagL: new Float32Array(numBins),
      overdubPhaseL: new Float32Array(numBins),
      overdubIfL: new Float32Array(numBins),
      overdubMagR: new Float32Array(numBins),
      overdubPhaseR: new Float32Array(numBins),
      overdubIfR: new Float32Array(numBins),
    };
  }
}

export function ensureLooperAllocated(state, parameters) {
  const profName = parameters && LOOPER_PROFILES[parameters.capacityProfile]
    ? parameters.capacityProfile
    : 'standard';
  if (!state.persistent.allocated || state.persistent.profile !== profName || !state.persistent.timeline) {
    allocateLooperResources(state, profName);
  }
}

function createEmptyOutputDescriptor() {
  return {
    sourceId: 'loopOut',
    sourceIdentity: 'loopOut:empty',
    isLiveSidechain: false,
    available: false,
    valid: false,
    silent: true,
    revision: 0,
    contentRevision: 0,
    transitionProgress: 1.0,
    transitioning: false,
    phaseCompatible: true,
    representation: 'magPhaseIf',
    channels: 2,
    hasPhase: true,
    hasInstantFreq: true,
    magnitude: null,
    magnitudeR: null,
    phase: null,
    phaseR: null,
    instantaneousFrequency: null,
    instantaneousFrequencyR: null,
  };
}

export function prepareLooper(config, _shared, parameters) {
  const numBins = (config.fftSize >> 1) + 1;
  const hopSize = config.fftSize / config.overlap;
  const state = {
    persistent: {
      allocated: false,
      profile: (parameters && parameters.capacityProfile) || 'standard',
      timeline: null,
      looperState: LOOPER_STATES.EMPTY,
      recordedFrames: 0,
      exactLoopFramesFloat: 0,
      targetRecordFramesFloat: 0,
      playHead: 0,
      pingPongDir: 1,
      phaseInitialized: false,
      prevPhasePolicy: 'source',
      phasePolicyBlend: 1.0,
      lastOverdubSeq: -1,
      rngState: DEFAULT_RNG_SEEDS.looper,
      smoothedMix: parameters ? parameters.mix : LOOPER_PARAM_SPECS.mix.default,
      pendingCommand: null,
      pendingTargetBeat: -1,
      pendingScheduledAtBeat: -1,
      lastQuantizationErrorMs: 0,
      capacityWarning: false,
      capacityWarningReason: null,
      lastRejectedCommand: null,
      lastCaptureResult: null,
      synthPhaseL: null,
      synthPhaseR: null,
      outMagL: null,
      outMagR: null,
      outPhaseL: null,
      outPhaseR: null,
      outIfL: null,
      outIfR: null,
      seamTailMagL: null,
      seamTailMagR: null,
      seamTailPhaseL: null,
      seamTailPhaseR: null,
      seamTailIfL: null,
      seamTailIfR: null,
      seamFadeRemaining: 0,
      seamFadeTotal: 0,
      seamTailHead: 0,
      seamTailDir: 1,
      overlapActive: false,
      overlapHead: 0,
      overlapDir: 1,
      effectiveLoopFrames: 0,
      lastSeamDir: 'forward',
      lastSeamMode: (parameters && parameters.seamMode) || 'fixedDuration',
      outputRevision: 0,
      contentRevision: 0,
      outputDescriptor: createEmptyOutputDescriptor(),
    },
    scratch: {},
    coefficients: {},
    meta: {
      numBins,
      fftSize: config.fftSize,
      overlap: config.overlap,
      hopSize,
      sampleRate: config.sampleRate,
      windowType: config.windowType || 'hann',
      hopSec: hopSize / config.sampleRate,
    },
  };

  if (parameters && parameters.bypass === false) {
    ensureLooperAllocated(state, parameters);
  }
  return state;
}

function clearOutputDescriptor(p) {
  const d = p.outputDescriptor;
  d.sourceIdentity = `loopOut:${p.looperState.toLowerCase()}`;
  d.available = p.recordedFrames > 0;
  d.valid = false;
  d.silent = true;
  d.magnitude = null;
  d.magnitudeR = null;
  d.phase = null;
  d.phaseR = null;
  d.instantaneousFrequency = null;
  d.instantaneousFrequencyR = null;
}

export function resetLooper(state, policy = STATE_POLICIES.RESET, parameters = null) {
  if (policy === STATE_POLICIES.PRESERVE) return;
  const p = state.persistent;
  p.looperState = LOOPER_STATES.EMPTY;
  p.recordedFrames = 0;
  p.exactLoopFramesFloat = 0;
  p.targetRecordFramesFloat = 0;
  p.playHead = 0;
  p.pingPongDir = 1;
  p.phaseInitialized = false;
  p.prevPhasePolicy = 'source';
  p.phasePolicyBlend = 1.0;
  p.lastOverdubSeq = -1;
  p.seamFadeRemaining = 0;
  p.seamFadeTotal = 0;
  p.seamTailHead = 0;
  p.seamTailDir = 1;
  p.overlapActive = false;
  p.overlapHead = 0;
  p.overlapDir = 1;
  p.effectiveLoopFrames = 0;
  p.pendingCommand = null;
  p.pendingTargetBeat = -1;
  p.capacityWarning = false;
  p.capacityWarningReason = null;
  p.lastRejectedCommand = null;
  p.rngState = DEFAULT_RNG_SEEDS.looper;
  p.contentRevision++;
  if (parameters) p.smoothedMix = parameters.mix;
  if (p.timeline) p.timeline.clear();
  if (p.synthPhaseL) p.synthPhaseL.fill(0);
  if (p.synthPhaseR) p.synthPhaseR.fill(0);
  clearOutputDescriptor(p);
}

/**
 * Releases allocated SpectralTimeline and playback buffers explicitly (e.g., on explicit
 * Release Resources policy). Bypass alone defaults to Suspend to preserve user recordings.
 */
export function releaseLooperResources(state) {
  if (!state || !state.persistent) return false;
  const p = state.persistent;
  if (p.timeline) {
    p.timeline.physicalReset();
    p.timeline = null;
  }
  p.allocated = false;
  p.looperState = LOOPER_STATES.EMPTY;
  p.recordedFrames = 0;
  p.exactLoopFramesFloat = 0;
  p.targetRecordFramesFloat = 0;
  p.playHead = 0;
  p.pingPongDir = 1;
  p.phaseInitialized = false;
  p.lastOverdubSeq = -1;
  p.seamFadeRemaining = 0;
  p.seamFadeTotal = 0;
  p.seamTailHead = 0;
  p.seamTailDir = 1;
  p.overlapActive = false;
  p.overlapHead = 0;
  p.overlapDir = 1;
  p.effectiveLoopFrames = 0;
  p.pendingCommand = null;
  p.pendingTargetBeat = -1;
  p.synthPhaseL = null;
  p.synthPhaseR = null;
  p.outMagL = null;
  p.outMagR = null;
  p.outPhaseL = null;
  p.outPhaseR = null;
  p.outIfL = null;
  p.outIfR = null;
  p.seamTailMagL = null;
  p.seamTailMagR = null;
  p.seamTailPhaseL = null;
  p.seamTailPhaseR = null;
  p.seamTailIfL = null;
  p.seamTailIfR = null;
  p.seamFadeRemaining = 0;
  p.seamFadeTotal = 0;
  p.overlapActive = false;
  p.overlapHead = 0;
  p.effectiveLoopFrames = 0;
  state.scratch = {};
  p.contentRevision++;
  clearOutputDescriptor(p);
  return true;
}

export function onLooperParamChange(state, parameters, key, prevVal, newVal) {
  if (key === 'bypass' && newVal === false) {
    ensureLooperAllocated(state, parameters);
    if (state.persistent.timeline) {
      state.persistent.timeline.invalidatePhaseContinuity();
    }
  } else if (key === 'capacityProfile' && prevVal !== newVal && (state.persistent.allocated || !parameters.bypass)) {
    const hadRecording = state.persistent.recordedFrames > 0;
    resetLooper(state, STATE_POLICIES.RESET, parameters);
    ensureLooperAllocated(state, parameters);
    if (hadRecording) {
      state.persistent.capacityWarning = true;
      state.persistent.capacityWarningReason = `Profile changed (${prevVal} -> ${newVal}): previous loop recording cleared`;
    }
  }
}

export function updateLooperParameters() {
  // Evaluated per frame
}

export function stepLooperFrameSmoother(state, parameters, alpha, snap) {
  if (snap) {
    state.persistent.smoothedMix = parameters.mix;
    return;
  }
  state.persistent.smoothedMix = state.persistent.smoothedMix * alpha + parameters.mix * (1 - alpha);
}

function computeTargetLoopFrames(state, parameters, transport) {
  const sr = state.meta.sampleRate;
  const hop = state.meta.hopSize;
  const mode = parameters.lengthMode || 'free';
  if (mode === 'free') return 0;

  let durSec = finiteOr(parameters.fixedLengthSec, 2.0);
  if (mode === 'musical') {
    const bpm = transport ? transport.bpm : 120;
    const beatsPerBar = transport ? transport.getBeatsPerBar() : 4;
    let beats = beatsPerBar;
    const ml = parameters.musicalLength || '1bar';
    if (ml === '1beat') beats = 1;
    else if (ml === '2beats') beats = 2;
    else if (ml === '1bar') beats = beatsPerBar;
    else if (ml === '2bars') beats = beatsPerBar * 2;
    else if (ml === '4bars') beats = beatsPerBar * 4;
    durSec = (beats * 60.0) / Math.max(20, bpm);
  }
  return (durSec * sr) / hop;
}

function checkCapacityForParams(state, parameters, transport) {
  const p = state.persistent;
  if (!p.timeline) return { ok: true, targetFramesFloat: 0 };
  const targetFloat = computeTargetLoopFrames(state, parameters, transport);
  if (targetFloat > 0 && Math.ceil(targetFloat) > p.timeline.maxFrames) {
    p.capacityWarning = true;
    p.capacityWarningReason = `Requested loop (${Math.ceil(targetFloat)} frames) exceeds capacity (${p.timeline.maxFrames} frames)`;
    return { ok: false, targetFramesFloat: targetFloat };
  }
  p.capacityWarning = false;
  p.capacityWarningReason = null;
  return { ok: true, targetFramesFloat: targetFloat };
}

function applyLooperStateTransition(state, action, parameters, transport) {
  const p = state.persistent;
  const tl = p.timeline;
  if (!tl) return false;

  switch (action) {
    case 'clear': {
      tl.clear();
      p.looperState = LOOPER_STATES.EMPTY;
      p.recordedFrames = 0;
      p.exactLoopFramesFloat = 0;
      p.targetRecordFramesFloat = 0;
      p.playHead = 0;
      p.pingPongDir = 1;
      p.phaseInitialized = false;
      p.lastOverdubSeq = -1;
      p.seamFadeRemaining = 0;
      p.seamFadeTotal = 0;
      p.overlapActive = false;
      p.overlapHead = 0;
      p.effectiveLoopFrames = 0;
      p.capacityWarning = false;
      p.capacityWarningReason = null;
      p.contentRevision++;
      clearOutputDescriptor(p);
      return true;
    }
    case 'arm': {
      if (p.looperState === LOOPER_STATES.RECORDING) return false;
      p.looperState = LOOPER_STATES.ARMED;
      p.lastOverdubSeq = -1;
      p.seamFadeRemaining = 0;
      p.seamFadeTotal = 0;
      p.overlapActive = false;
      clearOutputDescriptor(p);
      return true;
    }
    case 'record': {
      const cap = checkCapacityForParams(state, parameters, transport);
      if (!cap.ok) {
        // Never silently truncate a musical/fixed loop that exceeds capacity
        p.looperState = p.recordedFrames > 0 ? LOOPER_STATES.STOPPED : LOOPER_STATES.EMPTY;
        p.lastRejectedCommand = { action: 'record', reason: p.capacityWarningReason };
        return false;
      }
      tl.clear();
      p.recordedFrames = 0;
      p.exactLoopFramesFloat = 0;
      p.targetRecordFramesFloat = cap.targetFramesFloat;
      p.playHead = 0;
      p.pingPongDir = 1;
      p.phaseInitialized = false;
      p.lastOverdubSeq = -1;
      p.seamFadeRemaining = 0;
      p.seamFadeTotal = 0;
      p.overlapActive = false;
      p.overlapHead = 0;
      p.looperState = LOOPER_STATES.RECORDING;
      p.contentRevision++;
      clearOutputDescriptor(p);
      return true;
    }
    case 'stopRecord': {
      if (p.looperState !== LOOPER_STATES.RECORDING) return false;
      if (p.recordedFrames <= 0) {
        p.looperState = LOOPER_STATES.EMPTY;
        clearOutputDescriptor(p);
        return true;
      }
      p.exactLoopFramesFloat = p.targetRecordFramesFloat > 0
        ? Math.min(p.recordedFrames, p.targetRecordFramesFloat)
        : p.recordedFrames;
      p.playHead = parameters.direction === 'reverse' ? Math.max(0, p.exactLoopFramesFloat - 1) : 0;
      p.pingPongDir = parameters.direction === 'reverse' ? -1 : 1;
      p.phaseInitialized = false;
      p.lastOverdubSeq = -1;
      p.looperState = LOOPER_STATES.PLAYING;
      return true;
    }
    case 'play': {
      if (p.looperState === LOOPER_STATES.RECORDING) {
        return applyLooperStateTransition(state, 'stopRecord', parameters, transport);
      }
      if (p.recordedFrames <= 0) return false;
      if (p.looperState === LOOPER_STATES.EMPTY || p.looperState === LOOPER_STATES.STOPPED) {
        p.phaseInitialized = false;
      }
      p.lastOverdubSeq = -1;
      p.looperState = LOOPER_STATES.PLAYING;
      return true;
    }
    case 'pause':
    case 'stop': {
      if (p.looperState === LOOPER_STATES.RECORDING) {
        applyLooperStateTransition(state, 'stopRecord', parameters, transport);
      }
      if (p.recordedFrames <= 0) {
        p.looperState = LOOPER_STATES.EMPTY;
      } else {
        p.looperState = LOOPER_STATES.STOPPED;
        if (action === 'stop') {
          p.playHead = 0;
          p.pingPongDir = parameters.direction === 'reverse' ? -1 : 1;
        }
      }
      p.lastOverdubSeq = -1;
      p.seamFadeRemaining = 0;
      p.seamFadeTotal = 0;
      p.overlapActive = false;
      clearOutputDescriptor(p);
      return true;
    }
    case 'overdub': {
      if (p.recordedFrames <= 0) {
        return applyLooperStateTransition(state, 'record', parameters, transport);
      }
      p.lastOverdubSeq = -1;
      if (p.looperState === LOOPER_STATES.OVERDUBBING) {
        p.looperState = LOOPER_STATES.PLAYING;
      } else {
        p.looperState = LOOPER_STATES.OVERDUBBING;
      }
      return true;
    }
    case 'restart':
    case 'retrigger': {
      if (p.recordedFrames <= 0) return false;
      const startNorm = clamp(parameters.loopStart, 0, 0.9);
      const endNorm = Math.max(startNorm + 0.05, clamp(parameters.loopEnd, 0.1, 1.0));
      const len = p.exactLoopFramesFloat > 0 ? p.exactLoopFramesFloat : p.recordedFrames;
      const regStart = startNorm * len;
      const regEnd = endNorm * len;
      p.playHead = parameters.direction === 'reverse' ? Math.max(regStart, regEnd - 1) : regStart;
      p.pingPongDir = parameters.direction === 'reverse' ? -1 : 1;
      p.phaseInitialized = false;
      p.lastOverdubSeq = -1;
      p.seamFadeRemaining = 0;
      p.seamFadeTotal = 0;
      p.overlapActive = false;
      if (p.looperState === LOOPER_STATES.STOPPED) {
        p.looperState = LOOPER_STATES.PLAYING;
      }
      return true;
    }
    default:
      return false;
  }
}

export function sendLooperCommand(state, action, parameters, transport = null) {
  if (!state || !state.persistent) return { ok: false, queued: false, reason: 'looper-uninitialized' };
  ensureLooperAllocated(state, parameters);
  const p = state.persistent;

  if (action === 'record') {
    const cap = checkCapacityForParams(state, parameters, transport);
    if (!cap.ok) {
      p.lastRejectedCommand = { action: 'record', reason: p.capacityWarningReason };
      return { ok: false, queued: false, reason: p.capacityWarningReason };
    }
  }

  const qMode = parameters && LOOPER_QUANTIZE_MODES.includes(parameters.quantize)
    ? parameters.quantize
    : 'immediate';

  if (qMode === 'immediate' || action === 'clear' || action === 'stop' || !transport || !transport.playing) {
    p.pendingCommand = null;
    p.pendingTargetBeat = -1;
    p.lastQuantizationErrorMs = 0;
    const ok = applyLooperStateTransition(state, action, parameters, transport);
    if (!ok) {
      const reason = p.capacityWarningReason || `Looper command "${action}" rejected in state ${p.looperState}`;
      p.lastRejectedCommand = { action, reason };
      return { ok: false, queued: false, reason };
    }
    p.lastRejectedCommand = null;
    return { ok: true, queued: false };
  }

  const beat = transport.beatPosition;
  let targetBeat = beat;
  if (qMode === 'bar') {
    const bpb = transport.getBeatsPerBar();
    targetBeat = Math.ceil(beat / bpb + 1e-9) * bpb;
  } else if (qMode === 'beat') {
    targetBeat = Math.ceil(beat + 1e-9);
  } else if (qMode === 'subdivision') {
    const divBeats = divisionToBeats(
      parameters.quantizeDivision || '1/4',
      transport.timeSignatureNumerator,
      transport.timeSignatureDenominator
    );
    targetBeat = Math.ceil(beat / divBeats + 1e-9) * divBeats;
  }

  p.pendingCommand = action;
  p.pendingTargetBeat = targetBeat;
  p.pendingScheduledAtBeat = beat;
  p.lastRejectedCommand = null;
  if (action === 'record' && p.looperState === LOOPER_STATES.EMPTY) {
    p.looperState = LOOPER_STATES.ARMED;
  }
  return { ok: true, queued: true, targetBeat };
}

/**
 * Encapsulated sequence-based overdub update.
 * - Reads current stored frame by logical sequence (`targetSeq`).
 * - Applies mode-specific bounded retention + injection gain + soft ceiling.
 * - Commits via `tl.updateFrameBySeq` so IF arrays for `targetSeq` and `targetSeq+1`
 *   remain consistent with modified magnitudes/phases.
 */
function applyOverdubToSeq(state, tl, targetSeq, frame, parameters) {
  const sc = state.scratch;
  const st = tl.readFrameBySeq(
    targetSeq,
    sc.overdubMagL,
    sc.overdubPhaseL,
    sc.overdubMagR,
    sc.overdubPhaseR,
    sc.overdubIfL,
    sc.overdubIfR
  );
  if (st !== TIMELINE_READ_OK) return false;

  const K = tl.numBins;
  const mode = parameters.overdubMode || 'energy';
  const odGain = clamp(parameters.overdubGain, 0, 1.5);
  const fb = clamp(parameters.feedback, 0, 0.98);
  const isStereo = tl.channels === 2;
  const hasTlPhase = tl.representation !== 'magnitude';

  // Bounded injection attenuation for coherent/linear modes so steady-state gain stays controlled at fb=0.98
  const magMixInjScale = Math.min(1.0, 1.0 - fb * 0.78);
  const complexInjScale = Math.min(1.0, Math.sqrt(Math.max(0.08, 1.0 - fb * fb * 0.65)));

  // Reference STFT full-scale bin magnitude (~ 0.5 * N * coherentGain)
  const refFullScale = Math.max(1.0, state.meta.fftSize * (frame.coherentGain || 0.5) * 0.5);
  const binKnee = refFullScale * 1.5;
  const binCeiling = refFullScale * 2.5;

  const inMagL = frame.magL;
  const inPhL = frame.phaseL;
  const inMagR = frame.magR;
  const inPhR = frame.phaseR;

  const curMagL = sc.overdubMagL;
  const curPhL = sc.overdubPhaseL;
  const curMagR = sc.overdubMagR;
  const curPhR = sc.overdubPhaseR;

  for (let k = 0; k < K; k++) {
    const isReal = k === 0 || k === K - 1;
    const oldML = curMagL[k] * fb;
    const rawNewML = inMagL[k] * odGain;
    let outML = oldML;
    let outPL = hasTlPhase ? curPhL[k] : inPhL[k];

    if (mode === 'replace') {
      outML = rawNewML;
      outPL = inPhL[k];
    } else if (mode === 'magMix') {
      outML = oldML + rawNewML * magMixInjScale;
      if (rawNewML > oldML * 0.5) outPL = inPhL[k];
    } else if (mode === 'max') {
      if (rawNewML > oldML) {
        outML = rawNewML;
        outPL = inPhL[k];
      }
    } else if (mode === 'complex' && hasTlPhase) {
      const scaledNew = rawNewML * complexInjScale;
      const re = oldML * Math.cos(outPL) + scaledNew * Math.cos(inPhL[k]);
      const im = oldML * Math.sin(outPL) + scaledNew * Math.sin(inPhL[k]);
      outML = Math.hypot(re, im);
      outPL = outML > 1e-12 ? Math.atan2(im, re) : 0;
    } else {
      // 'energy' (RSS bounded energy combination)
      const scaledNew = rawNewML * complexInjScale;
      outML = Math.sqrt(oldML * oldML + scaledNew * scaledNew);
      if (scaledNew > oldML) outPL = inPhL[k];
    }

    curMagL[k] = softLimitMagnitude(clampSafeMagnitude(outML), binKnee, binCeiling);
    curPhL[k] = isReal ? enforceRealBinPhase(outPL) : wrapPhase(outPL);

    if (isStereo) {
      const oldMR = curMagR[k] * fb;
      const rawNewMR = inMagR[k] * odGain;
      let outMR = oldMR;
      let outPR = hasTlPhase ? curPhR[k] : inPhR[k];

      if (mode === 'replace') {
        outMR = rawNewMR;
        outPR = inPhR[k];
      } else if (mode === 'magMix') {
        outMR = oldMR + rawNewMR * magMixInjScale;
        if (rawNewMR > oldMR * 0.5) outPR = inPhR[k];
      } else if (mode === 'max') {
        if (rawNewMR > oldMR) {
          outMR = rawNewMR;
          outPR = inPhR[k];
        }
      } else if (mode === 'complex' && hasTlPhase) {
        const scaledNew = rawNewMR * complexInjScale;
        const re = oldMR * Math.cos(outPR) + scaledNew * Math.cos(inPhR[k]);
        const im = oldMR * Math.sin(outPR) + scaledNew * Math.sin(inPhR[k]);
        outMR = Math.hypot(re, im);
        outPR = outMR > 1e-12 ? Math.atan2(im, re) : 0;
      } else {
        const scaledNew = rawNewMR * complexInjScale;
        outMR = Math.sqrt(oldMR * oldMR + scaledNew * scaledNew);
        if (scaledNew > oldMR) outPR = inPhR[k];
      }

      curMagR[k] = softLimitMagnitude(clampSafeMagnitude(outMR), binKnee, binCeiling);
      curPhR[k] = isReal ? enforceRealBinPhase(outPR) : wrapPhase(outPR);
    }
  }

  // Global Parseval-consistent RMS ceiling (~1.25 / coherentGain norm) prevents dense-spectrum runaway
  const maxFrameRms = 1.25 * (frame.coherentGain || 0.5) * Math.sqrt(state.meta.fftSize);
  const rmsL = computeSpectralRms(curMagL, K) * Math.sqrt(state.meta.fftSize);
  if (rmsL > maxFrameRms && rmsL > 1e-9) {
    const sL = maxFrameRms / rmsL;
    for (let k = 0; k < K; k++) curMagL[k] *= sL;
  }
  if (isStereo) {
    const rmsR = computeSpectralRms(curMagR, K) * Math.sqrt(state.meta.fftSize);
    if (rmsR > maxFrameRms && rmsR > 1e-9) {
      const sR = maxFrameRms / rmsR;
      for (let k = 0; k < K; k++) curMagR[k] *= sR;
    }
  }

  const res = tl.updateFrameBySeq(
    targetSeq,
    {
      magL: curMagL,
      phaseL: hasTlPhase ? curPhL : null,
      magR: isStereo ? curMagR : null,
      phaseR: isStereo && hasTlPhase ? curPhR : null,
      recomputeIf: true,
    },
    frame.shared.omega
  );
  if (res.ok) {
    state.persistent.contentRevision++;
  }
  return res.ok;
}

export function processLooper(frame, state, parameters, context) {
  ensureLooperAllocated(state, parameters);

  const p = state.persistent;
  const tl = p.timeline;
  const tr = context ? context.transport : null;

  // 1. Check capacity dynamically if lengthMode / BPM changed
  if (parameters.lengthMode !== 'free') {
    checkCapacityForParams(state, parameters, tr);
  } else {
    p.capacityWarning = false;
    p.capacityWarningReason = null;
  }

  // 2. Execute quantized command when transport crosses target beat
  if (p.pendingCommand && tr && tr.beatPosition >= p.pendingTargetBeat - 1e-6) {
    const cmd = p.pendingCommand;
    const beatErr = Math.max(0, tr.beatPosition - p.pendingTargetBeat);
    p.lastQuantizationErrorMs = (beatErr * 60.0 * 1000.0) / Math.max(20, tr.bpm);
    p.pendingCommand = null;
    p.pendingTargetBeat = -1;
    applyLooperStateTransition(state, cmd, parameters, tr);
  }

  // 3. Handle RECORDING state
  if (p.looperState === LOOPER_STATES.RECORDING) {
    if (p.recordedFrames >= tl.maxFrames) {
      // Max ring buffer reached: auto-stop recording and enter PLAYING
      p.exactLoopFramesFloat = p.recordedFrames;
      p.playHead = parameters.direction === 'reverse' ? Math.max(0, p.recordedFrames - 1) : 0;
      p.pingPongDir = parameters.direction === 'reverse' ? -1 : 1;
      p.phaseInitialized = false;
      p.looperState = LOOPER_STATES.PLAYING;
    } else {
      tl.writeFramePolar(frame.magL, frame.phaseL, frame.magR, frame.phaseR, frame.shared.omega);
      p.recordedFrames = tl.validFrames;
      if (p.targetRecordFramesFloat > 0 && p.recordedFrames >= Math.ceil(p.targetRecordFramesFloat)) {
        p.exactLoopFramesFloat = p.targetRecordFramesFloat;
        p.playHead = parameters.direction === 'reverse' ? Math.max(0, p.recordedFrames - 1) : 0;
        p.pingPongDir = parameters.direction === 'reverse' ? -1 : 1;
        p.phaseInitialized = false;
        p.looperState = LOOPER_STATES.PLAYING;
      }
      clearOutputDescriptor(p);
      return;
    }
  }

  // 4. Non-playing states: leave audio untouched
  if (
    (p.looperState !== LOOPER_STATES.PLAYING && p.looperState !== LOOPER_STATES.OVERDUBBING) ||
    p.recordedFrames <= 0
  ) {
    clearOutputDescriptor(p);
    return;
  }

  // 5. Playback & Optional Overdub
  const numBins = frame.numBins;
  const totalFrames = p.exactLoopFramesFloat > 0 ? p.exactLoopFramesFloat : p.recordedFrames;
  const startNorm = clamp(parameters.loopStart, 0, 0.9);
  const endNorm = Math.max(startNorm + 0.05, clamp(parameters.loopEnd, 0.1, 1.0));
  const regStart = startNorm * totalFrames;
  const regEnd = Math.min(p.recordedFrames, endNorm * totalFrames);
  const regLen = Math.max(1.0, regEnd - regStart);

  const speed = clamp(finiteOr(parameters.speed, 1.0), 0.25, 4.0);
  const dir = parameters.direction || 'forward';
  const pitchMode = parameters.pitchMode || 'phasePropagate';
  const seamMode = LOOPER_SEAM_MODES.includes(parameters.seamMode) ? parameters.seamMode : 'fixedDuration';

  if (dir !== p.lastSeamDir || seamMode !== p.lastSeamMode) {
    p.seamFadeRemaining = 0;
    p.seamFadeTotal = 0;
    p.overlapActive = false;
    p.lastSeamDir = dir;
    p.lastSeamMode = seamMode;
  }

  // Clamp playHead into active loop region
  if (p.playHead < regStart || p.playHead >= regEnd) {
    p.playHead = regStart + (((p.playHead - regStart) % regLen) + regLen) % regLen;
  }

  const sc = state.scratch;
  const oldest = tl.getOldestSeq();
  const maxRelIdx = Math.max(0, p.recordedFrames - 1);
  const maxReadableSeq = oldest + maxRelIdx;

  // Overdub writes current input into current logical sequence BEFORE reading/advancing.
  // At fractional speeds < 1x, only apply once per visit to each logical frame (`lastOverdubSeq`)
  // so feedback does not double-attenuate or double-accumulate on repeated reads of the same slot.
  if (p.looperState === LOOPER_STATES.OVERDUBBING) {
    const targetSeq = clamp(oldest + Math.floor(p.playHead), oldest, maxReadableSeq);
    if (regLen <= 1.5 || p.lastOverdubSeq !== targetSeq) {
      applyOverdubToSeq(state, tl, targetSeq, frame, parameters);
      p.lastOverdubSeq = targetSeq;
    }
  }

  const readSeq = clamp(oldest + p.playHead, oldest, maxReadableSeq);

  const st = tl.readFractionalBySeq(
    readSeq,
    sc.tmpMagL,
    sc.tmpPhaseL,
    sc.tmpMagR,
    sc.tmpPhaseR,
    sc.tmpIfL,
    sc.tmpIfR
  );
  if (st !== TIMELINE_READ_OK) {
    clearOutputDescriptor(p);
    return;
  }

  // Seam crossfade preparation across the three strategies:
  // - 'fixedDuration' (Candidate A): post-wrap tail crossfade preserving exact regLen with zero post-wrap jump
  // - 'overlappingHeads' (Candidate B): dual coherent read heads promoting headB at boundary (period = regLen - overlapSpan)
  // - 'legacy': historical pre-wrap advance (retained offline only)
  const rawSeamHops = clamp(finiteOr(parameters.seamMs, 35), 0, 250) / (state.meta.hopSec * 1000);
  const seamFrames = seamMode === 'legacy'
    ? Math.min(regLen * 0.35, rawSeamHops)
    : Math.min(regLen * 0.45, rawSeamHops);
  const overlapFrameSpan = seamMode === 'overlappingHeads' && seamFrames >= 1.0 && regLen > 2.0
    ? Math.min(regLen * 0.45, seamFrames * speed)
    : 0;
  p.effectiveLoopFrames = seamMode === 'overlappingHeads'
    ? Math.max(1.0, regLen - overlapFrameSpan)
    : regLen;

  let seamAlpha = 0;
  if (seamMode === 'fixedDuration') {
    if (p.seamFadeRemaining > 0 && seamFrames >= 1.0 && regLen > 2.0) {
      const stepIdx = p.seamFadeTotal - p.seamFadeRemaining + 1;
      const u = clamp(stepIdx / (p.seamFadeTotal + 1), 0, 1);
      // Outgoing tail weight goes 1 -> 0 as new head ramps 0 -> 1
      seamAlpha = 1.0 - 0.5 * (1.0 - Math.cos(Math.PI * u));
      p.seamTailHead += p.seamTailDir * speed;
      let readFromTl = false;
      if (p.seamTailHead >= 0 && p.seamTailHead <= maxRelIdx) {
        const tailSeq = clamp(oldest + p.seamTailHead, oldest, maxReadableSeq);
        if (
          tl.readFractionalBySeq(
            tailSeq,
            sc.seamMagL,
            sc.seamPhaseL,
            sc.seamMagR,
            sc.seamPhaseR,
            sc.seamIfL,
            sc.seamIfR
          ) === TIMELINE_READ_OK
        ) {
          readFromTl = true;
          p.seamTailMagL.set(sc.seamMagL);
          p.seamTailMagR.set(sc.seamMagR);
          p.seamTailPhaseL.set(sc.seamPhaseL);
          p.seamTailPhaseR.set(sc.seamPhaseR);
          p.seamTailIfL.set(sc.seamIfL);
          p.seamTailIfR.set(sc.seamIfR);
        }
      }
      if (!readFromTl) {
        for (let k = 0; k < numBins; k++) {
          const wL = resolveValidIf(p.seamTailIfL[k], frame.shared.omega[k]);
          const wR = resolveValidIf(p.seamTailIfR[k], frame.shared.omega[k]);
          p.seamTailPhaseL[k] = wrapPhase(p.seamTailPhaseL[k] + wL);
          p.seamTailPhaseR[k] = wrapPhase(p.seamTailPhaseR[k] + wR);
          sc.seamMagL[k] = p.seamTailMagL[k];
          sc.seamMagR[k] = p.seamTailMagR[k];
          sc.seamPhaseL[k] = p.seamTailPhaseL[k];
          sc.seamPhaseR[k] = p.seamTailPhaseR[k];
          sc.seamIfL[k] = wL;
          sc.seamIfR[k] = wR;
        }
      }
      p.seamFadeRemaining = Math.max(0, p.seamFadeRemaining - 1);
    } else {
      p.seamFadeRemaining = 0;
    }
  } else if (seamMode === 'overlappingHeads') {
    if (overlapFrameSpan >= 0.5 && regLen > 2.0) {
      if (!p.overlapActive) {
        if (dir === 'reverse') {
          if (p.playHead <= regStart + overlapFrameSpan) {
            p.overlapActive = true;
            p.overlapDir = -1;
            p.overlapHead = regEnd - ((regStart + overlapFrameSpan) - p.playHead);
          }
        } else if (dir === 'pingPong') {
          if (p.pingPongDir >= 0 && p.playHead >= regEnd - overlapFrameSpan) {
            p.overlapActive = true;
            p.overlapDir = -1;
            p.overlapHead = regEnd - (p.playHead - (regEnd - overlapFrameSpan));
          } else if (p.pingPongDir < 0 && p.playHead <= regStart + overlapFrameSpan) {
            p.overlapActive = true;
            p.overlapDir = 1;
            p.overlapHead = regStart + ((regStart + overlapFrameSpan) - p.playHead);
          }
        } else if (p.playHead >= regEnd - overlapFrameSpan) {
          p.overlapActive = true;
          p.overlapDir = 1;
          p.overlapHead = regStart + (p.playHead - (regEnd - overlapFrameSpan));
        }
      }

      if (p.overlapActive) {
        p.overlapHead = clamp(p.overlapHead, regStart, Math.max(regStart, regEnd - 1e-4));
        let u = 0;
        if (dir === 'reverse') {
          u = clamp((regStart + overlapFrameSpan - p.playHead) / overlapFrameSpan, 0, 1);
        } else if (dir === 'pingPong') {
          u = p.pingPongDir >= 0
            ? clamp((p.playHead - (regEnd - overlapFrameSpan)) / overlapFrameSpan, 0, 1)
            : clamp((regStart + overlapFrameSpan - p.playHead) / overlapFrameSpan, 0, 1);
        } else {
          u = clamp((p.playHead - (regEnd - overlapFrameSpan)) / overlapFrameSpan, 0, 1);
        }
        const ovSeq = clamp(oldest + p.overlapHead, oldest, maxReadableSeq);
        if (
          tl.readFractionalBySeq(
            ovSeq,
            sc.seamMagL,
            sc.seamPhaseL,
            sc.seamMagR,
            sc.seamPhaseR,
            sc.seamIfL,
            sc.seamIfR
          ) === TIMELINE_READ_OK
        ) {
          seamAlpha = 0.5 * (1.0 - Math.cos(Math.PI * u));
        } else {
          p.overlapActive = false;
        }
      }
    } else {
      p.overlapActive = false;
    }
  } else if (seamFrames >= 1.0 && regLen > 2.0) {
    // 'legacy' offline historical reference
    let wrapRel = -1;
    let u = 0;
    if (dir === 'reverse') {
      const distFromStart = p.playHead - regStart;
      if (distFromStart >= 0 && distFromStart < seamFrames) {
        const intoWrap = (seamFrames - distFromStart) % regLen;
        wrapRel = regEnd - intoWrap;
        u = 1.0 - distFromStart / seamFrames;
      }
    } else if (dir === 'pingPong') {
      if (p.pingPongDir >= 0) {
        const distFromEnd = regEnd - p.playHead;
        if (distFromEnd >= 0 && distFromEnd < seamFrames) {
          wrapRel = Math.max(regStart, regEnd - (seamFrames - distFromEnd));
          u = 1.0 - distFromEnd / seamFrames;
        }
      } else {
        const distFromStart = p.playHead - regStart;
        if (distFromStart >= 0 && distFromStart < seamFrames) {
          wrapRel = Math.min(regEnd - 1e-4, regStart + (seamFrames - distFromStart));
          u = 1.0 - distFromStart / seamFrames;
        }
      }
    } else {
      const distFromEnd = regEnd - p.playHead;
      if (distFromEnd >= 0 && distFromEnd < seamFrames) {
        const intoWrap = (seamFrames - distFromEnd) % regLen;
        wrapRel = regStart + intoWrap;
        u = 1.0 - distFromEnd / seamFrames;
      }
    }

    if (wrapRel >= 0) {
      const clampedRel = clamp(wrapRel, 0, maxRelIdx);
      const wrapSeq = clamp(oldest + clampedRel, oldest, maxReadableSeq);
      if (
        tl.readFractionalBySeq(
          wrapSeq,
          sc.seamMagL,
          sc.seamPhaseL,
          sc.seamMagR,
          sc.seamPhaseR,
          sc.seamIfL,
          sc.seamIfR
        ) === TIMELINE_READ_OK
      ) {
        seamAlpha = 0.5 * (1.0 - Math.cos(Math.PI * clamp(u, 0, 1)));
      }
    }
  }

  const synthPhL = p.synthPhaseL;
  const synthPhR = p.synthPhaseR;
  const outMagL = p.outMagL;
  const outMagR = p.outMagR;
  const outPhL = p.outPhaseL;
  const outPhR = p.outPhaseR;
  const outIfL = p.outIfL;
  const outIfR = p.outIfR;
  const isNative1xForward =
    Math.abs(speed - 1.0) < 1e-4 && dir === 'forward' && pitchMode !== 'diffuse';
  const targetPolicy = isNative1xForward || pitchMode === 'sourcePhase'
    ? 'source'
    : pitchMode === 'diffuse'
      ? 'diffuse'
      : 'propagate';
  if (!p.phaseInitialized) {
    p.prevPhasePolicy = targetPolicy;
    p.phasePolicyBlend = 1.0;
  } else if (targetPolicy !== p.prevPhasePolicy) {
    p.prevPhasePolicy = targetPolicy;
    p.phasePolicyBlend = 0.25;
  } else if (p.phasePolicyBlend < 1.0) {
    p.phasePolicyBlend = Math.min(1.0, p.phasePolicyBlend + 0.25);
  }
  const policyBlend = p.phasePolicyBlend;
  const expectedOmega = frame.shared.omega;
  let peakOut = 0;

  for (let k = 0; k < numBins; k++) {
    const isReal = k === 0 || k === numBins - 1;
    let mL = sc.tmpMagL[k];
    let mR = sc.tmpMagR[k];
    let phSrcL = sc.tmpPhaseL[k];
    let phSrcR = sc.tmpPhaseR[k];
    let wL = resolveValidIf(sc.tmpIfL[k], expectedOmega[k]);
    let wR = resolveValidIf(sc.tmpIfR[k], expectedOmega[k]);

    if (seamAlpha > 1e-4) {
      const om = 1.0 - seamAlpha;
      mL = mL * om + sc.seamMagL[k] * seamAlpha;
      mR = mR * om + sc.seamMagR[k] * seamAlpha;
      phSrcL = wrapPhase(phSrcL + wrapPhase(sc.seamPhaseL[k] - phSrcL) * seamAlpha);
      phSrcR = wrapPhase(phSrcR + wrapPhase(sc.seamPhaseR[k] - phSrcR) * seamAlpha);
      const seamWL = resolveValidIf(sc.seamIfL[k], expectedOmega[k]);
      const seamWR = resolveValidIf(sc.seamIfR[k], expectedOmega[k]);
      wL = wL * om + seamWL * seamAlpha;
      wR = wR * om + seamWR * seamAlpha;
    }

    let phOutL;
    let phOutR;
    if (isReal) {
      phOutL = enforceRealBinPhase(phSrcL);
      phOutR = enforceRealBinPhase(phSrcR);
      synthPhL[k] = phOutL;
      synthPhR[k] = phOutR;
    } else if (targetPolicy === 'source') {
      if (policyBlend < 1.0 && p.phaseInitialized) {
        const propL = wrapPhase(synthPhL[k] + wL);
        const propR = wrapPhase(synthPhR[k] + wR);
        phOutL = wrapPhase(propL + wrapPhase(phSrcL - propL) * policyBlend);
        phOutR = wrapPhase(propR + wrapPhase(phSrcR - propR) * policyBlend);
      } else {
        phOutL = phSrcL;
        phOutR = phSrcR;
      }
      synthPhL[k] = phOutL;
      synthPhR[k] = phOutR;
    } else if (!p.phaseInitialized) {
      phOutL = phSrcL;
      phOutR = phSrcR;
      synthPhL[k] = phOutL;
      synthPhR[k] = phOutR;
    } else if (targetPolicy === 'diffuse') {
      const jit = (nextRand(state) - 0.5) * 0.85 * Math.PI;
      const diffL = wrapPhase(synthPhL[k] + wL + jit);
      const diffR = wrapPhase(synthPhR[k] + wR - jit * 0.7);
      phOutL = policyBlend < 1.0 ? wrapPhase(phSrcL + wrapPhase(diffL - phSrcL) * policyBlend) : diffL;
      phOutR = policyBlend < 1.0 ? wrapPhase(phSrcR + wrapPhase(diffR - phSrcR) * policyBlend) : diffR;
      synthPhL[k] = phOutL;
      synthPhR[k] = phOutR;
    } else {
      // 'phasePropagate': keep positive IF evolution even during reverse/variable speed
      const propL = wrapPhase(synthPhL[k] + wL);
      const propR = wrapPhase(synthPhR[k] + wR);
      phOutL = policyBlend < 1.0 ? wrapPhase(phSrcL + wrapPhase(propL - phSrcL) * policyBlend) : propL;
      phOutR = policyBlend < 1.0 ? wrapPhase(phSrcR + wrapPhase(propR - phSrcR) * policyBlend) : propR;
      synthPhL[k] = phOutL;
      synthPhR[k] = phOutR;
    }

    outMagL[k] = mL;
    outMagR[k] = mR;
    outPhL[k] = phOutL;
    outPhR[k] = phOutR;
    outIfL[k] = wL;
    outIfR[k] = wR;
    if (mL > peakOut) peakOut = mL;
    if (mR > peakOut) peakOut = mR;
  }
  p.phaseInitialized = true;

  // Publish 'loopOut' descriptor for SpectralSourceProvider
  p.outputRevision++;
  const desc = p.outputDescriptor;
  desc.sourceIdentity = `loopOut:${p.looperState.toLowerCase()}`;
  desc.available = true;
  desc.valid = true;
  desc.silent = peakOut <= 1e-9;
  desc.revision = p.outputRevision;
  desc.contentRevision = p.contentRevision;
  desc.transitionProgress = 1.0;
  desc.transitioning = false;
  desc.phaseCompatible = true;
  desc.representation = 'magPhaseIf';
  desc.channels = tl.channels;
  desc.hasPhase = true;
  desc.hasInstantFreq = true;
  desc.magnitude = outMagL;
  desc.magnitudeR = tl.channels === 2 ? outMagR : outMagL;
  desc.phase = outPhL;
  desc.phaseR = tl.channels === 2 ? outPhR : outPhL;
  desc.instantaneousFrequency = outIfL;
  desc.instantaneousFrequencyR = tl.channels === 2 ? outIfR : outIfL;

  // 6. Advance playHead cleanly with fractional wrap, seam boundary trigger & Ping-Pong reflection
  const prevPlayHead = p.playHead;
  const prevDirSign = dir === 'pingPong' ? p.pingPongDir : (dir === 'reverse' ? -1 : 1);
  let wrappedOrBounced = false;

  if (seamMode === 'overlappingHeads' && p.overlapActive) {
    p.overlapHead += p.overlapDir * speed;
  }

  if (dir === 'pingPong') {
    if (regLen <= 1e-4) {
      p.playHead = regStart;
    } else {
      p.playHead += p.pingPongDir * speed;
      let guard = 0;
      while ((p.playHead >= regEnd || p.playHead < regStart) && guard++ < 16) {
        wrappedOrBounced = true;
        if (seamMode === 'overlappingHeads' && p.overlapActive) {
          p.playHead = regStart + (((p.overlapHead - regStart) % regLen) + regLen) % regLen;
          p.pingPongDir = p.overlapDir;
          p.overlapActive = false;
          break;
        }
        if (p.playHead >= regEnd) {
          p.playHead = regEnd - (p.playHead - regEnd);
          p.pingPongDir = -1;
        } else if (p.playHead < regStart) {
          p.playHead = regStart + (regStart - p.playHead);
          p.pingPongDir = 1;
        }
      }
      if (wrappedOrBounced) p.lastOverdubSeq = -1;
      p.playHead = clamp(p.playHead, regStart, Math.max(regStart, regEnd - 1e-6));
    }
  } else if (dir === 'reverse') {
    p.playHead -= speed;
    if (p.playHead < regStart) {
      wrappedOrBounced = true;
      if (seamMode === 'overlappingHeads' && p.overlapActive) {
        p.playHead = regStart + (((p.overlapHead - regStart) % regLen) + regLen) % regLen;
        p.overlapActive = false;
      } else {
        p.playHead = regStart + (((p.playHead - regStart) % regLen) + regLen) % regLen;
      }
      p.lastOverdubSeq = -1;
    }
  } else {
    p.playHead += speed;
    if (p.playHead >= regEnd) {
      wrappedOrBounced = true;
      if (seamMode === 'overlappingHeads' && p.overlapActive) {
        p.playHead = regStart + ((p.overlapHead - regStart) % regLen);
        p.overlapActive = false;
      } else {
        p.playHead = regStart + ((p.playHead - regStart) % regLen);
      }
      p.lastOverdubSeq = -1;
    }
  }

  if (wrappedOrBounced && seamMode === 'fixedDuration' && seamFrames >= 1.0 && regLen > 2.0) {
    const maxFadeHops = Math.max(1, Math.floor((regLen / speed) * 0.45));
    const fadeHops = Math.max(1, Math.min(maxFadeHops, Math.round(seamFrames)));
    p.seamTailMagL.set(sc.tmpMagL);
    p.seamTailMagR.set(sc.tmpMagR);
    p.seamTailPhaseL.set(sc.tmpPhaseL);
    p.seamTailPhaseR.set(sc.tmpPhaseR);
    p.seamTailIfL.set(sc.tmpIfL);
    p.seamTailIfR.set(sc.tmpIfR);
    p.seamTailHead = prevPlayHead;
    p.seamTailDir = prevDirSign;
    p.seamFadeTotal = fadeHops;
    p.seamFadeRemaining = fadeHops;
  }

  // 7. Blend with Dry/Wet mix
  const useSmoothed = Boolean(context && context.inStftLoop && context.paramSmoothingEnabled);
  const mix = clamp(useSmoothed ? p.smoothedMix : parameters.mix, 0, 1);
  if (mix <= 1e-6) return;

  const dryMix = 1.0 - mix;
  const magL = frame.magL;
  const phaseL = frame.phaseL;
  const magR = frame.magR;
  const phaseR = frame.phaseR;

  if (mix >= 0.9999) {
    for (let k = 0; k < numBins; k++) {
      magL[k] = outMagL[k];
      phaseL[k] = outPhL[k];
      magR[k] = outMagR[k];
      phaseR[k] = outPhR[k];
    }
    return;
  }

  for (let k = 0; k < numBins; k++) {
    const isReal = k === 0 || k === numBins - 1;
    const rL = magL[k] * dryMix * Math.cos(phaseL[k]) + outMagL[k] * mix * Math.cos(outPhL[k]);
    const iL = isReal ? 0 : magL[k] * dryMix * Math.sin(phaseL[k]) + outMagL[k] * mix * Math.sin(outPhL[k]);
    const mL = clampSafeMagnitude(isReal ? Math.abs(rL) : Math.hypot(rL, iL));
    magL[k] = mL;
    phaseL[k] = isReal ? (rL < 0 ? Math.PI : 0) : (mL > 1e-12 ? Math.atan2(iL, rL) : 0);

    const rR = magR[k] * dryMix * Math.cos(phaseR[k]) + outMagR[k] * mix * Math.cos(outPhR[k]);
    const iR = isReal ? 0 : magR[k] * dryMix * Math.sin(phaseR[k]) + outMagR[k] * mix * Math.sin(outPhR[k]);
    const mR = clampSafeMagnitude(isReal ? Math.abs(rR) : Math.hypot(rR, iR));
    magR[k] = mR;
    phaseR[k] = isReal ? (rR < 0 ? Math.PI : 0) : (mR > 1e-12 ? Math.atan2(iR, rR) : 0);
  }
}

export function processLooperBypass(frame, state) {
  if (state && state.persistent && state.persistent.outputDescriptor.valid) {
    clearOutputDescriptor(state.persistent);
  }
}

export function captureLooperFrameToMemory(state, memoryBank, slotId = 'M1', options = {}) {
  if (!state || !state.persistent || !memoryBank) return false;
  const p = state.persistent;
  if (!p.allocated || p.recordedFrames <= 0 || !p.timeline) {
    p.lastCaptureResult = { ok: false, error: 'Looper has no recorded frames' };
    return false;
  }

  const existingSlot = typeof memoryBank.getSlot === 'function' ? memoryBank.getSlot(slotId) : null;
  if (existingSlot && existingSlot.occupied && !existingSlot.isFactory && options.allowOverwritePersonal === false) {
    p.lastCaptureResult = { ok: false, error: `Slot ${slotId} contains personal memory and overwrite is disabled` };
    return false;
  }

  const isStereo = p.timeline.channels === 2;
  const K = state.meta.numBins;
  let magL = p.outMagL;
  let phaseL = p.outPhaseL;
  let magR = p.outMagR;
  let phaseR = p.outPhaseR;

  // If currently stopped or hasn't rendered a playback frame yet, read directly at current playHead
  if (!p.outputDescriptor.valid && p.timeline.validFrames > 0) {
    const oldest = p.timeline.getOldestSeq();
    const seq = clamp(oldest + Math.floor(p.playHead), oldest, oldest + p.recordedFrames - 1);
    const st = p.timeline.readFrameBySeq(
      seq,
      state.scratch.tmpMagL,
      state.scratch.tmpPhaseL,
      state.scratch.tmpMagR,
      state.scratch.tmpPhaseR
    );
    if (st !== TIMELINE_READ_OK) {
      p.lastCaptureResult = { ok: false, error: `Failed to read timeline frame (code=${st})` };
      return false;
    }
    magL = state.scratch.tmpMagL;
    phaseL = state.scratch.tmpPhaseL;
    magR = state.scratch.tmpMagR;
    phaseR = state.scratch.tmpPhaseR;
  }

  const asset = {
    schema: 'fftpg.spectral-memory',
    version: 1,
    name: `Looper ${slotId}`,
    representation: 'complex',
    fftSize: state.meta.fftSize,
    overlap: state.meta.overlap,
    sampleRate: state.meta.sampleRate,
    window: state.meta.windowType || 'hann',
    channels: isStereo ? 2 : 1,
    data: {
      mag: Array.from(magL.subarray(0, K)),
      phase: Array.from(phaseL.subarray(0, K)),
      ...(isStereo
        ? {
            magR: Array.from(magR.subarray(0, K)),
            phaseR: Array.from(phaseR.subarray(0, K)),
          }
        : {}),
    },
  };
  const res = memoryBank.importAssetToSlot(slotId, asset, { isFactory: false });
  p.lastCaptureResult = res || { ok: false, error: 'Memory bank import failed' };
  return Boolean(res && res.ok);
}

export function exportLooperAsset(state, options = {}) {
  if (!state || !state.persistent || !state.persistent.timeline) return null;
  return state.persistent.timeline.exportAsset({ name: options.name || 'Looper Timeline' });
}

export function importLooperAsset(state, parameters, assetOrJson, options = {}) {
  if (!state || !state.persistent) return { ok: false, error: 'Looper state missing' };
  ensureLooperAllocated(state, parameters);
  const res = state.persistent.timeline.importAsset(assetOrJson, options);
  if (!res.ok) return res;
  const p = state.persistent;
  p.recordedFrames = p.timeline.validFrames;
  p.exactLoopFramesFloat = p.recordedFrames;
  p.playHead = 0;
  p.pingPongDir = 1;
  p.phaseInitialized = false;
  p.lastOverdubSeq = -1;
  p.contentRevision++;
  p.looperState = p.recordedFrames > 0 ? LOOPER_STATES.STOPPED : LOOPER_STATES.EMPTY;
  clearOutputDescriptor(p);
  return res;
}

export function estimateLooperResources(config, parameters = null, runtimeState = null) {
  const fftSize = config && config.fftSize ? config.fftSize : 2048;
  const overlap = config && config.overlap ? config.overlap : 4;
  const sampleRate = config && config.sampleRate ? config.sampleRate : 48000;
  const numBins = (fftSize >> 1) + 1;
  const profName = parameters && LOOPER_PROFILES[parameters.capacityProfile]
    ? parameters.capacityProfile
    : 'standard';
  const prof = getProfileConfig(profName);
  const tlEst = SpectralTimeline.estimateBytes({
    fftSize,
    overlap,
    sampleRate,
    durationSec: prof.durationSec,
    representation: prof.representation,
    channels: prof.channels,
  });

  // synthPhaseL/R + outMag/Phase/If L/R (8 buffers) + seamTailMag/Phase/If L/R (6 buffers) + scratch (18 buffers)
  const persistentExtraBytes = 14 * numBins * F32;
  const moduleScratchBytes = 18 * numBins * F32;
  const projectedPersistentBytes = tlEst.totalBytes + persistentExtraBytes;
  const projectedTotalBytes = projectedPersistentBytes + moduleScratchBytes;

  const isActive = parameters ? parameters.bypass === false : true;
  const hasRuntimeAllocated = Boolean(
    runtimeState && runtimeState.persistent && runtimeState.persistent.allocated && runtimeState.persistent.timeline
  );
  const actualTimelineBytes = hasRuntimeAllocated ? runtimeState.persistent.timeline.allocatedBytes : 0;
  const occupiedBytes = hasRuntimeAllocated ? runtimeState.persistent.timeline.occupiedBytes : 0;
  const isAllocated = runtimeState ? hasRuntimeAllocated : isActive;
  const actualPersistentBytes = runtimeState
    ? (hasRuntimeAllocated ? actualTimelineBytes + persistentExtraBytes : 0)
    : (isActive ? projectedPersistentBytes : 0);
  const actualScratchBytes = runtimeState
    ? (hasRuntimeAllocated ? moduleScratchBytes : 0)
    : (isActive ? moduleScratchBytes : 0);
  const retainedBytes = !isActive && hasRuntimeAllocated ? actualPersistentBytes + actualScratchBytes : 0;

  return {
    moduleId: 'looper',
    persistentBytes: actualPersistentBytes,
    scratchBytes: actualScratchBytes,
    coefficientBytes: 0,
    totalBytes: actualPersistentBytes + actualScratchBytes,
    details: {
      profile: profName,
      representation: prof.representation,
      channels: prof.channels,
      maxFrames: tlEst.maxFrames,
      effectiveDurationSec: tlEst.effectiveDurationSec,
      bytesPerFrame: tlEst.bytesPerFrame,
      timelineBytes: runtimeState ? actualTimelineBytes : (isActive ? tlEst.totalBytes : 0),
      occupiedBytes,
      retainedBytes,
      crossfadeAndOutputBytes: isAllocated ? persistentExtraBytes : 0,
      projectedTimelineBytes: tlEst.totalBytes,
      projectedPersistentBytes,
      projectedScratchBytes: moduleScratchBytes,
      projectedTotalBytes,
      lazyAllocated: true,
      allocated: isAllocated,
      active: isActive,
    },
    complexityClass: 'O(K)',
    opsPerFrameEstimate: null,
  };
}

export const looperModule = Object.freeze({
  descriptor: looperDescriptor,
  prepare: prepareLooper,
  reset: resetLooper,
  releaseResources: releaseLooperResources,
  updateParameters: updateLooperParameters,
  onParamChange: onLooperParamChange,
  stepFrameSmoother: stepLooperFrameSmoother,
  process: processLooper,
  processBypass: processLooperBypass,
  estimateResources: estimateLooperResources,
  ensureAllocated: ensureLooperAllocated,
  sendCommand: sendLooperCommand,
  captureToMemory: captureLooperFrameToMemory,
  exportAsset: exportLooperAsset,
  importAsset: importLooperAsset,
});
