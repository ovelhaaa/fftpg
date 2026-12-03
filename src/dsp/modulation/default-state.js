/**
 * Canonical Default Modulation State & Merge/Replace Helpers (M6.1 Part D)
 *
 * Provides a single canonical shape for `state.modulation` shared between
 * SpectralProcessor, AudioEngine, Spectral IR, Presets, and UI.
 */

import { LFO_COUNT, createDefaultLfoConfig } from './lfo-engine.js';
import { ENV_COUNT, createDefaultEnvelopeConfig } from './envelope-follower.js';
import { createDefaultSpectralSourcesConfig } from './spectral-sources.js';
import { MACRO_COUNT, createDefaultMacroConfig } from './macros.js';
import { STEP_SEQ_COUNT, createDefaultStepSequencerConfig } from './step-sequencer.js';
import { createDefaultMemorySequencerConfig } from './memory-sequencer.js';
import { TRANSPORT_DEFAULT_BPM } from './transport.js';

export function createDefaultModulationState() {
  const lfos = [];
  for (let i = 0; i < LFO_COUNT; i++) lfos.push(createDefaultLfoConfig(i));

  const envelopes = [];
  for (let i = 0; i < ENV_COUNT; i++) envelopes.push(createDefaultEnvelopeConfig(i));

  const macros = [];
  for (let i = 0; i < MACRO_COUNT; i++) macros.push(createDefaultMacroConfig(i));

  const stepSequencers = [];
  for (let i = 0; i < STEP_SEQ_COUNT; i++) stepSequencers.push(createDefaultStepSequencerConfig(i));

  return {
    transport: {
      bpm: TRANSPORT_DEFAULT_BPM,
      playing: true,
      timeSignatureNumerator: 4,
      timeSignatureDenominator: 4,
    },
    lfos,
    envelopes,
    spectralSources: createDefaultSpectralSourcesConfig(),
    macros,
    routes: [],
    stepSequencers,
    memorySequencer: createDefaultMemorySequencerConfig(),
    triggers: [],
    midiBindings: [],
  };
}

export function cloneModulationState(mod) {
  if (!mod || typeof mod !== 'object') return createDefaultModulationState();
  return JSON.parse(JSON.stringify(mod));
}

export function mergeModulationPatch(current, patch) {
  const base = cloneModulationState(current);
  if (!patch || typeof patch !== 'object') return base;

  if (patch.transport && typeof patch.transport === 'object') {
    base.transport = { ...base.transport, ...patch.transport };
  }
  if (Array.isArray(patch.lfos)) {
    for (let i = 0; i < patch.lfos.length; i++) {
      const src = patch.lfos[i];
      if (!src || typeof src !== 'object') continue;
      const idx = src.id ? base.lfos.findIndex((l) => l.id === src.id) : i;
      if (idx >= 0 && idx < base.lfos.length) {
        base.lfos[idx] = { ...base.lfos[idx], ...src };
      }
    }
  }
  if (Array.isArray(patch.envelopes)) {
    for (let i = 0; i < patch.envelopes.length; i++) {
      const src = patch.envelopes[i];
      if (!src || typeof src !== 'object') continue;
      const idx = src.id ? base.envelopes.findIndex((e) => e.id === src.id) : i;
      if (idx >= 0 && idx < base.envelopes.length) {
        base.envelopes[idx] = { ...base.envelopes[idx], ...src };
      }
    }
  }
  if (patch.spectralSources && typeof patch.spectralSources === 'object') {
    base.spectralSources = {
      ...base.spectralSources,
      ...patch.spectralSources,
      bands: {
        ...base.spectralSources.bands,
        ...(patch.spectralSources.bands || {}),
      },
    };
  }
  if (Array.isArray(patch.macros)) {
    for (let i = 0; i < patch.macros.length; i++) {
      const src = patch.macros[i];
      if (!src || typeof src !== 'object') continue;
      const idx = src.id ? base.macros.findIndex((m) => m.id === src.id) : i;
      if (idx >= 0 && idx < base.macros.length) {
        base.macros[idx] = {
          ...base.macros[idx],
          ...src,
          assignments: Array.isArray(src.assignments)
            ? src.assignments.map((a) => ({ ...a }))
            : base.macros[idx].assignments,
        };
      }
    }
  }
  if (Array.isArray(patch.routes)) {
    base.routes = patch.routes.map((r) => ({ ...r }));
  }
  if (Array.isArray(patch.stepSequencers)) {
    for (let i = 0; i < patch.stepSequencers.length; i++) {
      const src = patch.stepSequencers[i];
      if (!src || typeof src !== 'object') continue;
      const idx = src.id ? base.stepSequencers.findIndex((s) => s.id === src.id) : i;
      if (idx >= 0 && idx < base.stepSequencers.length) {
        const nextSteps = base.stepSequencers[idx].steps.map((st, sIdx) =>
          Array.isArray(src.steps) && src.steps[sIdx] ? { ...st, ...src.steps[sIdx] } : { ...st }
        );
        base.stepSequencers[idx] = { ...base.stepSequencers[idx], ...src, steps: nextSteps };
      }
    }
  }
  if (patch.memorySequencer && typeof patch.memorySequencer === 'object') {
    const src = patch.memorySequencer;
    const nextSteps = base.memorySequencer.steps.map((st, sIdx) =>
      Array.isArray(src.steps) && src.steps[sIdx] ? { ...st, ...src.steps[sIdx] } : { ...st }
    );
    base.memorySequencer = { ...base.memorySequencer, ...src, steps: nextSteps };
  }
  if (Array.isArray(patch.triggers)) {
    base.triggers = patch.triggers.map((t) => ({ ...t }));
  }
  if (Array.isArray(patch.midiBindings)) {
    base.midiBindings = patch.midiBindings.map((b) => ({ ...b }));
  }
  return base;
}
