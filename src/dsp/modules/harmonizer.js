/**
 * Spectral Harmonizer Module (id: 'harmonizer') — M7 Part G
 *
 * Shared-analysis multi-voice Phase Vocoder harmonizer:
 * - Analysis runs ONCE per channel (instantaneous frequency, peak detection + ROI,
 *   spectral flux transient detection, and optional log-band envelope/residual
 *   for formant preservation), and up to 4 voices synthesize from that shared analysis.
 * - Modes:
 *   - 'fixed': independent per-voice v1..v4 semitone + cent intervals
 *   - 'chordStack': chord presets ('octave', 'fifth', 'major', 'minor', 'sus4',
 *     'dom7', 'maj7', 'min7') mapped cleanly across voices v1..v4 (+ fine detune)
 * - Phase locking ('off' | 'peak'), causal pitch glide ('glideMs'), instant jump phase
 *   re-seeding when glideMs === 0, transient handling ('ignore' | 'bypass' | 'dryBias'),
 *   normalization ('energy' | 'headroom' | 'off'), stereo modes ('linked' | 'trueStereo').
 * - O(1) bypass via processHarmonizerBypass().
 *
 * Pure ES module, zero DOM/Web Audio/Node dependencies, zero hot-path allocations.
 */

import { TWO_PI, clamp, wrapPhase, finiteOr } from '../core/math.js';
import { SPECTRAL_REPRESENTATIONS } from '../core/spectral-frame.js';
import { STATE_POLICIES } from '../runtime/state-lifecycle.js';
import { clampSafeMagnitude } from '../core/spectral-normalization.js';
import {
  MAX_ENV_BANDS,
  createEnvelopeBandTable,
  updateEnvelopeBandTable,
  extractLogBandEnvelope,
  computeSpectralResidual,
} from '../core/spectral-envelope.js';

const F32 = Float32Array.BYTES_PER_ELEMENT;
const I32 = Int32Array.BYTES_PER_ELEMENT;
const SQRT2 = Math.SQRT2;
const ENV_BANDS = 48;

export const HARMONIZER_NUM_VOICES = 4;
export const HARMONIZER_MODES = Object.freeze(['fixed', 'chordStack']);
export const HARMONIZER_CHORD_PRESETS = Object.freeze([
  'octave',
  'fifth',
  'major',
  'minor',
  'sus4',
  'dom7',
  'maj7',
  'min7',
]);
export const HARMONIZER_PHASE_LOCK_MODES = Object.freeze(['off', 'peak']);
export const HARMONIZER_TRANSIENT_MODES = Object.freeze(['ignore', 'bypass', 'dryBias']);
export const HARMONIZER_NORM_MODES = Object.freeze(['energy', 'headroom', 'off']);
export const HARMONIZER_STEREO_MODES = Object.freeze(['linked', 'trueStereo']);

export const CHORD_PRESET_INTERVALS = Object.freeze({
  octave: Object.freeze([12, -12, 24, 0]),
  fifth: Object.freeze([7, 12, -5, 19]),
  major: Object.freeze([4, 7, 12, -12]),
  minor: Object.freeze([3, 7, 12, -12]),
  sus4: Object.freeze([5, 7, 12, -12]),
  dom7: Object.freeze([4, 7, 10, 12]),
  maj7: Object.freeze([4, 7, 11, 12]),
  min7: Object.freeze([3, 7, 10, 12]),
});

const DEFAULT_VOICE_SEMITONES = [7, 12, -12, 4];
const DEFAULT_VOICE_GAINS = [0.75, 0.55, 0.5, 0.45];
const DEFAULT_VOICE_PANS = [-0.35, 0.35, -0.6, 0.6];
const DEFAULT_VOICE_ENABLED = [true, true, false, false];

function buildHarmonizerParamSpecs() {
  const specs = {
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
    mode: Object.freeze({
      type: 'enum',
      values: HARMONIZER_MODES,
      default: 'fixed',
      unit: null,
      mutability: 'realtime',
      smoothing: null,
      affectsResources: false,
      requiresReset: false,
      isTopological: false,
    }),
    chordPreset: Object.freeze({
      type: 'enum',
      values: HARMONIZER_CHORD_PRESETS,
      default: 'major',
      unit: null,
      mutability: 'realtime',
      smoothing: null,
      affectsResources: false,
      requiresReset: false,
      isTopological: false,
    }),
  };

  for (let i = 0; i < HARMONIZER_NUM_VOICES; i++) {
    const n = i + 1;
    specs[`v${n}Enabled`] = Object.freeze({
      type: 'boolean',
      default: DEFAULT_VOICE_ENABLED[i],
      unit: null,
      mutability: 'realtime',
      smoothing: null,
      affectsResources: false,
      requiresReset: false,
      isTopological: false,
    });
    specs[`v${n}Semitones`] = Object.freeze({
      type: 'number',
      min: -24,
      max: 24,
      default: DEFAULT_VOICE_SEMITONES[i],
      unit: 'st',
      mutability: 'realtime',
      smoothing: null,
      affectsResources: false,
      requiresReset: false,
      isTopological: false,
    });
    specs[`v${n}Fine`] = Object.freeze({
      type: 'number',
      min: -100,
      max: 100,
      default: 0,
      unit: 'cents',
      mutability: 'realtime',
      smoothing: null,
      affectsResources: false,
      requiresReset: false,
      isTopological: false,
    });
    specs[`v${n}Gain`] = Object.freeze({
      type: 'number',
      min: 0,
      max: 1,
      default: DEFAULT_VOICE_GAINS[i],
      unit: 'linear',
      mutability: 'realtime',
      smoothing: { kind: 'frame-exponential', tauMs: 18 },
      affectsResources: false,
      requiresReset: false,
      isTopological: false,
    });
    specs[`v${n}Pan`] = Object.freeze({
      type: 'number',
      min: -1,
      max: 1,
      default: DEFAULT_VOICE_PANS[i],
      unit: 'pan',
      mutability: 'realtime',
      smoothing: null,
      affectsResources: false,
      requiresReset: false,
      isTopological: false,
    });
  }

  specs.phaseLock = Object.freeze({
    type: 'enum',
    values: HARMONIZER_PHASE_LOCK_MODES,
    default: 'peak',
    unit: null,
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  });
  specs.transientMode = Object.freeze({
    type: 'enum',
    values: HARMONIZER_TRANSIENT_MODES,
    default: 'dryBias',
    unit: null,
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  });
  specs.transientProtection = Object.freeze({
    type: 'number',
    min: 0,
    max: 1,
    default: 0.45,
    unit: 'ratio',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  });
  specs.formantPreserve = Object.freeze({
    type: 'number',
    min: 0,
    max: 1,
    default: 0,
    unit: 'ratio',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  });
  specs.glideMs = Object.freeze({
    type: 'number',
    min: 0,
    max: 1000,
    default: 20,
    unit: 'ms',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  });
  specs.normMode = Object.freeze({
    type: 'enum',
    values: HARMONIZER_NORM_MODES,
    default: 'energy',
    unit: null,
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  });
  specs.stereoMode = Object.freeze({
    type: 'enum',
    values: HARMONIZER_STEREO_MODES,
    default: 'trueStereo',
    unit: null,
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  });
  specs.dryLevel = Object.freeze({
    type: 'number',
    min: 0,
    max: 2,
    default: 0.7,
    unit: 'linear',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  });
  specs.mix = Object.freeze({
    type: 'number',
    min: 0,
    max: 1,
    default: 0.65,
    unit: 'ratio',
    mutability: 'realtime',
    smoothing: { kind: 'frame-exponential', tauMs: 18 },
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  });

  return Object.freeze(specs);
}

export const HARMONIZER_PARAM_SPECS = buildHarmonizerParamSpecs();

export const harmonizerDescriptor = Object.freeze({
  id: 'harmonizer',
  name: 'Spectral Harmonizer',
  shortName: 'Harmonizer',
  category: 'pitch-frequency',
  accentColor: '#a855f7',
  version: '1.0.0',
  inputs: Object.freeze(['mainStereo']),
  outputs: Object.freeze(['mainStereo']),
  domain: SPECTRAL_REPRESENTATIONS.POLAR,
  preferredRepresentation: SPECTRAL_REPRESENTATIONS.POLAR,
  stereoMode: 'linked-or-trueStereo',
  stateful: true,
  stochastic: false,
  usesSidechain: false,
  latencyFrames: 0,
  resetOnBypass: false,
  resetOnReorder: false,
  supportedBackends: Object.freeze(['js-audioworklet', 'js-offline']),
  compilerSuitability: 'configurable',
  embeddedClassification: 'cpuIntensive',
  statePolicy: STATE_POLICIES.RESET_ON_GEOMETRY_OR_FLUSH,
  parameters: HARMONIZER_PARAM_SPECS,
  description:
    'Shared-analysis 4-voice Phase Vocoder harmonizer with peak phase-locking, chord stacks, formant preservation, causal pitch glide, and transient handling.',
});

function createVoiceState(numBins, initialSemitones) {
  return {
    synthPhase: new Float32Array(numBins),
    synthToken: new Int32Array(numBins),
    currentSemitones: initialSemitones,
    initialized: false,
  };
}

function createChannelState(numBins) {
  const voices = [];
  for (let v = 0; v < HARMONIZER_NUM_VOICES; v++) {
    voices.push(createVoiceState(numBins, DEFAULT_VOICE_SEMITONES[v]));
  }
  return {
    prevInPhase: new Float32Array(numBins),
    prevMag: new Float32Array(numBins),
    trueFreq: new Float32Array(numBins),
    sourceEnv: new Float32Array(numBins),
    residual: new Float32Array(numBins),
    peaks: new Int32Array(numBins),
    roiStart: new Int32Array(numBins),
    roiEnd: new Int32Array(numBins),
    voices,
    initialized: false,
    numPeaks: 0,
    peakMag: 0,
    transientScore: 0,
  };
}

export function prepareHarmonizer(config, _shared, parameters, existingState = null) {
  const fftSize = config.fftSize;
  const hopSize = config.hopSize;
  const sampleRate = config.sampleRate;
  const numBins = (fftSize >> 1) + 1;

  const geometryChanged =
    !existingState ||
    !existingState.persistent ||
    existingState.persistent.numBins !== numBins ||
    existingState.persistent.fftSize !== fftSize ||
    existingState.persistent.hopSize !== hopSize ||
    existingState.persistent.sampleRate !== sampleRate;

  if (!geometryChanged) {
    if (parameters) updateHarmonizerParameters(existingState, parameters);
    return existingState;
  }

  const envTable = createEnvelopeBandTable(numBins);
  updateEnvelopeBandTable(envTable, numBins, fftSize, sampleRate, ENV_BANDS);

  const persistent = {
    fftSize,
    hopSize,
    sampleRate,
    numBins,
    frameToken: 1,
    lastStereoMode: (parameters && parameters.stereoMode) || 'trueStereo',
    smoothedMix:
      parameters && Number.isFinite(parameters.mix)
        ? clamp(parameters.mix, 0, 1)
        : HARMONIZER_PARAM_SPECS.mix.default,
    smoothedVoiceGains: new Float32Array(DEFAULT_VOICE_GAINS),
    channels: [createChannelState(numBins), createChannelState(numBins)],
  };

  const scratch = {
    sumWetRe: new Float32Array(numBins),
    sumWetIm: new Float32Array(numBins),
    linkedMag: new Float32Array(numBins),
    linkedPhase: new Float32Array(numBins),
    dstPeakMag: new Float32Array(numBins),
    dstPeakSrc: new Int32Array(numBins),
    envTable,
    bandScratchA: new Float32Array(MAX_ENV_BANDS),
    bandScratchB: new Float32Array(MAX_ENV_BANDS),
  };

  const state = { persistent, scratch, coefficients: {} };
  if (parameters) updateHarmonizerParameters(state, parameters);
  return state;
}

export function resetHarmonizer(state) {
  if (!state || !state.persistent) return;
  const p = state.persistent;
  p.frameToken = 1;
  for (let c = 0; c < p.channels.length; c++) {
    const ch = p.channels[c];
    ch.prevInPhase.fill(0);
    ch.prevMag.fill(0);
    ch.trueFreq.fill(0);
    ch.sourceEnv.fill(0);
    ch.residual.fill(0);
    ch.peaks.fill(0);
    ch.roiStart.fill(0);
    ch.roiEnd.fill(0);
    ch.initialized = false;
    for (let v = 0; v < ch.voices.length; v++) {
      const voice = ch.voices[v];
      voice.synthPhase.fill(0);
      voice.synthToken.fill(0);
      voice.currentSemitones = DEFAULT_VOICE_SEMITONES[v];
      voice.initialized = false;
    }
  }
  if (state.scratch) {
    state.scratch.sumWetRe.fill(0);
    state.scratch.sumWetIm.fill(0);
    state.scratch.linkedMag.fill(0);
    state.scratch.linkedPhase.fill(0);
    state.scratch.bandScratchA.fill(0);
    state.scratch.bandScratchB.fill(0);
  }
}

export function updateHarmonizerParameters(state, parameters) {
  if (!state || !state.persistent || !parameters) return;
  const p = state.persistent;
  if (Number.isFinite(parameters.mix)) {
    p.smoothedMix = clamp(parameters.mix, 0, 1);
  }
  for (let v = 0; v < HARMONIZER_NUM_VOICES; v++) {
    const key = `v${v + 1}Gain`;
    if (Number.isFinite(parameters[key])) {
      p.smoothedVoiceGains[v] = clamp(parameters[key], 0, 1);
    }
  }
}

export function stepHarmonizerFrameSmoother(state, parameters, alpha, snap) {
  if (!state || !state.persistent || !parameters) return;
  const p = state.persistent;
  const a = snap ? 1 : clamp(finiteOr(alpha, 0.2), 0, 1);

  const targetMix = clamp(finiteOr(parameters.mix, 0.65), 0, 1);
  p.smoothedMix += (targetMix - p.smoothedMix) * a;

  for (let v = 0; v < HARMONIZER_NUM_VOICES; v++) {
    const key = `v${v + 1}Gain`;
    const targetG = clamp(finiteOr(parameters[key], DEFAULT_VOICE_GAINS[v]), 0, 1);
    p.smoothedVoiceGains[v] += (targetG - p.smoothedVoiceGains[v]) * a;
  }
}

/**
 * Shared single-pass analysis per channel:
 * - Instantaneous frequency per bin (rad/hop)
 * - Spectral flux transient score
 * - Peak detection & valley-bounded ROI table (when peakPhaseLock is enabled)
 * - Optional log-band envelope & spectral residual for formant preservation
 */
function analyzeChannelSpectrum(mag, phase, numBins, ch, scratch, omega, computePeaks, computeFormant, transientProtection) {
  const prevInPhase = ch.prevInPhase;
  const prevMag = ch.prevMag;
  const trueFreq = ch.trueFreq;

  let peakMag = 0;
  let totalMag = 0;
  let fluxPos = 0;

  // 1. Instantaneous frequency + flux + peak magnitude
  for (let k = 0; k < numBins; k++) {
    const m = mag[k];
    const ph = phase[k];
    const w = omega ? omega[k] : 0;

    if (m > peakMag) peakMag = m;
    totalMag += m;
    const diff = m - prevMag[k];
    if (diff > 0) fluxPos += diff;

    if (ch.initialized && m > 1e-12 && prevMag[k] > 1e-12) {
      trueFreq[k] = w + wrapPhase(ph - prevInPhase[k] - w);
    } else {
      trueFreq[k] = w;
    }

    prevInPhase[k] = ph;
    prevMag[k] = m;
  }

  let transientScore = 0;
  if (ch.initialized && transientProtection > 1e-4 && totalMag > 1e-6) {
    const rawFlux = fluxPos / totalMag;
    transientScore = clamp((rawFlux - 0.18) * 3.0, 0, 1) * transientProtection;
  }

  // 2. Peak detection & ROI valleys
  let numPeaks = 0;
  if (computePeaks) {
    const peaks = ch.peaks;
    const roiStart = ch.roiStart;
    const roiEnd = ch.roiEnd;
    const peakFloor = peakMag * 1e-4;

    for (let k = 1; k < numBins - 1; k++) {
      const m = mag[k];
      if (m > peakFloor && m > mag[k - 1] && m >= mag[k + 1]) {
        peaks[numPeaks++] = k;
      }
    }

    if (numPeaks === 0) {
      // Fallback: treat bin 1..numBins-2 safely if spectrum is completely flat/silent
      peaks[0] = 1;
      roiStart[0] = 1;
      roiEnd[0] = Math.max(1, numBins - 2);
      numPeaks = peakMag > 1e-9 ? 1 : 0;
    } else {
      roiStart[0] = 1;
      for (let i = 0; i < numPeaks - 1; i++) {
        const pLeft = peaks[i];
        const pRight = peaks[i + 1];
        let minBin = pLeft;
        let minMag = mag[pLeft];
        for (let b = pLeft + 1; b <= pRight; b++) {
          if (mag[b] < minMag) {
            minMag = mag[b];
            minBin = b;
          }
        }
        roiEnd[i] = minBin;
        roiStart[i + 1] = Math.min(pRight, minBin + 1);
      }
      roiEnd[numPeaks - 1] = numBins - 2;
    }
  }

  // 3. Shared spectral envelope & residual (when formant preservation is active)
  if (computeFormant && peakMag > 1e-7) {
    extractLogBandEnvelope(
      mag,
      numBins,
      scratch.envTable,
      scratch.bandScratchA,
      scratch.bandScratchB,
      ch.sourceEnv,
      1,
    );
    const floorAbs = Math.max(1e-5, peakMag * 0.015);
    computeSpectralResidual(mag, ch.sourceEnv, ch.residual, numBins, floorAbs, 8.0);
  } else if (computeFormant) {
    ch.sourceEnv.fill(0);
    ch.residual.fill(0);
  }

  ch.initialized = true;
  ch.numPeaks = numPeaks;
  ch.peakMag = peakMag;
  ch.transientScore = transientScore;
}

function getTargetVoiceSemitones(parameters, voiceIdx, mode, chordIntervals) {
  const n = voiceIdx + 1;
  const fine = clamp(finiteOr(parameters[`v${n}Fine`], 0), -100, 100);
  const baseSt =
    mode === 'chordStack' && chordIntervals
      ? chordIntervals[voiceIdx]
      : clamp(finiteOr(parameters[`v${n}Semitones`], DEFAULT_VOICE_SEMITONES[voiceIdx]), -24, 24);
  return clamp(baseSt + fine * 0.01, -25, 25);
}

/**
 * Synthesizes all active voices into scratch.sumWetRe / sumWetIm using the
 * single shared analysis stored in analysisCh, while advancing phase state in voiceCh.
 */
function synthesizeChannelVoices(
  mag,
  phase,
  numBins,
  analysisCh,
  voiceCh,
  numPeaks,
  parameters,
  state,
  channelIndex,
  glideAlpha,
  instantResetOnJump,
  chordIntervals,
  useFormant,
  formantAmount,
  peakLock,
  normMode,
) {
  const scratch = state.scratch;
  const sumWetRe = scratch.sumWetRe;
  const sumWetIm = scratch.sumWetIm;
  sumWetRe.fill(0);
  sumWetIm.fill(0);

  const mode = parameters.mode || 'fixed';
  const smoothedGains = state.persistent.smoothedVoiceGains;
  const useSmoothed = Boolean(arguments[16]);

  let activeGainSum = 0;
  let activeGainSqSum = 0;
  let activeCount = 0;

  const peaks = analysisCh.peaks;
  const roiStart = analysisCh.roiStart;
  const roiEnd = analysisCh.roiEnd;
  const trueFreq = analysisCh.trueFreq;
  const sourceEnv = analysisCh.sourceEnv;
  const envFloor = Math.max(1e-5, (analysisCh.peakMag || 0) * 0.015);
  const canApplyFormant = useFormant && analysisCh.peakMag > 1e-7;
  const dstPeakMag = scratch.dstPeakMag;
  const dstPeakSrc = scratch.dstPeakSrc;

  for (let v = 0; v < HARMONIZER_NUM_VOICES; v++) {
    const n = v + 1;
    const enabled = Boolean(parameters[`v${n}Enabled`]);
    const voice = voiceCh.voices[v];
    const targetSt = getTargetVoiceSemitones(parameters, v, mode, chordIntervals);

    if (!enabled) {
      voice.currentSemitones = targetSt;
      voice.initialized = false;
      continue;
    }

    const baseGain = clamp(
      useSmoothed ? smoothedGains[v] : finiteOr(parameters[`v${n}Gain`], DEFAULT_VOICE_GAINS[v]),
      0,
      1,
    );
    if (baseGain <= 1e-6) {
      voice.currentSemitones = targetSt;
      voice.initialized = false;
      continue;
    }

    // Equal-power stereo pan normalized to 1.0 at center (active in both linked and trueStereo)
    const pan = clamp(finiteOr(parameters[`v${n}Pan`], DEFAULT_VOICE_PANS[v]), -1, 1);
    const theta = (pan + 1) * (Math.PI * 0.25);
    const panGain = channelIndex === 0 ? Math.cos(theta) * SQRT2 : Math.sin(theta) * SQRT2;

    const voiceGain = baseGain * panGain;
    activeGainSum += baseGain;
    activeGainSqSum += baseGain * baseGain;
    activeCount++;

    // Handle causal pitch glide or clean phase reset on instantaneous jumps
    if (!voice.initialized) {
      voice.currentSemitones = targetSt;
      voice.synthPhase.set(phase);
      voice.synthToken.fill(0);
      voice.initialized = true;
    } else if (instantResetOnJump) {
      const jump = Math.abs(targetSt - voice.currentSemitones);
      voice.currentSemitones = targetSt;
      if (jump >= 0.5) {
        voice.synthPhase.set(phase);
        voice.synthToken.fill(0);
      }
    } else {
      voice.currentSemitones += (targetSt - voice.currentSemitones) * glideAlpha;
    }

    const synthPhase = voice.synthPhase;
    const synthToken = voice.synthToken;

    // Specialized identity path for 0-semitone voices (preserves source phase cleanly)
    if (Math.abs(voice.currentSemitones) < 1e-4) {
      for (let k = 1; k < numBins - 1; k++) {
        const km = mag[k];
        if (km <= 1e-12) continue;
        const ph = phase[k];
        synthPhase[k] = ph;
        const scaledM = km * voiceGain;
        sumWetRe[k] += scaledM * Math.cos(ph);
        sumWetIm[k] += scaledM * Math.sin(ph);
      }
      continue;
    }

    const ratio = Math.pow(2, voice.currentSemitones / 12);
    const token = state.persistent.frameToken++;

    if (peakLock) {
      // Pass 1: Resolve peak collisions at destination bins by dominant source magnitude
      for (let i = 0; i < numPeaks; i++) {
        const p = peaks[i];
        const pMag = mag[p];
        if (pMag <= 1e-12) continue;
        const dstPeak = Math.round(p * ratio);
        if (dstPeak < 1 || dstPeak >= numBins - 1) continue;
        if (synthToken[dstPeak] !== token || pMag > dstPeakMag[dstPeak]) {
          synthToken[dstPeak] = token;
          dstPeakMag[dstPeak] = pMag;
          dstPeakSrc[dstPeak] = p;
        }
      }

      // Pass 2: Advance synthPhase once per occupied destination peak using its dominant source peak
      for (let i = 0; i < numPeaks; i++) {
        const p = peaks[i];
        if (mag[p] <= 1e-12) continue;
        const dstPeak = Math.round(p * ratio);
        if (dstPeak < 1 || dstPeak >= numBins - 1) continue;
        if (synthToken[dstPeak] === token && dstPeakSrc[dstPeak] === p) {
          synthPhase[dstPeak] = wrapPhase(synthPhase[dstPeak] + trueFreq[p] * ratio);
        }
      }

      // Pass 3: Synthesize valley-bounded ROIs locked to destination peak phase
      for (let i = 0; i < numPeaks; i++) {
        const p = peaks[i];
        const pMag = mag[p];
        if (pMag <= 1e-12) continue;

        const dstPeak = Math.round(p * ratio);
        if (dstPeak < 1 || dstPeak >= numBins - 1) continue;

        const basePeakPhase = synthPhase[dstPeak];
        const rStart = roiStart[i];
        const rEnd = roiEnd[i];
        const pPhase = phase[p];

        for (let k = rStart; k <= rEnd; k++) {
          const km = mag[k];
          if (km <= 1e-12) continue;

          const dstBin = dstPeak + (k - p);
          if (dstBin < 1 || dstBin >= numBins - 1) continue;

          let outM = km;
          if (canApplyFormant) {
            const formantM = km * clamp(sourceEnv[dstBin] / Math.max(envFloor, sourceEnv[k]), 0, 8.0);
            outM = km * (1 - formantAmount) + formantM * formantAmount;
          }
          const scaledM = outM * voiceGain;
          const phi = basePeakPhase + (phase[k] - pPhase);

          if (synthToken[dstBin] !== token) {
            synthPhase[dstBin] = wrapPhase(phi);
          }

          sumWetRe[dstBin] += scaledM * Math.cos(phi);
          sumWetIm[dstBin] += scaledM * Math.sin(phi);
        }
      }
    } else {
      // Non-locked bin-by-bin Phase Vocoder
      for (let k = 1; k < numBins - 1; k++) {
        const km = mag[k];
        if (km <= 1e-12) continue;

        const dstBin = Math.round(k * ratio);
        if (dstBin < 1 || dstBin >= numBins - 1) continue;

        let phi;
        if (synthToken[dstBin] !== token) {
          synthToken[dstBin] = token;
          phi = wrapPhase(synthPhase[dstBin] + trueFreq[k] * ratio);
          synthPhase[dstBin] = phi;
        } else {
          phi = synthPhase[dstBin];
        }

        let outM = km;
        if (canApplyFormant) {
          const formantM = km * clamp(sourceEnv[dstBin] / Math.max(envFloor, sourceEnv[k]), 0, 8.0);
          outM = km * (1 - formantAmount) + formantM * formantAmount;
        }
        const scaledM = outM * voiceGain;
        sumWetRe[dstBin] += scaledM * Math.cos(phi);
        sumWetIm[dstBin] += scaledM * Math.sin(phi);
      }
    }
  }

  let normScale = 1.0;
  if (activeCount > 0) {
    if (normMode === 'headroom') {
      normScale = 1.0 / Math.max(1.0, activeGainSum);
    } else if (normMode === 'energy') {
      normScale = 1.0 / Math.max(1.0, Math.sqrt(activeGainSqSum));
    }
  }
  return normScale;
}

function finalizeChannelOutput(mag, phase, numBins, sumWetRe, sumWetIm, normScale, dryWeight, wetScale) {
  for (let k = 0; k < numBins; k++) {
    const isReal = k === 0 || k === numBins - 1;
    const m = mag[k];
    const ph = phase[k];
    const dryRe = m * dryWeight * Math.cos(ph);
    const dryIm = isReal ? 0 : m * dryWeight * Math.sin(ph);

    const outRe = dryRe + sumWetRe[k] * normScale * wetScale;
    const outIm = isReal ? 0 : dryIm + sumWetIm[k] * normScale * wetScale;

    const outM = clampSafeMagnitude(isReal ? Math.abs(outRe) : Math.hypot(outRe, outIm));
    mag[k] = outM;
    phase[k] = isReal ? (outRe < 0 ? Math.PI : 0) : (outM > 1e-12 ? Math.atan2(outIm, outRe) : 0);
  }
}

export function processHarmonizer(frame, state, parameters, context) {
  const numBins = frame.numBins;
  const p = state.persistent;
  const scratch = state.scratch;
  const omega = frame.shared ? frame.shared.omega : null;

  const stereoModeNow = parameters.stereoMode || 'trueStereo';
  if (p.lastStereoMode !== stereoModeNow) {
    p.lastStereoMode = stereoModeNow;
    p.channels[1].initialized = false;
    for (let c = 0; c < p.channels.length; c++) {
      for (let v = 0; v < p.channels[c].voices.length; v++) {
        p.channels[c].voices[v].initialized = false;
      }
    }
  }

  const useSmoothed = Boolean(context && context.inStftLoop && context.paramSmoothingEnabled);
  const effectiveMix = clamp(useSmoothed ? p.smoothedMix : finiteOr(parameters.mix, 0.65), 0, 1);

  const glideMs = clamp(finiteOr(parameters.glideMs, 20), 0, 1000);
  const frameMs =
    frame && frame.hopSize && frame.sampleRate
      ? (frame.hopSize / frame.sampleRate) * 1000
      : 10.67;
  const instantResetOnJump = glideMs <= 0.5;
  const glideAlpha = instantResetOnJump ? 1.0 : 1 - Math.exp(-frameMs / glideMs);

  const chordPreset = parameters.chordPreset || 'major';
  const chordIntervals = CHORD_PRESET_INTERVALS[chordPreset] || CHORD_PRESET_INTERVALS.major;
  const peakLock = (parameters.phaseLock || 'peak') === 'peak';
  const formantAmount = clamp(finiteOr(parameters.formantPreserve, 0), 0, 1);
  const useFormant = formantAmount > 1e-4;
  const transientMode = parameters.transientMode || 'dryBias';
  const transientProtection =
    transientMode === 'ignore' ? 0 : clamp(finiteOr(parameters.transientProtection, 0.45), 0, 1);
  const normMode = parameters.normMode || 'energy';
  const stereoLinked = (parameters.stereoMode || 'trueStereo') === 'linked';
  const dryLevel = clamp(finiteOr(parameters.dryLevel, 0.7), 0, 2);

  const magL = frame.magL;
  const phaseL = frame.phaseL;
  const magR = frame.magR;
  const phaseR = frame.phaseR;

  if (stereoLinked) {
    const linkedMag = scratch.linkedMag;
    const linkedPhase = scratch.linkedPhase;
    for (let k = 0; k < numBins; k++) {
      const mL = magL[k];
      const mR = magR[k];
      linkedMag[k] = 0.5 * (mL + mR);
      // Pick dominant channel phase so linked ROI phase deltas stay sharp
      linkedPhase[k] = mL >= mR ? phaseL[k] : phaseR[k];
    }

    analyzeChannelSpectrum(
      linkedMag,
      linkedPhase,
      numBins,
      p.channels[0],
      scratch,
      omega,
      peakLock,
      useFormant,
      transientProtection,
    );
    const numPeaks = p.channels[0].numPeaks;
    const transientScore = p.channels[0].transientScore;

    const baseDryWeight = (1 - effectiveMix) + effectiveMix * dryLevel;
    let wetScale = effectiveMix;
    let dryWeight = baseDryWeight;
    if (transientMode === 'bypass' && transientScore > 0) {
      wetScale *= 1 - transientScore;
      dryWeight = dryWeight + (1 - dryWeight) * transientScore;
    } else if (transientMode === 'dryBias' && transientScore > 0) {
      wetScale *= 1 - 0.7 * transientScore;
      dryWeight = dryWeight + (1 - dryWeight) * (0.75 * transientScore);
    }

    // Channel L using linked analysis
    const normL = synthesizeChannelVoices(
      magL,
      phaseL,
      numBins,
      p.channels[0],
      p.channels[0],
      numPeaks,
      parameters,
      state,
      0,
      glideAlpha,
      instantResetOnJump,
      chordIntervals,
      useFormant,
      formantAmount,
      peakLock,
      normMode,
      useSmoothed,
    );
    finalizeChannelOutput(magL, phaseL, numBins, scratch.sumWetRe, scratch.sumWetIm, normL, dryWeight, wetScale);

    // Channel R using linked analysis + R voice synthPhase
    const normR = synthesizeChannelVoices(
      magR,
      phaseR,
      numBins,
      p.channels[0],
      p.channels[1],
      numPeaks,
      parameters,
      state,
      1,
      glideAlpha,
      instantResetOnJump,
      chordIntervals,
      useFormant,
      formantAmount,
      peakLock,
      normMode,
      useSmoothed,
    );
    finalizeChannelOutput(magR, phaseR, numBins, scratch.sumWetRe, scratch.sumWetIm, normR, dryWeight, wetScale);
  } else {
    // True Stereo: independent analysis + synthesis per channel (zero hot-path allocations)
    processTrueStereoChannel(
      magL,
      phaseL,
      numBins,
      p.channels[0],
      0,
      parameters,
      state,
      omega,
      peakLock,
      useFormant,
      formantAmount,
      transientMode,
      transientProtection,
      effectiveMix,
      dryLevel,
      glideAlpha,
      instantResetOnJump,
      chordIntervals,
      normMode,
      useSmoothed,
    );
    processTrueStereoChannel(
      magR,
      phaseR,
      numBins,
      p.channels[1],
      1,
      parameters,
      state,
      omega,
      peakLock,
      useFormant,
      formantAmount,
      transientMode,
      transientProtection,
      effectiveMix,
      dryLevel,
      glideAlpha,
      instantResetOnJump,
      chordIntervals,
      normMode,
      useSmoothed,
    );
  }
}

function processTrueStereoChannel(
  mag,
  phase,
  numBins,
  ch,
  idx,
  parameters,
  state,
  omega,
  peakLock,
  useFormant,
  formantAmount,
  transientMode,
  transientProtection,
  effectiveMix,
  dryLevel,
  glideAlpha,
  instantResetOnJump,
  chordIntervals,
  normMode,
  useSmoothed,
) {
  const scratch = state.scratch;
  analyzeChannelSpectrum(
    mag,
    phase,
    numBins,
    ch,
    scratch,
    omega,
    peakLock,
    useFormant,
    transientProtection,
  );
  const numPeaks = ch.numPeaks;
  const transientScore = ch.transientScore;

  const baseDryWeight = (1 - effectiveMix) + effectiveMix * dryLevel;
  let wetScale = effectiveMix;
  let dryWeight = baseDryWeight;
  if (transientMode === 'bypass' && transientScore > 0) {
    wetScale *= 1 - transientScore;
    dryWeight = dryWeight + (1 - dryWeight) * transientScore;
  } else if (transientMode === 'dryBias' && transientScore > 0) {
    wetScale *= 1 - 0.7 * transientScore;
    dryWeight = dryWeight + (1 - dryWeight) * (0.75 * transientScore);
  }

  const normScale = synthesizeChannelVoices(
    mag,
    phase,
    numBins,
    ch,
    ch,
    numPeaks,
    parameters,
    state,
    idx,
    glideAlpha,
    instantResetOnJump,
    chordIntervals,
    useFormant,
    formantAmount,
    peakLock,
    normMode,
    useSmoothed,
  );
  finalizeChannelOutput(mag, phase, numBins, scratch.sumWetRe, scratch.sumWetIm, normScale, dryWeight, wetScale);
}

export function processHarmonizerBypass() {
  // O(1) when bypassed
}

export function estimateHarmonizerResources(config) {
  const numBins = (config.fftSize >> 1) + 1;
  const channels = 2;
  // Per channel: 5*F32 + 3*I32 + 4 voices * (F32 + I32) = 16 arrays per bin
  const persistentBytes = channels * 16 * numBins * F32;
  // Shared scratch:
  // sumWetRe, sumWetIm, linkedMag, linkedPhase, dstPeakMag (5 * numBins * F32) + dstPeakSrc (numBins * I32)
  // envTable: binToBand (I32) + binPos (F32) + bandCounts (64 * I32)
  // bandScratchA/B: 2 * 64 * F32
  // persistent smoothedVoiceGains: 4 * F32
  const scratchBytes =
    5 * numBins * F32 +
    numBins * I32 +
    numBins * I32 +
    numBins * F32 +
    MAX_ENV_BANDS * I32 +
    2 * MAX_ENV_BANDS * F32 +
    HARMONIZER_NUM_VOICES * F32;

  return {
    moduleId: 'harmonizer',
    persistentBytes,
    scratchBytes,
    coefficientBytes: 0,
    totalBytes: persistentBytes + scratchBytes,
    complexityClass: 'O(K * V_active)',
    opsPerFrameEstimate: null,
  };
}

export const harmonizerModule = Object.freeze({
  descriptor: harmonizerDescriptor,
  prepare: prepareHarmonizer,
  reset: resetHarmonizer,
  updateParameters: updateHarmonizerParameters,
  stepFrameSmoother: stepHarmonizerFrameSmoother,
  process: processHarmonizer,
  processBypass: processHarmonizerBypass,
  estimateResources: estimateHarmonizerResources,
});
