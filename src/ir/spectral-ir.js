/**
 * Backend-Independent Spectral IR (M2 Sec 20 & Sec 22)
 *
 * Canonical, declarative, serializable intermediate representation of a spectral
 * processing chain. Independent of UI layout, AudioWorklet messaging, temporal
 * DSP state, or target hardware/MCU platforms.
 *
 * Designed to serve today as the canonical chain/preset representation and
 * tomorrow as the input contract for the Spectral Compiler (M9+).
 */

import {
  VALID_MODULE_IDS,
  MODULE_PARAM_SPECS,
  createDefaultState,
  normalizeChainOrder,
  validateStftConfig,
  validateParamValue,
} from '../dsp/registry/parameter-schema.js';
import { MODULE_REGISTRY } from '../dsp/registry/module-registry.js';
import {
  SPECTRAL_IR_SCHEMA_VERSION,
  SPECTRAL_IR_KIND,
  validateSpectralIR,
} from './validator.js';

export { SPECTRAL_IR_SCHEMA_VERSION, SPECTRAL_IR_KIND, validateSpectralIR };

function clonePlainParamValue(val) {
  if (val instanceof Float32Array) return Array.from(val);
  if (Array.isArray(val)) return val.slice();
  return val;
}

/**
 * Recursively sorts plain object keys lexicographically so JSON output
 * is 100% deterministic across runtimes and insertion orders.
 */
export function canonicalizeObject(value) {
  if (Array.isArray(value)) {
    return value.map(canonicalizeObject);
  }
  if (value && typeof value === 'object') {
    const sorted = {};
    const keys = Object.keys(value).sort();
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      sorted[k] = canonicalizeObject(value[k]);
    }
    return sorted;
  }
  return value;
}

/**
 * Converts a canonical FFTPG runtime/preset state into a validated
 * backend-independent Spectral IR object.
 */
export function stateToSpectralIR(state, metadataOverrides = {}) {
  const base = createDefaultState({ typedArrays: false });
  const src = state && typeof state === 'object' ? state : base;
  const g = src.global && typeof src.global === 'object' ? src.global : base.global;

  const fftSize = g.fftSize !== undefined ? g.fftSize : base.global.fftSize;
  const overlap = g.overlap !== undefined ? g.overlap : base.global.overlap;
  const windowType = g.windowType !== undefined ? g.windowType : base.global.windowType;
  const stftCheck = validateStftConfig(fftSize, overlap, windowType);
  if (!stftCheck.valid) {
    throw new Error(`Invalid STFT config for Spectral IR: ${stftCheck.reason}`);
  }

  const dryWetCheck = validateParamValue(
    'global',
    'dryWet',
    g.dryWet !== undefined ? g.dryWet : base.global.dryWet
  );
  if (!dryWetCheck.valid) {
    throw new Error(`Invalid dryWet for Spectral IR: ${dryWetCheck.reason}`);
  }

  const { chainOrder } = normalizeChainOrder(src.chainOrder || base.chainOrder);

  const chain = [];
  let usesSidechain = false;

  for (let i = 0; i < chainOrder.length; i++) {
    const modId = chainOrder[i];
    const specs = MODULE_PARAM_SPECS[modId];
    const modDefaults = base.modules[modId];
    const srcMod = (src.modules && src.modules[modId]) || {};

    const bypass =
      typeof srcMod.bypass === 'boolean' ? srcMod.bypass : Boolean(modDefaults.bypass);
    const enabled = !bypass;

    const modDef = MODULE_REGISTRY.get(modId);
    const desc = modDef ? modDef.descriptor : null;
    if (enabled && modDef) {
      const needsSc =
        typeof modDef.requiresSidechain === 'function'
          ? Boolean(modDef.requiresSidechain({ ...modDefaults, ...srcMod }))
          : Boolean(desc && desc.usesSidechain);
      if (needsSc) {
        usesSidechain = true;
      }
    }

    /** @type {Record<string, any>} */
    const parameters = {};
    const paramKeys = Object.keys(specs)
      .filter((k) => k !== 'bypass')
      .sort();

    for (let k = 0; k < paramKeys.length; k++) {
      const key = paramKeys[k];
      const raw = Object.prototype.hasOwnProperty.call(srcMod, key)
        ? srcMod[key]
        : modDefaults[key];
      const plainVal = clonePlainParamValue(raw);
      const check = validateParamValue(modId, key, plainVal);
      if (!check.valid) {
        throw new Error(`Invalid parameter ${modId}.${key} for Spectral IR: ${check.reason}`);
      }
      parameters[key] = Array.isArray(check.value) ? check.value.slice() : check.value;
    }

    chain.push({
      id: modId,
      enabled,
      parameters,
    });
  }

  const metadata = {
    name:
      typeof metadataOverrides.name === 'string'
        ? metadataOverrides.name
        : typeof src.presetName === 'string' && src.presetName.trim()
          ? src.presetName.trim()
          : 'Untitled Spectral Chain',
  };
  if (typeof metadataOverrides.description === 'string' && metadataOverrides.description.trim()) {
    metadata.description = metadataOverrides.description.trim();
  }

  const granSrc = (src.modules && src.modules.granulator) || base.modules.granulator || {};
  const loopSrc = (src.modules && src.modules.looper) || base.modules.looper || {};
  const granProf = granSrc.capacityProfile || 'standard';
  const granMaxVoices = granProf === 'compact' ? 4 : granProf === 'extended' ? 8 : 6;
  const loopProf = loopSrc.capacityProfile || 'standard';

  const ir = {
    kind: SPECTRAL_IR_KIND,
    schemaVersion: SPECTRAL_IR_SCHEMA_VERSION,
    metadata,
    stft: {
      fftSize,
      overlap,
      windowType,
    },
    global: {
      dryWet: dryWetCheck.value,
    },
    routing: {
      channels: 2,
      inputs: usesSidechain ? ['mainStereo', 'sidechain'] : ['mainStereo'],
      outputs: ['mainStereo'],
      usesSidechain,
    },
    chain,
    capacities: {
      granulator: {
        profile: granProf,
        maxVoices: granMaxVoices,
        source: granSrc.source || 'moduleInput',
      },
      looper: {
        profile: loopProf,
        lengthMode: loopSrc.lengthMode || 'bars',
      },
    },
  };

  if (src.modulation && typeof src.modulation === 'object') {
    ir.modulation = JSON.parse(JSON.stringify(src.modulation));
    // Reflect modulation Sidechain B usage in routing metadata
    const mod = ir.modulation;
    if (Array.isArray(mod.envelopes)) {
      for (let i = 0; i < mod.envelopes.length; i++) {
        if (mod.envelopes[i] && mod.envelopes[i].enabled && mod.envelopes[i].source === 'inputB') {
          usesSidechain = true;
        }
      }
    }
    if (mod.spectralSources && mod.spectralSources.source === 'inputB') {
      const hasSpecRoute =
        Array.isArray(mod.routes) &&
        mod.routes.some(
          (r) =>
            r &&
            r.enabled !== false &&
            (String(r.sourceId).startsWith('spectral') || String(r.sourceId).startsWith('band'))
        );
      const hasSpecTrig =
        Array.isArray(mod.triggers) &&
        mod.triggers.some((t) => t && t.enabled !== false && t.source === 'spectralFluxThreshold');
      if (hasSpecRoute || hasSpecTrig) usesSidechain = true;
    }
    if (usesSidechain && !ir.routing.usesSidechain) {
      ir.routing.usesSidechain = true;
      ir.routing.inputs = ['mainStereo', 'sidechain'];
    }
  }

  const validation = validateSpectralIR(ir);
  if (!validation.valid) {
    throw new Error(`Generated Spectral IR failed validation: ${validation.errors.join('; ')}`);
  }

  return ir;
}

/**
 * Converts a validated Spectral IR back into a canonical FFTPG runtime/preset state
 * (all 11 modules present, exact chainOrder, exact parameter values).
 */
export function spectralIRToState(ir) {
  const validation = validateSpectralIR(ir);
  if (!validation.valid) {
    throw new Error(`Invalid Spectral IR: ${validation.errors.join('; ')}`);
  }

  const state = createDefaultState({ typedArrays: false });
  state.version = 2;
  state.presetName =
    ir.metadata && typeof ir.metadata.name === 'string' && ir.metadata.name.trim()
      ? ir.metadata.name.trim()
      : 'Spectral IR State';

  state.global = {
    fftSize: ir.stft.fftSize,
    overlap: ir.stft.overlap,
    windowType: ir.stft.windowType,
    dryWet: ir.global.dryWet,
  };

  // Start all modules bypassed, then apply nodes from ir.chain in exact order
  for (let i = 0; i < VALID_MODULE_IDS.length; i++) {
    state.modules[VALID_MODULE_IDS[i]].bypass = true;
  }

  const chainIds = [];
  for (let i = 0; i < ir.chain.length; i++) {
    const node = ir.chain[i];
    chainIds.push(node.id);
    const dst = state.modules[node.id];
    dst.bypass = !node.enabled;
    const keys = Object.keys(node.parameters);
    for (let k = 0; k < keys.length; k++) {
      const key = keys[k];
      dst[key] = clonePlainParamValue(node.parameters[key]);
    }
  }

  // Append any omitted canonical modules in bypassed state so runtime always has all 11
  for (let i = 0; i < VALID_MODULE_IDS.length; i++) {
    const id = VALID_MODULE_IDS[i];
    if (!chainIds.includes(id)) {
      chainIds.push(id);
    }
  }
  state.chainOrder = chainIds;

  if (ir.modulation && typeof ir.modulation === 'object') {
    state.modulation = JSON.parse(JSON.stringify(ir.modulation));
  }

  return state;
}

/**
 * Deterministically serializes a validated Spectral IR to canonical JSON.
 */
export function serializeSpectralIR(ir, { pretty = true } = {}) {
  const validation = validateSpectralIR(ir);
  if (!validation.valid) {
    throw new Error(`Cannot serialize invalid Spectral IR: ${validation.errors.join('; ')}`);
  }
  const canonical = canonicalizeObject(ir);
  return pretty ? JSON.stringify(canonical, null, 2) : JSON.stringify(canonical);
}

/**
 * Parses and strictly validates a Spectral IR JSON string.
 */
export function deserializeSpectralIR(jsonText) {
  if (typeof jsonText !== 'string' || !jsonText.trim()) {
    throw new Error('Spectral IR JSON string is empty');
  }
  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error('Spectral IR JSON syntax error');
  }
  const validation = validateSpectralIR(parsed);
  if (!validation.valid) {
    throw new Error(`Invalid Spectral IR: ${validation.errors.join('; ')}`);
  }
  return parsed;
}

/**
 * Summarizes spectral dependencies and active modules directly from a Spectral IR.
 */
export function inspectSpectralIRDependencies(ir) {
  const validation = validateSpectralIR(ir);
  if (!validation.valid) {
    throw new Error(`Invalid Spectral IR: ${validation.errors.join('; ')}`);
  }

  const activeModules = [];
  const statefulModules = [];
  let usesSidechain = false;
  let usesPhaseVocoder = false;
  let usesStochastic = false;

  for (let i = 0; i < ir.chain.length; i++) {
    const node = ir.chain[i];
    if (!node.enabled) continue;
    activeModules.push(node.id);
    const modDef = MODULE_REGISTRY.get(node.id);
    const desc = modDef ? modDef.descriptor : null;
    if (!desc) continue;
    const needsSc =
      typeof modDef.requiresSidechain === 'function'
        ? Boolean(modDef.requiresSidechain(node.parameters))
        : Boolean(desc.usesSidechain);
    if (needsSc) usesSidechain = true;
    if (node.id === 'pitch' || node.id === 'warp') usesPhaseVocoder = true;
    if (desc.stochastic) usesStochastic = true;
    if (desc.stateful) statefulModules.push(node.id);
  }

  return {
    activeModules,
    activeCount: activeModules.length,
    usesSidechain,
    usesPhaseVocoder,
    usesStochastic,
    statefulCount: statefulModules.length,
    statefulModules,
  };
}
