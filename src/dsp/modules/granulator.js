/**
 * Spectral Granulator Module (id: 'granulator') — M7 Part C
 *
 * True spectral-domain granular engine operating directly on sequences of STFT
 * frames stored in an independent SpectralTimeline:
 * - Pre-allocated voice pool (4 / 6 / 8 voices per capacityProfile) with zero hot-path allocations
 * - Lazy control-rate allocation: bypassed instances allocate zero Timeline RAM
 * - Safe overwrite detection via Timeline sequence numbers (`TIMELINE_READ_OVERWRITTEN`)
 * - 6 granular envelopes: hann, triangle, trapezoid, exp, revExp, gaussian
 * - 3 phase policies: source, propagate (IF-based coherent stretching & reverse), diffuse
 * - Per-grain pitch transposition, band-limited grains (full / band / randomBand),
 *   transport sync, voice stealing (oldest / quietest / skip), and stereo pan/spread
 *
 * Pure ES module, zero DOM/Web Audio/Node dependencies, zero hot-path allocations.
 */

import { TWO_PI, HALF_PI, clamp, wrapPhase, finiteOr } from '../core/math.js';
import { DEFAULT_RNG_SEEDS, stepXorshift32 } from '../core/prng.js';
import { SPECTRAL_REPRESENTATIONS } from '../core/spectral-frame.js';
import { STATE_POLICIES } from '../runtime/state-lifecycle.js';
import { clampSafeMagnitude } from '../core/spectral-normalization.js';
import {
  SpectralTimeline,
  TIMELINE_CAPACITY_PROFILES,
  TIMELINE_READ_OK,
  TIMELINE_READ_OVERWRITTEN,
  computeTimelineMaxFrames,
} from '../core/spectral-timeline.js';
import { MUSICAL_DIVISIONS, divisionToBeats } from '../modulation/transport.js';

const F32 = Float32Array.BYTES_PER_ELEMENT;

export const GRANULATOR_PROFILES = Object.freeze({
  compact: Object.freeze({ durationSec: 0.5, channels: 1, representation: 'magnitude', maxVoices: 4 }),
  standard: Object.freeze({ durationSec: 2.0, channels: 2, representation: 'magPhaseIf', maxVoices: 6 }),
  extended: Object.freeze({ durationSec: 4.0, channels: 2, representation: 'magPhaseIf', maxVoices: 8 }),
});

export const GRANULATOR_SOURCES = Object.freeze(['moduleInput', 'inputA', 'inputB', 'loopOut']);
export const GRANULATOR_POS_MODES = Object.freeze(['relative', 'absolute', 'random', 'scan']);
export const GRANULATOR_ENVELOPES = Object.freeze([
  'hann',
  'triangle',
  'trapezoid',
  'exp',
  'revExp',
  'gaussian',
]);
export const GRANULATOR_PHASE_MODES = Object.freeze(['source', 'propagate', 'diffuse']);
export const GRANULATOR_BAND_MODES = Object.freeze(['full', 'band', 'randomBand']);
export const GRANULATOR_STEREO_MODES = Object.freeze(['preserve', 'linked', 'panPerGrain']);
export const GRANULATOR_STEAL_MODES = Object.freeze(['oldest', 'quietest', 'skip']);

export const GRANULATOR_PARAM_SPECS = Object.freeze({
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
  source: Object.freeze({
    type: 'enum',
    values: GRANULATOR_SOURCES,
    default: 'moduleInput',
    unit: null,
    mutability: 'topological',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: true,
  }),
  mix: Object.freeze({
    type: 'number',
    min: 0,
    max: 1,
    default: 0.75,
    unit: 'ratio',
    mutability: 'realtime',
    smoothing: { kind: 'frame-exponential', tauMs: 18 },
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  grainSizeMs: Object.freeze({
    type: 'number',
    min: 30,
    max: 1000,
    default: 180,
    unit: 'ms',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  density: Object.freeze({
    type: 'number',
    min: 0.5,
    max: 30,
    default: 6.0,
    unit: 'Hz',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  syncMode: Object.freeze({
    type: 'enum',
    values: Object.freeze(['free', 'sync']),
    default: 'free',
    unit: null,
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  syncDivision: Object.freeze({
    type: 'enum',
    values: MUSICAL_DIVISIONS,
    default: '1/8',
    unit: null,
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  position: Object.freeze({
    type: 'number',
    min: 0,
    max: 1,
    default: 0.15,
    unit: 'ratio',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  positionMode: Object.freeze({
    type: 'enum',
    values: GRANULATOR_POS_MODES,
    default: 'relative',
    unit: null,
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  positionJitter: Object.freeze({
    type: 'number',
    min: 0,
    max: 1,
    default: 0.15,
    unit: 'ratio',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  rate: Object.freeze({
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
  reverse: Object.freeze({
    type: 'boolean',
    default: false,
    unit: null,
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  reverseProb: Object.freeze({
    type: 'number',
    min: 0,
    max: 1,
    default: 0.0,
    unit: 'ratio',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  pitchSemitones: Object.freeze({
    type: 'number',
    min: -24,
    max: 24,
    default: 0.0,
    unit: 'semitones',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  pitchJitter: Object.freeze({
    type: 'number',
    min: 0,
    max: 12,
    default: 0.0,
    unit: 'semitones',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  envelope: Object.freeze({
    type: 'enum',
    values: GRANULATOR_ENVELOPES,
    default: 'hann',
    unit: null,
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  phaseMode: Object.freeze({
    type: 'enum',
    values: GRANULATOR_PHASE_MODES,
    default: 'propagate',
    unit: null,
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  bandMode: Object.freeze({
    type: 'enum',
    values: GRANULATOR_BAND_MODES,
    default: 'full',
    unit: null,
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  freqMin: Object.freeze({
    type: 'number',
    min: 20,
    max: 20000,
    default: 120,
    unit: 'Hz',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  freqMax: Object.freeze({
    type: 'number',
    min: 20,
    max: 20000,
    default: 8000,
    unit: 'Hz',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  spread: Object.freeze({
    type: 'number',
    min: 0,
    max: 1,
    default: 0.5,
    unit: 'ratio',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  stereoMode: Object.freeze({
    type: 'enum',
    values: GRANULATOR_STEREO_MODES,
    default: 'preserve',
    unit: null,
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  grainGain: Object.freeze({
    type: 'number',
    min: 0.1,
    max: 2.0,
    default: 1.0,
    unit: 'ratio',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  holdHistory: Object.freeze({
    type: 'boolean',
    default: false,
    unit: null,
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  voiceSteal: Object.freeze({
    type: 'enum',
    values: GRANULATOR_STEAL_MODES,
    default: 'oldest',
    unit: null,
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  seed: Object.freeze({
    type: 'int',
    min: 1,
    max: 65535,
    default: 1337,
    unit: null,
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
});

export const granulatorDescriptor = Object.freeze({
  id: 'granulator',
  name: 'Spectral Granulator',
  shortName: 'Granulator',
  category: 'time-spectral',
  accentColor: '#f59e0b',
  version: '1.0.0',
  inputs: Object.freeze(['mainStereo', 'sidechainOptional', 'loopOutOptional']),
  outputs: Object.freeze(['mainStereo']),
  domain: SPECTRAL_REPRESENTATIONS.POLAR,
  preferredRepresentation: SPECTRAL_REPRESENTATIONS.POLAR,
  stereoMode: 'linked-or-spread',
  stateful: true,
  stochastic: true,
  usesSidechain: false,
  usesTimeline: true,
  latencyFrames: 0,
  resetOnBypass: false,
  resetOnReorder: false,
  supportedBackends: Object.freeze(['js-audioworklet', 'js-offline']),
  compilerSuitability: 'configurable',
  embeddedClassification: 'memoryIntensive',
  parameters: GRANULATOR_PARAM_SPECS,
});

function getProfileConfig(profileName) {
  return GRANULATOR_PROFILES[profileName] || GRANULATOR_PROFILES.standard;
}

function createGrainVoice(numBins) {
  return {
    active: false,
    sourcePosition: 0,
    durationFrames: 4,
    ageFrames: 0,
    playbackRate: 1.0,
    direction: 1,
    pitchRatio: 1.0,
    gain: 1.0,
    pan: 0.0,
    bandStartBin: 1,
    bandEndBin: Math.max(1, numBins - 2),
    phaseInitialized: false,
    synthPhaseL: new Float32Array(numBins),
    synthPhaseR: new Float32Array(numBins),
  };
}

function evalGrainEnvelope(u, shape) {
  const x = clamp(u, 0, 1);
  if (shape === 'triangle') {
    return x < 0.5 ? x * 2.0 : (1.0 - x) * 2.0;
  }
  if (shape === 'trapezoid') {
    if (x < 0.2) return x / 0.2;
    if (x > 0.8) return (1.0 - x) / 0.2;
    return 1.0;
  }
  if (shape === 'exp') {
    return Math.exp(-3.5 * x) * Math.min(1.0, x * 8.0);
  }
  if (shape === 'revExp') {
    return Math.exp(-3.5 * (1.0 - x)) * Math.min(1.0, (1.0 - x) * 8.0);
  }
  if (shape === 'gaussian') {
    const z = (x - 0.5) / 0.22;
    return Math.exp(-0.5 * z * z);
  }
  // 'hann'
  return 0.5 * (1.0 - Math.cos(TWO_PI * x));
}

function nextRand(state) {
  state.persistent.rngState = stepXorshift32(state.persistent.rngState);
  return (state.persistent.rngState >>> 0) / 4294967296;
}

function allocateGranulatorResources(state, profileName, sourceName) {
  const meta = state.meta;
  const prof = getProfileConfig(profileName);
  const maxFrames = computeTimelineMaxFrames(meta.sampleRate, meta.hopSize, prof.durationSec, 8, 8192);
  const numBins = meta.numBins;

  state.persistent.timeline = new SpectralTimeline({
    fftSize: meta.fftSize,
    overlap: meta.overlap,
    sampleRate: meta.sampleRate,
    windowType: meta.windowType,
    representation: prof.representation,
    channels: prof.channels,
    maxFrames,
    captureOrigin: sourceName || 'moduleInput',
  });

  const voices = [];
  for (let i = 0; i < prof.maxVoices; i++) {
    voices.push(createGrainVoice(numBins));
  }
  state.persistent.voices = voices;
  state.persistent.profile = profileName;
  state.persistent.allocated = true;

  if (!state.scratch.tmpMagL || state.scratch.tmpMagL.length !== numBins) {
    state.scratch = {
      tmpMagL: new Float32Array(numBins),
      tmpPhaseL: new Float32Array(numBins),
      tmpIfL: new Float32Array(numBins),
      tmpMagR: new Float32Array(numBins),
      tmpPhaseR: new Float32Array(numBins),
      tmpIfR: new Float32Array(numBins),
      outReL: new Float32Array(numBins),
      outImL: new Float32Array(numBins),
      outReR: new Float32Array(numBins),
      outImR: new Float32Array(numBins),
    };
  }
}

export function ensureGranulatorAllocated(state, parameters) {
  const profName = parameters && GRANULATOR_PROFILES[parameters.capacityProfile]
    ? parameters.capacityProfile
    : 'standard';
  if (!state.persistent.allocated || state.persistent.profile !== profName || !state.persistent.timeline) {
    allocateGranulatorResources(state, profName, parameters ? parameters.source : 'moduleInput');
  }
}

export function prepareGranulator(config, _shared, parameters) {
  const numBins = (config.fftSize >> 1) + 1;
  const hopSize = config.fftSize / config.overlap;
  const seed = parameters && Number.isFinite(parameters.seed) ? (parameters.seed | 0) || DEFAULT_RNG_SEEDS.granulator : DEFAULT_RNG_SEEDS.granulator;

  const state = {
    persistent: {
      allocated: false,
      profile: (parameters && parameters.capacityProfile) || 'standard',
      timeline: null,
      voices: [],
      rngState: (seed * 0x9e3779b1) | 0 || DEFAULT_RNG_SEEDS.granulator,
      spawnPhase: 1.0, // spawn immediately when material exists
      lastSyncTick: -1,
      scanPos: 0.0,
      pendingSpawns: 0,
      smoothedMix: parameters ? parameters.mix : GRANULATOR_PARAM_SPECS.mix.default,
      activeVoiceCount: 0,
      spawnedCount: 0,
      stolenCount: 0,
      skippedCount: 0,
      overwrittenDropCount: 0,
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
      hopMs: (hopSize / config.sampleRate) * 1000,
    },
  };

  // Lazy allocation: only allocate multi-megabyte Timeline when module is actually active (bypass: false)
  if (parameters && parameters.bypass === false) {
    ensureGranulatorAllocated(state, parameters);
  }
  return state;
}

export function resetGranulator(state, policy = STATE_POLICIES.RESET, parameters = null) {
  if (policy === STATE_POLICIES.PRESERVE) return;
  const seed = parameters && Number.isFinite(parameters.seed) ? (parameters.seed | 0) || 1337 : 1337;
  state.persistent.rngState = (seed * 0x9e3779b1) | 0 || DEFAULT_RNG_SEEDS.granulator;
  state.persistent.spawnPhase = 1.0;
  state.persistent.lastSyncTick = -1;
  state.persistent.scanPos = 0.0;
  state.persistent.pendingSpawns = 0;
  state.persistent.activeVoiceCount = 0;
  if (parameters) {
    state.persistent.smoothedMix = parameters.mix;
  }
  if (state.persistent.timeline) {
    state.persistent.timeline.clear();
  }
  for (let i = 0; i < state.persistent.voices.length; i++) {
    state.persistent.voices[i].active = false;
    state.persistent.voices[i].phaseInitialized = false;
  }
}

export function clearGranulatorHistory(state) {
  if (!state || !state.persistent) return false;
  if (state.persistent.timeline) {
    state.persistent.timeline.clear();
  }
  for (let i = 0; i < state.persistent.voices.length; i++) {
    state.persistent.voices[i].active = false;
    state.persistent.voices[i].phaseInitialized = false;
  }
  state.persistent.activeVoiceCount = 0;
  return true;
}

export function requestGranulatorSpawn(state) {
  if (!state || !state.persistent) return false;
  state.persistent.pendingSpawns = Math.min(8, (state.persistent.pendingSpawns || 0) + 1);
  return true;
}

export function onGranulatorParamChange(state, parameters, key, prevVal, newVal) {
  if (key === 'bypass' && newVal === false) {
    ensureGranulatorAllocated(state, parameters);
  } else if (key === 'capacityProfile' && prevVal !== newVal && !parameters.bypass) {
    ensureGranulatorAllocated(state, parameters);
  } else if (key === 'seed' && prevVal !== newVal) {
    const s = (Math.round(newVal) | 0) || 1337;
    state.persistent.rngState = (s * 0x9e3779b1) | 0 || DEFAULT_RNG_SEEDS.granulator;
  } else if (key === 'source' && state.persistent.timeline && prevVal !== newVal) {
    state.persistent.timeline.captureOrigin = newVal;
  }
}

export function updateGranulatorParameters() {
  // Parameters evaluated dynamically per frame / grain spawn
}

export function stepGranulatorFrameSmoother(state, parameters, alpha, snap) {
  if (snap) {
    state.persistent.smoothedMix = parameters.mix;
    return;
  }
  state.persistent.smoothedMix = state.persistent.smoothedMix * alpha + parameters.mix * (1 - alpha);
}

export function requiresGranulatorSidechain(parameters) {
  return Boolean(parameters && !parameters.bypass && parameters.source === 'inputB');
}

function selectVoiceSlot(voices, stealMode) {
  for (let i = 0; i < voices.length; i++) {
    if (!voices[i].active) return { voice: voices[i], stolen: false };
  }
  if (stealMode === 'skip' || voices.length === 0) return { voice: null, stolen: false };

  let bestIdx = 0;
  if (stealMode === 'quietest') {
    let minMetric = Infinity;
    for (let i = 0; i < voices.length; i++) {
      const v = voices[i];
      const u = clamp(v.ageFrames / Math.max(1, v.durationFrames), 0, 1);
      const metric = evalGrainEnvelope(u, 'hann') * v.gain;
      if (metric < minMetric) {
        minMetric = metric;
        bestIdx = i;
      }
    }
  } else {
    // 'oldest'
    let maxAge = -1;
    for (let i = 0; i < voices.length; i++) {
      if (voices[i].ageFrames > maxAge) {
        maxAge = voices[i].ageFrames;
        bestIdx = i;
      }
    }
  }
  return { voice: voices[bestIdx], stolen: true };
}

function spawnGrainInPool(state, parameters) {
  const tl = state.persistent.timeline;
  const voices = state.persistent.voices;
  if (!tl || tl.validFrames < 1 || voices.length === 0) return false;

  const { voice, stolen } = selectVoiceSlot(voices, parameters.voiceSteal);
  if (!voice) {
    state.persistent.skippedCount++;
    return false;
  }
  if (stolen) state.persistent.stolenCount++;

  const numBins = state.meta.numBins;
  const binHz = state.meta.sampleRate / state.meta.fftSize;
  const hopMs = state.meta.hopMs;
  const minFrames = Math.max(3, Math.ceil(30 / hopMs));
  const durFrames = Math.max(minFrames, Math.round(clamp(parameters.grainSizeMs, 30, 1000) / hopMs));

  const oldest = tl.getOldestSeq();
  const latest = tl.getLatestSeq();
  const span = Math.max(0, latest - oldest);

  const jitter = (nextRand(state) * 2.0 - 1.0) * clamp(parameters.positionJitter, 0, 1);
  let posNorm = clamp(parameters.position, 0, 1);
  if (parameters.positionMode === 'random') {
    posNorm = nextRand(state);
  } else if (parameters.positionMode === 'scan') {
    posNorm = state.persistent.scanPos;
  }
  posNorm = clamp(posNorm + jitter * 0.5, 0, 1);

  const rRev = nextRand(state);
  const isRev = Boolean(parameters.reverse) || rRev < clamp(parameters.reverseProb, 0, 1);
  const direction = isRev ? -1 : 1;
  const rate = clamp(finiteOr(parameters.rate, 1.0), 0.25, 4.0);

  let startSeq;
  if (parameters.positionMode === 'relative') {
    // 0 = present (latest), 1 = oldest in history
    startSeq = latest - posNorm * span;
  } else {
    // 'absolute', 'random', 'scan': 0 = oldest, 1 = latest
    startSeq = oldest + posNorm * span;
  }

  // Clamp starting sequence safely inside valid region when walking forward/backward
  startSeq = clamp(startSeq, oldest, latest);

  const pitchJit = (nextRand(state) * 2.0 - 1.0) * clamp(parameters.pitchJitter, 0, 12);
  const totalSemis = clamp(parameters.pitchSemitones + pitchJit, -36, 36);
  const pitchRatio = Math.pow(2, totalSemis / 12);

  let pan = 0;
  const spread = clamp(parameters.spread, 0, 1);
  if (parameters.stereoMode === 'panPerGrain' || spread > 1e-4) {
    if (parameters.stereoMode !== 'linked') {
      pan = (nextRand(state) * 2.0 - 1.0) * spread;
    }
  }

  let bandStartBin = 1;
  let bandEndBin = Math.max(1, numBins - 2);
  if (parameters.bandMode === 'band') {
    const fLo = Math.min(parameters.freqMin, parameters.freqMax);
    const fHi = Math.max(parameters.freqMin, parameters.freqMax);
    bandStartBin = clamp(Math.floor(fLo / binHz), 1, bandEndBin);
    bandEndBin = clamp(Math.ceil(fHi / binHz), bandStartBin, Math.max(1, numBins - 2));
  } else if (parameters.bandMode === 'randomBand') {
    const totalSpan = Math.max(4, bandEndBin - 1);
    const center = 1 + Math.floor(nextRand(state) * totalSpan);
    const halfW = Math.max(2, Math.floor(totalSpan * (0.08 + 0.18 * nextRand(state))));
    bandStartBin = clamp(center - halfW, 1, bandEndBin);
    bandEndBin = clamp(center + halfW, bandStartBin, Math.max(1, numBins - 2));
  }

  voice.active = true;
  voice.sourcePosition = startSeq;
  voice.durationFrames = durFrames;
  voice.ageFrames = 0;
  voice.playbackRate = rate;
  voice.direction = direction;
  voice.pitchRatio = pitchRatio;
  voice.gain = clamp(parameters.grainGain, 0.1, 2.0);
  voice.pan = pan;
  voice.bandStartBin = bandStartBin;
  voice.bandEndBin = bandEndBin;
  voice.phaseInitialized = false;

  state.persistent.spawnedCount++;
  return true;
}

export function processGranulator(frame, state, parameters, context) {
  ensureGranulatorAllocated(state, parameters);

  const tl = state.persistent.timeline;
  const voices = state.persistent.voices;
  const numBins = frame.numBins;
  const maxBin = numBins - 2;
  const hopSec = state.meta.hopSize / state.meta.sampleRate;

  // 1. Capture incoming spectral frame into timeline unless Hold History is enabled
  if (!parameters.holdHistory) {
    const src = parameters.source || 'moduleInput';
    if (src === 'inputB') {
      if (frame.sidechain && frame.sidechain.valid) {
        tl.writeFramePolar(frame.sidechain.mag, frame.sidechain.phase, null, null, frame.shared.omega);
      }
    } else if (src === 'loopOut') {
      const ld = context && context.looperOutputDescriptor;
      if (ld && ld.valid && ld.magnitude) {
        tl.writeFramePolar(
          ld.magnitude,
          ld.phase,
          ld.channels === 2 ? ld.magnitudeR : null,
          ld.channels === 2 ? ld.phaseR : null,
          frame.shared.omega
        );
      }
    } else if (src === 'inputA' && context && context.inputAMagL) {
      tl.writeFramePolar(
        context.inputAMagL,
        context.inputAPhaseL,
        context.inputAMagR,
        context.inputAPhaseR,
        frame.shared.omega
      );
    } else {
      tl.writeFramePolar(frame.magL, frame.phaseL, frame.magR, frame.phaseR, frame.shared.omega);
    }
  }

  // Advance scan position smoothly
  state.persistent.scanPos = (state.persistent.scanPos + hopSec * 0.25) % 1.0;

  // 2. Evaluate grain spawn triggers (density / sync / manual)
  let spawnCount = 0;
  if (state.persistent.pendingSpawns > 0) {
    spawnCount += state.persistent.pendingSpawns;
    state.persistent.pendingSpawns = 0;
  }

  if (parameters.syncMode === 'sync' && context && context.transport) {
    const tr = context.transport;
    if (tr.playing) {
      const divBeats = divisionToBeats(
        parameters.syncDivision || '1/8',
        tr.timeSignatureNumerator,
        tr.timeSignatureDenominator
      );
      const tick = divBeats > 0 ? Math.floor(Math.max(0, tr.beatPosition) / divBeats) : 0;
      if (state.persistent.lastSyncTick !== tick) {
        state.persistent.lastSyncTick = tick;
        spawnCount++;
      }
    }
  } else {
    state.persistent.spawnPhase += clamp(parameters.density, 0.5, 30) * hopSec;
    if (state.persistent.spawnPhase >= 1.0) {
      const n = Math.min(2, Math.floor(state.persistent.spawnPhase));
      state.persistent.spawnPhase -= n;
      spawnCount += n;
    }
  }

  for (let s = 0; s < spawnCount; s++) {
    spawnGrainInPool(state, parameters);
  }

  // 3. Accumulate active voices into Cartesian scratch
  const outReL = state.scratch.outReL;
  const outImL = state.scratch.outImL;
  const outReR = state.scratch.outReR;
  const outImR = state.scratch.outImR;
  outReL.fill(0);
  outImL.fill(0);
  outReR.fill(0);
  outImR.fill(0);

  const tmpMagL = state.scratch.tmpMagL;
  const tmpPhaseL = state.scratch.tmpPhaseL;
  const tmpIfL = state.scratch.tmpIfL;
  const tmpMagR = state.scratch.tmpMagR;
  const tmpPhaseR = state.scratch.tmpPhaseR;
  const tmpIfR = state.scratch.tmpIfR;
  const expectedOmega = frame.shared.omega;
  const phaseMode = parameters.phaseMode || 'propagate';
  const envShape = parameters.envelope || 'hann';
  const stereoMode = parameters.stereoMode || 'preserve';
  const spread = clamp(parameters.spread, 0, 1);

  let activeCount = 0;
  let weightSum = 0;

  for (let vIdx = 0; vIdx < voices.length; vIdx++) {
    const v = voices[vIdx];
    if (!v.active) continue;

    if (v.ageFrames >= v.durationFrames) {
      v.active = false;
      continue;
    }

    const readSeq = v.sourcePosition + v.direction * v.ageFrames * v.playbackRate;
    const oldest = tl.getOldestSeq();
    const latest = tl.getLatestSeq();

    // Detect overwritten frames explicitly (never read stale wrapped memory)
    if (readSeq < oldest - 1e-4) {
      if (v.ageFrames === 0 && tl.validFrames > 0) {
        v.sourcePosition = oldest;
      } else {
        v.active = false;
        state.persistent.overwrittenDropCount++;
        continue;
      }
    }

    const clampedSeq = clamp(readSeq, oldest, latest);
    const readStatus = tl.readFractionalBySeq(
      clampedSeq,
      tmpMagL,
      tmpPhaseL,
      tmpMagR,
      tmpPhaseR,
      tmpIfL,
      tmpIfR
    );

    if (readStatus === TIMELINE_READ_OVERWRITTEN || readStatus !== TIMELINE_READ_OK) {
      v.active = false;
      if (readStatus === TIMELINE_READ_OVERWRITTEN) {
        state.persistent.overwrittenDropCount++;
      }
      continue;
    }

    activeCount++;
    const u = (v.ageFrames + 0.5) / v.durationFrames;
    const env = evalGrainEnvelope(u, envShape);
    const w = env * v.gain;
    weightSum += w;

    // Equal-power stereo pan gain for panPerGrain / spread
    const usePan = stereoMode === 'panPerGrain' || spread > 1e-4;
    let panL = 1.0;
    let panR = 1.0;
    if (usePan && stereoMode !== 'linked') {
      const ang = (clamp(v.pan, -1, 1) * 0.5 + 0.5) * HALF_PI;
      panL = Math.cos(ang) * Math.SQRT2;
      panR = Math.sin(ang) * Math.SQRT2;
    }

    const pL = v.synthPhaseL;
    const pR = v.synthPhaseR;
    const bStart = v.bandStartBin;
    const bEnd = v.bandEndBin;
    const pr = v.pitchRatio;
    const invPr = 1.0 / pr;
    const pitchActive = Math.abs(pr - 1.0) > 1e-3;
    const isInit = v.phaseInitialized;
    const hasTlPhase = tl.representation !== 'magnitude';
    const hasTlIf = tl.representation === 'magPhaseIf';

    for (let k = bStart; k <= bEnd; k++) {
      // Smooth 2-bin edge taper when band-limited
      let bandGain = 1.0;
      if (bStart > 1 && k - bStart < 2) bandGain *= (k - bStart + 1) / 3.0;
      if (bEnd < maxBin && bEnd - k < 2) bandGain *= (bEnd - k + 1) / 3.0;

      let mL;
      let mR;
      let baseIfL;
      let baseIfR;
      let srcPhL;
      let srcPhR;

      if (!pitchActive) {
        mL = tmpMagL[k];
        mR = tmpMagR[k];
        srcPhL = hasTlPhase ? tmpPhaseL[k] : expectedOmega[k];
        srcPhR = hasTlPhase ? tmpPhaseR[k] : expectedOmega[k];
        baseIfL = hasTlIf ? tmpIfL[k] : expectedOmega[k];
        baseIfR = hasTlIf ? tmpIfR[k] : expectedOmega[k];
      } else {
        const srcPos = k * invPr;
        if (srcPos < 1 || srcPos > maxBin) continue;
        const lo = Math.floor(srcPos);
        const hi = lo < maxBin ? lo + 1 : lo;
        const f = srcPos - lo;
        const omf = 1.0 - f;
        mL = tmpMagL[lo] * omf + tmpMagL[hi] * f;
        mR = tmpMagR[lo] * omf + tmpMagR[hi] * f;
        srcPhL = hasTlPhase ? tmpPhaseL[lo] : expectedOmega[lo];
        srcPhR = hasTlPhase ? tmpPhaseR[lo] : expectedOmega[lo];
        baseIfL = (hasTlIf ? tmpIfL[lo] * omf + tmpIfL[hi] * f : expectedOmega[lo] * omf + expectedOmega[hi] * f) * pr;
        baseIfR = (hasTlIf ? tmpIfR[lo] * omf + tmpIfR[hi] * f : expectedOmega[lo] * omf + expectedOmega[hi] * f) * pr;
      }

      let outPhL;
      let outPhR;

      if (phaseMode === 'source' && hasTlPhase && !pitchActive) {
        outPhL = srcPhL;
        outPhR = srcPhR;
        pL[k] = outPhL;
        pR[k] = outPhR;
      } else if (!isInit) {
        outPhL = hasTlPhase ? srcPhL : nextRand(state) * TWO_PI - Math.PI;
        outPhR = stereoMode === 'linked' ? outPhL : hasTlPhase ? srcPhR : outPhL;
        pL[k] = outPhL;
        pR[k] = outPhR;
      } else if (phaseMode === 'diffuse') {
        const jitL = (nextRand(state) - 0.5) * 0.9 * Math.PI;
        const jitR = stereoMode === 'linked' ? jitL : (nextRand(state) - 0.5) * 0.9 * Math.PI;
        outPhL = wrapPhase(pL[k] + baseIfL + jitL);
        outPhR = wrapPhase(pR[k] + baseIfR + jitR);
        pL[k] = outPhL;
        pR[k] = outPhR;
      } else {
        // 'propagate' (coherent resynthesis using positive IF regardless of forward/reverse walk)
        outPhL = wrapPhase(pL[k] + baseIfL);
        outPhR = stereoMode === 'linked' ? outPhL : wrapPhase(pR[k] + baseIfR);
        pL[k] = outPhL;
        pR[k] = outPhR;
      }

      const gL = mL * w * bandGain * panL;
      const gR = mR * w * bandGain * panR;
      outReL[k] += gL * Math.cos(outPhL);
      outImL[k] += gL * Math.sin(outPhL);
      outReR[k] += gR * Math.cos(outPhR);
      outImR[k] += gR * Math.sin(outPhR);
    }

    v.phaseInitialized = true;
    v.ageFrames++;
    if (v.ageFrames >= v.durationFrames) {
      v.active = false;
    }
  }

  state.persistent.activeVoiceCount = activeCount;

  // 4. Smooth overlap normalization & Dry/Wet mix
  const useSmoothed = Boolean(context && context.inStftLoop && context.paramSmoothingEnabled);
  const mix = clamp(useSmoothed ? state.persistent.smoothedMix : parameters.mix, 0, 1);
  if (mix <= 1e-6) return;

  const dryMix = 1.0 - mix;
  const wetNorm = weightSum > 1.0 ? 1.0 / Math.sqrt(weightSum) : 1.0;
  const wetGain = mix * wetNorm;

  const magL = frame.magL;
  const phaseL = frame.phaseL;
  const magR = frame.magR;
  const phaseR = frame.phaseR;

  for (let k = 0; k < numBins; k++) {
    const dMagL = magL[k];
    const dPhL = phaseL[k];
    const rL = dMagL * dryMix * Math.cos(dPhL) + outReL[k] * wetGain;
    const iL = dMagL * dryMix * Math.sin(dPhL) + outImL[k] * wetGain;
    const mOutL = clampSafeMagnitude(Math.hypot(rL, iL));
    magL[k] = mOutL;
    phaseL[k] = mOutL > 1e-12 ? Math.atan2(iL, rL) : 0;

    const dMagR = magR[k];
    const dPhR = phaseR[k];
    const rR = dMagR * dryMix * Math.cos(dPhR) + outReR[k] * wetGain;
    const iR = dMagR * dryMix * Math.sin(dPhR) + outImR[k] * wetGain;
    const mOutR = clampSafeMagnitude(Math.hypot(rR, iR));
    magR[k] = mOutR;
    phaseR[k] = mOutR > 1e-12 ? Math.atan2(iR, rR) : 0;
  }
}

export function processGranulatorBypass() {
  // O(1) when bypassed
}

export function estimateGranulatorResources(config, parameters = null) {
  const fftSize = config && config.fftSize ? config.fftSize : 2048;
  const overlap = config && config.overlap ? config.overlap : 4;
  const sampleRate = config && config.sampleRate ? config.sampleRate : 48000;
  const numBins = (fftSize >> 1) + 1;
  const profName = parameters && GRANULATOR_PROFILES[parameters.capacityProfile]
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

  const voicePoolBytes = prof.maxVoices * 2 * numBins * F32; // synthPhaseL + synthPhaseR per voice
  const moduleScratchBytes = 10 * numBins * F32; // tmpMag/Phase/If L+R + outRe/Im L+R
  const projectedPersistentBytes = tlEst.totalBytes + voicePoolBytes;
  const projectedTotalBytes = projectedPersistentBytes + moduleScratchBytes;

  const isAllocated = parameters ? parameters.bypass === false : true;
  return {
    moduleId: 'granulator',
    persistentBytes: isAllocated ? projectedPersistentBytes : 0,
    scratchBytes: isAllocated ? moduleScratchBytes : 0,
    coefficientBytes: 0,
    totalBytes: isAllocated ? projectedTotalBytes : 0,
    details: {
      profile: profName,
      representation: prof.representation,
      channels: prof.channels,
      maxVoices: prof.maxVoices,
      maxFrames: tlEst.maxFrames,
      effectiveDurationSec: tlEst.effectiveDurationSec,
      bytesPerFrame: tlEst.bytesPerFrame,
      timelineBytes: tlEst.totalBytes,
      voicePoolBytes,
      projectedTimelineBytes: tlEst.totalBytes,
      projectedPersistentBytes,
      projectedScratchBytes: moduleScratchBytes,
      projectedTotalBytes,
      lazyAllocated: true,
      allocated: isAllocated,
    },
    complexityClass: 'O(V * K)',
    opsPerFrameEstimate: null,
  };
}

export const granulatorModule = Object.freeze({
  descriptor: granulatorDescriptor,
  prepare: prepareGranulator,
  reset: resetGranulator,
  updateParameters: updateGranulatorParameters,
  onParamChange: onGranulatorParamChange,
  stepFrameSmoother: stepGranulatorFrameSmoother,
  requiresSidechain: requiresGranulatorSidechain,
  process: processGranulator,
  processBypass: processGranulatorBypass,
  estimateResources: estimateGranulatorResources,
  ensureAllocated: ensureGranulatorAllocated,
  clearHistory: clearGranulatorHistory,
  requestSpawn: requestGranulatorSpawn,
});
