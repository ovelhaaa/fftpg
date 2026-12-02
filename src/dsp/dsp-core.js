/**
 * Spectral Lab — Modular DSP Facade (M2)
 *
 * Thin compatibility entrypoint that re-exports the modular DSP core, registry,
 * parameter schema, state lifecycle, and SpectralProcessor without duplicating
 * any algorithm code.
 *
 * Historical note: Before M2, this file contained a 3,280-line monolithic
 * `createDspBundle()` factory stringified into a Blob AudioWorklet. As of M2,
 * all DSP algorithms live in modular ES files under:
 *   - src/dsp/core/*
 *   - src/dsp/modules/*
 *   - src/dsp/registry/*
 *   - src/dsp/runtime/*
 *   - src/dsp/resources/*
 * and the AudioWorklet runtime loads the exact same ES modules directly via
 * src/audio/worklet/processor.js.
 */

import {
  NUM_BANDS,
  MIN_FREQ,
  MAX_FREQ,
  wrapPhase,
  softLimitMagnitude,
  softClip,
  buildLogBandMap,
} from './core/math.js';
import { DEFAULT_RNG_SEEDS } from './core/prng.js';
import { Radix2FFT } from './core/fft.js';
import { createWindowPair } from './core/windows.js';
import {
  VALID_MODULE_IDS,
  STATEFUL_MODULE_IDS,
  PARAM_SPECS,
  QUANTIZER_SCALES,
} from './registry/parameter-schema.js';
import { MODULE_REGISTRY } from './registry/module-registry.js';
import {
  STATE_POLICIES,
  IMPLEMENTED_STATE_POLICIES,
  RESERVED_STATE_POLICIES,
} from './runtime/state-lifecycle.js';
import { SpectralProcessor } from './runtime/spectral-processor.js';

export {
  NUM_BANDS,
  MIN_FREQ,
  MAX_FREQ,
  VALID_MODULE_IDS,
  STATEFUL_MODULE_IDS,
  STATE_POLICIES,
  IMPLEMENTED_STATE_POLICIES,
  RESERVED_STATE_POLICIES,
  DEFAULT_RNG_SEEDS,
  PARAM_SPECS,
  QUANTIZER_SCALES,
  MODULE_REGISTRY,
  wrapPhase,
  softLimitMagnitude,
  softClip,
  Radix2FFT,
  createWindowPair,
  buildLogBandMap,
  SpectralProcessor,
};

export function createDspBundle() {
  return {
    NUM_BANDS,
    MIN_FREQ,
    MAX_FREQ,
    VALID_MODULE_IDS,
    STATEFUL_MODULE_IDS,
    STATE_POLICIES,
    IMPLEMENTED_STATE_POLICIES,
    RESERVED_STATE_POLICIES,
    DEFAULT_RNG_SEEDS,
    PARAM_SPECS,
    QUANTIZER_SCALES,
    MODULE_REGISTRY,
    wrapPhase,
    softLimitMagnitude,
    softClip,
    Radix2FFT,
    createWindowPair,
    buildLogBandMap,
    SpectralProcessor,
  };
}

export const dspCore = createDspBundle();
