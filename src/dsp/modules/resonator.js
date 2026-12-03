/**
 * Harmonic Resonator Module (id: 'resonator') — M5 Part B
 *
 * Sparse Modal Spectral Resonator with exact off-bin window-coherent resynthesis:
 * - Up to 64 independent resonant modes at continuous physical frequencies (Hz),
 *   decoupled from the STFT bin grid.
 * - Precomputed complex Fourier main-lobe kernels W(k - k_i) for exact off-bin
 *   excitation and coherent WOLA resynthesis (< 2 cents accuracy even at low
 *   frequencies and FFT 512/1024).
 * - 5 Tuning Modes: harmonic, chord, scale, inharmonic, memory (sub-bin peak extraction
 *   cached per Memory Slot revision — never re-scanned on unchanged frames).
 * - 4 Excitation Modes: direct, broadband, transient, continuous.
 * - Frequency-dependent T60 decay + damping + harmonic tilt + per-mode & global energy bounds.
 * - Stereo modes: mono-preserving when spread=0, equal-power modal panning when spread>0.
 *
 * Pure ES module, zero DOM/Web Audio/Node dependencies, zero hot-path allocations.
 * Prepared for future C/C++ (CMSIS-DSP) porting.
 */

import { clamp, finiteOr, HALF_PI, QUARTER_PI } from '../core/math.js';
import { SPECTRAL_REPRESENTATIONS } from '../core/spectral-frame.js';
import { STATE_POLICIES } from '../runtime/state-lifecycle.js';
import { clampSafeMagnitude } from '../core/spectral-normalization.js';
import { t60ToHopDecay, limitStereoComplexEnergy } from '../core/spectral-decay.js';
import {
  RESONATOR_CHORDS,
  RESONATOR_SCALES,
  midiToHz,
  evaluateComplexWindowKernel,
  computeModePhaseRotation,
} from '../core/spectral-resonance.js';
import { MEMORY_SLOT_IDS } from '../core/spectral-memory-bank.js';

const F32 = Float32Array.BYTES_PER_ELEMENT;
const I32 = Int32Array.BYTES_PER_ELEMENT;

export const RESONATOR_MAX_MODES = 64;
export const RESONATOR_KERNEL_RADIUS = 3;
export const RESONATOR_KERNEL_SIZE = RESONATOR_KERNEL_RADIUS * 2 + 1; // 7 taps per mode

export const RESONATOR_MODES = Object.freeze([
  'harmonic',
  'chord',
  'scale',
  'inharmonic',
  'memory',
]);

export const RESONATOR_EXCITATION_MODES = Object.freeze([
  'direct',
  'broadband',
  'transient',
  'continuous',
]);

export const RESONATOR_CHORD_IDS = Object.freeze(Object.keys(RESONATOR_CHORDS));
export const RESONATOR_SCALE_IDS = Object.freeze(Object.keys(RESONATOR_SCALES));
export const RESONATOR_MEMORY_SLOTS = Object.freeze([...MEMORY_SLOT_IDS, 'memSeq']);

export const RESONATOR_PARAM_SPECS = Object.freeze({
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
    values: RESONATOR_MODES,
    default: 'harmonic',
    unit: null,
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  root: Object.freeze({
    type: 'int',
    min: 0,
    max: 11,
    default: 9, // A
    unit: 'semitones',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  octave: Object.freeze({
    type: 'int',
    min: 1,
    max: 6,
    default: 2, // A2 = 110 Hz
    unit: 'octave',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  chord: Object.freeze({
    type: 'enum',
    values: RESONATOR_CHORD_IDS,
    default: 'minor9',
    unit: null,
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  scale: Object.freeze({
    type: 'enum',
    values: RESONATOR_SCALE_IDS,
    default: 'pentatonicMinor',
    unit: null,
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  memorySlot: Object.freeze({
    type: 'enum',
    values: RESONATOR_MEMORY_SLOTS,
    default: 'M1',
    unit: null,
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  resonance: Object.freeze({
    type: 'number',
    min: 0,
    max: 1.0,
    default: 0.75,
    unit: 'ratio',
    mutability: 'realtime',
    smoothing: { kind: 'frame-exponential', tauMs: 18 },
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  decay: Object.freeze({
    type: 'number',
    min: 0.08,
    max: 15.0,
    default: 2.8,
    unit: 's',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  excitation: Object.freeze({
    type: 'enum',
    values: RESONATOR_EXCITATION_MODES,
    default: 'direct',
    unit: null,
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  exciteGain: Object.freeze({
    type: 'number',
    min: 0,
    max: 2.5,
    default: 1.0,
    unit: 'linear',
    mutability: 'realtime',
    smoothing: { kind: 'frame-exponential', tauMs: 18 },
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  width: Object.freeze({
    type: 'number',
    min: 0.25,
    max: 3.0,
    default: 1.0,
    unit: 'bins',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  partials: Object.freeze({
    type: 'int',
    min: 1,
    max: RESONATOR_MAX_MODES,
    default: 16,
    unit: 'modes',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: true,
    requiresReset: false,
    isTopological: false,
  }),
  harmonicTilt: Object.freeze({
    type: 'number',
    min: -1.0,
    max: 1.0,
    default: -0.25,
    unit: 'tilt',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  damping: Object.freeze({
    type: 'number',
    min: 0,
    max: 1.0,
    default: 0.35,
    unit: 'ratio',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  inharmonicity: Object.freeze({
    type: 'number',
    min: 0,
    max: 1.0,
    default: 0.0,
    unit: 'ratio',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  spread: Object.freeze({
    type: 'number',
    min: 0,
    max: 1.0,
    default: 0.0,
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
    max: 1.0,
    default: 0.65,
    unit: 'ratio',
    mutability: 'realtime',
    smoothing: { kind: 'frame-exponential', tauMs: 18 },
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
});

export const resonatorDescriptor = Object.freeze({
  id: 'resonator',
  name: 'Harmonic Resonator',
  shortName: 'Resonator',
  category: 'spectral-resonance',
  accentColor: '#f97316',
  version: '1.0.0',
  inputs: Object.freeze(['mainStereo']),
  outputs: Object.freeze(['mainStereo']),
  domain: SPECTRAL_REPRESENTATIONS.POLAR,
  preferredRepresentation: SPECTRAL_REPRESENTATIONS.POLAR,
  stereoMode: 'stereo-modal-spread',
  stateful: true,
  stochastic: false,
  usesSidechain: false,
  latencyFrames: 0,
  resetOnBypass: false,
  resetOnReorder: true,
  supportedBackends: Object.freeze(['js-audioworklet', 'js-offline']),
  compilerSuitability: 'high',
  parameters: RESONATOR_PARAM_SPECS,
});

const MODE_MATCH_REL_TOL = 0.015; // ~25 cents: preserve modal state only when pitch matches
const MODE_DEDUP_REL_TOL = 0.006; // ~10 cents: deduplicate colliding chord/octave extensions

function rebuildModalCoefficientsFromFrequencies(state, parameters, activeCount) {
  const coeff = state.coefficients;
  const sc = state.scratch;
  const { fftSize, sampleRate, hopSize, numBins, windowType } = state.meta;
  const hopSec = hopSize / sampleRate;
  const binHz = sampleRate / fftSize;
  const maxFreq = sampleRate * 0.46;

  // Snapshot previous modal frequencies & oscillator states BEFORE overwriting (zero alloc)
  const prevCount = coeff.activeModeCount;
  const ch0 = state.persistent.channels[0];
  const ch1 = state.persistent.channels[1];
  const prevFreqs = sc.prevModeFreq;
  const prevReL = sc.prevModeReL;
  const prevImL = sc.prevModeImL;
  const prevReR = sc.prevModeReR;
  const prevImR = sc.prevModeImR;
  const prevUsed = sc.prevModeUsed;
  for (let j = 0; j < prevCount; j++) {
    prevFreqs[j] = coeff.modeFreqHz[j];
    prevReL[j] = ch0.modeRe[j];
    prevImL[j] = ch0.modeIm[j];
    prevReR[j] = ch1.modeRe[j];
    prevImR[j] = ch1.modeIm[j];
    prevUsed[j] = 0;
  }

  const baseDecay = clamp(finiteOr(parameters.decay, 2.8), 0.08, 15.0);
  const damping = clamp(finiteOr(parameters.damping, 0.35), 0, 1);
  const tilt = clamp(finiteOr(parameters.harmonicTilt, -0.25), -1, 1);
  const spread = clamp(finiteOr(parameters.spread, 0), 0, 1);
  const rotPair = sc.pair;

  const logMin = Math.log2(80);
  const logMax = Math.log2(Math.min(16000, maxFreq));
  const logSpan = Math.max(1.0, logMax - logMin);

  // Use scratch candidate arrays so prevFreqs snapshot is strictly isolated from new frequencies
  const candFreq = sc.candFreqHz;
  const candWeight = sc.candBaseWeight;

  let validCount = 0;
  for (let i = 0; i < activeCount; i++) {
    const f = candFreq[i];
    if (!Number.isFinite(f) || f < 28 || f > maxFreq) continue;

    // Deduplicate identical / near-identical frequencies (e.g., extended chords across octaves)
    let isDup = false;
    for (let u = 0; u < validCount; u++) {
      const existing = coeff.modeFreqHz[u];
      const rel = Math.abs(f - existing) / Math.max(f, existing);
      if (rel < MODE_DEDUP_REL_TOL) {
        isDup = true;
        break;
      }
    }
    if (isDup) continue;

    const idx = validCount;
    coeff.modeFreqHz[idx] = f;
    const rawW = candWeight[i];
    coeff.modeBaseWeight[idx] = rawW;

    // Frequency-dependent T60 damping
    const normF = clamp((Math.log2(Math.max(80, f)) - logMin) / logSpan, 0, 1);
    const effT60 = Math.max(0.04, baseDecay * (1.0 - damping * 0.85 * normF * normF));
    const rho = t60ToHopDecay(effT60, hopSec);
    coeff.modeRho[idx] = rho;

    // Exact per-hop complex rotation: rho * exp(j * 2*pi * f * H / fs)
    computeModePhaseRotation(f, sampleRate, hopSize, rotPair);
    coeff.modeRotRe[idx] = rho * rotPair[0];
    coeff.modeRotIm[idx] = rho * rotPair[1];

    // Spectral tilt weighting across mode index
    const normIdx = activeCount > 1 ? idx / (activeCount - 1) : 0;
    const tiltGain = Math.pow(2.0, tilt * (normIdx - 0.35) * 2.0);
    coeff.modeWeight[idx] = rawW * clamp(tiltGain, 0.12, 3.0);

    // Equal-power stereo spread (strictly 1.0/1.0 centered when spread === 0)
    if (spread <= 1e-5) {
      coeff.modePanL[idx] = 1.0;
      coeff.modePanR[idx] = 1.0;
    } else {
      const sign = idx % 2 === 0 ? -1.0 : 1.0;
      const pan = sign * spread * (0.35 + 0.65 * normIdx); // [-1, 1]
      const angle = QUARTER_PI * (1.0 + pan); // [0, pi/2]
      coeff.modePanL[idx] = Math.cos(angle) * Math.SQRT2;
      coeff.modePanR[idx] = Math.sin(angle) * Math.SQRT2;
    }

    // Precompute exact complex window kernel W(k - k_i) for 7 taps around k0
    const kFrac = f / binHz;
    const kCenter = clamp(Math.round(kFrac), 1, numBins - 2);
    coeff.modeCenterBin[idx] = kCenter;

    let normSq = 0;
    const baseOff = idx * RESONATOR_KERNEL_SIZE;
    for (let t = 0; t < RESONATOR_KERNEL_SIZE; t++) {
      const k = kCenter - RESONATOR_KERNEL_RADIUS + t;
      if (k <= 0 || k >= numBins - 1) {
        coeff.kernelRe[baseOff + t] = 0;
        coeff.kernelIm[baseOff + t] = 0;
      } else {
        evaluateComplexWindowKernel(k - kFrac, windowType, rotPair);
        coeff.kernelRe[baseOff + t] = rotPair[0];
        coeff.kernelIm[baseOff + t] = rotPair[1];
        normSq += rotPair[0] * rotPair[0] + rotPair[1] * rotPair[1];
      }
    }
    coeff.modeKernelInvNormSq[idx] = normSq > 1e-6 ? 1.0 / normSq : 1.0;

    validCount++;
  }

  // Modal lifecycle policy: Preserve Matching Modes (M6.0 Sec 8)
  // Transfer oscillator state ONLY when old and new frequencies match within tolerance;
  // cleanly reset retuned/new modes and zero all deactivated slots above validCount.
  for (let i = 0; i < validCount; i++) {
    const fNew = coeff.modeFreqHz[i];
    let bestJ = -1;
    let bestRel = MODE_MATCH_REL_TOL;
    for (let j = 0; j < prevCount; j++) {
      if (prevUsed[j]) continue;
      const fOld = prevFreqs[j];
      const rel = Math.abs(fNew - fOld) / Math.max(fNew, fOld, 1.0);
      if (rel <= bestRel) {
        bestRel = rel;
        bestJ = j;
      }
    }
    if (bestJ >= 0) {
      prevUsed[bestJ] = 1;
      ch0.modeRe[i] = prevReL[bestJ];
      ch0.modeIm[i] = prevImL[bestJ];
      ch1.modeRe[i] = prevReR[bestJ];
      ch1.modeIm[i] = prevImR[bestJ];
    } else {
      ch0.modeRe[i] = 0;
      ch0.modeIm[i] = 0;
      ch1.modeRe[i] = 0;
      ch1.modeIm[i] = 0;
    }
  }
  for (let i = validCount; i < RESONATOR_MAX_MODES; i++) {
    ch0.modeRe[i] = 0;
    ch0.modeIm[i] = 0;
    ch1.modeRe[i] = 0;
    ch1.modeIm[i] = 0;
  }

  coeff.activeModeCount = validCount;
  // Normalize total modal weight energy so changing partial count stays musically balanced
  const normScale = validCount > 0 ? 1.0 / Math.sqrt(Math.max(1, validCount * 0.35)) : 1.0;
  coeff.globalModeScale = clamp(normScale, 0.2, 1.2);
}

function getSlotCombinedMag(isStereo, magL, magR, k) {
  if (!isStereo) return magL[k];
  const a = magL[k];
  const b = magR[k];
  return Math.sqrt(0.5 * (a * a + b * b));
}

/**
 * Extracts up to `maxModes` dominant sub-bin spectral peaks from a Memory Slot.
 * Uses identical stereo RMS magnitude representation for BOTH peak detection
 * and parabolic sub-bin interpolation (M6.0 Sec 9).
 * Only called when memorySlot or slot.revision changes (zero hot-path allocations).
 */
function populateMemoryModeFrequencies(state, slot, maxModes) {
  const sc = state.scratch;
  const numBins = state.meta.numBins;
  const binHz = state.meta.sampleRate / state.meta.fftSize;
  const isStereo = slot.channels === 2;
  const magL = slot.mag;
  const magR = isStereo ? slot.magR : slot.mag;
  const peakBins = sc.peakBins;
  const peakMags = sc.peakMags;
  const candFreq = sc.candFreqHz;
  const candWeight = sc.candBaseWeight;

  let count = 0;
  const limit = Math.min(maxModes, RESONATOR_MAX_MODES);

  // Find top `limit` local maxima using fixed-size insertion (O(K * limit), zero heap alloc)
  for (let k = 2; k < numBins - 2; k++) {
    const mC = getSlotCombinedMag(isStereo, magL, magR, k);
    if (mC <= 1e-7) continue;
    const mL = getSlotCombinedMag(isStereo, magL, magR, k - 1);
    const mR = getSlotCombinedMag(isStereo, magL, magR, k + 1);
    if (mC < mL || mC < mR) continue;

    // Insertion into sorted top-`limit` arrays (descending by magnitude)
    if (count < limit || mC > peakMags[count - 1]) {
      let pos = count < limit ? count : limit - 1;
      if (count < limit) count++;
      while (pos > 0 && mC > peakMags[pos - 1]) {
        peakMags[pos] = peakMags[pos - 1];
        peakBins[pos] = peakBins[pos - 1];
        pos--;
      }
      peakMags[pos] = mC;
      peakBins[pos] = k;
    }
  }

  const maxM = count > 0 ? peakMags[0] : 1.0;
  for (let i = 0; i < count; i++) {
    const k = peakBins[i];
    const mL = getSlotCombinedMag(isStereo, magL, magR, k - 1);
    const mC = getSlotCombinedMag(isStereo, magL, magR, k);
    const mR = getSlotCombinedMag(isStereo, magL, magR, k + 1);
    const denom = mL - 2.0 * mC + mR;
    const delta = Math.abs(denom) > 1e-9 ? clamp(0.5 * (mL - mR) / denom, -0.5, 0.5) : 0;
    candFreq[i] = (k + delta) * binHz;
    candWeight[i] = maxM > 1e-9 ? clamp(peakMags[i] / maxM, 0.15, 1.0) : 1.0;
  }

  return count;
}

export function updateResonatorParameters(state, parameters) {
  const coeff = state.coefficients;
  const sc = state.scratch;
  const candFreq = sc.candFreqHz;
  const candWeight = sc.candBaseWeight;
  const mode = parameters.mode || 'harmonic';
  const root = clamp(Math.round(finiteOr(parameters.root, 9)), 0, 11);
  const octave = clamp(Math.round(finiteOr(parameters.octave, 2)), 1, 6);
  const partials = clamp(Math.round(finiteOr(parameters.partials, 16)), 1, RESONATOR_MAX_MODES);
  const inharm = clamp(finiteOr(parameters.inharmonicity, 0), 0, 1);
  const maxFreq = state.meta.sampleRate * 0.46;

  // Memory mode frequencies are populated lazily on slot revision inside process()
  if (mode === 'memory') {
    if (coeff.activeModeCount > 0 && state.persistent.lastMemoryRevision >= 0) {
      for (let i = 0; i < coeff.activeModeCount; i++) {
        candFreq[i] = coeff.modeFreqHz[i];
        candWeight[i] = coeff.modeBaseWeight[i];
      }
      rebuildModalCoefficientsFromFrequencies(state, parameters, coeff.activeModeCount);
    }
    return;
  }

  const baseMidi = (octave + 1) * 12 + root; // MIDI: C2 = 36, A2 = 45 (110 Hz)
  const f0 = midiToHz(baseMidi);
  let count = 0;

  if (mode === 'harmonic') {
    const B = inharm * 0.015; // Stiff-string inharmonicity factor
    for (let n = 1; n <= partials; n++) {
      const f = f0 * n * Math.sqrt((1.0 + B * n * n) / (1.0 + B));
      if (f > maxFreq) break;
      candFreq[count] = f;
      candWeight[count] = 1.0 / Math.pow(n, 0.45);
      count++;
    }
  } else if (mode === 'inharmonic') {
    // Stylized metallic / bell / plate series: f_n = f0 * n^(1 + 0.55 * stretch)
    const exp = 1.0 + Math.max(0.08, inharm * 0.65);
    for (let n = 1; n <= partials; n++) {
      const f = f0 * Math.pow(n, exp);
      if (f > maxFreq) break;
      candFreq[count] = f;
      candWeight[count] = 1.0 / Math.pow(n, 0.35);
      count++;
    }
  } else if (mode === 'chord') {
    const intervals = RESONATOR_CHORDS[parameters.chord] || RESONATOR_CHORDS.minor9;
    let octShift = 0;
    while (count < partials && octShift < 8) {
      for (let j = 0; j < intervals.length && count < partials; j++) {
        const f = midiToHz(baseMidi + octShift * 12 + intervals[j]);
        if (f > maxFreq) continue;
        // Skip duplicate pitch across octave extensions before consuming a partial slot
        let dup = false;
        for (let u = 0; u < count; u++) {
          if (Math.abs(f - candFreq[u]) / Math.max(f, candFreq[u]) < MODE_DEDUP_REL_TOL) {
            dup = true;
            break;
          }
        }
        if (dup) continue;
        candFreq[count] = f;
        candWeight[count] = 1.0 / (1.0 + octShift * 0.35);
        count++;
      }
      octShift++;
    }
  } else if (mode === 'scale') {
    const intervals = RESONATOR_SCALES[parameters.scale] || RESONATOR_SCALES.pentatonicMinor;
    let octShift = 0;
    while (count < partials && octShift < 8) {
      for (let j = 0; j < intervals.length && count < partials; j++) {
        const f = midiToHz(baseMidi + octShift * 12 + intervals[j]);
        if (f > maxFreq) continue;
        let dup = false;
        for (let u = 0; u < count; u++) {
          if (Math.abs(f - candFreq[u]) / Math.max(f, candFreq[u]) < MODE_DEDUP_REL_TOL) {
            dup = true;
            break;
          }
        }
        if (dup) continue;
        candFreq[count] = f;
        candWeight[count] = 1.0 / (1.0 + octShift * 0.3);
        count++;
      }
      octShift++;
    }
  }

  rebuildModalCoefficientsFromFrequencies(state, parameters, count);
}

export function prepareResonator(config, _shared, parameters) {
  const numBins = (config.fftSize >> 1) + 1;
  const hopSize = config.fftSize / config.overlap;
  const p = parameters || {};

  const state = {
    persistent: {
      smoothedMix: p.mix !== undefined ? p.mix : RESONATOR_PARAM_SPECS.mix.default,
      smoothedResonance: p.resonance !== undefined ? p.resonance : RESONATOR_PARAM_SPECS.resonance.default,
      smoothedExciteGain: p.exciteGain !== undefined ? p.exciteGain : RESONATOR_PARAM_SPECS.exciteGain.default,
      clearing: false,
      clearFade: 1.0,
      hasPrevMag: false,
      lastMemorySlotId: '',
      lastMemoryRevision: -1,
      memRebuildCooldown: 0,
      channels: [
        {
          modeRe: new Float32Array(RESONATOR_MAX_MODES),
          modeIm: new Float32Array(RESONATOR_MAX_MODES),
          prevMag: new Float32Array(numBins),
        },
        {
          modeRe: new Float32Array(RESONATOR_MAX_MODES),
          modeIm: new Float32Array(RESONATOR_MAX_MODES),
          prevMag: new Float32Array(numBins),
        },
      ],
    },
    scratch: {
      inReL: new Float32Array(numBins),
      inImL: new Float32Array(numBins),
      inReR: new Float32Array(numBins),
      inImR: new Float32Array(numBins),
      outReL: new Float32Array(numBins),
      outImL: new Float32Array(numBins),
      outReR: new Float32Array(numBins),
      outImR: new Float32Array(numBins),
      peakBins: new Int32Array(RESONATOR_MAX_MODES),
      peakMags: new Float32Array(RESONATOR_MAX_MODES),
      candFreqHz: new Float32Array(RESONATOR_MAX_MODES),
      candBaseWeight: new Float32Array(RESONATOR_MAX_MODES),
      prevModeFreq: new Float32Array(RESONATOR_MAX_MODES),
      prevModeReL: new Float32Array(RESONATOR_MAX_MODES),
      prevModeImL: new Float32Array(RESONATOR_MAX_MODES),
      prevModeReR: new Float32Array(RESONATOR_MAX_MODES),
      prevModeImR: new Float32Array(RESONATOR_MAX_MODES),
      prevModeUsed: new Uint8Array(RESONATOR_MAX_MODES),
      pair: new Float32Array(2),
    },
    coefficients: {
      activeModeCount: 0,
      globalModeScale: 1.0,
      modeFreqHz: new Float32Array(RESONATOR_MAX_MODES),
      modeBaseWeight: new Float32Array(RESONATOR_MAX_MODES),
      modeWeight: new Float32Array(RESONATOR_MAX_MODES),
      modeRho: new Float32Array(RESONATOR_MAX_MODES),
      modeRotRe: new Float32Array(RESONATOR_MAX_MODES),
      modeRotIm: new Float32Array(RESONATOR_MAX_MODES),
      modePanL: new Float32Array(RESONATOR_MAX_MODES).fill(1.0),
      modePanR: new Float32Array(RESONATOR_MAX_MODES).fill(1.0),
      modeCenterBin: new Int32Array(RESONATOR_MAX_MODES),
      modeKernelInvNormSq: new Float32Array(RESONATOR_MAX_MODES).fill(1.0),
      kernelRe: new Float32Array(RESONATOR_MAX_MODES * RESONATOR_KERNEL_SIZE),
      kernelIm: new Float32Array(RESONATOR_MAX_MODES * RESONATOR_KERNEL_SIZE),
    },
    meta: {
      numBins,
      fftSize: config.fftSize,
      hopSize,
      sampleRate: config.sampleRate,
      windowType: config.windowType || 'hann',
      coherentGain: config.coherentGain || 0.5,
    },
  };

  updateResonatorParameters(state, {
    mode: p.mode !== undefined ? p.mode : RESONATOR_PARAM_SPECS.mode.default,
    root: p.root !== undefined ? p.root : RESONATOR_PARAM_SPECS.root.default,
    octave: p.octave !== undefined ? p.octave : RESONATOR_PARAM_SPECS.octave.default,
    chord: p.chord !== undefined ? p.chord : RESONATOR_PARAM_SPECS.chord.default,
    scale: p.scale !== undefined ? p.scale : RESONATOR_PARAM_SPECS.scale.default,
    decay: p.decay !== undefined ? p.decay : RESONATOR_PARAM_SPECS.decay.default,
    partials: p.partials !== undefined ? p.partials : RESONATOR_PARAM_SPECS.partials.default,
    harmonicTilt: p.harmonicTilt !== undefined ? p.harmonicTilt : RESONATOR_PARAM_SPECS.harmonicTilt.default,
    damping: p.damping !== undefined ? p.damping : RESONATOR_PARAM_SPECS.damping.default,
    inharmonicity: p.inharmonicity !== undefined ? p.inharmonicity : RESONATOR_PARAM_SPECS.inharmonicity.default,
    spread: p.spread !== undefined ? p.spread : RESONATOR_PARAM_SPECS.spread.default,
  });

  return state;
}

export function clearResonatorState(state, options = {}) {
  if (!state || !state.persistent) return false;
  if (options && options.immediate) {
    state.persistent.clearing = false;
    state.persistent.clearFade = 1.0;
    for (let ch = 0; ch < 2; ch++) {
      state.persistent.channels[ch].modeRe.fill(0);
      state.persistent.channels[ch].modeIm.fill(0);
    }
    return true;
  }
  state.persistent.clearing = true;
  state.persistent.clearFade = 1.0;
  return true;
}

export function resetResonator(state, policy = STATE_POLICIES.RESET, parameters = null) {
  if (policy === STATE_POLICIES.PRESERVE) return;
  clearResonatorState(state, { immediate: true });
  state.persistent.hasPrevMag = false;
  state.persistent.lastMemorySlotId = '';
  state.persistent.lastMemoryRevision = -1;
  for (let ch = 0; ch < 2; ch++) {
    state.persistent.channels[ch].prevMag.fill(0);
  }
  if (parameters) {
    state.persistent.smoothedMix = parameters.mix;
    state.persistent.smoothedResonance = parameters.resonance;
    state.persistent.smoothedExciteGain = parameters.exciteGain;
  }
}

export function stepResonatorSmoother(state, parameters, alpha, snap) {
  if (snap) {
    state.persistent.smoothedMix = parameters.mix;
    state.persistent.smoothedResonance = parameters.resonance;
    state.persistent.smoothedExciteGain = parameters.exciteGain;
    return;
  }
  const oneMinusA = 1.0 - alpha;
  state.persistent.smoothedMix = state.persistent.smoothedMix * alpha + parameters.mix * oneMinusA;
  state.persistent.smoothedResonance =
    state.persistent.smoothedResonance * alpha + parameters.resonance * oneMinusA;
  state.persistent.smoothedExciteGain =
    state.persistent.smoothedExciteGain * alpha + parameters.exciteGain * oneMinusA;
}

/**
 * Updates per-mode decay, rotation, tilt weight, and stereo spread scalars
 * for the active modal bank WITHOUT rebuilding 64x7 trig kernels or clearing mode states.
 */
export function updateResonatorScalarCoefficients(state, parameters) {
  const coeff = state.coefficients;
  const activeCount = coeff.activeModeCount;
  if (activeCount <= 0) return;

  const { sampleRate, hopSize } = state.meta;
  const hopSec = hopSize / sampleRate;
  const maxFreq = sampleRate * 0.46;

  const baseDecay = clamp(finiteOr(parameters.decay, 2.8), 0.08, 15.0);
  const damping = clamp(finiteOr(parameters.damping, 0.35), 0, 1);
  const tilt = clamp(finiteOr(parameters.harmonicTilt, -0.25), -1, 1);
  const spread = clamp(finiteOr(parameters.spread, 0), 0, 1);
  const rotPair = state.scratch.pair;

  const logMin = Math.log2(80);
  const logMax = Math.log2(Math.min(16000, maxFreq));
  const logSpan = Math.max(1.0, logMax - logMin);

  for (let idx = 0; idx < activeCount; idx++) {
    const f = coeff.modeFreqHz[idx];
    const rawW = coeff.modeBaseWeight[idx];

    const normF = clamp((Math.log2(Math.max(80, f)) - logMin) / logSpan, 0, 1);
    const effT60 = Math.max(0.04, baseDecay * (1.0 - damping * 0.85 * normF * normF));
    const rho = t60ToHopDecay(effT60, hopSec);
    coeff.modeRho[idx] = rho;

    computeModePhaseRotation(f, sampleRate, hopSize, rotPair);
    coeff.modeRotRe[idx] = rho * rotPair[0];
    coeff.modeRotIm[idx] = rho * rotPair[1];

    const normIdx = activeCount > 1 ? idx / (activeCount - 1) : 0;
    const tiltGain = Math.pow(2.0, tilt * (normIdx - 0.35) * 2.0);
    coeff.modeWeight[idx] = rawW * clamp(tiltGain, 0.12, 3.0);

    if (spread <= 1e-5) {
      coeff.modePanL[idx] = 1.0;
      coeff.modePanR[idx] = 1.0;
    } else {
      const sign = idx % 2 === 0 ? -1.0 : 1.0;
      const pan = sign * spread * (0.35 + 0.65 * normIdx);
      const angle = QUARTER_PI * (1.0 + pan);
      coeff.modePanL[idx] = Math.cos(angle) * Math.SQRT2;
      coeff.modePanR[idx] = Math.sin(angle) * Math.SQRT2;
    }
  }
}

export function onResonatorParamChange(state, parameters, key) {
  if (key === 'decay' || key === 'damping' || key === 'harmonicTilt' || key === 'spread') {
    updateResonatorScalarCoefficients(state, parameters);
    return;
  }
  if (
    key === 'mode' ||
    key === 'root' ||
    key === 'octave' ||
    key === 'chord' ||
    key === 'scale' ||
    key === 'partials' ||
    key === 'inharmonicity'
  ) {
    if (key === 'mode' || key === 'partials') {
      state.persistent.lastMemoryRevision = -1;
    }
    updateResonatorParameters(state, parameters);
  } else if (key === 'memorySlot') {
    state.persistent.lastMemoryRevision = -1;
  } else if (key === 'bypass' && parameters.bypass) {
    state.persistent.hasPrevMag = false;
  }
}

export function processResonator(frame, state, parameters, context) {
  const numBins = frame.numBins;
  const fftSize = frame.fftSize;
  const magL = frame.magL;
  const phaseL = frame.phaseL;
  const magR = frame.magR;
  const phaseR = frame.phaseR;
  const diagnostics = context ? context.diagnostics : null;

  const useSmoothed = Boolean(context && context.inStftLoop && context.paramSmoothingEnabled);
  const rawMix = useSmoothed ? state.persistent.smoothedMix : parameters.mix;
  const mix = clamp(Number.isFinite(rawMix) ? rawMix : 0, 0, 1);
  const rawRes = useSmoothed ? state.persistent.smoothedResonance : parameters.resonance;
  const resonance = clamp(Number.isFinite(rawRes) ? rawRes : 0.75, 0, 1);
  const rawExGain = useSmoothed ? state.persistent.smoothedExciteGain : parameters.exciteGain;
  const exciteGain = clamp(Number.isFinite(rawExGain) ? rawExGain : 1.0, 0, 2.5);

  const mode = parameters.mode || 'harmonic';
  const excMode = parameters.excitation || 'direct';
  const width = clamp(finiteOr(parameters.width, 1.0), 0.25, 3.0);
  const partials = clamp(Math.round(finiteOr(parameters.partials, 16)), 1, RESONATOR_MAX_MODES);

  // Lazy Memory Resonator peak extraction (discrete slot/content changes only, rate-limited to avoid CPU spikes)
  let memorySourceMissing = false;
  if (state.persistent.memRebuildCooldown > 0) {
    state.persistent.memRebuildCooldown--;
  }
  if (mode === 'memory') {
    let slotId = parameters.memorySlot || 'M1';
    const isMemSeq = slotId === 'memSeq';
    if (isMemSeq) {
      const memSeq = context && context.memorySequencer;
      const seqValid = Boolean(memSeq && memSeq.config.enabled && memSeq.outputDescriptor && memSeq.outputDescriptor.valid);
      slotId = seqValid ? memSeq.activeSlotId : null;
    }
    const slot = slotId && context && context.memoryBank ? context.memoryBank.getSlot(slotId) : null;
    if (!slot || !slot.occupied || !slot.valid) {
      memorySourceMissing = true;
      if (isMemSeq) {
        state.persistent.lastMemorySlotId = '';
        state.persistent.lastMemoryRevision = -1;
      }
      if (state.coefficients.activeModeCount <= 0) return;
    } else if (state.persistent.lastMemorySlotId !== slotId || state.persistent.lastMemoryRevision !== slot.revision) {
      // For Memory Sequencer, rate-limit modal bank rebuilds to prevent CPU spikes on ultra-fast divisions
      if (!isMemSeq || state.persistent.memRebuildCooldown <= 0 || state.coefficients.activeModeCount <= 0) {
        const nFound = populateMemoryModeFrequencies(state, slot, partials);
        state.persistent.lastMemorySlotId = slotId;
        state.persistent.lastMemoryRevision = slot.revision;
        state.persistent.memRebuildCooldown = isMemSeq ? 4 : 0;
        rebuildModalCoefficientsFromFrequencies(state, parameters, nFound);
      }
    }
  }

  const coeff = state.coefficients;
  const activeModes = coeff.activeModeCount;
  if (activeModes <= 0) return;

  // Musical short fade-out clear (~20 ms)
  if (state.persistent.clearing) {
    const hopSec = state.meta.hopSize / state.meta.sampleRate;
    state.persistent.clearFade -= hopSec / 0.02;
    if (state.persistent.clearFade <= 0.001) {
      clearResonatorState(state, { immediate: true });
    } else {
      const cf = state.persistent.clearFade;
      for (let ch = 0; ch < 2; ch++) {
        const mRe = state.persistent.channels[ch].modeRe;
        const mIm = state.persistent.channels[ch].modeIm;
        for (let i = 0; i < activeModes; i++) {
          mRe[i] *= cf;
          mIm[i] *= cf;
        }
      }
    }
  }

  const sc = state.scratch;
  const inReL = sc.inReL;
  const inImL = sc.inImL;
  const inReR = sc.inReR;
  const inImR = sc.inImR;
  const outReL = sc.outReL;
  const outImL = sc.outImL;
  const outReR = sc.outReR;
  const outImR = sc.outImR;

  const ch0 = state.persistent.channels[0];
  const ch1 = state.persistent.channels[1];
  const hasPrev = state.persistent.hasPrevMag;

  // 1. Convert input polar -> Cartesian & measure broadband / transient flux in a single O(K) pass
  let sumSqL = 0;
  let sumSqR = 0;
  let fluxL = 0;
  let fluxR = 0;
  const lastBin = numBins - 1;

  for (let k = 0; k < numBins; k++) {
    const mL = magL[k];
    const pL = phaseL[k];
    const mR = magR[k];
    const pR = phaseR[k];
    inReL[k] = mL * Math.cos(pL);
    inImL[k] = mL * Math.sin(pL);
    inReR[k] = mR * Math.cos(pR);
    inImR[k] = mR * Math.sin(pR);

    if (k > 0 && k < lastBin) {
      sumSqL += mL * mL;
      sumSqR += mR * mR;
      if (hasPrev) {
        const dL = mL - ch0.prevMag[k];
        const dR = mR - ch1.prevMag[k];
        if (dL > 0) fluxL += dL;
        if (dR > 0) fluxR += dR;
      }
    }
    ch0.prevMag[k] = mL;
    ch1.prevMag[k] = mR;
  }
  state.persistent.hasPrevMag = true;

  const invBins = 1.0 / Math.max(1, numBins - 2);
  const broadbandAmpL = Math.sqrt(sumSqL * invBins) * 2.2;
  const broadbandAmpR = Math.sqrt(sumSqR * invBins) * 2.2;
  const transientAmpL = fluxL * invBins * 3.5;
  const transientAmpR = fluxR * invBins * 3.5;

  // Per-mode amplitude ceiling & global energy ceiling (independent of master limiter)
  const fftRefScale = fftSize * frame.coherentGain * 0.5;
  const modeCap = fftRefScale * 1.15;
  const hopSec = state.meta.hopSize / state.meta.sampleRate;
  // Excitation scaling normalized gently by hop rate so decay & level stay consistent across overlaps
  const hopExcScale = clamp(hopSec * 90.0, 0.25, 1.5);
  const effExcGain =
    state.persistent.clearing || memorySourceMissing
      ? 0
      : exciteGain * (0.25 + 0.75 * resonance) * hopExcScale;

  const modeRotRe = coeff.modeRotRe;
  const modeRotIm = coeff.modeRotIm;
  const modeWeight = coeff.modeWeight;
  const modeCenterBin = coeff.modeCenterBin;
  const modeKernelInvNormSq = coeff.modeKernelInvNormSq;
  const kernelRe = coeff.kernelRe;
  const kernelIm = coeff.kernelIm;
  const modePanL = coeff.modePanL;
  const modePanR = coeff.modePanR;
  const widthRad = Math.min(RESONATOR_KERNEL_RADIUS, Math.max(1, Math.round(width)));

  // 2. Step sparse modal oscillators z_i[m] = rho_i * exp(j*omega_i*H) * z_i[m-1] + inj_i[m]
  for (let ch = 0; ch < 2; ch++) {
    const c = ch === 0 ? ch0 : ch1;
    const mRe = c.modeRe;
    const mIm = c.modeIm;
    const iRe = ch === 0 ? inReL : inReR;
    const iIm = ch === 0 ? inImL : inImR;
    const bbAmp = ch === 0 ? broadbandAmpL : broadbandAmpR;
    const trAmp = ch === 0 ? transientAmpL : transientAmpR;

    for (let i = 0; i < activeModes; i++) {
      // Exact complex rotation & decay
      const prevRe = mRe[i];
      const prevIm = mIm[i];
      const rRe = modeRotRe[i];
      const rIm = modeRotIm[i];
      const rotRe = prevRe * rRe - prevIm * rIm;
      const rotIm = prevRe * rIm + prevIm * rRe;

      let injRe = 0;
      let injIm = 0;

      if (effExcGain > 1e-6) {
        const wMode = modeWeight[i];
        if (excMode === 'direct' || excMode === 'continuous') {
          // Matched-filter complex projection <X, W_i> / ||W_i||^2
          const kC = modeCenterBin[i];
          const baseOff = i * RESONATOR_KERNEL_SIZE;
          let dotRe = 0;
          let dotIm = 0;
          for (let t = RESONATOR_KERNEL_RADIUS - widthRad; t <= RESONATOR_KERNEL_RADIUS + widthRad; t++) {
            const k = kC - RESONATOR_KERNEL_RADIUS + t;
            if (k <= 0 || k >= lastBin) continue;
            const kr = kernelRe[baseOff + t];
            const ki = kernelIm[baseOff + t];
            // Complex inner product X[k] * conj(W_i[k])
            dotRe += iRe[k] * kr + iIm[k] * ki;
            dotIm += iIm[k] * kr - iRe[k] * ki;
          }
          const invNorm = modeKernelInvNormSq[i];
          injRe = dotRe * invNorm * wMode * effExcGain * 0.45;
          injIm = dotIm * invNorm * wMode * effExcGain * 0.45;
          if (excMode === 'continuous') {
            // Soft headroom taper prevents continuous sine/chord from saturating harshly
            const curMag = Math.sqrt(rotRe * rotRe + rotIm * rotIm);
            const headroom = modeCap > curMag ? (modeCap - curMag) / modeCap : 0;
            injRe *= headroom;
            injIm *= headroom;
          }
        } else {
          // 'broadband' or 'transient': inject along current modal phase (or 0 if silent) for smooth coherent buildup
          const drive = (excMode === 'transient' ? trAmp : bbAmp) * wMode * effExcGain * 0.55;
          const curMag = Math.sqrt(rotRe * rotRe + rotIm * rotIm);
          const headroom = modeCap > curMag ? (modeCap - curMag) / modeCap : 0;
          const scaledDrive = drive * (0.25 + 0.75 * headroom);
          if (curMag > 1e-7) {
            injRe = (rotRe / curMag) * scaledDrive;
            injIm = (rotIm / curMag) * scaledDrive;
          } else {
            injRe = scaledDrive;
            injIm = 0;
          }
        }
      }

      let nextRe = rotRe + injRe;
      let nextIm = rotIm + injIm;

      // Per-mode soft saturation below modeCap
      const nextMag = Math.sqrt(nextRe * nextRe + nextIm * nextIm);
      if (nextMag > modeCap) {
        const sat = (modeCap * (1.0 + 0.15 * Math.tanh((nextMag - modeCap) / modeCap))) / nextMag;
        nextRe *= sat;
        nextIm *= sat;
      } else if (nextMag < 1e-10 || !Number.isFinite(nextMag)) {
        nextRe = 0;
        nextIm = 0;
      }

      mRe[i] = nextRe;
      mIm[i] = nextIm;
    }
  }

  // 3. Resynthesize modes into complex spectrum via precomputed window-coherent kernels
  outReL.fill(0);
  outImL.fill(0);
  outReR.fill(0);
  outImR.fill(0);

  const gScale = coeff.globalModeScale;
  const mReL = ch0.modeRe;
  const mImL = ch0.modeIm;
  const mReR = ch1.modeRe;
  const mImR = ch1.modeIm;

  for (let i = 0; i < activeModes; i++) {
    const zReL = mReL[i] * modePanL[i] * gScale;
    const zImL = mImL[i] * modePanL[i] * gScale;
    const zReR = mReR[i] * modePanR[i] * gScale;
    const zImR = mImR[i] * modePanR[i] * gScale;

    if (
      Math.abs(zReL) + Math.abs(zImL) + Math.abs(zReR) + Math.abs(zImR) <= 1e-10
    ) {
      continue;
    }

    const kC = modeCenterBin[i];
    const baseOff = i * RESONATOR_KERNEL_SIZE;
    for (let t = 0; t < RESONATOR_KERNEL_SIZE; t++) {
      const k = kC - RESONATOR_KERNEL_RADIUS + t;
      if (k <= 0 || k >= lastBin) continue;
      const kr = kernelRe[baseOff + t];
      const ki = kernelIm[baseOff + t];
      outReL[k] += zReL * kr - zImL * ki;
      outImL[k] += zReL * ki + zImL * kr;
      outReR[k] += zReR * kr - zImR * ki;
      outImR[k] += zReR * ki + zImR * kr;
    }
  }

  // Global stereo-linked internal energy ceiling
  const maxResEnergy = fftRefScale * fftRefScale * 2.2;
  limitStereoComplexEnergy(outReL, outImL, outReR, outImR, numBins, maxResEnergy);

  // Exact identity when mix === 0 (states still evolve cleanly above)
  if (mix <= 1e-6) {
    return;
  }

  // 4. Complex dry/wet blend back to polar frame
  const dry = 1.0 - mix;
  const magKnee = fftSize * 1.1;
  const magCeiling = fftSize * 1.6;

  for (let k = 0; k < numBins; k++) {
    if (k === 0 || k === lastBin) {
      const reL = dry * inReL[k];
      const reR = dry * inReR[k];
      magL[k] = clampSafeMagnitude(Math.abs(reL), magKnee, magCeiling, diagnostics);
      phaseL[k] = reL < 0 ? Math.PI : 0;
      magR[k] = clampSafeMagnitude(Math.abs(reR), magKnee, magCeiling, diagnostics);
      phaseR[k] = reR < 0 ? Math.PI : 0;
      continue;
    }
    const rL = dry * inReL[k] + mix * outReL[k];
    const iL = dry * inImL[k] + mix * outImL[k];
    const mLOut = Math.sqrt(rL * rL + iL * iL);
    magL[k] = clampSafeMagnitude(mLOut, magKnee, magCeiling, diagnostics);
    phaseL[k] = mLOut > 1e-12 && Number.isFinite(mLOut) ? Math.atan2(iL, rL) : phaseL[k];

    const rR = dry * inReR[k] + mix * outReR[k];
    const iR = dry * inImR[k] + mix * outImR[k];
    const mROut = Math.sqrt(rR * rR + iR * iR);
    magR[k] = clampSafeMagnitude(mROut, magKnee, magCeiling, diagnostics);
    phaseR[k] = mROut > 1e-12 && Number.isFinite(mROut) ? Math.atan2(iR, rR) : phaseR[k];
  }
}

export function processResonatorBypass(frame, state) {
  state.persistent.channels[0].prevMag.set(frame.magL);
  state.persistent.channels[1].prevMag.set(frame.magR);
  state.persistent.hasPrevMag = true;
}

export function estimateResonatorResources(config, params = null) {
  const numBins = (config.fftSize >> 1) + 1;
  const f32Buf = numBins * F32;
  const M = RESONATOR_MAX_MODES;
  const activeModes = params && Number.isFinite(Number(params.partials))
    ? clamp(Math.round(Number(params.partials)), 1, M)
    : RESONATOR_PARAM_SPECS.partials.default;

  // Persistent: 2ch * (2*M F32 modal states + numBins prevMag)
  const modalStateBytes = 2 * 2 * M * F32; // 1024 bytes for 64 stereo complex modes
  const prevMagBytes = 2 * f32Buf;
  const persistentBytes = modalStateBytes + prevMagBytes;

  // Scratch: 8*numBins F32 (inRe/Im L/R, outRe/Im L/R) + peak/lifecycle scratch + pair
  const lifecycleScratchBytes = M * (I32 + 8 * F32 + 1) + 2 * F32;
  const scratchBytes = 8 * f32Buf + lifecycleScratchBytes;

  // Coefficients: 8*M F32 + M I32 + M*7*2 F32 kernels
  const coefficientBytes = 8 * M * F32 + M * I32 + 2 * M * RESONATOR_KERNEL_SIZE * F32;

  return {
    moduleId: 'resonator',
    persistentBytes,
    scratchBytes,
    coefficientBytes,
    totalBytes: persistentBytes + scratchBytes + coefficientBytes,
    buffers: [
      { name: 'channels[2].modeRe/Im (64 stereo modes)', classification: 'persistent', dtype: 'Float32Array', length: 4 * M, bytes: modalStateBytes },
      { name: 'channels[2].prevMag (transient flux)', classification: 'persistent', dtype: 'Float32Array', length: 2 * numBins, bytes: prevMagBytes },
      { name: 'inRe/Im & outRe/Im L/R', classification: 'scratch', dtype: 'Float32Array', length: 8 * numBins, bytes: 8 * f32Buf },
      { name: 'peakBins/peakMags/pair', classification: 'scratch', dtype: 'Mixed', length: 2 * M + 2, bytes: M * (I32 + F32) + 2 * F32 },
      { name: 'modalCoeffs + 7-tap complex kernels', classification: 'coefficients', dtype: 'Mixed', length: M * (9 + 2 * RESONATOR_KERNEL_SIZE), bytes: coefficientBytes },
    ],
    complexityClass: 'O(K + M*7)',
    opsPerFrameEstimate: null,
    details: {
      architecture: 'Sparse Modal Spectral Resonator (window-coherent 7-tap kernel)',
      maxModes: M,
      activeModes,
      modalStateOnlyBytes: modalStateBytes,
      usesSidechain: false,
      dependsOnMagnitude: true,
      dependsOnPhase: true,
      dependsOnEnvelope: false,
      needsSmoothing: true,
      scratchReusable: true,
    },
  };
}

export const resonatorModule = Object.freeze({
  descriptor: resonatorDescriptor,
  prepare: prepareResonator,
  reset: resetResonator,
  updateParameters: updateResonatorParameters,
  updateScalarCoefficients: updateResonatorScalarCoefficients,
  process: processResonator,
  processBypass: processResonatorBypass,
  estimateResources: estimateResonatorResources,
  stepFrameSmoother: stepResonatorSmoother,
  onParamChange: onResonatorParamChange,
  clearMemory: clearResonatorState,
  requiresSidechain: () => false,
});
