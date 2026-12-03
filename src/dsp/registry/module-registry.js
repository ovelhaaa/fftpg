/**
 * Central Spectral Module Registry (M2 Sec 15)
 *
 * Single authoritative catalog of the 11 active spectral DSP modules.
 * Eliminates duplicated module lists, metadata, parameter schemas, and
 * dependency flags across DSP core, presets, IR, Resource Analyzer, and UI.
 *
 * NOTE: _template.js is intentionally NOT registered here so the main rack
 * preserves strictly the 11 canonical modules (M2 Sec 4 & Sec 30).
 */

import { filterModule } from '../modules/filter.js';
import { quantizerModule } from '../modules/quantizer.js';
import { blurModule } from '../modules/blur.js';
import { delayModule } from '../modules/delay.js';
import { pitchModule } from '../modules/pitch.js';
import { tracerModule } from '../modules/tracer.js';
import { decimatorModule } from '../modules/decimator.js';
import { phaseModule } from '../modules/phase.js';
import { panModule } from '../modules/pan.js';
import { warpModule } from '../modules/warp.js';
import { vocoderModule } from '../modules/vocoder.js';
import { mathModule } from '../modules/math.js';
import { morphModule } from '../modules/morph.js';
import { contrastModule } from '../modules/contrast.js';
import { selectiveFreezeModule } from '../modules/selective-freeze.js';
import { bloomModule } from '../modules/bloom.js';
import { resonatorModule } from '../modules/resonator.js';
import { diffusionReverbModule } from '../modules/diffusion-reverb.js';
import { feedbackMatrixModule } from '../modules/feedback-matrix.js';
import { granulatorModule } from '../modules/granulator.js';
import { looperModule } from '../modules/looper.js';
import { smearModule } from '../modules/smear.js';
import { scramblerModule } from '../modules/scrambler.js';
import { harmonizerModule } from '../modules/harmonizer.js';
import { VALID_MODULE_IDS } from './parameter-schema.js';

const ORDERED_MODULES = Object.freeze([
  filterModule,
  quantizerModule,
  blurModule,
  delayModule,
  pitchModule,
  tracerModule,
  decimatorModule,
  phaseModule,
  panModule,
  warpModule,
  vocoderModule,
  mathModule,
  morphModule,
  contrastModule,
  selectiveFreezeModule,
  bloomModule,
  resonatorModule,
  diffusionReverbModule,
  feedbackMatrixModule,
  granulatorModule,
  looperModule,
  smearModule,
  scramblerModule,
  harmonizerModule,
]);

const MODULE_MAP = new Map();
for (let i = 0; i < ORDERED_MODULES.length; i++) {
  const mod = ORDERED_MODULES[i];
  MODULE_MAP.set(mod.descriptor.id, mod);
}

export const MODULE_REGISTRY = Object.freeze({
  list() {
    return ORDERED_MODULES;
  },

  listIds() {
    return VALID_MODULE_IDS;
  },

  listDescriptors() {
    return ORDERED_MODULES.map((m) => m.descriptor);
  },

  has(id) {
    return typeof id === 'string' && MODULE_MAP.has(id);
  },

  get(id) {
    return typeof id === 'string' ? MODULE_MAP.get(id) || null : null;
  },

  getDescriptor(id) {
    const mod = MODULE_MAP.get(id);
    return mod ? mod.descriptor : null;
  },

  getStatefulIds() {
    return ORDERED_MODULES.filter((m) => m.descriptor.stateful).map((m) => m.descriptor.id);
  },

  getSidechainIds() {
    return ORDERED_MODULES.filter((m) => m.descriptor.usesSidechain).map((m) => m.descriptor.id);
  },

  getStochasticIds() {
    return ORDERED_MODULES.filter((m) => m.descriptor.stochastic).map((m) => m.descriptor.id);
  },

  getParameterSchema(id) {
    const mod = MODULE_MAP.get(id);
    return mod ? mod.descriptor.parameters : null;
  },

  prepareModule(id, config, shared, parameters) {
    const mod = MODULE_MAP.get(id);
    if (!mod) throw new Error(`Unknown spectral module: ${String(id)}`);
    return mod.prepare(config, shared, parameters);
  },

  estimateModuleResources(id, config, parameters) {
    const mod = MODULE_MAP.get(id);
    if (!mod) throw new Error(`Unknown spectral module: ${String(id)}`);
    return mod.estimateResources(config, parameters);
  },

  inspectChainDependencies(chainOrder, modulesParams, modulation = null) {
    const order = Array.isArray(chainOrder) ? chainOrder : VALID_MODULE_IDS;
    const activeModules = [];
    const sidechainConsumers = [];
    const memorySlotsUsed = [];
    const timelineConsumers = [];
    const loopOutConsumers = [];
    let usesSidechain = false;
    let usesPhaseVocoder = false;
    let usesStochastic = false;
    let usesTimeline = false;
    let usesLoopOut = false;
    let statefulCount = 0;

    const addMemSlot = (slotId) => {
      if (typeof slotId === 'string' && slotId.startsWith('M') && !memorySlotsUsed.includes(slotId)) {
        memorySlotsUsed.push(slotId);
      }
    };

    const collectMemSeqSlots = () => {
      const ms = modulation && modulation.memorySequencer;
      if (ms && Array.isArray(ms.steps)) {
        const len = Math.min(ms.length || ms.steps.length, ms.steps.length);
        for (let s = 0; s < len; s++) {
          const st = ms.steps[s];
          if (st && st.enabled !== false) addMemSlot(st.slotId);
        }
      }
    };

    for (let i = 0; i < order.length; i++) {
      const id = order[i];
      const mod = MODULE_MAP.get(id);
      if (!mod) continue;
      const p = modulesParams && modulesParams[id];
      const active = p ? !p.bypass : !mod.descriptor.parameters.bypass.default;
      if (!active) continue;
      activeModules.push(id);

      const needsSc =
        typeof mod.requiresSidechain === 'function'
          ? Boolean(mod.requiresSidechain(p))
          : Boolean(mod.descriptor.usesSidechain);
      if (needsSc) {
        usesSidechain = true;
        sidechainConsumers.push(id);
      }
      if (p && typeof p.source === 'string') {
        if (p.source === 'memSeq') collectMemSeqSlots();
        else if (p.source === 'loopOut') {
          usesLoopOut = true;
          if (!loopOutConsumers.includes(id)) loopOutConsumers.push(id);
        } else addMemSlot(p.source);
      }
      if (id === 'resonator' && p && p.mode === 'memory' && typeof p.memorySlot === 'string') {
        if (p.memorySlot === 'memSeq') collectMemSeqSlots();
        else addMemSlot(p.memorySlot);
      }
      if (id === 'feedbackMatrix' && p && typeof p.memorySlot === 'string') {
        addMemSlot(p.memorySlot);
      }
      if (mod.descriptor.usesTimeline) {
        usesTimeline = true;
        if (!timelineConsumers.includes(id)) timelineConsumers.push(id);
      }
      if (id === 'pitch' || id === 'warp' || id === 'harmonizer') usesPhaseVocoder = true;
      if (mod.descriptor.stochastic) usesStochastic = true;
      if (mod.descriptor.stateful) statefulCount++;
    }

    if (modulation && typeof modulation === 'object') {
      if (Array.isArray(modulation.envelopes)) {
        for (let i = 0; i < modulation.envelopes.length; i++) {
          const env = modulation.envelopes[i];
          if (env && env.enabled && env.source === 'inputB') {
            usesSidechain = true;
            if (!sidechainConsumers.includes(`env${i + 1}`)) sidechainConsumers.push(`env${i + 1}`);
          }
        }
      }
      if (modulation.spectralSources && modulation.spectralSources.source === 'inputB') {
        const hasSpecRoute =
          Array.isArray(modulation.routes) &&
          modulation.routes.some(
            (r) => r && r.enabled !== false && (String(r.sourceId).startsWith('spectral') || String(r.sourceId).startsWith('band'))
          );
        const hasSpecTrig =
          Array.isArray(modulation.triggers) &&
          modulation.triggers.some((t) => t && t.enabled !== false && t.source === 'spectralFluxThreshold');
        if (hasSpecRoute || hasSpecTrig) {
          usesSidechain = true;
          if (!sidechainConsumers.includes('spectralSources')) sidechainConsumers.push('spectralSources');
        }
      }
    }

    const usesMemSeqDirect = activeModules.some((id) => {
      const p = modulesParams && modulesParams[id];
      return p && (p.source === 'memSeq' || (id === 'resonator' && p.mode === 'memory' && p.memorySlot === 'memSeq'));
    });

    return {
      activeModules,
      activeCount: activeModules.length,
      usesSidechain,
      sidechainConsumers,
      sidechainFftCount: usesSidechain ? 1 : 0,
      usesMemoryBank: memorySlotsUsed.length > 0 || usesMemSeqDirect,
      memorySlotsUsed,
      usesTimeline,
      timelineConsumers,
      usesLoopOut,
      loopOutConsumers,
      usesPhaseVocoder,
      usesStochastic,
      statefulCount,
    };
  },
});

export function getRegisteredModule(id) {
  return MODULE_REGISTRY.get(id);
}

export function getAllRegisteredModules() {
  return MODULE_REGISTRY.list();
}

export function getAllModuleDescriptors() {
  return MODULE_REGISTRY.listDescriptors();
}
