/**
 * Assignable Macro Controls Engine (M6 Part F)
 *
 * Four independent performance macros (`macro1` .. `macro4`), each with:
 * - Editable name, normalized value [0, 1], default value, smoothing time (ms)
 * - Multiple destination assignments with independent [min, max] ranges, inversion, and curve
 * - Clean separation between persistent macro definition and transient smoothed state
 * - Priority target for MIDI Learn
 * - Zero hot-path allocations, zero DOM/Web Audio dependencies.
 */

import { clamp, finiteOr } from '../core/math.js';
import { getParameterModulationSpec } from '../registry/parameter-schema.js';

export const MACRO_COUNT = 4;
export const MACRO_IDS = Object.freeze(['macro1', 'macro2', 'macro3', 'macro4']);
export const MAX_MACRO_ASSIGNMENTS_PER_MACRO = 8;
export const MAX_TOTAL_MACRO_ASSIGNMENTS = 32;

const MACRO_MOD_OF_MOD_DESTS = new Set([
  'lfo1.depth',
  'lfo2.depth',
  'lfo3.depth',
  'lfo4.depth',
  'lfo1.rateHz',
  'lfo2.rateHz',
  'lfo3.rateHz',
  'lfo4.rateHz',
]);

export function isValidMacroDestination(destinationId) {
  if (typeof destinationId !== 'string') return false;
  if (MACRO_MOD_OF_MOD_DESTS.has(destinationId)) return true;
  const dot = destinationId.indexOf('.');
  if (dot <= 0 || dot >= destinationId.length - 1) return false;
  const spec = getParameterModulationSpec(destinationId.slice(0, dot), destinationId.slice(dot + 1));
  return Boolean(spec && spec.supported);
}

export function createDefaultMacroConfig(index = 0) {
  return {
    id: MACRO_IDS[index] || `macro${index + 1}`,
    name: `Macro ${index + 1}`,
    value: 0.0,
    defaultValue: 0.0,
    smoothingMs: 15,
    assignments: [],
  };
}

export class MacroEngine {
  constructor() {
    this.version = 0;
    this._onChange = null;
    this.macros = [];
    for (let i = 0; i < MACRO_COUNT; i++) {
      const cfg = createDefaultMacroConfig(i);
      this.macros.push({
        index: i,
        id: cfg.id,
        config: cfg,
        smoothedValue: cfg.value,
      });
    }
  }

  _notifyMutation() {
    this.version++;
    if (typeof this._onChange === 'function') {
      this._onChange();
    }
  }

  _countOtherAssignments(excludeIndex) {
    let total = 0;
    for (let i = 0; i < MACRO_COUNT; i++) {
      if (i !== excludeIndex) total += this.macros[i].config.assignments.length;
    }
    return total;
  }

  getMacro(idOrIndex) {
    if (typeof idOrIndex === 'number') return this.macros[idOrIndex] || null;
    for (let i = 0; i < MACRO_COUNT; i++) {
      if (this.macros[i].id === idOrIndex) return this.macros[i];
    }
    return null;
  }

  setValue(idOrIndex, value, snap = false) {
    const macro = this.getMacro(idOrIndex);
    if (!macro || typeof value !== 'number' || !Number.isFinite(value)) return false;
    const clamped = clamp(value, 0, 1);
    macro.config.value = clamped;
    if (snap) macro.smoothedValue = clamped;
    return true;
  }

  setName(idOrIndex, name) {
    const macro = this.getMacro(idOrIndex);
    if (!macro || typeof name !== 'string') return false;
    macro.config.name = name.trim().slice(0, 32) || `Macro ${macro.index + 1}`;
    return true;
  }

  setDefaultValue(idOrIndex, value) {
    const macro = this.getMacro(idOrIndex);
    if (!macro || typeof value !== 'number' || !Number.isFinite(value)) return false;
    macro.config.defaultValue = clamp(value, 0, 1);
    return true;
  }

  setSmoothingMs(idOrIndex, ms) {
    const macro = this.getMacro(idOrIndex);
    if (!macro || typeof ms !== 'number' || !Number.isFinite(ms)) return false;
    macro.config.smoothingMs = clamp(ms, 0, 500);
    return true;
  }

  setAssignments(idOrIndex, assignments) {
    const macro = this.getMacro(idOrIndex);
    if (!macro || !Array.isArray(assignments)) return false;
    const otherTotal = this._countOtherAssignments(macro.index);
    const maxAllowed = Math.max(
      0,
      Math.min(MAX_MACRO_ASSIGNMENTS_PER_MACRO, MAX_TOTAL_MACRO_ASSIGNMENTS - otherTotal)
    );
    const clean = [];
    for (let i = 0; i < assignments.length && clean.length < maxAllowed; i++) {
      const a = assignments[i];
      if (!a || !isValidMacroDestination(a.destinationId)) continue;
      clean.push({
        destinationId: a.destinationId,
        min: clamp(finiteOr(a.min, 0), 0, 1),
        max: clamp(finiteOr(a.max, 1), 0, 1),
        invert: Boolean(a.invert),
        curve: typeof a.curve === 'string' ? a.curve : 'linear',
      });
    }
    macro.config.assignments = clean;
    this._notifyMutation();
    return true;
  }

  addAssignment(idOrIndex, assignment) {
    const macro = this.getMacro(idOrIndex);
    if (!macro || !assignment || !isValidMacroDestination(assignment.destinationId)) return false;
    if (macro.config.assignments.length >= MAX_MACRO_ASSIGNMENTS_PER_MACRO) return false;
    const total = this._countOtherAssignments(macro.index) + macro.config.assignments.length;
    if (total >= MAX_TOTAL_MACRO_ASSIGNMENTS) return false;
    macro.config.assignments.push({
      destinationId: assignment.destinationId,
      min: clamp(finiteOr(assignment.min, 0), 0, 1),
      max: clamp(finiteOr(assignment.max, 1), 0, 1),
      invert: Boolean(assignment.invert),
      curve: typeof assignment.curve === 'string' ? assignment.curve : 'linear',
    });
    this._notifyMutation();
    return true;
  }

  removeAssignment(idOrIndex, destinationId) {
    const macro = this.getMacro(idOrIndex);
    if (!macro) return false;
    const before = macro.config.assignments.length;
    macro.config.assignments = macro.config.assignments.filter((a) => a.destinationId !== destinationId);
    if (macro.config.assignments.length !== before) {
      this._notifyMutation();
      return true;
    }
    return false;
  }

  resetToDefaults(snap = true) {
    for (let i = 0; i < MACRO_COUNT; i++) {
      const m = this.macros[i];
      m.config.value = m.config.defaultValue;
      if (snap) m.smoothedValue = m.config.value;
    }
  }

  snapSmoothers() {
    for (let i = 0; i < MACRO_COUNT; i++) {
      this.macros[i].smoothedValue = this.macros[i].config.value;
    }
  }

  step(dtSeconds) {
    const safeDt = Number.isFinite(dtSeconds) && dtSeconds > 0 ? dtSeconds : 0.01;
    for (let i = 0; i < MACRO_COUNT; i++) {
      const m = this.macros[i];
      const sm = m.config.smoothingMs;
      if (sm > 0.1) {
        const alpha = Math.exp(-safeDt / (sm * 0.001));
        m.smoothedValue = m.smoothedValue * alpha + m.config.value * (1.0 - alpha);
      } else {
        m.smoothedValue = m.config.value;
      }
    }
  }

  getValue(idOrIndex) {
    const macro = this.getMacro(idOrIndex);
    return macro ? macro.smoothedValue : 0;
  }

  /**
   * Exports clean persistent definitions ONLY (omits transient `smoothedValue`).
   */
  resetConfigToDefaults(snap = true) {
    for (let i = 0; i < MACRO_COUNT; i++) {
      const m = this.macros[i];
      Object.assign(m.config, createDefaultMacroConfig(i));
      if (snap) m.smoothedValue = m.config.value;
    }
    this._notifyMutation();
  }

  exportConfig() {
    return this.macros.map((m) => ({
      id: m.config.id,
      name: m.config.name,
      value: m.config.value,
      defaultValue: m.config.defaultValue,
      smoothingMs: m.config.smoothingMs,
      assignments: m.config.assignments.map((a) => ({ ...a })),
    }));
  }

  importConfig(configs, snap = true) {
    if (!Array.isArray(configs)) return;
    for (let i = 0; i < configs.length; i++) {
      const src = configs[i];
      if (!src || typeof src !== 'object') continue;
      const target = typeof src.id === 'string' ? this.getMacro(src.id) : this.macros[i];
      if (!target) continue;
      if (src.name !== undefined) this.setName(target.index, src.name);
      if (src.defaultValue !== undefined) this.setDefaultValue(target.index, src.defaultValue);
      if (src.value !== undefined) this.setValue(target.index, src.value, snap);
      if (src.smoothingMs !== undefined) this.setSmoothingMs(target.index, src.smoothingMs);
      if (Array.isArray(src.assignments)) this.setAssignments(target.index, src.assignments);
    }
  }
}
