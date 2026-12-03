/**
 * Global Musical Transport, Shared Musical Divisions & Tap Tempo (M6 Part B)
 *
 * Sample-accurate, deterministic musical clock shared across all modulation systems
 * (LFOs, Step Sequencers, Memory Sequencer, Trigger Engine, synced Delay/Pan).
 *
 * Strict architectural guarantees:
 * - Zero DOM, Web Audio, Node.js, or wall-clock timer dependencies.
 * - Differentiates continuous DSP sample clock (`dspSamplePosition`) from
 *   musical transport (`samplePosition`, `beatPosition`, `playing`).
 * - Preserves musical phase seamlessly across arbitrary BPM changes.
 * - Invariant to audio block size and STFT FFT/overlap configuration.
 */

import { clamp, finiteOr } from '../core/math.js';

export const TRANSPORT_MIN_BPM = 20;
export const TRANSPORT_MAX_BPM = 300;
export const TRANSPORT_DEFAULT_BPM = 120;

/**
 * Canonical musical division identifiers (straight, dotted, triplet).
 * Shared single source of truth across LFOs, Step Sequencers, Memory Sequencer,
 * Trigger quantization, and synced Spectral Delay / Spectral Pan.
 */
export const MUSICAL_DIVISIONS = Object.freeze([
  '4bars',
  '2bars',
  '1bar',
  '1/2d',
  '1/2',
  '1/2t',
  '1/4d',
  '1/4',
  '1/4t',
  '1/8d',
  '1/8',
  '1/8t',
  '1/16d',
  '1/16',
  '1/16t',
  '1/32d',
  '1/32',
  '1/32t',
]);

/**
 * Base duration in quarter-note beats (for 4/4 time signature; bar-based divisions
 * scale cleanly with timeSignatureNumerator * (4 / timeSignatureDenominator)).
 */
const BASE_DIVISION_BEATS = Object.freeze({
  '4bars': 16.0,
  '2bars': 8.0,
  '1bar': 4.0,
  '1/2d': 3.0,
  '1/2': 2.0,
  '1/2t': 4.0 / 3.0,
  '1/4d': 1.5,
  '1/4': 1.0,
  '1/4t': 2.0 / 3.0,
  '1/8d': 0.75,
  '1/8': 0.5,
  '1/8t': 1.0 / 3.0,
  '1/16d': 0.375,
  '1/16': 0.25,
  '1/16t': 1.0 / 6.0,
  '1/32d': 0.1875,
  '1/32': 0.125,
  '1/32t': 1.0 / 12.0,
});

export function isValidMusicalDivision(division) {
  return typeof division === 'string' && Object.prototype.hasOwnProperty.call(BASE_DIVISION_BEATS, division);
}

/**
 * Duration of one cycle of `division` measured in quarter-note beats.
 */
export function divisionToBeats(division, timeSigNumerator = 4, timeSigDenominator = 4) {
  const num = clamp(Math.round(finiteOr(timeSigNumerator, 4)), 1, 16);
  const den = [1, 2, 4, 8, 16].includes(timeSigDenominator) ? timeSigDenominator : 4;
  const barBeats = num * (4.0 / den);
  if (division === '4bars') return barBeats * 4.0;
  if (division === '2bars') return barBeats * 2.0;
  if (division === '1bar') return barBeats;
  const b = BASE_DIVISION_BEATS[division];
  return b !== undefined ? b : 1.0;
}

/**
 * Frequency expressed in cycles per quarter-note beat (= 1 / divisionToBeats).
 */
export function divisionToCyclesPerBeat(division, timeSigNumerator = 4, timeSigDenominator = 4) {
  const beats = divisionToBeats(division, timeSigNumerator, timeSigDenominator);
  return beats > 0 ? 1.0 / beats : 1.0;
}

/**
 * Duration of one cycle of `division` in seconds at the given BPM.
 */
export function divisionToSeconds(division, bpm, timeSigNumerator = 4, timeSigDenominator = 4) {
  const safeBpm = clamp(finiteOr(bpm, TRANSPORT_DEFAULT_BPM), TRANSPORT_MIN_BPM, TRANSPORT_MAX_BPM);
  const beats = divisionToBeats(division, timeSigNumerator, timeSigDenominator);
  return (beats * 60.0) / safeBpm;
}

/**
 * Cycle frequency in Hz for `division` at the given BPM.
 */
export function divisionToHz(division, bpm, timeSigNumerator = 4, timeSigDenominator = 4) {
  const sec = divisionToSeconds(division, bpm, timeSigNumerator, timeSigDenominator);
  return sec > 0 ? 1.0 / sec : 1.0;
}

/**
 * Global sample-clock musical transport.
 *
 * Clock distinction:
 * - `dspSamplePosition` / `dspTimeSeconds`: continuous DSP audio sample clock
 *   (advances whenever audio samples are processed, regardless of `playing`).
 * - `samplePosition` / `beatPosition`: musical transport clock
 *   (advances only while `playing === true`, preserves musical phase across BPM changes).
 */
export class GlobalTransport {
  constructor(sampleRate = 48000, initial = {}) {
    this.sampleRate = Number.isFinite(sampleRate) && sampleRate >= 8000 ? sampleRate : 48000;

    // Continuous DSP clock (always advances)
    this.dspSamplePosition = 0;

    // Musical transport clock
    this.samplePosition = 0;
    this.beatPosition = 0;
    this.lastStftSamplePosition = 0;
    this.lastStftBeatPosition = 0;
    this.bpm = clamp(
      finiteOr(initial.bpm, TRANSPORT_DEFAULT_BPM),
      TRANSPORT_MIN_BPM,
      TRANSPORT_MAX_BPM
    );
    this.playing = initial.playing !== undefined ? Boolean(initial.playing) : true;
    this.timeSignatureNumerator = clamp(
      Math.round(finiteOr(initial.timeSignatureNumerator, 4)),
      1,
      16
    );
    this.timeSignatureDenominator = [1, 2, 4, 8, 16].includes(initial.timeSignatureDenominator)
      ? initial.timeSignatureDenominator
      : 4;
    this.transportRevision = 0;

    // Per-block / per-frame transition flags (consumed by modulators/triggers)
    this._justStarted = false;
    this._justRestarted = false;
    this._justStopped = false;
    this._lastDeltaBeats = 0;
    this._hopDeltaBeats = 0;
    this._lastDeltaSamples = 0;
  }

  setSampleRate(sampleRate) {
    if (Number.isFinite(sampleRate) && sampleRate >= 8000) {
      this.sampleRate = sampleRate;
    }
  }

  /**
   * Changes BPM while strictly preserving current musical phase (`beatPosition`).
   */
  setBpm(bpm) {
    if (typeof bpm !== 'number' || !Number.isFinite(bpm)) return false;
    const next = clamp(bpm, TRANSPORT_MIN_BPM, TRANSPORT_MAX_BPM);
    if (next !== this.bpm) {
      this.bpm = next;
      this.transportRevision++;
    }
    return true;
  }

  setTimeSignature(numerator, denominator) {
    const num = clamp(Math.round(finiteOr(numerator, this.timeSignatureNumerator)), 1, 16);
    const den = [1, 2, 4, 8, 16].includes(denominator)
      ? denominator
      : this.timeSignatureDenominator;
    if (num !== this.timeSignatureNumerator || den !== this.timeSignatureDenominator) {
      this.timeSignatureNumerator = num;
      this.timeSignatureDenominator = den;
      this.transportRevision++;
    }
    return true;
  }

  start() {
    if (!this.playing) {
      this.playing = true;
      this._justStarted = true;
      this.transportRevision++;
    }
  }

  pause() {
    if (this.playing) {
      this.playing = false;
      this.transportRevision++;
    }
  }

  stop() {
    const wasPlaying = this.playing;
    this.playing = false;
    this.samplePosition = 0;
    this.beatPosition = 0;
    this.lastStftSamplePosition = this.dspSamplePosition;
    this.lastStftBeatPosition = 0;
    this._lastDeltaBeats = 0;
    this._hopDeltaBeats = 0;
    if (wasPlaying) this._justStopped = true;
    this.transportRevision++;
  }

  restart() {
    this.samplePosition = 0;
    this.beatPosition = 0;
    this.lastStftSamplePosition = this.dspSamplePosition;
    this.lastStftBeatPosition = 0;
    this._hopDeltaBeats = 0;
    this.playing = true;
    this._justStarted = true;
    this._justRestarted = true;
    this.transportRevision++;
  }

  reset() {
    this.samplePosition = 0;
    this.beatPosition = 0;
    this.lastStftSamplePosition = this.dspSamplePosition;
    this.lastStftBeatPosition = 0;
    this._lastDeltaBeats = 0;
    this._hopDeltaBeats = 0;
    this._justRestarted = true;
    this.transportRevision++;
  }

  /**
   * Explicitly resynchronizes musical phase to the nearest or zero beat boundary.
   */
  resyncPhase(targetBeat = 0) {
    this.beatPosition = Number.isFinite(targetBeat) && targetBeat >= 0 ? targetBeat : 0;
    this.lastStftBeatPosition = this.beatPosition;
    this._hopDeltaBeats = 0;
    this._justRestarted = true;
    this.transportRevision++;
  }

  markStftBoundary() {
    this.lastStftSamplePosition = this.dspSamplePosition;
    this.lastStftBeatPosition = this.beatPosition;
    this._lastDeltaBeats = this._hopDeltaBeats;
    this._hopDeltaBeats = 0;
  }

  /**
   * Advances both continuous DSP clock and (if playing) musical transport clock
   * by an exact integer number of processed audio samples. Zero allocations.
   */
  advanceSamples(numSamples) {
    if (!Number.isFinite(numSamples) || numSamples <= 0) {
      this._lastDeltaSamples = 0;
      this._lastDeltaBeats = 0;
      return 0;
    }
    this.dspSamplePosition += numSamples;
    this._lastDeltaSamples = numSamples;

    if (this.playing) {
      const deltaBeats = (numSamples * this.bpm) / (this.sampleRate * 60.0);
      this.samplePosition += numSamples;
      this.beatPosition += deltaBeats;
      this._lastDeltaBeats = deltaBeats;
      this._hopDeltaBeats += deltaBeats;
      return deltaBeats;
    }

    this._lastDeltaBeats = 0;
    return 0;
  }

  consumeStartFlag() {
    const v = this._justStarted;
    this._justStarted = false;
    return v;
  }

  consumeRestartFlag() {
    const v = this._justRestarted;
    this._justRestarted = false;
    return v;
  }

  consumeStopFlag() {
    const v = this._justStopped;
    this._justStopped = false;
    return v;
  }

  getBeatsPerBar() {
    return this.timeSignatureNumerator * (4.0 / this.timeSignatureDenominator);
  }

  getBarPosition() {
    const bpb = this.getBeatsPerBar();
    return bpb > 0 ? this.beatPosition / bpb : 0;
  }

  getBeatInBar() {
    const bpb = this.getBeatsPerBar();
    return bpb > 0 ? this.beatPosition % bpb : 0;
  }

  getDspTimeSeconds() {
    return this.dspSamplePosition / this.sampleRate;
  }

  getMusicalTimeSeconds() {
    return this.samplePosition / this.sampleRate;
  }

  getSnapshot() {
    return {
      sampleRate: this.sampleRate,
      dspSamplePosition: this.dspSamplePosition,
      samplePosition: this.samplePosition,
      beatPosition: this.beatPosition,
      bpm: this.bpm,
      playing: this.playing,
      timeSignatureNumerator: this.timeSignatureNumerator,
      timeSignatureDenominator: this.timeSignatureDenominator,
      transportRevision: this.transportRevision,
    };
  }

  applyConfig(cfg = {}) {
    if (!cfg || typeof cfg !== 'object') return;
    if (cfg.bpm !== undefined) this.setBpm(cfg.bpm);
    if (cfg.timeSignatureNumerator !== undefined || cfg.timeSignatureDenominator !== undefined) {
      this.setTimeSignature(
        cfg.timeSignatureNumerator !== undefined ? cfg.timeSignatureNumerator : this.timeSignatureNumerator,
        cfg.timeSignatureDenominator !== undefined ? cfg.timeSignatureDenominator : this.timeSignatureDenominator
      );
    }
    if (typeof cfg.playing === 'boolean') {
      if (cfg.playing) this.start();
      else this.pause();
    }
  }
}

/**
 * Platform-independent Tap Tempo estimator (M6 Sec 19).
 * Accepts monotonic timestamps in milliseconds (from UI, MIDI, or sample clock).
 * Uses median filtering over recent valid intervals with automatic timeout reset.
 */
export class TapTempoEngine {
  constructor(options = {}) {
    this.minBpm = clamp(finiteOr(options.minBpm, TRANSPORT_MIN_BPM), 10, 100);
    this.maxBpm = clamp(finiteOr(options.maxBpm, TRANSPORT_MAX_BPM), 100, 600);
    this.timeoutMs = clamp(finiteOr(options.timeoutMs, 2500), 500, 10000);
    this.maxIntervals = clamp(Math.round(finiteOr(options.maxIntervals, 8)), 2, 16);
    this.smoothing = clamp(finiteOr(options.smoothing, 0.25), 0, 0.9);
    this.minIntervalMs = 60000.0 / this.maxBpm;
    this.maxIntervalMs = 60000.0 / this.minBpm;

    this._lastTapMs = null;
    this._intervals = [];
    this._estimatedBpm = null;
  }

  reset() {
    this._lastTapMs = null;
    this._intervals.length = 0;
  }

  /**
   * Registers a tap at monotonic timestamp `timestampMs`.
   * Returns `{ accepted, bpm, tapCount, timedOut, rejectedReason }`.
   */
  tap(timestampMs) {
    if (typeof timestampMs !== 'number' || !Number.isFinite(timestampMs)) {
      return { accepted: false, bpm: this._estimatedBpm, tapCount: this._intervals.length, timedOut: false, rejectedReason: 'non-finite' };
    }

    if (this._lastTapMs === null) {
      this._lastTapMs = timestampMs;
      this._intervals.length = 0;
      return { accepted: true, bpm: this._estimatedBpm, tapCount: 1, timedOut: false, rejectedReason: null };
    }

    const dt = timestampMs - this._lastTapMs;
    if (dt <= 0) {
      return { accepted: false, bpm: this._estimatedBpm, tapCount: this._intervals.length + 1, timedOut: false, rejectedReason: 'non-monotonic' };
    }

    if (dt > this.timeoutMs || dt > this.maxIntervalMs) {
      // Sequence timed out -> start fresh sequence from this tap
      this._lastTapMs = timestampMs;
      this._intervals.length = 0;
      return { accepted: true, bpm: this._estimatedBpm, tapCount: 1, timedOut: true, rejectedReason: null };
    }

    if (dt < this.minIntervalMs) {
      // Bounce / double-tap rejection without resetting the sequence
      return { accepted: false, bpm: this._estimatedBpm, tapCount: this._intervals.length + 1, timedOut: false, rejectedReason: 'too-fast' };
    }

    this._lastTapMs = timestampMs;
    this._intervals.push(dt);
    if (this._intervals.length > this.maxIntervals) {
      this._intervals.shift();
    }

    // Robust median interval estimation (resistant to single outlier taps)
    const sorted = this._intervals.slice().sort((a, b) => a - b);
    const mid = sorted.length >> 1;
    const medianMs = sorted.length % 2 === 1
      ? sorted[mid]
      : 0.5 * (sorted[mid - 1] + sorted[mid]);

    const rawBpm = clamp(60000.0 / medianMs, this.minBpm, this.maxBpm);
    if (this._estimatedBpm !== null && this._intervals.length >= 3 && this.smoothing > 0) {
      this._estimatedBpm = clamp(
        this._estimatedBpm * this.smoothing + rawBpm * (1.0 - this.smoothing),
        this.minBpm,
        this.maxBpm
      );
    } else {
      this._estimatedBpm = rawBpm;
    }

    return {
      accepted: true,
      bpm: this._estimatedBpm,
      tapCount: this._intervals.length + 1,
      timedOut: false,
      rejectedReason: null,
    };
  }

  getEstimatedBpm() {
    return this._estimatedBpm;
  }
}
