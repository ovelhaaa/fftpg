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

  inspectChainDependencies(chainOrder, modulesParams) {
    const order = Array.isArray(chainOrder) ? chainOrder : VALID_MODULE_IDS;
    const activeModules = [];
    const sidechainConsumers = [];
    const memorySlotsUsed = [];
    let usesSidechain = false;
    let usesPhaseVocoder = false;
    let usesStochastic = false;
    let statefulCount = 0;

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
      if (p && typeof p.source === 'string' && p.source.startsWith('M') && !memorySlotsUsed.includes(p.source)) {
        memorySlotsUsed.push(p.source);
      }
      if (
        id === 'resonator' &&
        p &&
        p.mode === 'memory' &&
        typeof p.memorySlot === 'string' &&
        p.memorySlot.startsWith('M') &&
        !memorySlotsUsed.includes(p.memorySlot)
      ) {
        memorySlotsUsed.push(p.memorySlot);
      }
      if (
        id === 'feedbackMatrix' &&
        p &&
        typeof p.memorySlot === 'string' &&
        p.memorySlot.startsWith('M') &&
        !memorySlotsUsed.includes(p.memorySlot)
      ) {
        memorySlotsUsed.push(p.memorySlot);
      }
      if (id === 'pitch' || id === 'warp') usesPhaseVocoder = true;
      if (mod.descriptor.stochastic) usesStochastic = true;
      if (mod.descriptor.stateful) statefulCount++;
    }

    return {
      activeModules,
      activeCount: activeModules.length,
      usesSidechain,
      sidechainConsumers,
      sidechainFftCount: usesSidechain ? 1 : 0,
      usesMemoryBank: memorySlotsUsed.length > 0,
      memorySlotsUsed,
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
