/**
 * Compiled Zero-Allocation Modulation Matrix (M6 Part G, hardened in M6.1 Part A)
 *
 * Central modulation router supporting explicit routes + macro assignments:
 * - Capacity limits:
 *   - Explicit routes: 32 (`DEFAULT_MAX_MOD_ROUTES`)
 *   - Macro assignments: 8 per macro, 32 total
 *   - Compiled active entries: 64 (`MAX_COMPILED_ROUTES`)
 *   - Modulator-to-modulator routes: 16 (`MAX_MOD_OF_MOD_ROUTES`)
 *   - Unique modulated destinations: 32 (`MAX_MODULATED_DESTINATIONS`)
 * - Strict separation between Base Value (`params` / `lfo.config`) and Effective Value
 *   (`effectiveParams` / `lfo.effective*`)
 * - Automatic restoration of `effectiveParams` and derived module coefficients on route removal,
 *   disable, destination change, macro removal, or inactive source
 * - True bipolar [-1, 1] <-> unipolar [0, 1] polarity conversion + separate `invert` handling
 * - Zero-depth neutrality across additive, multiplicative, absolute, and mod-of-mod routes
 * - Coalesced transactional coefficient updates: `effectiveParams` never diverges from active coeffs
 * - Zero hot-path heap allocations.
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
export const MAX_MOD_OF_MOD_ROUTES = 16;
export const MAX_MODULATED_DESTINATIONS = 32;
export const MAX_COMPILED_ROUTES = 64;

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
  'lfo1.depth': { lfoIndex: 0, key: 'depth', effKey: 'effectiveDepth', min: 0, max: 1, scale: 'linear' },
  'lfo2.depth': { lfoIndex: 1, key: 'depth', effKey: 'effectiveDepth', min: 0, max: 1, scale: 'linear' },
  'lfo3.depth': { lfoIndex: 2, key: 'depth', effKey: 'effectiveDepth', min: 0, max: 1, scale: 'linear' },
  'lfo4.depth': { lfoIndex: 3, key: 'depth', effKey: 'effectiveDepth', min: 0, max: 1, scale: 'linear' },
  'lfo1.rateHz': { lfoIndex: 0, key: 'rateHz', effKey: 'effectiveRateHz', min: 0.01, max: 20, scale: 'exponential' },
  'lfo2.rateHz': { lfoIndex: 1, key: 'rateHz', effKey: 'effectiveRateHz', min: 0.01, max: 20, scale: 'exponential' },
  'lfo3.rateHz': { lfoIndex: 2, key: 'rateHz', effKey: 'effectiveRateHz', min: 0.01, max: 20, scale: 'exponential' },
  'lfo4.rateHz': { lfoIndex: 3, key: 'rateHz', effKey: 'effectiveRateHz', min: 0.01, max: 20, scale: 'exponential' },
});

const UNIDIRECTIONAL_MOD_SOURCES = new Set([...ENV_IDS, ...MACRO_IDS, ...MIDI_CC_SOURCE_IDS]);

function isBipolarNativeSource(sourceId) {
  return typeof sourceId === 'string' && sourceId.startsWith('lfo');
}

/**
 * Evaluates polarity conversion, curve shaping, and inversion cleanly:
 * - Bipolar -> Unipolar remaps via 0.5 * (x + 1), never clipping negative values to 0.
 * - Unipolar -> Bipolar remaps via 2 * x - 1.
 * - Unipolar inversion uses `1 - y`; Bipolar inversion uses `-y`.
 */
export function applyModCurve(
  rawValue,
  curve,
  polarity,
  sourceIsBipolar = polarity === 'bipolar',
  invert = false
) {
  let x = finiteOr(rawValue, 0);
  let effectiveInvert = Boolean(invert);
  let shape = curve || 'linear';
  if (shape === 'inverted') {
    effectiveInvert = !effectiveInvert;
    shape = 'linear';
  }

  if (polarity === 'unipolar') {
    if (sourceIsBipolar) {
      x = 0.5 * (clamp(x, -1, 1) + 1.0);
    } else {
      x = clamp(x, 0, 1);
    }
    let y = x;
    if (shape === 'exponential') y = x * x;
    else if (shape === 'logarithmic') y = Math.sqrt(x);
    else if (shape === 'smoothstep') y = x * x * (3.0 - 2.0 * x);
    return effectiveInvert ? 1.0 - y : y;
  }

  // Bipolar [-1, 1]
  if (!sourceIsBipolar) {
    x = 2.0 * clamp(x, 0, 1) - 1.0;
  } else {
    x = clamp(x, -1, 1);
  }
  const s = x < 0 ? -1.0 : 1.0;
  const a = x < 0 ? -x : x;
  let y = x;
  if (shape === 'exponential') y = s * (a * a);
  else if (shape === 'logarithmic') y = s * Math.sqrt(a);
  else if (shape === 'smoothstep') y = s * (a * a * (3.0 - 2.0 * a));
  if (effectiveInvert) {
    return y === 0 ? 0 : -y;
  }
  return y;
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
      effKey: m.effKey,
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

function evaluateRouteGroupNormalized(routes, baseNorm, sourceValues, sourceActive, sourceNativeBipolar) {
  let addSum = 0;
  let mulProd = 1.0;
  let absSum = 0;
  let absWeightSum = 0;
  let hasAbs = false;
  let activeCount = 0;

  for (let i = 0; i < routes.length; i++) {
    const r = routes[i];
    if (!sourceActive[r.sourceIndex]) continue;
    const depth = r.depth;
    if (Math.abs(depth) < 1e-9) continue;

    activeCount++;
    const raw = sourceValues[r.sourceIndex];
    const srcBipolar = sourceNativeBipolar[r.sourceIndex] === 1;
    const shaped = applyModCurve(raw, r.curve, r.polarity, srcBipolar, r.invert);

    if (r.combineMode === 'absolute') {
      let u = r.polarity === 'bipolar' ? 0.5 * (shaped + 1.0) : clamp(shaped, 0, 1);
      let w = depth;
      if (w < 0) {
        u = 1.0 - u;
        w = -w;
      }
      const mapped = r.min + u * (r.max - r.min);
      absSum += mapped * w;
      absWeightSum += w;
      hasAbs = true;
    } else if (r.combineMode === 'multiplicative') {
      mulProd *= Math.max(0, 1.0 + shaped * depth);
    } else {
      addSum += shaped * depth;
    }
  }

  if (activeCount === 0) {
    return baseNorm;
  }

  let startNorm = baseNorm;
  if (hasAbs && absWeightSum > 1e-9) {
    const avgAbs = absSum / absWeightSum;
    const blend = absWeightSum >= 1.0 ? 1.0 : absWeightSum;
    startNorm = baseNorm + (avgAbs - baseNorm) * blend;
  }
  return clamp(startNorm * mulProd + addSum, 0, 1);
}

export class ModulationMatrix {
  constructor(options = {}) {
    this.maxRoutes = clamp(Math.round(finiteOr(options.maxRoutes, DEFAULT_MAX_MOD_ROUTES)), 1, 128);
    this.maxCompiledRoutes = clamp(
      Math.round(finiteOr(options.maxCompiledRoutes, MAX_COMPILED_ROUTES)),
      1,
      256
    );
    this.maxModOfModRoutes = clamp(
      Math.round(finiteOr(options.maxModOfModRoutes, MAX_MOD_OF_MOD_ROUTES)),
      1,
      64
    );
    this.maxModulatedDestinations = clamp(
      Math.round(finiteOr(options.maxModulatedDestinations, MAX_MODULATED_DESTINATIONS)),
      1,
      128
    );

    this.routes = [];
    this.nextRouteSeq = 1;

    // Pre-allocated source tables (indexed by SOURCE_INDEX_MAP)
    this.sourceValues = new Float32Array(MOD_SOURCE_IDS.length);
    this.sourceActive = new Uint8Array(MOD_SOURCE_IDS.length);
    this.sourceNativeBipolar = new Uint8Array(MOD_SOURCE_IDS.length);
    this.sourceActive.fill(1);
    for (let i = 0; i < LFO_IDS.length; i++) {
      this.sourceNativeBipolar[i] = 1;
    }

    // Compiled execution plan (rebuilt only on route/macro-assignment config changes)
    this._compiledDests = [];
    this._compiledModOfMod = [];
    this._compiledModOfModGroups = [];
    this._stagedPlan = null;
    this._dirty = true;
    this._lastMacroVersion = -1;
    this.spectralSourceMask = 0;
    this.usesAnyRoute = false;

    // Restoration tracking for destinations dropped on recompile
    this._activeDestIds = new Map();
    this._pendingRestores = [];
    this._dirtyModules = [];
    this._dirtyModuleSeen = new Set();

    // Rate-limiter counter for qualified/expensive destinations
    this._frameCounter = 0;
  }

  _countModOfModRoutes(excludeId = null) {
    let count = 0;
    for (let i = 0; i < this.routes.length; i++) {
      const r = this.routes[i];
      if (excludeId && r.id === excludeId) continue;
      if (Object.prototype.hasOwnProperty.call(MOD_OF_MOD_DESTS, r.destinationId)) {
        count++;
      }
    }
    return count;
  }

  addRoute(routeSpec) {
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

    const id =
      typeof routeSpec.id === 'string' && routeSpec.id.trim()
        ? routeSpec.id.trim()
        : `route_${this.nextRouteSeq++}`;

    // Check deduplication BEFORE capacity rejection so updating an existing route ID at capacity succeeds
    const existingIdx = this.routes.findIndex((r) => r.id === id);
    if (existingIdx < 0 && this.routes.length >= this.maxRoutes) {
      return { ok: false, error: `Maximum modulation route capacity (${this.maxRoutes}) reached`, route: null };
    }
    if (destCheck.isModOfMod && this._countModOfModRoutes(existingIdx >= 0 ? id : null) >= this.maxModOfModRoutes) {
      return {
        ok: false,
        error: `Maximum mod-of-mod route capacity (${this.maxModOfModRoutes}) reached`,
        route: null,
      };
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

    const route = {
      id,
      enabled: routeSpec.enabled !== undefined ? Boolean(routeSpec.enabled) : true,
      sourceId,
      destinationId: routeSpec.destinationId,
      depth,
      curve,
      polarity,
      combineMode,
      invert: Boolean(routeSpec.invert),
      min: routeSpec.min !== undefined ? clamp(finiteOr(routeSpec.min, 0), 0, 1) : 0,
      max: routeSpec.max !== undefined ? clamp(finiteOr(routeSpec.max, 1), 0, 1) : 1,
    };

    if (existingIdx >= 0) {
      this.routes[existingIdx] = route;
    } else {
      this.routes.push(route);
    }
    this._dirty = true;
    this._stagedPlan = null;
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
    if (destCheck.isModOfMod && this._countModOfModRoutes(routeId) >= this.maxModOfModRoutes) {
      return { ok: false, error: `Maximum mod-of-mod route capacity (${this.maxModOfModRoutes}) reached` };
    }

    this.routes[idx] = {
      id: routeId,
      enabled: Boolean(merged.enabled),
      sourceId: merged.sourceId,
      destinationId: merged.destinationId,
      depth: clamp(finiteOr(merged.depth, 0.5), -1, 1),
      curve: MOD_CURVES.includes(merged.curve) ? merged.curve : 'linear',
      polarity: MOD_POLARITIES.includes(merged.polarity)
        ? merged.polarity
        : isBipolarNativeSource(merged.sourceId)
        ? 'bipolar'
        : 'unipolar',
      combineMode: MOD_COMBINE_MODES.includes(merged.combineMode) ? merged.combineMode : 'additive',
      invert: Boolean(merged.invert),
      min: clamp(finiteOr(merged.min, 0), 0, 1),
      max: clamp(finiteOr(merged.max, 1), 0, 1),
    };
    this._dirty = true;
    this._stagedPlan = null;
    return { ok: true, error: null, route: this.routes[idx] };
  }

  removeRoute(routeId) {
    const before = this.routes.length;
    this.routes = this.routes.filter((r) => r.id !== routeId);
    if (this.routes.length !== before) {
      this._dirty = true;
      this._stagedPlan = null;
      return true;
    }
    return false;
  }

  clearRoutes() {
    if (this.routes.length > 0 || this._compiledDests.length > 0 || this._compiledModOfMod.length > 0) {
      this.routes.length = 0;
      this._dirty = true;
      this._stagedPlan = null;
    }
  }

  markDirty() {
    this._dirty = true;
    this._stagedPlan = null;
  }

  _buildCompiledPlan(macroEngine = null) {
    const destMap = new Map();
    const modOfModGroupMap = new Map();
    const modOfModList = [];
    let spectralMask = 0;
    let totalCompiledEntries = 0;
    let modOfModCount = 0;

    const addCompiledEntry = (entry) => {
      if (totalCompiledEntries >= this.maxCompiledRoutes) return;

      if (entry.destSpec.isModOfMod) {
        if (modOfModCount >= this.maxModOfModRoutes) return;
        modOfModCount++;
        totalCompiledEntries++;
        const bit = SPECTRAL_SOURCE_BITS[entry.sourceId];
        if (bit) spectralMask |= bit;
        modOfModList.push(entry);

        let mGroup = modOfModGroupMap.get(entry.destSpec.destinationId);
        if (!mGroup) {
          mGroup = {
            destinationId: entry.destSpec.destinationId,
            lfoIndex: entry.destSpec.lfoIndex,
            key: entry.destSpec.key,
            effKey: entry.destSpec.effKey,
            min: entry.destSpec.min,
            max: entry.destSpec.max,
            isExp: entry.destSpec.isExp,
            routes: [],
          };
          modOfModGroupMap.set(entry.destSpec.destinationId, mGroup);
        }
        mGroup.routes.push(entry);
        return;
      }

      let group = destMap.get(entry.destSpec.destinationId);
      if (!group) {
        if (destMap.size >= this.maxModulatedDestinations) return;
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
          requestedEffectiveValue: NaN,
          appliedEffectiveValue: NaN,
          lastEffectiveValue: NaN,
          routes: [],
        };
        destMap.set(entry.destSpec.destinationId, group);
      }
      totalCompiledEntries++;
      const bit = SPECTRAL_SOURCE_BITS[entry.sourceId];
      if (bit) spectralMask |= bit;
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
        invert: Boolean(r.invert),
        min: r.min,
        max: r.max,
        isMacroAssignment: false,
      });
    }

    // 2. Macro assignments (preserve BOTH curve and invert!)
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
            curve: asg.curve || 'linear',
            polarity: 'unipolar',
            combineMode: 'absolute',
            invert: Boolean(asg.invert),
            min: asg.min,
            max: asg.max,
            isMacroAssignment: true,
          });
        }
      }
    }

    return {
      destMap,
      compiledDests: Array.from(destMap.values()),
      compiledModOfMod: modOfModList,
      compiledModOfModGroups: Array.from(modOfModGroupMap.values()),
      spectralSourceMask: spectralMask,
      macroVersion: macroEngine ? macroEngine.version : -1,
    };
  }

  /**
   * Prepares a compiled plan on a staging area outside the audio hot path.
   */
  prepareStagedCompile(macroEngine = null) {
    this._stagedPlan = this._buildCompiledPlan(macroEngine);
    return this._stagedPlan;
  }

  /**
   * Stages a compiled plan at control-rate when dirty or when macro assignments changed.
   */
  stageCompileIfDirty(macroEngine = null) {
    const macroVer = macroEngine ? macroEngine.version : -1;
    if (
      this._dirty ||
      this._lastMacroVersion !== macroVer ||
      (this._stagedPlan && this._stagedPlan.macroVersion !== macroVer)
    ) {
      if (!this._stagedPlan || this._stagedPlan.macroVersion !== macroVer) {
        this._stagedPlan = this._buildCompiledPlan(macroEngine);
      }
    }
    return this._stagedPlan;
  }

  /**
   * Applies a prepared staged plan (or builds directly if needed) and queues dropped
   * destinations for deterministic base-value & coefficient restoration.
   */
  compile(macroEngine = null) {
    const macroVer = macroEngine ? macroEngine.version : -1;
    const canUseStaged = Boolean(this._stagedPlan && this._stagedPlan.macroVersion === macroVer);
    const plan = canUseStaged ? this._stagedPlan : this._buildCompiledPlan(macroEngine);
    this._stagedPlan = null;

    // Identify destinations that were previously modulated and disappeared
    this._pendingRestores.length = 0;
    for (const [destId, prevMeta] of this._activeDestIds.entries()) {
      if (!plan.destMap.has(destId)) {
        this._pendingRestores.push(prevMeta);
      }
    }

    // Carry over appliedEffectiveValue for destinations still present so unchanged expensive params stay consistent
    for (let i = 0; i < plan.compiledDests.length; i++) {
      const g = plan.compiledDests[i];
      const prev = this._activeDestIds.get(g.destinationId);
      if (prev && Number.isFinite(prev.appliedEffectiveValue)) {
        g.appliedEffectiveValue = prev.appliedEffectiveValue;
        g.lastEffectiveValue = prev.appliedEffectiveValue;
      }
    }

    this._activeDestIds.clear();
    for (let i = 0; i < plan.compiledDests.length; i++) {
      const g = plan.compiledDests[i];
      this._activeDestIds.set(g.destinationId, g);
    }

    this._compiledDests = plan.compiledDests;
    this._compiledModOfMod = plan.compiledModOfMod;
    this._compiledModOfModGroups = plan.compiledModOfModGroups;
    this.spectralSourceMask = plan.spectralSourceMask;
    this.usesAnyRoute = this._compiledDests.length > 0 || this._compiledModOfMod.length > 0;
    this._lastMacroVersion = plan.macroVersion;
    this._dirty = false;
  }

  hasPendingRestores() {
    return this._pendingRestores.length > 0;
  }

  /**
   * Restores base values and marks modules dirty for any destination removed/disabled during compile().
   * Returns restored dryWet if global.dryWet was dropped, otherwise null.
   */
  restoreDroppedDestinations(baseParams, effectiveParams, baseDryWet = 1.0, onModuleDirty = null) {
    if (this._pendingRestores.length === 0) return null;
    let restoredDryWet = null;
    this._dirtyModules.length = 0;
    this._dirtyModuleSeen.clear();

    for (let i = 0; i < this._pendingRestores.length; i++) {
      const item = this._pendingRestores[i];
      if (item.isGlobalDryWet) {
        restoredDryWet = baseDryWet;
        continue;
      }
      const baseMod = baseParams[item.moduleId];
      const effMod = effectiveParams[item.moduleId];
      if (baseMod && effMod) {
        const baseVal = baseMod[item.key];
        if (effMod[item.key] !== baseVal) {
          effMod[item.key] = baseVal;
        }
        if (!this._dirtyModuleSeen.has(item.moduleId)) {
          this._dirtyModuleSeen.add(item.moduleId);
          this._dirtyModules.push(item.moduleId);
        }
      }
    }
    this._pendingRestores.length = 0;

    if (onModuleDirty) {
      for (let i = 0; i < this._dirtyModules.length; i++) {
        onModuleDirty(this._dirtyModules[i]);
      }
    }
    return restoredDryWet;
  }

  /**
   * Updates the pre-allocated sourceValues, sourceActive, and sourceNativeBipolar tables. Zero allocations.
   */
  updateSourceValues(
    lfoEngine,
    envEngine,
    spectralSources,
    macroEngine,
    stepSeqEngine,
    midiCCValues,
    scConnected = true,
    midiCCActive = null
  ) {
    const sv = this.sourceValues;
    const sa = this.sourceActive;
    const sb = this.sourceNativeBipolar;

    // LFO 1..4 (indices 0..3)
    if (lfoEngine) {
      for (let i = 0; i < 4; i++) {
        const lfo = lfoEngine.lfos[i];
        sv[i] = lfo.currentValue;
        const oneShotIdle = lfo.config.rateMode === 'oneShot' && lfo.oneShotState === 'idle';
        sa[i] = lfo.config.enabled && !oneShotIdle ? 1 : 0;
        sb[i] = lfo.config.polarity === 'bipolar' ? 1 : 0;
      }
    }
    // ENV 1..2 (indices 4..5)
    if (envEngine) {
      for (let i = 0; i < 2; i++) {
        const env = envEngine.envelopes[i];
        sv[4 + i] = env.currentValue;
        const scMissing = env.config.source === 'inputB' && !scConnected;
        sa[4 + i] = env.config.enabled && !scMissing ? 1 : 0;
        sb[4 + i] = 0;
      }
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
      const specActive = spectralSources.config.source === 'inputB' && !scConnected ? 0 : 1;
      for (let i = 6; i <= 11; i++) {
        sa[i] = specActive;
        sb[i] = 0;
      }
    }
    // Macros 1..4 (indices 12..15)
    if (macroEngine) {
      for (let i = 0; i < 4; i++) {
        sv[12 + i] = macroEngine.macros[i].smoothedValue;
        sa[12 + i] = 1;
        sb[12 + i] = 0;
      }
    }
    // Step Sequencers 1..2 (indices 16..17)
    if (stepSeqEngine) {
      for (let i = 0; i < 2; i++) {
        const seq = stepSeqEngine.sequencers[i];
        sv[16 + i] = seq.currentValue;
        sa[16 + i] = seq.config.enabled ? 1 : 0;
        sb[16 + i] = 0;
      }
    }
    // MIDI CC 1..4 (indices 18..21)
    if (midiCCValues) {
      for (let i = 0; i < 4; i++) {
        sv[18 + i] = midiCCValues[i] || 0;
        sa[18 + i] = midiCCActive ? (midiCCActive[i] ? 1 : 0) : 1;
        sb[18 + i] = 0;
      }
    }
  }

  /**
   * Evaluates unidirectional modulator-to-modulator routes (e.g., ENV1 -> LFO1.depth)
   * writing ONLY to LFO effective fields (`effectiveRateHz`, `effectiveDepth`),
   * NEVER mutating persistent `lfo.config` (zero drift!).
   */
  applyModOfModRoutes(lfoEngine) {
    if (!lfoEngine) return;
    lfoEngine.resetEffectiveConfig();
    if (this._compiledModOfModGroups.length === 0) return;

    const sv = this.sourceValues;
    const sa = this.sourceActive;
    const sb = this.sourceNativeBipolar;

    for (let g = 0; g < this._compiledModOfModGroups.length; g++) {
      const group = this._compiledModOfModGroups[g];
      const lfo = lfoEngine.lfos[group.lfoIndex];
      if (!lfo) continue;
      const baseVal = lfo.config[group.key];
      const baseNorm = valueToNormalized(baseVal, group.min, group.max, group.isExp);
      const finalNorm = evaluateRouteGroupNormalized(group.routes, baseNorm, sv, sa, sb);
      lfo[group.effKey] = normalizedToValue(finalNorm, group.min, group.max, group.isExp, false);
    }
  }

  /**
   * Resolves all compiled routes and writes ONLY to `effectiveParams` (never mutates `baseParams`).
   * Keeps `effectiveParams` strictly synchronized with active coefficients (transactional cadence for
   * qualified/expensive parameters) and coalesces per-module coefficient rebuilds.
   *
   * `onChanged`: optional callback. If `coalesceByModule` is true, invoked as `onChanged(moduleId)`;
   * otherwise legacy signature `onChanged(moduleId, key, effVal, expensive)`.
   */
  evaluateToEffectiveParams(
    baseParams,
    effectiveParams,
    baseDryWet,
    onChanged = null,
    coalesceByModule = false
  ) {
    this._frameCounter++;
    const dests = this._compiledDests;
    const sv = this.sourceValues;
    const sa = this.sourceActive;
    const sb = this.sourceNativeBipolar;
    let effectiveDryWet = baseDryWet;

    this._dirtyModules.length = 0;
    this._dirtyModuleSeen.clear();

    const expensiveTick = (this._frameCounter & 3) === 0;

    for (let d = 0; d < dests.length; d++) {
      const group = dests[d];
      const baseVal = group.isGlobalDryWet
        ? baseDryWet
        : baseParams[group.moduleId][group.key];
      const baseNorm = valueToNormalized(baseVal, group.min, group.max, group.isExp);

      const finalNorm = evaluateRouteGroupNormalized(group.routes, baseNorm, sv, sa, sb);
      const effVal = normalizedToValue(finalNorm, group.min, group.max, group.isExp, group.isInt);
      group.requestedEffectiveValue = effVal;

      if (group.isGlobalDryWet) {
        group.appliedEffectiveValue = effVal;
        group.lastEffectiveValue = effVal;
        effectiveDryWet = effVal;
        continue;
      }

      const prevApplied = group.appliedEffectiveValue;
      const returningToBase = effVal === baseVal && prevApplied !== baseVal;
      const canApplyNow =
        !group.expensive ||
        expensiveTick ||
        Number.isNaN(prevApplied) ||
        returningToBase;

      if (!canApplyNow) {
        // Hold previous applied value in effectiveParams so effective value never diverges from coefficients
        if (Number.isFinite(prevApplied)) {
          effectiveParams[group.moduleId][group.key] = prevApplied;
        }
        continue;
      }

      effectiveParams[group.moduleId][group.key] = effVal;
      if (effVal !== prevApplied) {
        group.appliedEffectiveValue = effVal;
        group.lastEffectiveValue = effVal;
        if (onChanged) {
          if (coalesceByModule) {
            if (!this._dirtyModuleSeen.has(group.moduleId)) {
              this._dirtyModuleSeen.add(group.moduleId);
              this._dirtyModules.push(group.moduleId);
            }
          } else {
            onChanged(group.moduleId, group.key, effVal, group.expensive);
          }
        }
      }
    }

    if (onChanged && coalesceByModule) {
      for (let i = 0; i < this._dirtyModules.length; i++) {
        onChanged(this._dirtyModules[i]);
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
        requestedEffective: Number.isFinite(g.requestedEffectiveValue)
          ? g.requestedEffectiveValue
          : g.isGlobalDryWet
          ? effectiveDryWet
          : effectiveParams[g.moduleId][g.key],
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
    const sourceActiveBytes = MOD_SOURCE_IDS.length * Uint8Array.BYTES_PER_ELEMENT;
    const sourcePolarityBytes = MOD_SOURCE_IDS.length * Uint8Array.BYTES_PER_ELEMENT;
    return {
      maxRoutes,
      maxCompiledRoutes: MAX_COMPILED_ROUTES,
      maxModOfModRoutes: MAX_MOD_OF_MOD_ROUTES,
      maxModulatedDestinations: MAX_MODULATED_DESTINATIONS,
      sourceCount: MOD_SOURCE_IDS.length,
      sourceValuesBytes,
      sourceActiveBytes,
      sourcePolarityBytes,
      totalTypedArrayBytes: sourceValuesBytes + sourceActiveBytes + sourcePolarityBytes,
      complexityClass: 'O(activeSources + activeRoutes + modulatedDestinations)',
    };
  }
}
