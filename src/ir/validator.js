/**
 * Backend-Independent Spectral IR Validator (M2 Sec 21 & Sec 22)
 *
 * Strictly enforces structural validity, schema version, parameter domains,
 * absence of internal temporal DSP buffers, absence of functions/DOM references,
 * and absence of hardware/MCU/vendor-specific fields.
 */

import {
  GLOBAL_PARAM_SPECS,
  MODULE_PARAM_SPECS,
  validateStftConfig,
} from '../dsp/registry/parameter-schema.js';
import { MODULE_REGISTRY } from '../dsp/registry/module-registry.js';
import { TRANSPORT_MIN_BPM, TRANSPORT_MAX_BPM } from '../dsp/modulation/transport.js';
import {
  DEFAULT_MAX_MOD_ROUTES,
  MOD_CURVES,
  MOD_POLARITIES,
  MOD_COMBINE_MODES,
  MOD_SOURCE_IDS,
  resolveDestinationSpec,
} from '../dsp/modulation/modulation-matrix.js';
import {
  MAX_MACRO_ASSIGNMENTS_PER_MACRO,
  MAX_TOTAL_MACRO_ASSIGNMENTS,
  isValidMacroDestination,
} from '../dsp/modulation/macros.js';
import {
  TRIGGER_SOURCES,
  TRIGGER_DESTINATIONS,
  DEFAULT_MAX_TRIGGER_ROUTES,
} from '../dsp/modulation/trigger-engine.js';

export const SPECTRAL_IR_SCHEMA_VERSION = 1;
export const SPECTRAL_IR_KIND = 'fftpg.spectral-ir';

export const FORBIDDEN_TEMPORAL_STATE_KEYS = Object.freeze(
  new Set([
    'delayReBuf',
    'delayImBuf',
    'delayWriteEpoch',
    'delayWriteFrame',
    'envMag',
    'frozenMag',
    'frozenPhase',
    'prevPhase',
    'synthPhase',
    'warpPrevPhase',
    'warpSynthPhase',
    'vocEnvMod',
    'vocEnvCarrier',
    'inputRing',
    'outputRing',
    'scInputRing',
    'rngState',
    'rngStates',
    'phaseAcc',
    'lfoPhase',
    'driftPhase',
    'holdCounter',
    'heldMag',
    'heldPhase',
    'timeline',
    'frames',
    'slotSeq',
    'grains',
    'voices',
    'synthPhaseL',
    'synthPhaseR',
    'ringScalar',
    'ringRe',
    'ringIm',
    'prevMap',
    'currMap',
    'looperOutputDescriptor',
    'persistent',
    'scratch',
    'frameContext',
  ])
);

export const FORBIDDEN_HARDWARE_KEYS = Object.freeze(
  new Set([
    'mcu',
    'targetMcu',
    'board',
    'chip',
    'gpio',
    'dma',
    'codec',
    'i2s',
    'sai',
    'cmsis',
    'cmsisDsp',
    'armCycles',
    'cyclesPerFrame',
    'cpuPercent',
    'cpuLoad',
    'flashBytes',
    'sramBytes',
    'hardware',
    'platformWrapper',
  ])
);

const ALLOWED_TOP_LEVEL_KEYS = new Set([
  'kind',
  'schemaVersion',
  'metadata',
  'stft',
  'global',
  'routing',
  'chain',
  'modulation',
  'capacities',
]);

const ALLOWED_ROUTING_INPUTS = new Set(['mainStereo', 'sidechain']);
const ALLOWED_ROUTING_OUTPUTS = new Set(['mainStereo']);

function isPlainObject(val) {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  if (ArrayBuffer.isView(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

function scanValueSafety(val, path, errors, seen) {
  if (val === null || typeof val === 'string' || typeof val === 'boolean') return;
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) {
      errors.push(`${path}: non-finite number (${String(val)})`);
    }
    return;
  }
  if (typeof val === 'function' || typeof val === 'symbol' || typeof val === 'bigint') {
    errors.push(`${path}: unsupported value type "${typeof val}"`);
    return;
  }
  if (typeof val === 'undefined') {
    errors.push(`${path}: undefined value is not allowed in Spectral IR`);
    return;
  }
  if (ArrayBuffer.isView(val)) {
    errors.push(`${path}: TypedArrays are not allowed in Spectral IR (use plain number arrays)`);
    return;
  }
  if (typeof val === 'object') {
    if (seen.has(val)) {
      errors.push(`${path}: circular reference detected`);
      return;
    }
    seen.add(val);

    // Reject DOM nodes or class instances
    if (!Array.isArray(val) && !isPlainObject(val)) {
      errors.push(`${path}: non-plain object or host/DOM reference is not allowed`);
      return;
    }

    if (Array.isArray(val)) {
      for (let i = 0; i < val.length; i++) {
        scanValueSafety(val[i], `${path}[${i}]`, errors, seen);
      }
      return;
    }

    const keys = Object.keys(val);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (FORBIDDEN_TEMPORAL_STATE_KEYS.has(k)) {
        errors.push(`${path}.${k}: internal temporal DSP state is forbidden in Spectral IR`);
        continue;
      }
      if (FORBIDDEN_HARDWARE_KEYS.has(k)) {
        errors.push(`${path}.${k}: hardware/MCU/vendor-specific field is forbidden in Spectral IR`);
        continue;
      }
      scanValueSafety(val[k], `${path}.${k}`, errors, seen);
    }
  }
}

function validateStrictParameter(moduleId, key, value, spec, path, errors) {
  if (spec.type === 'boolean') {
    if (typeof value !== 'boolean') {
      errors.push(`${path}: expected boolean`);
    }
    return;
  }

  if (spec.type === 'enum') {
    if (!spec.values.includes(value)) {
      errors.push(`${path}: invalid enum value "${String(value)}"`);
    }
    return;
  }

  if (spec.type === 'int') {
    if (typeof value !== 'number' || !Number.isInteger(value)) {
      errors.push(`${path}: expected integer`);
      return;
    }
    if (value < spec.min || value > spec.max) {
      errors.push(`${path}: value ${value} out of bounds [${spec.min}, ${spec.max}]`);
    }
    return;
  }

  if (spec.type === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      errors.push(`${path}: expected finite number`);
      return;
    }
    if (value < spec.min || value > spec.max) {
      errors.push(`${path}: value ${value} out of bounds [${spec.min}, ${spec.max}]`);
    }
    return;
  }

  if (spec.type === 'array') {
    if (!Array.isArray(value)) {
      errors.push(`${path}: expected array of length ${spec.length}`);
      return;
    }
    if (value.length !== spec.length) {
      errors.push(`${path}: expected length ${spec.length}, got ${value.length}`);
      return;
    }
    for (let i = 0; i < value.length; i++) {
      const v = value[i];
      if (typeof v !== 'number' || !Number.isFinite(v)) {
        errors.push(`${path}[${i}]: expected finite number`);
        break;
      }
      if (v < spec.min || v > spec.max) {
        errors.push(`${path}[${i}]: value ${v} out of bounds [${spec.min}, ${spec.max}]`);
        break;
      }
    }
  }
}

/**
 * Strictly validates a backend-independent Spectral IR object.
 * Returns { valid: boolean, errors: string[] }.
 */
export function validateSpectralIR(ir) {
  const errors = [];

  if (!isPlainObject(ir)) {
    return { valid: false, errors: ['root: Spectral IR must be a plain object'] };
  }

  // Deep safety scan for temporal state keys, hardware keys, functions, DOM refs, NaN/Inf
  scanValueSafety(ir, 'ir', errors, new Set());

  // Reject unexpected top-level keys
  const topKeys = Object.keys(ir);
  for (let i = 0; i < topKeys.length; i++) {
    if (!ALLOWED_TOP_LEVEL_KEYS.has(topKeys[i])) {
      errors.push(`ir.${topKeys[i]}: unknown top-level field`);
    }
  }

  if (ir.kind !== SPECTRAL_IR_KIND) {
    errors.push(`ir.kind: expected "${SPECTRAL_IR_KIND}", got "${String(ir.kind)}"`);
  }

  if (ir.schemaVersion !== SPECTRAL_IR_SCHEMA_VERSION) {
    errors.push(
      `ir.schemaVersion: unsupported schemaVersion "${String(ir.schemaVersion)}" (expected ${SPECTRAL_IR_SCHEMA_VERSION})`
    );
  }

  // Metadata
  if (ir.metadata !== undefined) {
    if (!isPlainObject(ir.metadata)) {
      errors.push('ir.metadata: must be a plain object');
    } else {
      if (ir.metadata.name !== undefined && typeof ir.metadata.name !== 'string') {
        errors.push('ir.metadata.name: must be a string');
      }
      if (ir.metadata.description !== undefined && typeof ir.metadata.description !== 'string') {
        errors.push('ir.metadata.description: must be a string');
      }
    }
  }

  // STFT config
  if (!isPlainObject(ir.stft)) {
    errors.push('ir.stft: required plain object');
  } else {
    const stftCheck = validateStftConfig(ir.stft.fftSize, ir.stft.overlap, ir.stft.windowType);
    if (!stftCheck.valid) {
      errors.push(`ir.stft: ${stftCheck.reason}`);
    }
  }

  // Global config
  if (!isPlainObject(ir.global)) {
    errors.push('ir.global: required plain object');
  } else {
    const dw = ir.global.dryWet;
    if (
      typeof dw !== 'number' ||
      !Number.isFinite(dw) ||
      dw < GLOBAL_PARAM_SPECS.dryWet.min ||
      dw > GLOBAL_PARAM_SPECS.dryWet.max
    ) {
      errors.push(`ir.global.dryWet: expected finite number in [0, 1]`);
    }
  }

  // Routing
  if (!isPlainObject(ir.routing)) {
    errors.push('ir.routing: required plain object');
  } else {
    if (ir.routing.channels !== 2) {
      errors.push(`ir.routing.channels: expected 2 (stereo), got ${String(ir.routing.channels)}`);
    }
    if (!Array.isArray(ir.routing.inputs) || !ir.routing.inputs.includes('mainStereo')) {
      errors.push('ir.routing.inputs: must include "mainStereo"');
    } else {
      for (let i = 0; i < ir.routing.inputs.length; i++) {
        if (!ALLOWED_ROUTING_INPUTS.has(ir.routing.inputs[i])) {
          errors.push(`ir.routing.inputs[${i}]: unknown input "${String(ir.routing.inputs[i])}"`);
        }
      }
    }
    if (
      !Array.isArray(ir.routing.outputs) ||
      ir.routing.outputs.length !== 1 ||
      !ALLOWED_ROUTING_OUTPUTS.has(ir.routing.outputs[0])
    ) {
      errors.push('ir.routing.outputs: must be ["mainStereo"]');
    }
    if (typeof ir.routing.usesSidechain !== 'boolean') {
      errors.push('ir.routing.usesSidechain: must be boolean');
    }
  }

  // Chain
  if (!Array.isArray(ir.chain) || ir.chain.length === 0) {
    errors.push('ir.chain: required non-empty array of module nodes');
  } else {
    const seenIds = new Set();
    for (let i = 0; i < ir.chain.length; i++) {
      const node = ir.chain[i];
      const nodePath = `ir.chain[${i}]`;
      if (!isPlainObject(node)) {
        errors.push(`${nodePath}: module node must be a plain object`);
        continue;
      }

      const id = node.id;
      if (typeof id !== 'string' || !MODULE_REGISTRY.has(id)) {
        errors.push(`${nodePath}.id: unknown module "${String(id)}"`);
        continue;
      }
      if (seenIds.has(id)) {
        errors.push(`${nodePath}.id: duplicate module "${id}" in chain`);
        continue;
      }
      seenIds.add(id);

      if (typeof node.enabled !== 'boolean') {
        errors.push(`${nodePath}.enabled: must be boolean`);
      }

      if (!isPlainObject(node.parameters)) {
        errors.push(`${nodePath}.parameters: must be a plain object`);
        continue;
      }

      const specs = MODULE_PARAM_SPECS[id];
      const expectedKeys = Object.keys(specs).filter((k) => k !== 'bypass');
      const providedKeys = Object.keys(node.parameters);

      for (let k = 0; k < providedKeys.length; k++) {
        const key = providedKeys[k];
        if (key === 'bypass') {
          errors.push(`${nodePath}.parameters.bypass: use node.enabled instead of parameters.bypass`);
          continue;
        }
        if (!Object.prototype.hasOwnProperty.call(specs, key)) {
          errors.push(`${nodePath}.parameters.${key}: unknown parameter for module "${id}"`);
          continue;
        }
        validateStrictParameter(id, key, node.parameters[key], specs[key], `${nodePath}.parameters.${key}`, errors);
      }

      for (let k = 0; k < expectedKeys.length; k++) {
        const key = expectedKeys[k];
        if (!Object.prototype.hasOwnProperty.call(node.parameters, key)) {
          errors.push(`${nodePath}.parameters.${key}: missing required parameter for module "${id}"`);
        }
      }
    }
  }

  // Optional M6 declarative modulation section
  if (ir.modulation !== undefined) {
    if (!isPlainObject(ir.modulation)) {
      errors.push('ir.modulation: must be a plain object');
    } else {
      const m = ir.modulation;
      if (m.transport !== undefined) {
        if (!isPlainObject(m.transport)) {
          errors.push('ir.modulation.transport: must be a plain object');
        } else if (
          m.transport.bpm !== undefined &&
          (typeof m.transport.bpm !== 'number' ||
            !Number.isFinite(m.transport.bpm) ||
            m.transport.bpm < TRANSPORT_MIN_BPM ||
            m.transport.bpm > TRANSPORT_MAX_BPM)
        ) {
          errors.push(`ir.modulation.transport.bpm: out of range [${TRANSPORT_MIN_BPM}, ${TRANSPORT_MAX_BPM}]`);
        }
      }
      if (m.routes !== undefined) {
        if (!Array.isArray(m.routes)) {
          errors.push('ir.modulation.routes: must be an array');
        } else {
          if (m.routes.length > DEFAULT_MAX_MOD_ROUTES) {
            errors.push(`ir.modulation.routes: exceeds maximum capacity (${DEFAULT_MAX_MOD_ROUTES})`);
          }
          for (let i = 0; i < m.routes.length; i++) {
            const r = m.routes[i];
            if (!isPlainObject(r)) {
              errors.push(`ir.modulation.routes[${i}]: must be a plain object`);
              continue;
            }
            if (!MOD_SOURCE_IDS.includes(r.sourceId)) {
              errors.push(`ir.modulation.routes[${i}].sourceId: unknown source "${String(r.sourceId)}"`);
            }
            const destCheck = resolveDestinationSpec(r.destinationId, r.sourceId);
            if (!destCheck.valid) {
              errors.push(`ir.modulation.routes[${i}].destinationId: ${destCheck.reason}`);
            }
            if (r.depth !== undefined && (typeof r.depth !== 'number' || !Number.isFinite(r.depth) || r.depth < -1 || r.depth > 1)) {
              errors.push(`ir.modulation.routes[${i}].depth: out of range [-1, 1]`);
            }
            if (r.curve !== undefined && !MOD_CURVES.includes(r.curve)) {
              errors.push(`ir.modulation.routes[${i}].curve: invalid curve "${String(r.curve)}"`);
            }
            if (r.polarity !== undefined && !MOD_POLARITIES.includes(r.polarity)) {
              errors.push(`ir.modulation.routes[${i}].polarity: invalid polarity "${String(r.polarity)}"`);
            }
            if (r.combineMode !== undefined && !MOD_COMBINE_MODES.includes(r.combineMode)) {
              errors.push(`ir.modulation.routes[${i}].combineMode: invalid combineMode "${String(r.combineMode)}"`);
            }
          }
        }
      }
      if (m.macros !== undefined) {
        if (!Array.isArray(m.macros)) {
          errors.push('ir.modulation.macros: must be an array');
        } else {
          let totalAssigns = 0;
          for (let i = 0; i < m.macros.length; i++) {
            const macro = m.macros[i];
            if (!isPlainObject(macro)) {
              errors.push(`ir.modulation.macros[${i}]: must be a plain object`);
              continue;
            }
            if (Array.isArray(macro.assignments)) {
              if (macro.assignments.length > MAX_MACRO_ASSIGNMENTS_PER_MACRO) {
                errors.push(`ir.modulation.macros[${i}].assignments: exceeds per-macro cap (${MAX_MACRO_ASSIGNMENTS_PER_MACRO})`);
              }
              totalAssigns += macro.assignments.length;
              for (let a = 0; a < macro.assignments.length; a++) {
                const asg = macro.assignments[a];
                if (!asg || !isValidMacroDestination(asg.destinationId)) {
                  errors.push(`ir.modulation.macros[${i}].assignments[${a}].destinationId: invalid destination`);
                }
              }
            }
          }
          if (totalAssigns > MAX_TOTAL_MACRO_ASSIGNMENTS) {
            errors.push(`ir.modulation.macros: total assignments exceed cap (${MAX_TOTAL_MACRO_ASSIGNMENTS})`);
          }
        }
      }
      if (m.triggers !== undefined) {
        if (!Array.isArray(m.triggers)) {
          errors.push('ir.modulation.triggers: must be an array');
        } else {
          if (m.triggers.length > DEFAULT_MAX_TRIGGER_ROUTES) {
            errors.push(`ir.modulation.triggers: exceeds maximum capacity (${DEFAULT_MAX_TRIGGER_ROUTES})`);
          }
          for (let i = 0; i < m.triggers.length; i++) {
            const t = m.triggers[i];
            if (!isPlainObject(t)) {
              errors.push(`ir.modulation.triggers[${i}]: must be a plain object`);
              continue;
            }
            if (!TRIGGER_SOURCES.includes(t.source)) {
              errors.push(`ir.modulation.triggers[${i}].source: unknown source "${String(t.source)}"`);
            }
            if (!TRIGGER_DESTINATIONS.includes(t.destination)) {
              errors.push(`ir.modulation.triggers[${i}].destination: unknown destination "${String(t.destination)}"`);
            }
          }
        }
      }
    }
  }

  // Optional declarative M7 timeline/voice capacities
  if (ir.capacities !== undefined) {
    if (!isPlainObject(ir.capacities)) {
      errors.push('ir.capacities: must be a plain object');
    } else {
      if (ir.capacities.granulator !== undefined) {
        if (!isPlainObject(ir.capacities.granulator)) {
          errors.push('ir.capacities.granulator: must be a plain object');
        } else {
          const g = ir.capacities.granulator;
          if (g.maxVoices !== undefined && (!Number.isInteger(g.maxVoices) || g.maxVoices < 1 || g.maxVoices > 16)) {
            errors.push('ir.capacities.granulator.maxVoices: expected integer in [1, 16]');
          }
          if (g.profile !== undefined && !['compact', 'standard', 'extended'].includes(g.profile)) {
            errors.push('ir.capacities.granulator.profile: invalid capacity profile');
          }
        }
      }
      if (ir.capacities.looper !== undefined) {
        if (!isPlainObject(ir.capacities.looper)) {
          errors.push('ir.capacities.looper: must be a plain object');
        } else {
          const l = ir.capacities.looper;
          if (l.profile !== undefined && !['compact', 'standard', 'extended'].includes(l.profile)) {
            errors.push('ir.capacities.looper.profile: invalid capacity profile');
          }
        }
      }
    }
  }

  return { valid: errors.length === 0, errors };
}
