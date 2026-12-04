/**
 * Consolidated Parameter Schema — Single Source of Truth (M2 Sec 16)
 *
 * Centralizes parameter definitions, types, bounds, enums, defaults, units,
 * mutability, smoothing hints, topological flags, and validation helpers across:
 * - DSP Runtime (SpectralProcessor)
 * - Module Registry & 11 Spectral Modules
 * - Presets & Legacy Preset Migration
 * - Spectral IR Validator & Serializer
 * - AudioEngine & AudioWorklet Protocol
 * - UI Rack Controls
 */

import { NUM_BANDS, clamp } from '../core/math.js';
import { MUSICAL_DIVISIONS } from '../modulation/transport.js';
import { MATH_PARAM_SPECS } from '../modules/math.js';
import { MORPH_PARAM_SPECS } from '../modules/morph.js';
import { CONTRAST_PARAM_SPECS } from '../modules/contrast.js';
import { SELECTIVE_FREEZE_PARAM_SPECS } from '../modules/selective-freeze.js';
import { BLOOM_PARAM_SPECS } from '../modules/bloom.js';
import { RESONATOR_PARAM_SPECS } from '../modules/resonator.js';
import { DIFFUSION_REVERB_PARAM_SPECS } from '../modules/diffusion-reverb.js';
import { FEEDBACK_MATRIX_PARAM_SPECS } from '../modules/feedback-matrix.js';
import { GRANULATOR_PARAM_SPECS } from '../modules/granulator.js';
import { LOOPER_PARAM_SPECS } from '../modules/looper.js';
import { SMEAR_PARAM_SPECS } from '../modules/smear.js';
import { SCRAMBLER_PARAM_SPECS } from '../modules/scrambler.js';
import { HARMONIZER_PARAM_SPECS } from '../modules/harmonizer.js';

export const LEGACY_M2_MODULE_IDS = Object.freeze([
  'filter',
  'quantizer',
  'blur',
  'delay',
  'pitch',
  'tracer',
  'decimator',
  'phase',
  'pan',
  'warp',
  'vocoder',
]);

export const LEGACY_M3_MODULE_IDS = Object.freeze([
  ...LEGACY_M2_MODULE_IDS,
  'math',
  'morph',
  'contrast',
]);

export const LEGACY_M4_MODULE_IDS = Object.freeze([
  ...LEGACY_M3_MODULE_IDS,
  'selectiveFreeze',
  'bloom',
]);

export const LEGACY_M5_MODULE_IDS = Object.freeze([
  ...LEGACY_M4_MODULE_IDS,
  'resonator',
  'diffusionReverb',
  'feedbackMatrix',
]);

export const VALID_MODULE_IDS = Object.freeze([
  ...LEGACY_M5_MODULE_IDS,
  'granulator',
  'looper',
  'smear',
  'scrambler',
  'harmonizer',
]);

export const STATEFUL_MODULE_IDS = Object.freeze([
  'blur',
  'delay',
  'pitch',
  'decimator',
  'pan',
  'warp',
  'vocoder',
  'math',
  'morph',
  'contrast',
  'selectiveFreeze',
  'bloom',
  'resonator',
  'diffusionReverb',
  'feedbackMatrix',
  'granulator',
  'looper',
  'smear',
  'scrambler',
  'harmonizer',
]);

export const QUANTIZER_SCALES = Object.freeze({
  minorPentatonic: Object.freeze([0, 3, 5, 7, 10]),
  majorPentatonic: Object.freeze([0, 2, 4, 7, 9]),
  naturalMinor: Object.freeze([0, 2, 3, 5, 7, 8, 10]),
  major: Object.freeze([0, 2, 4, 5, 7, 9, 11]),
  dorian: Object.freeze([0, 2, 3, 5, 7, 9, 10]),
  minor9: Object.freeze([0, 2, 3, 7, 10]),
  wholeTone: Object.freeze([0, 2, 4, 6, 8, 10]),
  fifthOctave: Object.freeze([0, 7]),
});

export const PARAM_MUTABILITY = Object.freeze({
  REALTIME: 'realtime',
  STRUCTURAL: 'structural',
  TOPOLOGICAL: 'topological',
});

export const GLOBAL_PARAM_SPECS = Object.freeze({
  fftSize: Object.freeze({
    type: 'enum',
    values: Object.freeze([512, 1024, 2048, 4096]),
    default: 2048,
    unit: 'samples',
    mutability: PARAM_MUTABILITY.STRUCTURAL,
    smoothing: null,
    affectsResources: true,
    requiresReset: true,
    isTopological: false,
  }),
  overlap: Object.freeze({
    type: 'enum',
    values: Object.freeze([2, 4, 8]),
    default: 4,
    unit: 'x',
    mutability: PARAM_MUTABILITY.STRUCTURAL,
    smoothing: null,
    affectsResources: true,
    requiresReset: true,
    isTopological: false,
  }),
  windowType: Object.freeze({
    type: 'enum',
    values: Object.freeze(['hann', 'blackman', 'rectangular']),
    default: 'hann',
    unit: null,
    mutability: PARAM_MUTABILITY.STRUCTURAL,
    smoothing: null,
    affectsResources: false,
    requiresReset: true,
    isTopological: false,
  }),
  dryWet: Object.freeze({
    type: 'number',
    min: 0,
    max: 1,
    default: 1.0,
    unit: 'ratio',
    mutability: PARAM_MUTABILITY.REALTIME,
    smoothing: { kind: 'sample-exponential', tauMs: 10 },
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
});

export const MODULE_PARAM_SPECS = Object.freeze({
  filter: Object.freeze({
    bypass: Object.freeze({
      type: 'boolean',
      default: false,
      unit: null,
      mutability: PARAM_MUTABILITY.TOPOLOGICAL,
      smoothing: null,
      affectsResources: false,
      requiresReset: false,
      isTopological: true,
    }),
    curveDb: Object.freeze({
      type: 'array',
      length: NUM_BANDS,
      min: -60,
      max: 6,
      default: 0,
      unit: 'dB',
      mutability: PARAM_MUTABILITY.REALTIME,
      smoothing: { kind: 'frame-exponential', tauMs: 18 },
      affectsResources: false,
      requiresReset: false,
      isTopological: false,
    }),
  }),
  quantizer: Object.freeze({
    bypass: Object.freeze({
      type: 'boolean',
      default: true,
      unit: null,
      mutability: PARAM_MUTABILITY.TOPOLOGICAL,
      smoothing: null,
      affectsResources: false,
      requiresReset: false,
      isTopological: true,
    }),
    root: Object.freeze({
      type: 'int',
      min: 0,
      max: 11,
      default: 0,
      unit: 'semitones',
      mutability: PARAM_MUTABILITY.REALTIME,
      smoothing: null,
      affectsResources: false,
      requiresReset: false,
      isTopological: false,
    }),
    scale: Object.freeze({
      type: 'enum',
      values: Object.freeze(Object.keys(QUANTIZER_SCALES)),
      default: 'minor9',
      unit: null,
      mutability: PARAM_MUTABILITY.REALTIME,
      smoothing: null,
      affectsResources: false,
      requiresReset: false,
      isTopological: false,
    }),
    depth: Object.freeze({
      type: 'number',
      min: 0,
      max: 1,
      default: 0.85,
      unit: 'ratio',
      mutability: PARAM_MUTABILITY.REALTIME,
      smoothing: null,
      affectsResources: false,
      requiresReset: false,
      isTopological: false,
    }),
    sharpness: Object.freeze({
      type: 'number',
      min: 0.1,
      max: 1.0,
      default: 0.65,
      unit: 'ratio',
      mutability: PARAM_MUTABILITY.REALTIME,
      smoothing: null,
      affectsResources: false,
      requiresReset: false,
      isTopological: false,
    }),
  }),
  blur: Object.freeze({
    bypass: Object.freeze({
      type: 'boolean',
      default: true,
      unit: null,
      mutability: PARAM_MUTABILITY.TOPOLOGICAL,
      smoothing: null,
      affectsResources: false,
      requiresReset: false,
      isTopological: true,
    }),
    attack: Object.freeze({
      type: 'number',
      min: 0,
      max: 3,
      default: 0.05,
      unit: 's',
      mutability: PARAM_MUTABILITY.REALTIME,
      smoothing: null,
      affectsResources: false,
      requiresReset: false,
      isTopological: false,
    }),
    release: Object.freeze({
      type: 'number',
      min: 0,
      max: 3,
      default: 0.35,
      unit: 's',
      mutability: PARAM_MUTABILITY.REALTIME,
      smoothing: null,
      affectsResources: false,
      requiresReset: false,
      isTopological: false,
    }),
    freeze: Object.freeze({
      type: 'boolean',
      default: false,
      unit: null,
      mutability: PARAM_MUTABILITY.REALTIME,
      smoothing: { kind: 'frame-crossfade', frames: 3 },
      affectsResources: false,
      requiresReset: false,
      isTopological: false,
    }),
    phaseMode: Object.freeze({
      type: 'enum',
      values: Object.freeze(['random', 'propagate']),
      default: 'random',
      unit: null,
      mutability: PARAM_MUTABILITY.REALTIME,
      smoothing: null,
      affectsResources: false,
      requiresReset: false,
      isTopological: false,
    }),
  }),
  delay: Object.freeze({
    bypass: Object.freeze({
      type: 'boolean',
      default: true,
      unit: null,
      mutability: PARAM_MUTABILITY.TOPOLOGICAL,
      smoothing: null,
      affectsResources: false,
      requiresReset: true,
      isTopological: true,
    }),
    curve: Object.freeze({
      type: 'array',
      length: NUM_BANDS,
      min: 0,
      max: 1,
      default: 0.25,
      unit: 'norm_2s',
      mutability: PARAM_MUTABILITY.REALTIME,
      smoothing: null,
      affectsResources: false,
      requiresReset: false,
      isTopological: false,
    }),
    feedback: Object.freeze({
      type: 'number',
      min: 0,
      max: 0.92,
      default: 0.45,
      unit: 'ratio',
      mutability: PARAM_MUTABILITY.REALTIME,
      smoothing: { kind: 'frame-exponential', tauMs: 18 },
      affectsResources: false,
      requiresReset: false,
      isTopological: false,
    }),
    spread: Object.freeze({
      type: 'number',
      min: -1,
      max: 1,
      default: 0.0,
      unit: 'ratio',
      mutability: PARAM_MUTABILITY.REALTIME,
      smoothing: null,
      affectsResources: false,
      requiresReset: false,
      isTopological: false,
    }),
    mix: Object.freeze({
      type: 'number',
      min: 0,
      max: 1,
      default: 0.6,
      unit: 'ratio',
      mutability: PARAM_MUTABILITY.REALTIME,
      smoothing: { kind: 'frame-exponential', tauMs: 18 },
      affectsResources: false,
      requiresReset: false,
      isTopological: false,
    }),
    syncMode: Object.freeze({
      type: 'enum',
      values: Object.freeze(['free', 'sync']),
      default: 'free',
      unit: null,
      mutability: PARAM_MUTABILITY.REALTIME,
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
      mutability: PARAM_MUTABILITY.REALTIME,
      smoothing: null,
      affectsResources: false,
      requiresReset: false,
      isTopological: false,
    }),
  }),
  pitch: Object.freeze({
    bypass: Object.freeze({
      type: 'boolean',
      default: true,
      unit: null,
      mutability: PARAM_MUTABILITY.TOPOLOGICAL,
      smoothing: null,
      affectsResources: false,
      requiresReset: false,
      isTopological: true,
    }),
    pitchSemitones: Object.freeze({
      type: 'number',
      min: -12,
      max: 12,
      default: 0,
      unit: 'semitones',
      mutability: PARAM_MUTABILITY.REALTIME,
      smoothing: { kind: 'frame-exponential', tauMs: 18 },
      affectsResources: false,
      requiresReset: false,
      isTopological: false,
    }),
    freqShiftHz: Object.freeze({
      type: 'number',
      min: -500,
      max: 500,
      default: 0,
      unit: 'Hz',
      mutability: PARAM_MUTABILITY.REALTIME,
      smoothing: { kind: 'frame-exponential', tauMs: 18 },
      affectsResources: false,
      requiresReset: false,
      isTopological: false,
    }),
    phaseLock: Object.freeze({
      type: 'boolean',
      default: true,
      unit: null,
      mutability: PARAM_MUTABILITY.REALTIME,
      smoothing: null,
      affectsResources: false,
      requiresReset: false,
      isTopological: false,
    }),
  }),
  tracer: Object.freeze({
    bypass: Object.freeze({
      type: 'boolean',
      default: true,
      unit: null,
      mutability: PARAM_MUTABILITY.TOPOLOGICAL,
      smoothing: null,
      affectsResources: false,
      requiresReset: false,
      isTopological: true,
    }),
    topN: Object.freeze({
      type: 'int',
      min: 1,
      max: 128,
      default: 24,
      unit: 'bins',
      mutability: PARAM_MUTABILITY.REALTIME,
      smoothing: null,
      affectsResources: false,
      requiresReset: false,
      isTopological: false,
    }),
    invert: Object.freeze({
      type: 'boolean',
      default: false,
      unit: null,
      mutability: PARAM_MUTABILITY.REALTIME,
      smoothing: null,
      affectsResources: false,
      requiresReset: false,
      isTopological: false,
    }),
    contrast: Object.freeze({
      type: 'number',
      min: -1,
      max: 1,
      default: 0.0,
      unit: 'ratio',
      mutability: PARAM_MUTABILITY.REALTIME,
      smoothing: null,
      affectsResources: false,
      requiresReset: false,
      isTopological: false,
    }),
  }),
  decimator: Object.freeze({
    bypass: Object.freeze({
      type: 'boolean',
      default: true,
      unit: null,
      mutability: PARAM_MUTABILITY.TOPOLOGICAL,
      smoothing: null,
      affectsResources: false,
      requiresReset: false,
      isTopological: true,
    }),
    gateThresh: Object.freeze({
      type: 'number',
      min: 0,
      max: 1,
      default: 0.0,
      unit: 'ratio',
      mutability: PARAM_MUTABILITY.REALTIME,
      smoothing: null,
      affectsResources: false,
      requiresReset: false,
      isTopological: false,
    }),
    gateSmooth: Object.freeze({
      type: 'number',
      min: 0,
      max: 1,
      default: 0.5,
      unit: 'ratio',
      mutability: PARAM_MUTABILITY.REALTIME,
      smoothing: null,
      affectsResources: false,
      requiresReset: false,
      isTopological: false,
    }),
    binGroup: Object.freeze({
      type: 'int',
      min: 1,
      max: 16,
      default: 1,
      unit: 'bins',
      mutability: PARAM_MUTABILITY.REALTIME,
      smoothing: null,
      affectsResources: false,
      requiresReset: false,
      isTopological: false,
    }),
    frameHold: Object.freeze({
      type: 'int',
      min: 1,
      max: 32,
      default: 1,
      unit: 'frames',
      mutability: PARAM_MUTABILITY.REALTIME,
      smoothing: null,
      affectsResources: false,
      requiresReset: false,
      isTopological: false,
    }),
  }),
  phase: Object.freeze({
    bypass: Object.freeze({
      type: 'boolean',
      default: true,
      unit: null,
      mutability: PARAM_MUTABILITY.TOPOLOGICAL,
      smoothing: null,
      affectsResources: false,
      requiresReset: false,
      isTopological: true,
    }),
    jitter: Object.freeze({
      type: 'number',
      min: 0,
      max: 1,
      default: 0.0,
      unit: 'ratio',
      mutability: PARAM_MUTABILITY.REALTIME,
      smoothing: null,
      affectsResources: false,
      requiresReset: false,
      isTopological: false,
    }),
    crush: Object.freeze({
      type: 'int',
      min: 0,
      max: 16,
      default: 0,
      unit: 'steps',
      mutability: PARAM_MUTABILITY.REALTIME,
      smoothing: null,
      affectsResources: false,
      requiresReset: false,
      isTopological: false,
    }),
    zeroPhase: Object.freeze({
      type: 'boolean',
      default: false,
      unit: null,
      mutability: PARAM_MUTABILITY.REALTIME,
      smoothing: null,
      affectsResources: false,
      requiresReset: false,
      isTopological: false,
    }),
  }),
  pan: Object.freeze({
    bypass: Object.freeze({
      type: 'boolean',
      default: true,
      unit: null,
      mutability: PARAM_MUTABILITY.TOPOLOGICAL,
      smoothing: null,
      affectsResources: false,
      requiresReset: false,
      isTopological: true,
    }),
    mode: Object.freeze({
      type: 'enum',
      values: Object.freeze(['curve', 'alternate', 'drift']),
      default: 'curve',
      unit: null,
      mutability: PARAM_MUTABILITY.TOPOLOGICAL,
      smoothing: null,
      affectsResources: false,
      requiresReset: false,
      isTopological: true,
    }),
    width: Object.freeze({
      type: 'number',
      min: 0,
      max: 1,
      default: 0.85,
      unit: 'ratio',
      mutability: PARAM_MUTABILITY.REALTIME,
      smoothing: { kind: 'frame-exponential', tauMs: 25 },
      affectsResources: false,
      requiresReset: false,
      isTopological: false,
    }),
    rate: Object.freeze({
      type: 'number',
      min: 0.05,
      max: 2.0,
      default: 0.25,
      unit: 'Hz',
      mutability: PARAM_MUTABILITY.REALTIME,
      smoothing: null,
      affectsResources: false,
      requiresReset: false,
      isTopological: false,
    }),
    curvePan: Object.freeze({
      type: 'array',
      length: NUM_BANDS,
      min: -1,
      max: 1,
      default: 0,
      unit: 'pan',
      mutability: PARAM_MUTABILITY.REALTIME,
      smoothing: { kind: 'frame-exponential', tauMs: 25 },
      affectsResources: false,
      requiresReset: false,
      isTopological: false,
    }),
    syncMode: Object.freeze({
      type: 'enum',
      values: Object.freeze(['free', 'sync']),
      default: 'free',
      unit: null,
      mutability: PARAM_MUTABILITY.REALTIME,
      smoothing: null,
      affectsResources: false,
      requiresReset: false,
      isTopological: false,
    }),
    syncDivision: Object.freeze({
      type: 'enum',
      values: MUSICAL_DIVISIONS,
      default: '1/4',
      unit: null,
      mutability: PARAM_MUTABILITY.REALTIME,
      smoothing: null,
      affectsResources: false,
      requiresReset: false,
      isTopological: false,
    }),
  }),
  warp: Object.freeze({
    bypass: Object.freeze({
      type: 'boolean',
      default: true,
      unit: null,
      mutability: PARAM_MUTABILITY.TOPOLOGICAL,
      smoothing: null,
      affectsResources: false,
      requiresReset: false,
      isTopological: true,
    }),
    mode: Object.freeze({
      type: 'enum',
      values: Object.freeze(['stretch', 'wave', 'mirror']),
      default: 'stretch',
      unit: null,
      mutability: PARAM_MUTABILITY.TOPOLOGICAL,
      smoothing: null,
      affectsResources: false,
      requiresReset: false,
      isTopological: true,
    }),
    amount: Object.freeze({
      type: 'number',
      min: -1,
      max: 1,
      default: 0.0,
      unit: 'ratio',
      mutability: PARAM_MUTABILITY.REALTIME,
      smoothing: { kind: 'frame-exponential', tauMs: 18 },
      affectsResources: false,
      requiresReset: false,
      isTopological: false,
    }),
    pivotHz: Object.freeze({
      type: 'number',
      min: 80,
      max: 4000,
      default: 440,
      unit: 'Hz',
      mutability: PARAM_MUTABILITY.REALTIME,
      smoothing: null,
      affectsResources: false,
      requiresReset: false,
      isTopological: false,
    }),
    lfoRate: Object.freeze({
      type: 'number',
      min: 0,
      max: 2.0,
      default: 0.0,
      unit: 'Hz',
      mutability: PARAM_MUTABILITY.REALTIME,
      smoothing: null,
      affectsResources: false,
      requiresReset: false,
      isTopological: false,
    }),
    mix: Object.freeze({
      type: 'number',
      min: 0,
      max: 1,
      default: 1.0,
      unit: 'ratio',
      mutability: PARAM_MUTABILITY.REALTIME,
      smoothing: null,
      affectsResources: false,
      requiresReset: false,
      isTopological: false,
    }),
    phaseMode: Object.freeze({
      type: 'enum',
      values: Object.freeze(['vocoder', 'raw']),
      default: 'vocoder',
      unit: null,
      mutability: PARAM_MUTABILITY.REALTIME,
      smoothing: null,
      affectsResources: false,
      requiresReset: false,
      isTopological: false,
    }),
  }),
  vocoder: Object.freeze({
    bypass: Object.freeze({
      type: 'boolean',
      default: true,
      unit: null,
      mutability: PARAM_MUTABILITY.TOPOLOGICAL,
      smoothing: null,
      affectsResources: false,
      requiresReset: true,
      isTopological: true,
    }),
    mode: Object.freeze({
      type: 'enum',
      values: Object.freeze(['classic', 'raw', 'phaseSwap']),
      default: 'classic',
      unit: null,
      mutability: PARAM_MUTABILITY.TOPOLOGICAL,
      smoothing: null,
      affectsResources: false,
      requiresReset: true,
      isTopological: true,
    }),
    routing: Object.freeze({
      type: 'enum',
      values: Object.freeze(['mainMod', 'sidechainMod']),
      default: 'mainMod',
      unit: null,
      mutability: PARAM_MUTABILITY.TOPOLOGICAL,
      smoothing: null,
      affectsResources: false,
      requiresReset: true,
      isTopological: true,
    }),
    bands: Object.freeze({
      type: 'enum',
      values: Object.freeze([8, 16, 24, 32, 48]),
      default: 24,
      unit: 'bands',
      mutability: PARAM_MUTABILITY.REALTIME,
      smoothing: null,
      affectsResources: false,
      requiresReset: true,
      isTopological: false,
    }),
    formantShift: Object.freeze({
      type: 'number',
      min: -12,
      max: 12,
      default: 0.0,
      unit: 'semitones',
      mutability: PARAM_MUTABILITY.REALTIME,
      smoothing: null,
      affectsResources: false,
      requiresReset: false,
      isTopological: false,
    }),
    release: Object.freeze({
      type: 'number',
      min: 0.005,
      max: 0.5,
      default: 0.035,
      unit: 's',
      mutability: PARAM_MUTABILITY.REALTIME,
      smoothing: null,
      affectsResources: false,
      requiresReset: false,
      isTopological: false,
    }),
    sibilance: Object.freeze({
      type: 'number',
      min: 0,
      max: 1,
      default: 0.4,
      unit: 'ratio',
      mutability: PARAM_MUTABILITY.REALTIME,
      smoothing: null,
      affectsResources: false,
      requiresReset: false,
      isTopological: false,
    }),
    mix: Object.freeze({
      type: 'number',
      min: 0,
      max: 1,
      default: 1.0,
      unit: 'ratio',
      mutability: PARAM_MUTABILITY.REALTIME,
      smoothing: { kind: 'frame-exponential', tauMs: 18 },
      affectsResources: false,
      requiresReset: false,
      isTopological: false,
    }),
  }),
  math: MATH_PARAM_SPECS,
  morph: MORPH_PARAM_SPECS,
  contrast: CONTRAST_PARAM_SPECS,
  selectiveFreeze: SELECTIVE_FREEZE_PARAM_SPECS,
  bloom: BLOOM_PARAM_SPECS,
  resonator: RESONATOR_PARAM_SPECS,
  diffusionReverb: DIFFUSION_REVERB_PARAM_SPECS,
  feedbackMatrix: FEEDBACK_MATRIX_PARAM_SPECS,
  granulator: GRANULATOR_PARAM_SPECS,
  looper: LOOPER_PARAM_SPECS,
  smear: SMEAR_PARAM_SPECS,
  scrambler: SCRAMBLER_PARAM_SPECS,
  harmonizer: HARMONIZER_PARAM_SPECS,
});

export const PARAM_SPECS = Object.freeze({
  global: GLOBAL_PARAM_SPECS,
  ...MODULE_PARAM_SPECS,
});

export function isTopologicalParameter(moduleId, key) {
  if (key === 'bypass') return true;
  const modSpecs = MODULE_PARAM_SPECS[moduleId];
  if (!modSpecs || !Object.prototype.hasOwnProperty.call(modSpecs, key)) return false;
  return Boolean(modSpecs[key].isTopological);
}

export function validateStftConfig(fftSize, overlap, windowType) {
  if (typeof fftSize !== 'number' || !Number.isInteger(fftSize) || !GLOBAL_PARAM_SPECS.fftSize.values.includes(fftSize)) {
    return { valid: false, reason: `fftSize inválido: ${String(fftSize)}` };
  }
  if (typeof overlap !== 'number' || !Number.isInteger(overlap) || !GLOBAL_PARAM_SPECS.overlap.values.includes(overlap)) {
    return { valid: false, reason: `overlap inválido: ${String(overlap)}` };
  }
  if (typeof windowType !== 'string' || !GLOBAL_PARAM_SPECS.windowType.values.includes(windowType)) {
    return { valid: false, reason: `windowType inválido: ${String(windowType)}` };
  }
  return { valid: true, reason: null };
}

export function validateParamValue(moduleId, key, value) {
  const modSpecs = moduleId === 'global' ? GLOBAL_PARAM_SPECS : MODULE_PARAM_SPECS[moduleId];
  if (!modSpecs || !Object.prototype.hasOwnProperty.call(modSpecs, key)) {
    return { valid: false, clamped: false, value: undefined, reason: `Parâmetro desconhecido: ${moduleId}.${key}` };
  }
  const spec = modSpecs[key];

  if (spec.type === 'boolean') {
    if (typeof value !== 'boolean') {
      return { valid: false, clamped: false, value: undefined, reason: `${moduleId}.${key} requer boolean` };
    }
    return { valid: true, clamped: false, value };
  }

  if (spec.type === 'enum') {
    if (!spec.values.includes(value)) {
      return { valid: false, clamped: false, value: undefined, reason: `${moduleId}.${key} fora do enum permitido` };
    }
    return { valid: true, clamped: false, value };
  }

  if (spec.type === 'number' || spec.type === 'int') {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return { valid: false, clamped: false, value: undefined, reason: `${moduleId}.${key} requer número finito` };
    }
    const normalized = spec.type === 'int' ? Math.round(value) : value;
    const clampedVal = clamp(normalized, spec.min, spec.max);
    return { valid: true, clamped: clampedVal !== normalized, value: clampedVal };
  }

  if (spec.type === 'array') {
    if (!value || (!Array.isArray(value) && !ArrayBuffer.isView(value))) {
      return { valid: false, clamped: false, value: undefined, reason: `${moduleId}.${key} requer array de ${spec.length} números` };
    }
    if (value.length !== spec.length) {
      return { valid: false, clamped: false, value: undefined, reason: `${moduleId}.${key} requer exatamente ${spec.length} itens` };
    }
    const out = new Array(spec.length);
    let anyClamped = false;
    for (let i = 0; i < spec.length; i++) {
      const raw = value[i];
      if (typeof raw !== 'number' || !Number.isFinite(raw)) {
        return { valid: false, clamped: false, value: undefined, reason: `${moduleId}.${key}[${i}] não é número finito` };
      }
      const c = clamp(raw, spec.min, spec.max);
      if (c !== raw) anyClamped = true;
      out[i] = c;
    }
    return { valid: true, clamped: anyClamped, value: out };
  }

  return { valid: false, clamped: false, value: undefined, reason: `Tipo de parâmetro não suportado` };
}

/**
 * @param {string} moduleId
 * @param {{ typedArrays?: boolean }} [options]
 * @returns {Record<string, any> | null}
 */
export function createDefaultModuleParams(moduleId, { typedArrays = false } = {}) {
  const modSpecs = MODULE_PARAM_SPECS[moduleId];
  if (!modSpecs) return null;
  /** @type {Record<string, any>} */
  const out = {};
  const keys = Object.keys(modSpecs);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    const spec = modSpecs[key];
    if (spec.type === 'array') {
      out[key] = typedArrays
        ? new Float32Array(spec.length).fill(spec.default)
        : new Array(spec.length).fill(spec.default);
    } else {
      out[key] = spec.default;
    }
  }
  return out;
}

/**
 * @returns {{ fftSize: number, overlap: number, windowType: string, dryWet: number }}
 */
export function createDefaultGlobalConfig() {
  return {
    fftSize: GLOBAL_PARAM_SPECS.fftSize.default,
    overlap: GLOBAL_PARAM_SPECS.overlap.default,
    windowType: GLOBAL_PARAM_SPECS.windowType.default,
    dryWet: GLOBAL_PARAM_SPECS.dryWet.default,
  };
}

/**
 * @param {{ typedArrays?: boolean }} [options]
 * @returns {{ presetName: string, global: { fftSize: number, overlap: number, windowType: string, dryWet: number }, chainOrder: string[], modules: Record<string, any> }}
 */
export function createDefaultState({ typedArrays = false } = {}) {
  /** @type {Record<string, any>} */
  const modules = {};
  for (let i = 0; i < VALID_MODULE_IDS.length; i++) {
    const id = VALID_MODULE_IDS[i];
    modules[id] = createDefaultModuleParams(id, { typedArrays });
  }
  return {
    presetName: 'Default / Bypass',
    global: createDefaultGlobalConfig(),
    chainOrder: VALID_MODULE_IDS.slice(),
    modules,
  };
}

export function normalizeChainOrder(order) {
  const deduped = [];
  let invalidCount = 0;
  if (Array.isArray(order)) {
    for (let i = 0; i < order.length; i++) {
      const id = order[i];
      if (typeof id === 'string' && VALID_MODULE_IDS.includes(id)) {
        if (!deduped.includes(id)) {
          deduped.push(id);
        } else {
          invalidCount++;
        }
      } else {
        invalidCount++;
      }
    }
  } else {
    invalidCount++;
  }
  for (let i = 0; i < VALID_MODULE_IDS.length; i++) {
    const id = VALID_MODULE_IDS[i];
    if (!deduped.includes(id)) deduped.push(id);
  }
  return { chainOrder: deduped, invalidCount };
}

/**
 * @param {any} state
 * @returns {Record<string, any>}
 */
export function cloneState(state) {
  if (!state || typeof state !== 'object') return createDefaultState();
  /** @type {Record<string, any>} */
  const out = {};
  if (state.presetName !== undefined) out.presetName = state.presetName;
  if (state.global && typeof state.global === 'object') {
    out.global = { ...state.global };
  }
  if (Array.isArray(state.chainOrder)) {
    out.chainOrder = state.chainOrder.slice();
  }
  if (state.modules && typeof state.modules === 'object') {
    out.modules = {};
    const ids = Object.keys(state.modules);
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i];
      const src = state.modules[id];
      if (!src || typeof src !== 'object') continue;
      const dst = {};
      const keys = Object.keys(src);
      for (let k = 0; k < keys.length; k++) {
        const key = keys[k];
        const v = src[key];
        dst[key] = v instanceof Float32Array ? Array.from(v) : Array.isArray(v) ? v.slice() : v;
      }
      out.modules[id] = dst;
    }
  }
  if (state.memoryAssets && typeof state.memoryAssets === 'object') {
    out.memoryAssets = JSON.parse(JSON.stringify(state.memoryAssets));
  }
  if (state.modulation && typeof state.modulation === 'object') {
    out.modulation = JSON.parse(JSON.stringify(state.modulation));
  }
  return out;
}

/**
 * Parameter Modulation Classification (M6 Sec 46–47, hardened in M6.1 Sec 10).
 * Explicit conservative qualification derived alongside PARAM_SPECS as single source of truth.
 */
export const MODULATION_CLASSES = Object.freeze({
  CONTINUOUS_SAFE: 'continuousSafe',
  CONTINUOUS_EXPENSIVE: 'continuousExpensive',
  CONTINUOUS_QUALIFIED: 'continuousExpensive',
  DISCRETE_EVENT: 'discreteEvent',
  EVENT_ONLY: 'discreteEvent',
  STRUCTURAL: 'structural',
});

// Category A — Continuous Safe (cheap scalar / smoothed parameters, no expensive table rebuilds)
const CONTINUOUS_SAFE_DESTS = new Set([
  'global.dryWet',
  'blur.attack',
  'blur.release',
  'delay.feedback',
  'delay.mix',
  'pitch.pitchSemitones',
  'pitch.freqShiftHz',
  'tracer.contrast',
  'decimator.gateThresh',
  'decimator.gateSmooth',
  'phase.jitter',
  'pan.rate',
  'warp.amount',
  'warp.pivotHz',
  'warp.lfoRate',
  'warp.mix',
  'vocoder.formantShift',
  'vocoder.release',
  'vocoder.sibilance',
  'vocoder.mix',
  'math.amount',
  'math.bGain',
  'math.floor',
  'math.maxGain',
  'math.response',
  'morph.morph',
  'morph.bGain',
  'morph.response',
  'morph.maxGain',
  'contrast.amount',
  'contrast.contrast',
  'contrast.threshold',
  'contrast.floor',
  'contrast.maxGain',
  'selectiveFreeze.amount',
  'selectiveFreeze.threshold',
  'selectiveFreeze.diffusion',
  'bloom.mix',
  'bloom.captureGain',
  'bloom.threshold',
  'bloom.maxEnergy',
  'resonator.resonance',
  'resonator.exciteGain',
  'resonator.mix',
  'diffusionReverb.mix',
  'diffusionReverb.diffusion',
  'diffusionReverb.attack',
  'diffusionReverb.modulation',
  'diffusionReverb.width',
  'feedbackMatrix.feedback',
  'feedbackMatrix.transfer',
  'feedbackMatrix.diffusion',
  'feedbackMatrix.excitation',
  'feedbackMatrix.maxEnergy',
  'feedbackMatrix.mix',
  'granulator.mix',
  'granulator.grainSizeMs',
  'granulator.density',
  'granulator.position',
  'granulator.positionJitter',
  'granulator.rate',
  'granulator.reverseProb',
  'granulator.pitchSemitones',
  'granulator.pitchJitter',
  'granulator.spread',
  'granulator.grainGain',
  'looper.mix',
  'looper.speed',
  'looper.seamMs',
  'looper.overdubGain',
  'looper.feedback',
  'looper.loopStart',
  'looper.loopEnd',
  'smear.amount',
  'smear.freqWidth',
  'smear.lowWidth',
  'smear.highWidth',
  'smear.timeWidth',
  'smear.transientProtection',
  'smear.mix',
  'scrambler.amount',
  'scrambler.rate',
  'scrambler.transitionMs',
  'scrambler.mix',
  'harmonizer.v1Fine',
  'harmonizer.v2Fine',
  'harmonizer.v3Fine',
  'harmonizer.v4Fine',
  'harmonizer.v1Gain',
  'harmonizer.v2Gain',
  'harmonizer.v3Gain',
  'harmonizer.v4Gain',
  'harmonizer.v1Pan',
  'harmonizer.v2Pan',
  'harmonizer.v3Pan',
  'harmonizer.v4Pan',
  'harmonizer.transientProtection',
  'harmonizer.formantPreserve',
  'harmonizer.dryLevel',
  'harmonizer.mix',
]);

// Category B — Continuous Qualified (requires bounded coefficient updates on supported cadence)
const CONTINUOUS_QUALIFIED_DESTS = new Set([
  'quantizer.depth',
  'quantizer.sharpness',
  'delay.spread',
  'pan.width',
  'math.freqMin',
  'math.freqMax',
  'morph.freqMin',
  'morph.freqMax',
  'contrast.width',
  'contrast.response',
  'contrast.freqMin',
  'contrast.freqMax',
  'selectiveFreeze.freqMin',
  'selectiveFreeze.freqMax',
  'selectiveFreeze.attack',
  'selectiveFreeze.release',
  'selectiveFreeze.decay',
  'bloom.attack',
  'bloom.decay',
  'bloom.damping',
  'bloom.diffusion',
  'resonator.decay',
  'resonator.damping',
  'resonator.harmonicTilt',
  'resonator.spread',
  'resonator.width',
  'diffusionReverb.decay',
  'diffusionReverb.damping',
  'diffusionReverb.density',
  'feedbackMatrix.damping',
  'granulator.freqMin',
  'granulator.freqMax',
  'smear.freqMin',
  'smear.freqMax',
  'scrambler.freqMin',
  'scrambler.freqMax',
  'harmonizer.v1Semitones',
  'harmonizer.v2Semitones',
  'harmonizer.v3Semitones',
  'harmonizer.v4Semitones',
  'harmonizer.glideMs',
]);

// Category C — Event Only (discrete / retuning / topology-altering numeric params excluded from continuous mod)
const EVENT_ONLY_DESTS = new Set([
  'quantizer.root',
  'tracer.topN',
  'decimator.binGroup',
  'decimator.frameHold',
  'phase.crush',
  'morph.envSmooth',
  'bloom.root',
  'resonator.root',
  'resonator.octave',
  'resonator.inharmonicity',
  'diffusionReverb.size',
  'diffusionReverb.preDelay',
  'feedbackMatrix.interval',
  'feedbackMatrix.center',
  'granulator.seed',
  'looper.fixedLengthSec',
  'looper.musicalLength',
  'scrambler.groupSize',
  'scrambler.seed',
]);

const EXPONENTIAL_DOMAIN_KEYS = new Set([
  'pivotHz',
  'center',
  'freqMin',
  'freqMax',
  'attack',
  'release',
  'decay',
  'preDelay',
  'rate',
  'lfoRate',
  'grainSizeMs',
  'density',
  'glideMs',
  'transitionMs',
]);

const DISCRETE_EVENT_KEYS = new Set([
  'root',
  'octave',
  'chord',
  'chordPreset',
  'scale',
  'memorySlot',
  'source',
  'mode',
  'operation',
  'phaseMode',
  'freeze',
  'hold',
  'holdHistory',
  'invert',
  'zeroPhase',
  'phaseLock',
  'timeMode',
  'syncMode',
  'syncDivision',
  'envResolution',
  'envSmooth',
  'capacityProfile',
  'positionMode',
  'reverse',
  'envelope',
  'bandMode',
  'stereoMode',
  'voiceSteal',
  'lengthMode',
  'quantize',
  'quantizeDivision',
  'direction',
  'overdubMode',
  'pitchMode',
  'kernel',
  'energyMode',
  'groupingMode',
  'evolution',
  'transientMode',
  'normMode',
  'v1Enabled',
  'v2Enabled',
  'v3Enabled',
  'v4Enabled',
]);

/**
 * Derives explicit modulation metadata for any (moduleId, key) from PARAM_SPECS.
 */
export function getParameterModulationSpec(moduleId, key) {
  const modSpecs = moduleId === 'global' ? GLOBAL_PARAM_SPECS : MODULE_PARAM_SPECS[moduleId];
  if (!modSpecs || !Object.prototype.hasOwnProperty.call(modSpecs, key)) {
    return null;
  }
  const spec = modSpecs[key];
  const destId = `${moduleId}.${key}`;

  // Explicit per-param override if defined in module spec
  if (spec.modulation && typeof spec.modulation === 'object') {
    return {
      destinationId: destId,
      moduleId,
      key,
      min: spec.min,
      max: spec.max,
      type: spec.type,
      ...spec.modulation,
    };
  }

  // Category D — Structural / non-modulatable parameters
  if (
    key === 'bypass' ||
    spec.mutability === PARAM_MUTABILITY.STRUCTURAL ||
    spec.affectsResources === true ||
    spec.requiresReset === true ||
    spec.type === 'array' ||
    (moduleId === 'global' && key !== 'dryWet')
  ) {
    return {
      destinationId: destId,
      moduleId,
      key,
      supported: false,
      discreteEventSupported: false,
      classification: MODULATION_CLASSES.STRUCTURAL,
      rate: 'none',
      domain: 'none',
      scale: 'linear',
      combine: 'none',
      min: spec.min,
      max: spec.max,
      type: spec.type,
      smoothing: 'none',
    };
  }

  // Category C — Discrete / Event Only targets (enum, boolean, or explicitly event-only numeric params)
  if (
    spec.type === 'boolean' ||
    spec.type === 'enum' ||
    DISCRETE_EVENT_KEYS.has(key) ||
    EVENT_ONLY_DESTS.has(destId)
  ) {
    return {
      destinationId: destId,
      moduleId,
      key,
      supported: false,
      discreteEventSupported: true,
      classification: MODULATION_CLASSES.DISCRETE_EVENT,
      rate: 'event',
      domain: 'discrete',
      scale: 'linear',
      combine: 'none',
      min: spec.min,
      max: spec.max,
      type: spec.type,
      smoothing: 'none',
    };
  }

  // Conservative qualification: only explicitly qualified Safe (A) or Qualified (B) continuous destinations are allowed
  const isSafe = CONTINUOUS_SAFE_DESTS.has(destId);
  const isQualified = CONTINUOUS_QUALIFIED_DESTS.has(destId);
  if (!isSafe && !isQualified) {
    return {
      destinationId: destId,
      moduleId,
      key,
      supported: false,
      discreteEventSupported: false,
      classification: MODULATION_CLASSES.STRUCTURAL,
      rate: 'none',
      domain: 'none',
      scale: 'linear',
      combine: 'none',
      min: spec.min,
      max: spec.max,
      type: spec.type,
      smoothing: 'none',
    };
  }

  const isExpensive = isQualified;
  const isExpScale = EXPONENTIAL_DOMAIN_KEYS.has(key) && typeof spec.min === 'number' && spec.min > 0;
  const rate = moduleId === 'global' && key === 'dryWet' ? 'sample' : 'frame';

  return {
    destinationId: destId,
    moduleId,
    key,
    supported: true,
    discreteEventSupported: false,
    classification: isExpensive
      ? MODULATION_CLASSES.CONTINUOUS_QUALIFIED
      : MODULATION_CLASSES.CONTINUOUS_SAFE,
    expensive: isExpensive,
    rate,
    domain: 'normalized',
    scale: isExpScale ? 'exponential' : 'linear',
    combine: 'additive',
    min: spec.min,
    max: spec.max,
    type: spec.type,
    smoothing: spec.smoothing ? 'destination' : 'none',
  };
}

/**
 * Lists all modulation-capable destinations derived from PARAM_SPECS.
 */
export function listModulatableDestinations({ includeExpensive = true } = {}) {
  const out = [];
  const dw = getParameterModulationSpec('global', 'dryWet');
  if (dw && dw.supported) out.push(dw);

  for (let i = 0; i < VALID_MODULE_IDS.length; i++) {
    const modId = VALID_MODULE_IDS[i];
    const modSpecs = MODULE_PARAM_SPECS[modId];
    if (!modSpecs) continue;
    const keys = Object.keys(modSpecs);
    for (let k = 0; k < keys.length; k++) {
      const meta = getParameterModulationSpec(modId, keys[k]);
      if (meta && meta.supported && (includeExpensive || !meta.expensive)) {
        out.push(meta);
      }
    }
  }
  return out;
}
