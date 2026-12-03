/**
 * Platform-Independent Normalized MIDI Control & MIDI Learn Engine (M6 Part L, hardened M6.1 Part B)
 *
 * Cleanly separates:
 * 1. MIDI Adapter (`normalizeRawMidiBytes`): converts raw MIDI byte packets
 *    (from Web MIDI or hardware UART/USB-MIDI) into Normalized Control Events.
 * 2. MidiLearnManager: maps normalized CC / Note On / Note Off events to
 *    Macros, eligible continuous DSP parameters, LFO depth/rate, Tap Tempo, Freeze,
 *    Capture, Transport, and Sequencer Reset.
 *    Supports explicit binding behavior modes:
 *    - 'continuous': proportional control with optional pickup takeover
 *    - 'momentary': active while held (Schmitt hysteresis for CC, NoteOn/NoteOff for notes)
 *    - 'toggle': flips state on rising edge only
 *    - 'trigger': fires single action on rising edge only
 *
 * Zero DOM / Web MIDI / AudioContext dependencies — ready for future MCU wrappers.
 */

import { clamp, finiteOr } from '../core/math.js';
import { MACRO_IDS } from './macros.js';
import { MIDI_CC_SOURCE_IDS, resolveDestinationSpec } from './modulation-matrix.js';

export const MIDI_MESSAGE_TYPES = Object.freeze(['cc', 'noteOn', 'noteOff']);
export const MIDI_TAKEOVER_MODES = Object.freeze(['absolute', 'pickup']);
export const MIDI_BINDING_MODES = Object.freeze(['continuous', 'momentary', 'toggle', 'trigger']);

export const MIDI_COMMAND_DESTINATIONS = Object.freeze([
  'tapTempo',
  'freeze',
  'capture',
  'transportToggle',
  'transportStart',
  'transportStop',
  'transportRestart',
  'seqReset',
]);

const TRIGGER_ONLY_DESTS = new Set([
  'tapTempo',
  'capture',
  'transportStart',
  'transportStop',
  'transportRestart',
  'seqReset',
]);

export function getDefaultMidiBindingMode(destination) {
  if (TRIGGER_ONLY_DESTS.has(destination)) return 'trigger';
  if (destination === 'transportToggle') return 'toggle';
  if (destination === 'freeze') return 'momentary';
  return 'continuous';
}

/**
 * MIDI Adapter: converts raw 3-byte MIDI message [status, data1, data2] into
 * a platform-independent Normalized Control Event (or null if unsupported).
 */
export function normalizeRawMidiBytes(bytes, timestampMs = 0) {
  if (!bytes || bytes.length < 2) return null;
  const status = bytes[0] & 0xf0;
  const channel = (bytes[0] & 0x0f) + 1; // 1..16
  const d1 = bytes[1] & 0x7f;
  const d2 = bytes.length > 2 ? bytes[2] & 0x7f : 0;

  if (status === 0xb0) {
    return {
      type: 'cc',
      channel,
      controller: d1,
      value: d2 / 127.0,
      rawValue: d2,
      timestampMs: finiteOr(timestampMs, 0),
    };
  }
  if (status === 0x90) {
    if (d2 === 0) {
      return {
        type: 'noteOff',
        channel,
        controller: d1,
        value: 0,
        rawValue: 0,
        timestampMs: finiteOr(timestampMs, 0),
      };
    }
    return {
      type: 'noteOn',
      channel,
      controller: d1,
      value: d2 / 127.0,
      rawValue: d2,
      timestampMs: finiteOr(timestampMs, 0),
    };
  }
  if (status === 0x80) {
    return {
      type: 'noteOff',
      channel,
      controller: d1,
      value: 0,
      rawValue: 0,
      timestampMs: finiteOr(timestampMs, 0),
    };
  }
  return null;
}

export function isValidMidiDestination(destination) {
  if (typeof destination !== 'string' || !destination.trim()) return false;
  if (MACRO_IDS.includes(destination)) return true;
  if (MIDI_COMMAND_DESTINATIONS.includes(destination)) return true;
  if (MIDI_CC_SOURCE_IDS.includes(destination)) return true;
  const check = resolveDestinationSpec(destination);
  return check.valid;
}

export class MidiLearnManager {
  constructor() {
    this.bindings = [];
    this.nextSeq = 1;
    this.learning = false;
    this.learnTarget = null;
    this.learnOptions = null;
    this._pickedUpIds = new Set();
  }

  armLearn(destination, options = {}) {
    if (!isValidMidiDestination(destination)) {
      return { ok: false, error: `Invalid MIDI Learn destination "${String(destination)}"` };
    }
    this.learning = true;
    this.learnTarget = destination;
    this.learnOptions = {
      min: clamp(finiteOr(options.min, 0), 0, 1),
      max: clamp(finiteOr(options.max, 1), 0, 1),
      invert: Boolean(options.invert),
      mode: MIDI_BINDING_MODES.includes(options.mode)
        ? options.mode
        : getDefaultMidiBindingMode(destination),
      takeoverMode: MIDI_TAKEOVER_MODES.includes(options.takeoverMode)
        ? options.takeoverMode
        : 'absolute',
    };
    return { ok: true, error: null, destination };
  }

  cancelLearn() {
    this.learning = false;
    this.learnTarget = null;
    this.learnOptions = null;
  }

  _buildValidatedBinding(spec, assignIdIfMissing = true) {
    if (!spec || typeof spec !== 'object') {
      return { ok: false, error: 'Binding must be an object', binding: null };
    }
    if (!MIDI_MESSAGE_TYPES.includes(spec.messageType)) {
      return { ok: false, error: `Invalid messageType "${String(spec.messageType)}"`, binding: null };
    }
    if (!isValidMidiDestination(spec.destination)) {
      return { ok: false, error: `Invalid destination "${String(spec.destination)}"`, binding: null };
    }
    const channel =
      spec.channel === 0 || spec.channel === null || spec.channel === undefined
        ? 0 // 0 = Omni (any channel)
        : clamp(Math.round(finiteOr(spec.channel, 1)), 1, 16);
    const controller = clamp(Math.round(finiteOr(spec.controller, 0)), 0, 127);
    let id = typeof spec.id === 'string' && spec.id.trim() ? spec.id.trim() : null;
    if (!id && assignIdIfMissing) {
      do {
        id = `midi_${this.nextSeq++}`;
      } while (this.bindings.some((b) => b.id === id));
    }

    const mode = MIDI_BINDING_MODES.includes(spec.mode)
      ? spec.mode
      : getDefaultMidiBindingMode(spec.destination);

    const binding = {
      id,
      channel,
      messageType: spec.messageType,
      controller,
      destination: spec.destination,
      mode,
      min: clamp(finiteOr(spec.min, 0), 0, 1),
      max: clamp(finiteOr(spec.max, 1), 0, 1),
      invert: Boolean(spec.invert),
      takeoverMode: MIDI_TAKEOVER_MODES.includes(spec.takeoverMode)
        ? spec.takeoverMode
        : 'absolute',
      _gateHigh: false,
      _toggleState: false,
    };
    return { ok: true, error: null, binding };
  }

  addBinding(spec) {
    const built = this._buildValidatedBinding(spec, true);
    if (!built.ok) return built;
    const binding = built.binding;

    const existing = this.bindings.findIndex((b) => b.id === binding.id);
    if (existing >= 0) this.bindings[existing] = binding;
    else this.bindings.push(binding);

    return { ok: true, error: null, binding };
  }

  /**
   * Merges incoming bindings into existing bindings without wiping existing mappings.
   * Conflict key: exact tuple (channel, messageType, controller, destination) or explicit id.
   * conflictPolicy: 'incomingWins' (default) | 'keepExisting'.
   */
  mergeBindings(bindings, { conflictPolicy = 'incomingWins' } = {}) {
    const summary = { added: 0, updated: 0, skipped: 0, rejected: 0 };
    if (!Array.isArray(bindings)) return summary;

    const policy = conflictPolicy === 'keepExisting' ? 'keepExisting' : 'incomingWins';

    for (let i = 0; i < bindings.length; i++) {
      const raw = bindings[i];
      const built = this._buildValidatedBinding(raw, false);
      if (!built.ok) {
        summary.rejected++;
        continue;
      }
      const cand = built.binding;

      // Match by exact (channel, messageType, controller, destination) or explicit id
      let matchIdx = this.bindings.findIndex(
        (b) =>
          b.channel === cand.channel &&
          b.messageType === cand.messageType &&
          b.controller === cand.controller &&
          b.destination === cand.destination
      );
      if (matchIdx < 0 && cand.id) {
        matchIdx = this.bindings.findIndex((b) => b.id === cand.id);
      }

      if (matchIdx >= 0) {
        if (policy === 'keepExisting') {
          summary.skipped++;
          continue;
        }
        // incomingWins: update matching binding in place, preserving stable id if incoming lacked one
        const existingId = this.bindings[matchIdx].id;
        cand.id = cand.id || existingId;
        this._pickedUpIds.delete(existingId);
        this.bindings[matchIdx] = cand;
        summary.updated++;
      } else {
        if (!cand.id || this.bindings.some((b) => b.id === cand.id)) {
          do {
            cand.id = `midi_${this.nextSeq++}`;
          } while (this.bindings.some((b) => b.id === cand.id));
        }
        this.bindings.push(cand);
        summary.added++;
      }
    }

    return summary;
  }

  removeBinding(id) {
    const before = this.bindings.length;
    this.bindings = this.bindings.filter((b) => b.id !== id);
    this._pickedUpIds.delete(id);
    return this.bindings.length !== before;
  }

  clearBindings() {
    this.bindings.length = 0;
    this._pickedUpIds.clear();
  }

  /**
   * Processes a Normalized Control Event:
   * - If MIDI Learn is armed, creates the binding (ignoring noteOff) and disarms.
   * - Otherwise evaluates matching bindings with explicit continuous/momentary/toggle/trigger
   *   edge detection and Schmitt hysteresis.
   * Returns `{ learnedBinding, matchedCount }`.
   */
  processEvent(event, dispatch = null, getCurrentNormalizedValue = null) {
    if (!event || !MIDI_MESSAGE_TYPES.includes(event.type)) {
      return { learnedBinding: null, matchedCount: 0 };
    }

    if (this.learning && this.learnTarget) {
      // Ignore noteOff / zero-velocity release events while learning
      if (event.type === 'noteOff') {
        return { learnedBinding: null, matchedCount: 0 };
      }
      const res = this.addBinding({
        channel: event.channel || 0,
        messageType: event.type,
        controller: event.controller,
        destination: this.learnTarget,
        ...(this.learnOptions || {}),
      });
      this.cancelLearn();
      return { learnedBinding: res.ok ? res.binding : null, matchedCount: 0 };
    }

    let matchedCount = 0;
    for (let i = 0; i < this.bindings.length; i++) {
      const b = this.bindings[i];
      if (b.controller !== event.controller) continue;
      if (b.channel !== 0 && event.channel !== b.channel) continue;

      const isNoteBinding = b.messageType === 'noteOn' || b.messageType === 'noteOff';
      if (b.messageType === 'cc' && event.type !== 'cc') continue;
      if (isNoteBinding && event.type !== 'noteOn' && event.type !== 'noteOff') continue;
      if (b.messageType === 'noteOff' && b.mode === 'continuous' && event.type !== 'noteOff') continue;

      let u = clamp(finiteOr(event.value, 0), 0, 1);
      if (b.invert) u = 1.0 - u;
      const mapped = clamp(b.min + u * (b.max - b.min), 0, 1);

      if (b.mode === 'continuous') {
        if (b.messageType !== event.type) continue;
        // Soft-takeover / pickup for continuous CC
        if (b.takeoverMode === 'pickup' && b.messageType === 'cc' && !this._pickedUpIds.has(b.id)) {
          if (typeof getCurrentNormalizedValue === 'function') {
            const cur = getCurrentNormalizedValue(b.destination);
            if (typeof cur === 'number' && Number.isFinite(cur) && Math.abs(mapped - cur) > 0.05) {
              continue;
            }
          }
          this._pickedUpIds.add(b.id);
        }
        matchedCount++;
        if (typeof dispatch === 'function') {
          dispatch(b, mapped, event);
        }
        continue;
      }

      // Discrete edge & hysteresis evaluation for 'momentary', 'toggle', 'trigger'
      let isHigh = false;
      let isLow = false;
      if (event.type === 'noteOn') {
        isHigh = !b.invert;
        isLow = b.invert;
      } else if (event.type === 'noteOff') {
        isHigh = b.invert;
        isLow = !b.invert;
      } else {
        // CC Schmitt trigger hysteresis (high >= 0.55, low <= 0.45)
        isHigh = u >= 0.55;
        isLow = u <= 0.45;
      }

      const prevHigh = b._gateHigh;
      let risingEdge = false;
      let fallingEdge = false;
      if (!prevHigh && isHigh) {
        b._gateHigh = true;
        risingEdge = true;
      } else if (prevHigh && isLow) {
        b._gateHigh = false;
        fallingEdge = true;
      }

      if (b.mode === 'trigger') {
        if (!risingEdge) continue;
        matchedCount++;
        if (typeof dispatch === 'function') {
          dispatch(b, 1.0, event);
        }
      } else if (b.mode === 'toggle') {
        if (!risingEdge) continue;
        b._toggleState = !b._toggleState;
        matchedCount++;
        if (typeof dispatch === 'function') {
          dispatch(b, b._toggleState ? 1.0 : 0.0, event);
        }
      } else if (b.mode === 'momentary') {
        if (!risingEdge && !fallingEdge) continue;
        matchedCount++;
        if (typeof dispatch === 'function') {
          dispatch(b, b._gateHigh ? 1.0 : 0.0, event);
        }
      }
    }

    return { learnedBinding: null, matchedCount };
  }

  exportConfig() {
    return this.bindings.map((b) => ({
      id: b.id,
      channel: b.channel,
      messageType: b.messageType,
      controller: b.controller,
      destination: b.destination,
      mode: b.mode,
      min: b.min,
      max: b.max,
      invert: b.invert,
      takeoverMode: b.takeoverMode,
    }));
  }

  importConfig(bindings) {
    this.clearBindings();
    if (!Array.isArray(bindings)) return;
    for (let i = 0; i < bindings.length; i++) {
      this.addBinding(bindings[i]);
    }
  }
}
