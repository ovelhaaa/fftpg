/**
 * Musical Trigger Engine (M6 Part K)
 *
 * Strictly separates discrete musical commands (Capture, Freeze Hold, Bloom Hold/Clear,
 * LFO/Sequencer Reset, etc.) from continuous modulation routes:
 * - Trigger sources: manual, transportStart, clockDivision, seq1Step, seq2Step, memSeqStep,
 *   lfo1Cycle..lfo4Cycle, env1Threshold, env2Threshold, spectralFluxThreshold,
 *   midiNoteOn, midiNoteOff, midiCCThreshold
 * - Trigger destinations: selectiveFreezeCapture, selectiveFreezeHold, memoryCapture,
 *   bloomClear, bloomHold, resonatorClear, reverbFreeze, reverbClear, feedbackMatrixClear,
 *   lfo1Reset..lfo4Reset, seq1Reset, seq2Reset, memSeqReset
 * - Rising-edge detection with threshold + hysteresis + minimum retrigger interval
 * - Rate limiting & coalescing for expensive capture/clear operations
 * - Optional musical quantization: 'immediate', 'beat', 'subdivision', 'bar'
 * - Automated Memory Capture overwrite protection for personal slots (`allowOverwritePersonal: false` default)
 * - Zero hot-path allocations, zero DOM/Web Audio dependencies.
 */

import { clamp, finiteOr } from '../core/math.js';
import { isValidMusicalDivision, divisionToBeats } from './transport.js';
import {
  MEMORY_SLOT_IDS,
  MEMORY_REPRESENTATIONS,
  MEMORY_CAPTURE_POINTS,
  MEMORY_CAPTURE_MODES,
} from '../core/spectral-memory-bank.js';

export const DEFAULT_MAX_TRIGGER_ROUTES = 16;

export const TRIGGER_SOURCES = Object.freeze([
  'manual',
  'transportStart',
  'clockDivision',
  'seq1Step',
  'seq2Step',
  'memSeqStep',
  'lfo1Cycle',
  'lfo2Cycle',
  'lfo3Cycle',
  'lfo4Cycle',
  'env1Threshold',
  'env2Threshold',
  'spectralFluxThreshold',
  'midiNoteOn',
  'midiNoteOff',
  'midiCCThreshold',
]);

export const TRIGGER_DESTINATIONS = Object.freeze([
  'selectiveFreezeCapture',
  'selectiveFreezeHold',
  'memoryCapture',
  'bloomClear',
  'bloomHold',
  'resonatorClear',
  'reverbFreeze',
  'reverbClear',
  'feedbackMatrixClear',
  'lfo1Reset',
  'lfo2Reset',
  'lfo3Reset',
  'lfo4Reset',
  'lfo1Trigger',
  'lfo2Trigger',
  'lfo3Trigger',
  'lfo4Trigger',
  'seq1Reset',
  'seq2Reset',
  'memSeqReset',
  'granulatorSpawn',
  'granulatorHold',
  'granulatorClear',
  'looperRecord',
  'looperPlay',
  'looperStop',
  'looperOverdub',
  'looperClear',
  'looperReverse',
  'looperRestart',
  'looperCaptureMemory',
  'scramblerReseed',
]);

export const TRIGGER_QUANTIZE_MODES = Object.freeze([
  'immediate',
  'subdivision',
  'beat',
  'bar',
]);

// Minimum safe retrigger interval (ms) enforced for expensive structural/capture destinations
const EXPENSIVE_DEST_MIN_MS = Object.freeze({
  memoryCapture: 120,
  selectiveFreezeCapture: 60,
  bloomClear: 80,
  resonatorClear: 80,
  reverbClear: 80,
  feedbackMatrixClear: 80,
  granulatorClear: 80,
  looperClear: 80,
  looperCaptureMemory: 120,
});

export class MusicalTriggerEngine {
  constructor(options = {}) {
    this.maxRoutes = clamp(Math.round(finiteOr(options.maxRoutes, DEFAULT_MAX_TRIGGER_ROUTES)), 1, 64);
    this.routes = [];
    this.nextRouteSeq = 1;

    // Event flags set externally (e.g., manual trigger, MIDI Note On/Off, MIDI CC)
    this._pendingManualIds = new Set();
    this._midiNoteOnPending = false;
    this._midiNoteOffPending = false;
    this._midiCCValue = 0;
    this._midiCCChannel = 0;
    this._midiCCController = -1;

    // Diagnostics counters
    this.firedCount = 0;
    this.coalescedCount = 0;
    this.blockedOverwriteCount = 0;
    this.lastFiredRouteId = null;
    this.lastFiredBeat = -1;
  }

  addRoute(spec) {
    if (this.routes.length >= this.maxRoutes) {
      return { ok: false, error: `Max trigger routes (${this.maxRoutes}) reached`, route: null };
    }
    if (!spec || typeof spec !== 'object') {
      return { ok: false, error: 'Trigger route spec must be an object', route: null };
    }
    if (!TRIGGER_SOURCES.includes(spec.source)) {
      return { ok: false, error: `Unknown trigger source "${String(spec.source)}"`, route: null };
    }
    if (!TRIGGER_DESTINATIONS.includes(spec.destination)) {
      return { ok: false, error: `Unknown trigger destination "${String(spec.destination)}"`, route: null };
    }

    const id =
      typeof spec.id === 'string' && spec.id.trim()
        ? spec.id.trim()
        : `trig_${this.nextRouteSeq++}`;

    const minFloorMs = EXPENSIVE_DEST_MIN_MS[spec.destination] || 10;
    const route = {
      id,
      enabled: spec.enabled !== undefined ? Boolean(spec.enabled) : true,
      source: spec.source,
      destination: spec.destination,
      division: isValidMusicalDivision(spec.division) ? spec.division : '1/4',
      threshold: clamp(finiteOr(spec.threshold, 0.5), 0.01, 0.99),
      hysteresis: clamp(finiteOr(spec.hysteresis, 0.1), 0.0, 0.5),
      minRetriggerMs: Math.max(minFloorMs, clamp(finiteOr(spec.minRetriggerMs, minFloorMs), 0, 10000)),
      quantize: TRIGGER_QUANTIZE_MODES.includes(spec.quantize) ? spec.quantize : 'immediate',
      quantizeDivision: isValidMusicalDivision(spec.quantizeDivision) ? spec.quantizeDivision : '1/4',
      toggleMode: Boolean(spec.toggleMode),
      midiChannel:
        spec.midiChannel === undefined || spec.midiChannel === null
          ? 0
          : clamp(Math.round(finiteOr(spec.midiChannel, 0)), 0, 16),
      midiCc:
        spec.midiCc === undefined || spec.midiCc === null || spec.midiCc < 0
          ? -1
          : clamp(Math.round(finiteOr(spec.midiCc, -1)), -1, 127),
      // Automated Memory Capture configuration (M6 Sec 80)
      captureSlotId: MEMORY_SLOT_IDS.includes(spec.captureSlotId) ? spec.captureSlotId : 'M1',
      capturePoint: MEMORY_CAPTURE_POINTS.includes(spec.capturePoint) ? spec.capturePoint : 'inputA',
      captureMode: MEMORY_CAPTURE_MODES.includes(spec.captureMode) ? spec.captureMode : 'instant',
      captureRepresentation: MEMORY_REPRESENTATIONS.includes(spec.captureRepresentation)
        ? spec.captureRepresentation
        : 'magnitude',
      allowOverwritePersonal: Boolean(spec.allowOverwritePersonal), // Strictly false by default!
      // Runtime edge / quantization / rate-limit state (not exported)
      _armed: true,
      _lastClockTick: -1,
      _lastFiredTimeMs: -1e9,
      _queued: false,
      _queuedTargetBeat: -1,
    };

    const existing = this.routes.findIndex((r) => r.id === id);
    if (existing >= 0) this.routes[existing] = route;
    else this.routes.push(route);

    return { ok: true, error: null, route };
  }

  removeRoute(routeId) {
    const before = this.routes.length;
    this.routes = this.routes.filter((r) => r.id !== routeId);
    return this.routes.length !== before;
  }

  clearRoutes() {
    this.routes.length = 0;
  }

  /** @param {string | null} [routeId=null] */
  fireManual(routeId = null) {
    this._pendingManualIds.add(routeId || '*');
  }

  notifyMidiNoteOn() {
    this._midiNoteOnPending = true;
  }

  notifyMidiNoteOff() {
    this._midiNoteOffPending = true;
  }

  notifyMidiCC(normalizedValue, channel = 0, controller = -1) {
    this._midiCCValue = clamp(finiteOr(normalizedValue, 0), 0, 1);
    this._midiCCChannel = channel || 0;
    this._midiCCController = controller >= 0 ? controller : -1;
  }

  clearPendingEvents() {
    for (let i = 0; i < this.routes.length; i++) {
      const r = this.routes[i];
      r._queued = false;
      r._queuedTargetBeat = -1;
      r._lastClockTick = -1;
    }
    this._pendingManualIds.clear();
    this._midiNoteOnPending = false;
    this._midiNoteOffPending = false;
  }

  resetRuntimeState() {
    for (let i = 0; i < this.routes.length; i++) {
      const r = this.routes[i];
      r._armed = true;
      r._lastClockTick = -1;
      r._lastFiredTimeMs = -1e9;
      r._queued = false;
      r._queuedTargetBeat = -1;
    }
    this._pendingManualIds.clear();
    this._midiNoteOnPending = false;
    this._midiNoteOffPending = false;
  }

  needsSpectralFlux() {
    for (let i = 0; i < this.routes.length; i++) {
      if (this.routes[i].enabled && this.routes[i].source === 'spectralFluxThreshold') {
        return true;
      }
    }
    return false;
  }

  _checkRisingEdge(route, value) {
    const high = route.threshold;
    const low = Math.max(0, route.threshold - route.hysteresis);
    if (route._armed) {
      if (value >= high) {
        route._armed = false;
        return true;
      }
    } else if (value <= low) {
      route._armed = true;
    }
    return false;
  }

  _computeQuantizedTargetBeat(route, transport) {
    const beat = transport.beatPosition;
    const tsNum = transport.timeSignatureNumerator;
    const tsDen = transport.timeSignatureDenominator;
    if (route.quantize === 'bar') {
      const bpb = transport.getBeatsPerBar();
      return Math.ceil(beat / bpb + 1e-9) * bpb;
    }
    if (route.quantize === 'beat') {
      return Math.ceil(beat + 1e-9);
    }
    if (route.quantize === 'subdivision') {
      const divBeats = divisionToBeats(route.quantizeDivision, tsNum, tsDen);
      return Math.ceil(beat / divBeats + 1e-9) * divBeats;
    }
    return beat;
  }

  /**
   * Evaluates all trigger routes on the current STFT frame boundary and invokes `dispatchAction(route)`.
   * Preserves causal ordering and enforces hysteresis, rate limiting, coalescing, and quantization.
   */
  step(transport, lfoEngine, envEngine, spectralSources, stepSeqEngine, memSeq, dispatchAction) {
    if (this.routes.length === 0) {
      this._pendingManualIds.clear();
      this._midiNoteOnPending = false;
      this._midiNoteOffPending = false;
      return;
    }

    const nowMs = transport ? transport.getDspTimeSeconds() * 1000.0 : 0;
    const beatPos = transport ? transport.beatPosition : 0;
    const playing = transport ? transport.playing : true;
    const tsNum = transport ? transport.timeSignatureNumerator : 4;
    const tsDen = transport ? transport.timeSignatureDenominator : 4;
    const transportStarted = transport ? transport._justStarted : false;

    for (let i = 0; i < this.routes.length; i++) {
      const r = this.routes[i];
      if (!r.enabled) continue;

      let triggered = false;

      switch (r.source) {
        case 'manual':
          triggered = this._pendingManualIds.has('*') || this._pendingManualIds.has(r.id);
          break;
        case 'transportStart':
          triggered = transportStarted;
          break;
        case 'clockDivision':
          if (playing) {
            const divBeats = divisionToBeats(r.division, tsNum, tsDen);
            const tick = divBeats > 0 ? Math.floor(Math.max(0, beatPos) / divBeats) : 0;
            if (r._lastClockTick >= 0 && tick > r._lastClockTick) {
              triggered = true;
            }
            r._lastClockTick = tick;
          }
          break;
        case 'seq1Step':
          triggered = Boolean(stepSeqEngine && stepSeqEngine.didTriggerStep(0));
          break;
        case 'seq2Step':
          triggered = Boolean(stepSeqEngine && stepSeqEngine.didTriggerStep(1));
          break;
        case 'memSeqStep':
          triggered = Boolean(memSeq && memSeq.stepTriggeredThisFrame);
          break;
        case 'lfo1Cycle':
          triggered = Boolean(lfoEngine && lfoEngine.didCycle(0));
          break;
        case 'lfo2Cycle':
          triggered = Boolean(lfoEngine && lfoEngine.didCycle(1));
          break;
        case 'lfo3Cycle':
          triggered = Boolean(lfoEngine && lfoEngine.didCycle(2));
          break;
        case 'lfo4Cycle':
          triggered = Boolean(lfoEngine && lfoEngine.didCycle(3));
          break;
        case 'env1Threshold':
          triggered = envEngine ? this._checkRisingEdge(r, envEngine.getValue(0)) : false;
          break;
        case 'env2Threshold':
          triggered = envEngine ? this._checkRisingEdge(r, envEngine.getValue(1)) : false;
          break;
        case 'spectralFluxThreshold':
          triggered = spectralSources
            ? this._checkRisingEdge(r, spectralSources.getValue('spectralFlux'))
            : false;
          break;
        case 'midiNoteOn':
          triggered = this._midiNoteOnPending;
          break;
        case 'midiNoteOff':
          triggered = this._midiNoteOffPending;
          break;
        case 'midiCCThreshold': {
          const chMatch = !r.midiChannel || r.midiChannel === this._midiCCChannel;
          const ccMatch = r.midiCc < 0 || r.midiCc === this._midiCCController;
          triggered = chMatch && ccMatch ? this._checkRisingEdge(r, this._midiCCValue) : false;
          break;
        }
      }

      if (triggered) {
        if (r.quantize === 'immediate' || !transport || !playing) {
          if (nowMs - r._lastFiredTimeMs >= r.minRetriggerMs) {
            r._lastFiredTimeMs = nowMs;
            this.firedCount++;
            this.lastFiredRouteId = r.id;
            this.lastFiredBeat = beatPos;
            if (dispatchAction) dispatchAction(r);
          } else {
            this.coalescedCount++;
          }
        } else {
          // Quantized: coalesce multiple triggers before boundary into a single pending event
          if (!r._queued) {
            r._queued = true;
            r._queuedTargetBeat = this._computeQuantizedTargetBeat(r, transport);
          } else {
            this.coalescedCount++;
          }
        }
      }

      // Flush quantized trigger when transport reaches or passes target beat
      if (r._queued && transport && beatPos >= r._queuedTargetBeat - 1e-6) {
        r._queued = false;
        if (nowMs - r._lastFiredTimeMs >= r.minRetriggerMs) {
          r._lastFiredTimeMs = nowMs;
          this.firedCount++;
          this.lastFiredRouteId = r.id;
          this.lastFiredBeat = beatPos;
          if (dispatchAction) dispatchAction(r);
        } else {
          this.coalescedCount++;
        }
      }
    }

    this._pendingManualIds.clear();
    this._midiNoteOnPending = false;
    this._midiNoteOffPending = false;
  }

  exportConfig() {
    return this.routes.map((r) => ({
      id: r.id,
      enabled: r.enabled,
      source: r.source,
      destination: r.destination,
      division: r.division,
      threshold: r.threshold,
      hysteresis: r.hysteresis,
      minRetriggerMs: r.minRetriggerMs,
      quantize: r.quantize,
      quantizeDivision: r.quantizeDivision,
      toggleMode: r.toggleMode,
      midiChannel: r.midiChannel,
      midiCc: r.midiCc,
      captureSlotId: r.captureSlotId,
      capturePoint: r.capturePoint,
      captureMode: r.captureMode,
      captureRepresentation: r.captureRepresentation,
      allowOverwritePersonal: r.allowOverwritePersonal,
    }));
  }

  importConfig(routes) {
    this.clearRoutes();
    if (!Array.isArray(routes)) return;
    for (let i = 0; i < routes.length; i++) {
      this.addRoute(routes[i]);
    }
  }
}
