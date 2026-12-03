/**
 * Compiled Zero-Allocation Modulation Matrix (M6 Part G)
 *
 * Central modulation router supporting up to `maxRoutes` (default 32) routes:
 * - Sources: lfo1..4, env1..2, bandLow/Mid/High, spectralCentroid, spectralFlux,
 *   spectralFlatness, macro1..4, seq1..2, midiCC0..3 (or custom midiCC)
 * - Destinations: derived directly from Parameter Schema (`getParameterModulationSpec`),
 *   plus unidirectional P1 modulator targets (`lfo1..4.depth`, `lfo1..4.rateHz`)
 * - Strict separation between Base Value (`params`) and Effective Modulated Value (`effectiveParams`)
 * - Normalized domain with exponential mapping for frequency/time parameters
 * - Combine modes: 'additive', 'multiplicative', 'absolute' (order-independent deterministic priority)
 * - Curves: 'linear', 'exponential', 'logarithmic', 'smoothstep', 'inverted'
 * - Strict DSP-side safety validation (rejects structural/forbidden destinations, clamps to schema bounds)
 * - Compiled flat execution plan: O(activeSources + activeRoutes + modulatedDestinations), zero heap allocs.
 */

import { clamp, finiteOr } from '../core/math.js';
import {
  getParameterModulationSpec,
  MODULATION_CLASSES,
} from '../registry/parameter-schema.js';
import { LFO_IDS } from './lfo-engine.js';
import { ENV_IDS } from './envelope-follower.js';
import { SPECTRAL_MOD_SOURCE_IDS } from './spectral-sources.js';
import { MACRO_IDS } from './macros.js';

export const DEFAULT_MAX_MOD_ROUTES = 32;

export const MOD_CURVES = Object.freeze([
  'linear',
  'exponential',
  'logarithmic',
  'smoothstep',
  'inverted',
]);

export const MOD_POLARITIES = Object.freeze(['bipolar', 'unipolar']);
export const MOD_COMBINE_MODES = Object.freeze(['additive', 'multiplicative', 'absolute']);

export const STEP_SEQ_IDS = Object.freeze(['seq1', 'seq2']);
export const MIDI_CC_SOURCE_IDS = Object.freeze(['midiCC1', 'midiCC2', 'midiCC3', 'midiCC4']);

export const MOD_SOURCE_IDS = Object.freeze([
  ...LFO_IDS,
  ...ENV_IDS,
  ...SPECTRAL_MOD_SOURCE_IDS,
  ...MACRO_IDS,
  ...STEP_SEQ_IDS,
  ...MIDI_CC_SOURCE_IDS,
]);

const SOURCE_INDEX_MAP = new Map();
for (let i = 0; i < MOD_SOURCE_IDS.length; i++) {
  SOURCE_INDEX_MAP.set(MOD_SOURCE_IDS[i], i);
}

// Bitmask mapping for lazy evaluation of SpectralModulationSources
const SPECTRAL_SOURCE_BITS = Object.freeze({
  bandLow: 1,
  bandMid: 2,
  bandHigh: 4,
  spectralCentroid: 8,
  spectralFlux: 16,
  spectralFlatness: 32,
});

// Unidirectional P1 modulation-of-modulation targets (strictly acyclic: LFOs cannot modulate LFOs)
const MOD_OF_MOD_DESTS = Object.freeze({
  'lfo1.depth': { lfoIndex: 0, key: 'depth', min: 0, max: 1, scale: 'linear' },
  'lfo2.depth': { lfoIndex: 1, key: 'depth', min: 0, max: 1, scale: 'linear' },
  'lfo3.depth': { lfoIndex: 2, key: 'depth', min: 0, max: 1, scale: 'linear' },
  'lfo4.depth': { lfoIndex: 3, key: 'depth', min: 0, max: 1, scale: 'linear' },
  'lfo1.rateHz': { lfoIndex: 0, key: 'rateHz', min: 0.01, max: 20, scale: 'exponential' },
  'lfo2.rateHz': { lfoIndex: 1, key: 'rateHz', min: 0.01, max: 20, scale: 'exponential' },
  'lfo3.rateHz': { lfoIndex: 2, key: 'rateHz', min: 0.01, max: 20, scale: 'exponential' },
  'lfo4.rateHz': { lfoIndex: 3, key: 'rateHz', min: 0.01, max: 20, scale: 'exponential' },
});

const UNIDIRECTIONAL_MOD_SOURCES = new Set([...ENV_IDS, ...MACRO_IDS, ...MIDI_CC_SOURCE_IDS]);

function isBipolarNativeSource(sourceId) {
  return sourceId.startsWith('lfo');
}

/**
 * Evaluates a normalized curve on x in [-1, 1] (preserving sign for bipolar) or [0, 1].
 */
export function applyModCurve(rawValue, curve, polarity) {
  let x = clamp(rawValue, -1, 1);
  if (polarity === 'unipolar') {
    x = clamp(x, 0, 1);
    if (curve === 'inverted') return 1.0 - x;
    if (curve === 'exponential') return x * x;
    if (curve === 'logarithmic') return Math.sqrt(x);
    if (curve === 'smoothstep') return x * x * (3.0 - 2.0 * x);
    return x;
  }

  // Bipolar [-1, 1]
  if (curve === 'inverted') return -x;
  const s = x < 0 ? -1.0 : 1.0;
  const a = x < 0 ? -x : x;
  if (curve === 'exponential') return s * (a * a);
  if (curve === 'logarithmic') return s * Math.sqrt(a);
  if (curve === 'smoothstep') return s * (a * a * (3.0 - 2.0 * a));
  return x;
}

/**
 * Normalizes a physical parameter value into [0, 1].
 */
export function valueToNormalized(value, min, max, isExp) {
  const clamped = clamp(value, min, max);
  if (max <= min) return 0;
  if (isExp && min > 0) {
    return clamp(Math.log(clamped / min) / Math.log(max / min), 0, 1);
  }
  return clamp((clamped - min) / (max - min), 0, 1);
}

/**
 * Denormalizes u in [0, 1] back into [min, max] with optional exponential curve and integer rounding.
 */
export function normalizedToValue(u, min, max, isExp, isInt) {
  const c = clamp(u, 0, 1);
  let out;
  if (isExp && min > 0) {
    out = min * Math.pow(max / min, c);
  } else {
    out = min + c * (max - min);
  }
  if (isInt) out = Math.round(out);
  return clamp(out, min, max);
}

/**
 * Resolves and validates a destination ID (e.g. 'morph.morph', 'global.dryWet', 'lfo1.depth').
 */
export function resolveDestinationSpec(destinationId, sourceId = null) {
  if (typeof destinationId !== 'string') return { valid: false, reason: 'Destination ID must be a string' };

  if (Object.prototype.hasOwnProperty.call(MOD_OF_MOD_DESTS, destinationId)) {
    if (sourceId && !UNIDIRECTIONAL_MOD_SOURCES.has(sourceId)) {
      return {
        valid: false,
        reason: `Cyclic/unsupported modulator-to-modulator route: "${sourceId}" -> "${destinationId}"`,
      };
    }
    const m = MOD_OF_MOD_DESTS[destinationId];
    return {
      valid: true,
      isModOfMod: true,
      destinationId,
      moduleId: `lfo${m.lfoIndex + 1}`,
      lfoIndex: m.lfoIndex,
      key: m.key,
      min: m.min,
      max: m.max,
      isExp: m.scale === 'exponential',
      isInt: false,
      expensive: false,
      rate: 'frame',
      classification: MODULATION_CLASSES.CONTINUOUS_SAFE,
    };
  }

  const dot = destinationId.indexOf('.');
  if (dot <= 0 || dot >= destinationId.length - 1) {
    return { valid: false, reason: `Malformed destinationId: "${destinationId}"` };
  }
  const moduleId = destinationId.slice(0, dot);
  const key = destinationId.slice(dot + 1);
  const meta = getParameterModulationSpec(moduleId, key);
  if (!meta) {
    return { valid: false, reason: `Unknown destination parameter: "${destinationId}"` };
  }
  if (!meta.supported) {
    return {
      valid: false,
      reason: `Destination "${destinationId}" is ${meta.classification} and cannot be continuously modulated`,
    };
  }

  return {
    valid: true,
    isModOfMod: false,
    destinationId,
    moduleId,
    key,
    min: meta.min,
    max: meta.max,
    isExp: meta.scale === 'exponential',
    isInt: meta.type === 'int',
    expensive: Boolean(meta.expensive),
    rate: meta.rate,
    classification: meta.classification,
  };
}

export class ModulationMatrix {
  constructor(options = {}) {
    this.maxRoutes = clamp(Math.round(finiteOr(options.maxRoutes, DEFAULT_MAX_MOD_ROUTES)), 1, 128);
    this.routes = [];
    this.nextRouteSeq = 1;

    // Pre-allocated source value table (indexed by SOURCE_INDEX_MAP)
    this.sourceValues = new Float32Array(MOD_SOURCE_IDS.length);

    // Compiled execution plan (rebuilt only on route/macro-assignment config changes)
    this._compiledDests = [];
    this._compiledModOfMod = [];
    this._dirty = true;
    this.spectralSourceMask = 0;
    this.usesAnyRoute = false;

    // Rate-limiter counter for expensive destinations (e.g., update coeffs max every N frames)
    this._frameCounter = 0;
  }

  addRoute(routeSpec) {
    if (this.routes.length >= this.maxRoutes) {
      return { ok: false, error: `Maximum modulation route capacity (${this.maxRoutes}) reached`, route: null };
    }
    if (!routeSpec || typeof routeSpec !== 'object') {
      return { ok: false, error: 'Route specification must be an object', route: null };
    }
    const sourceId = routeSpec.sourceId;
    if (!SOURCE_INDEX_MAP.has(sourceId)) {
      return { ok: false, error: `Unknown modulation source "${String(sourceId)}"`, route: null };
    }
    const destCheck = resolveDestinationSpec(routeSpec.destinationId, sourceId);
    if (!destCheck.valid) {
      return { ok: false, error: destCheck.reason, route: null };
    }

    const curve = MOD_CURVES.includes(routeSpec.curve) ? routeSpec.curve : 'linear';
    const polarity = MOD_POLARITIES.includes(routeSpec.polarity)
      ? routeSpec.polarity
      : isBipolarNativeSource(sourceId)
      ? 'bipolar'
      : 'unipolar';
    const combineMode = MOD_COMBINE_MODES.includes(routeSpec.combineMode)
      ? routeSpec.combineMode
      : 'additive';
    const depth = clamp(finiteOr(routeSpec.depth, 0.5), -1.0, 1.0);
    const id =
      typeof routeSpec.id === 'string' && routeSpec.id.trim()
        ? routeSpec.id.trim()
        : `route_${this.nextRouteSeq++}`;

    // Deduplicate route ID if re-added
    const existingIdx = this.routes.findIndex((r) => r.id === id);
    const route = {
      id,
      enabled: routeSpec.enabled !== undefined ? Boolean(routeSpec.enabled) : true,
      sourceId,
      destinationId: routeSpec.destinationId,
      depth,
      curve,
      polarity,
      combineMode,
      min: routeSpec.min !== undefined ? clamp(finiteOr(routeSpec.min, 0), 0, 1) : 0,
      max: routeSpec.max !== undefined ? clamp(finiteOr(routeSpec.max, 1), 0, 1) : 1,
    };

    if (existingIdx >= 0) {
      this.routes[existingIdx] = route;
    } else {
      this.routes.push(route);
    }
    this._dirty = true;
    return { ok: true, error: null, route };
  }

  updateRoute(routeId, patch) {
    const idx = this.routes.findIndex((r) => r.id === routeId);
    if (idx < 0 || !patch || typeof patch !== 'object') return { ok: false, error: 'Route not found' };
    const merged = { ...this.routes[idx], ...patch, id: routeId };
    if (!SOURCE_INDEX_MAP.has(merged.sourceId)) {
      return { ok: false, error: `Unknown source "${merged.sourceId}"` };
    }
    const destCheck = resolveDestinationSpec(merged.destinationId, merged.sourceId);
    if (!destCheck.valid) return { ok: false, error: destCheck.reason };

    this.routes[idx] = {
      id: routeId,
      enabled: Boolean(merged.enabled),
      sourceId: merged.sourceId,
      destinationId: merged.destinationId,
      depth: clamp(finiteOr(merged.depth, 0.5), -1, 1),
      curve: MOD_CURVES.includes(merged.curve) ? merged.curve : 'linear',
      polarity: MOD_POLARITIES.includes(merged.polarity) ? merged.polarity : 'bipolar',
      combineMode: MOD_COMBINE_MODES.includes(merged.combineMode) ? merged.combineMode : 'additive',
      min: clamp(finiteOr(merged.min, 0), 0, 1),
      max: clamp(finiteOr(merged.max, 1), 0, 1),
    };
    this._dirty = true;
    return { ok: true, error: null, route: this.routes[idx] };
  }

  removeRoute(routeId) {
    const before = this.routes.length;
    this.routes = this.routes.filter((r) => r.id !== routeId);
    if (this.routes.length !== before) {
      this._dirty = true;
      return true;
    }
    return false;
  }

  clearRoutes() {
    this.routes.length = 0;
    this._dirty = true;
  }

  markDirty() {
    this._dirty = true;
  }

  /**
   * Compiles all enabled routes + Macro assignments into grouped destination plans
   * for zero-allocation O(activeRoutes + modulatedDestinations) execution.
   */
  compile(macroEngine = null) {
    const destMap = new Map();
    const modOfModList = [];
    let spectralMask = 0;

    const addCompiledEntry = (entry) => {
      const bit = SPECTRAL_SOURCE_BITS[entry.sourceId];
      if (bit) spectralMask |= bit;

      if (entry.destSpec.isModOfMod) {
        modOfModList.push(entry);
        return;
      }

      let group = destMap.get(entry.destSpec.destinationId);
      if (!group) {
        group = {
          destinationId: entry.destSpec.destinationId,
          moduleId: entry.destSpec.moduleId,
          key: entry.destSpec.key,
          min: entry.destSpec.min,
          max: entry.destSpec.max,
          isExp: entry.destSpec.isExp,
          isInt: entry.destSpec.isInt,
          expensive: entry.destSpec.expensive,
          isGlobalDryWet: entry.destSpec.moduleId === 'global' && entry.destSpec.key === 'dryWet',
          lastEffectiveValue: NaN,
          routes: [],
        };
        destMap.set(entry.destSpec.destinationId, group);
      }
      group.routes.push(entry);
    };

    // 1. Explicit matrix routes
    for (let i = 0; i < this.routes.length; i++) {
      const r = this.routes[i];
      if (!r.enabled) continue;
      const srcIdx = SOURCE_INDEX_MAP.get(r.sourceId);
      if (srcIdx === undefined) continue;
      const destSpec = resolveDestinationSpec(r.destinationId, r.sourceId);
      if (!destSpec.valid) continue;
      addCompiledEntry({
        sourceId: r.sourceId,
        sourceIndex: srcIdx,
        destSpec,
        depth: r.depth,
        curve: r.curve,
        polarity: r.polarity,
        combineMode: r.combineMode,
        min: r.min,
        max: r.max,
        isMacroAssignment: false,
      });
    }

    // 2. Macro assignments (compiled as absolute/additive normalized routes)
    if (macroEngine && Array.isArray(macroEngine.macros)) {
      for (let m = 0; m < macroEngine.macros.length; m++) {
        const macro = macroEngine.macros[m];
        const srcIdx = SOURCE_INDEX_MAP.get(macro.id);
        if (srcIdx === undefined) continue;
        const assigns = macro.config.assignments;
        for (let a = 0; a < assigns.length; a++) {
          const asg = assigns[a];
          const destSpec = resolveDestinationSpec(asg.destinationId, macro.id);
          if (!destSpec.valid) continue;
          addCompiledEntry({
            sourceId: macro.id,
            sourceIndex: srcIdx,
            destSpec,
            depth: 1.0,
            curve: asg.invert ? 'inverted' : (asg.curve || 'linear'),
            polarity: 'unipolar',
            combineMode: 'absolute',
            min: asg.min,
            max: asg.max,
            isMacroAssignment: true,
          });
        }
      }
    }

    this._compiledDests = Array.from(destMap.values());
    this._compiledModOfMod = modOfModList;
    this.spectralSourceMask = spectralMask;
    this.usesAnyRoute = this._compiledDests.length > 0 || this._compiledModOfMod.length > 0;
    this._dirty = false;
  }

  /**
   * Updates the pre-allocated sourceValues table from all active engines. Zero allocations.
   */
  updateSourceValues(lfoEngine, envEngine, spectralSources, macroEngine, stepSeqEngine, midiCCValues) {
    const sv = this.sourceValues;
    // LFO 1..4 (indices 0..3)
    if (lfoEngine) {
      sv[0] = lfoEngine.lfos[0].currentValue;
      sv[1] = lfoEngine.lfos[1].currentValue;
      sv[2] = lfoEngine.lfos[2].currentValue;
      sv[3] = lfoEngine.lfos[3].currentValue;
    }
    // ENV 1..2 (indices 4..5)
    if (envEngine) {
      sv[4] = envEngine.envelopes[0].currentValue;
      sv[5] = envEngine.envelopes[1].currentValue;
    }
    // Spectral sources (indices 6..11)
    if (spectralSources) {
      const v = spectralSources.values;
      sv[6] = v.bandLow;
      sv[7] = v.bandMid;
      sv[8] = v.bandHigh;
      sv[9] = v.spectralCentroid;
      sv[10] = v.spectralFlux;
      sv[11] = v.spectralFlatness;
    }
    // Macros 1..4 (indices 12..15)
    if (macroEngine) {
      sv[12] = macroEngine.macros[0].smoothedValue;
      sv[13] = macroEngine.macros[1].smoothedValue;
      sv[14] = macroEngine.macros[2].smoothedValue;
      sv[15] = macroEngine.macros[3].smoothedValue;
    }
    // Step Sequencers 1..2 (indices 16..17)
    if (stepSeqEngine) {
      sv[16] = stepSeqEngine.sequencers[0].currentValue;
      sv[17] = stepSeqEngine.sequencers[1].currentValue;
    }
    // MIDI CC 1..4 (indices 18..21)
    if (midiCCValues) {
      sv[18] = midiCCValues[0] || 0;
      sv[19] = midiCCValues[1] || 0;
      sv[20] = midiCCValues[2] || 0;
      sv[21] = midiCCValues[3] || 0;
    }
  }

  /**
   * Evaluates unidirectional modulator-to-modulator routes (e.g., ENV1 -> LFO1.depth)
   * BEFORE evaluating LFOs or main DSP routes.
   */
  applyModOfModRoutes(lfoEngine) {
    if (!lfoEngine || this._compiledModOfMod.length === 0) return;
    const sv = this.sourceValues;
    for (let i = 0; i < this._compiledModOfMod.length; i++) {
      const r = this._compiledModOfMod[i];
      const raw = sv[r.sourceIndex];
      const shaped = applyModCurve(raw, r.curve, r.polarity);
      const lfo = lfoEngine.lfos[r.destSpec.lfoIndex];
      if (!lfo) continue;
      const baseVal = lfo.config[r.destSpec.key];
      const baseNorm = valueToNormalized(baseVal, r.destSpec.min, r.destSpec.max, r.destSpec.isExp);
      let nextNorm = baseNorm;
      if (r.combineMode === 'absolute') {
        nextNorm = r.min + clamp(shaped, 0, 1) * (r.max - r.min);
      } else if (r.combineMode === 'multiplicative') {
        nextNorm = clamp(baseNorm * (1.0 + shaped * r.depth), 0, 1);
      } else {
        nextNorm = clamp(baseNorm + shaped * r.depth, 0, 1);
      }
      lfo.config[r.destSpec.key] = normalizedToValue(
        nextNorm,
        r.destSpec.min,
        r.destSpec.max,
        r.destSpec.isExp,
        false
      );
    }
  }

  /**
   * Resolves all compiled routes and writes ONLY to `effectiveParams` (never mutates `baseParams`).
   * Calls `onDestChanged(moduleId, key, effectiveValue, expensive)` when an expensive/derived param changes.
   * Strictly zero heap allocations.
   */
  evaluateToEffectiveParams(baseParams, effectiveParams, baseDryWet, onDestChanged = null) {
    this._frameCounter++;
    const dests = this._compiledDests;
    const sv = this.sourceValues;
    let effectiveDryWet = baseDryWet;

    for (let d = 0; d < dests.length; d++) {
      const group = dests[d];
      const baseVal = group.isGlobalDryWet
        ? baseDryWet
        : baseParams[group.moduleId][group.key];
      const baseNorm = valueToNormalized(baseVal, group.min, group.max, group.isExp);

      let addSum = 0;
      let mulProd = 1.0;
      let absSum = 0;
      let absWeightSum = 0;
      let hasAbs = false;

      const routes = group.routes;
      for (let i = 0; i < routes.length; i++) {
        const r = routes[i];
        const raw = sv[r.sourceIndex];
        const shaped = applyModCurve(raw, r.curve, r.polarity);

        if (r.combineMode === 'absolute') {
          // Order-independent weighted average for multiple absolute routes
          const u = clamp(shaped, 0, 1);
          const mapped = r.min + u * (r.max - r.min);
          const w = Math.max(1e-4, Math.abs(r.depth));
          absSum += mapped * w;
          absWeightSum += w;
          hasAbs = true;
        } else if (r.combineMode === 'multiplicative') {
          mulProd *= Math.max(0, 1.0 + shaped * r.depth);
        } else {
          // Additive
          addSum += shaped * r.depth;
        }
      }

      const startNorm = hasAbs ? absSum / absWeightSum : baseNorm;
      const finalNorm = clamp(startNorm * mulProd + addSum, 0, 1);
      const effVal = normalizedToValue(finalNorm, group.min, group.max, group.isExp, group.isInt);

      if (group.isGlobalDryWet) {
        effectiveDryWet = effVal;
      } else {
        effectiveParams[group.moduleId][group.key] = effVal;
        if (onDestChanged && effVal !== group.lastEffectiveValue) {
          // Rate-limit expensive coefficient rebuilds to every 4 frames max (~23 Hz at 48k/2048/ov4)
          if (!group.expensive || (this._frameCounter & 3) === 0 || Number.isNaN(group.lastEffectiveValue)) {
            group.lastEffectiveValue = effVal;
            onDestChanged(group.moduleId, group.key, effVal, group.expensive);
          }
        }
      }
    }

    return effectiveDryWet;
  }

  getActiveDestinationSnapshot(baseParams, effectiveParams, baseDryWet, effectiveDryWet) {
    const out = {};
    for (let d = 0; d < this._compiledDests.length; d++) {
      const g = this._compiledDests[d];
      out[g.destinationId] = {
        base: g.isGlobalDryWet ? baseDryWet : baseParams[g.moduleId][g.key],
        effective: g.isGlobalDryWet ? effectiveDryWet : effectiveParams[g.moduleId][g.key],
        sources: g.routes.map((r) => r.sourceId),
      };
    }
    return out;
  }

  exportConfig() {
    return this.routes.map((r) => ({ ...r }));
  }

  importConfig(routes) {
    this.clearRoutes();
    if (!Array.isArray(routes)) return;
    for (let i = 0; i < routes.length; i++) {
      this.addRoute(routes[i]);
    }
  }

  static estimateResources(maxRoutes = DEFAULT_MAX_MOD_ROUTES) {
    const sourceValuesBytes = MOD_SOURCE_IDS.length * Float32Array.BYTES_PER_ELEMENT;
    return {
      maxRoutes,
      sourceCount: MOD_SOURCE_IDS.length,
      sourceValuesBytes,
      complexityClass: 'O(activeSources + activeRoutes + modulatedDestinations)',
    };
  }
}
