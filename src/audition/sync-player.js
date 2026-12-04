/**
 * Synchronized Multi-Candidate Audition Player (Web Audio API).
 *
 * Guarantees from M8.1 Part C:
 * - Single shared AudioContext, parallel AudioBufferSourceNodes started sample-synchronously
 * - Individual GainNodes with 12 ms microfade for click-free Dry / A / B / C switching
 * - Preserves playback position, Play/Pause state, loop toggle, and loop region
 * - Never permits duplicate simultaneous playback
 * - Applies STFT latency alignment ONLY when case alignmentPolicy === 'stftLatencyCompensated'
 * - LRU decoded buffer cache (max 3 cases in memory)
 */

import { computeActiveAudioMetrics, computeRmsMatchingGains } from './loudness.js';

const MICROFADE_SEC = 0.012;
const LRU_MAX_CASES = 3;

export class SyncAuditionPlayer {
  constructor(options = {}) {
    this.createAudioContext = options.createAudioContext || (() => {
      const Ctx = globalThis.AudioContext || globalThis.webkitAudioContext;
      if (!Ctx) throw new Error('Web Audio API AudioContext is unavailable in this environment');
      return new Ctx();
    });
    this.fetchArrayBuffer = options.fetchArrayBuffer || (async (url) => {
      const resp = await fetch(url, { cache: 'no-store' });
      if (!resp.ok) throw new Error(`HTTP ${resp.status} loading ${url}`);
      return resp.arrayBuffer();
    });
    this.onStateChange = options.onStateChange || (() => {});
    this.onTimeUpdate = options.onTimeUpdate || (() => {});

    this.ctx = null;
    this.masterGain = null;
    this.trackGains = new Map();
    this.activeSourceNodes = new Map();

    this.caseCache = new Map(); // caseId -> decoded bundle
    this.currentCase = null;
    this.currentBundle = null; // { tracks: Map<id, { buffer, metrics, latencyOffsetSec }>, durationSec, rmsMatch }
    this.loadGen = 0;

    this.activeTrackId = null;
    this.isPlaying = false;
    this.isLooping = true;
    this.loopStartSec = 0;
    this.loopEndSec = 2.0;
    this.durationSec = 2.0;
    this.playOffsetSec = 0;
    this.playStartCtxTime = 0;

    this.masterVolume = 0.85;
    this.loudnessMatchEnabled = false;
    this.sequentialEnabled = false;
    this.sequentialIntervalSec = 4.0;
    this._seqTimerId = null;
    this._rafId = null;
  }

  _ensureContext() {
    if (!this.ctx) {
      this.ctx = this.createAudioContext();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.masterVolume;
      this.masterGain.connect(this.ctx.destination);
    }
    return this.ctx;
  }

  _ensureTrackGain(trackId) {
    const ctx = this._ensureContext();
    if (!this.trackGains.has(trackId)) {
      const g = ctx.createGain();
      g.gain.value = 0;
      g.connect(this.masterGain);
      this.trackGains.set(trackId, g);
    }
    return this.trackGains.get(trackId);
  }

  _stopSourceNodes() {
    for (const node of this.activeSourceNodes.values()) {
      try {
        node.stop();
      } catch {
        // already stopped
      }
      try {
        node.disconnect();
      } catch {
        // already disconnected
      }
    }
    this.activeSourceNodes.clear();
  }

  _stopLoopRaf() {
    if (this._rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }
  }

  _stopSequentialTimer() {
    if (this._seqTimerId !== null) {
      clearInterval(this._seqTimerId);
      this._seqTimerId = null;
    }
  }

  _startSequentialTimer() {
    this._stopSequentialTimer();
    if (!this.sequentialEnabled || !this.isPlaying || !this.currentBundle) return;
    const candidateIds = Array.from(this.currentBundle.tracks.keys()).filter((id) => id !== 'dry');
    if (candidateIds.length < 2) return;
    this._seqTimerId = setInterval(() => {
      if (!this.isPlaying || !this.currentBundle) return;
      const idx = candidateIds.indexOf(this.activeTrackId);
      const next = candidateIds[(idx + 1) % candidateIds.length];
      this.setActiveTrack(next);
    }, Math.max(1000, this.sequentialIntervalSec * 1000));
  }

  _touchLru(caseId, bundle) {
    if (this.caseCache.has(caseId)) {
      this.caseCache.delete(caseId);
    }
    this.caseCache.set(caseId, bundle);
    while (this.caseCache.size > LRU_MAX_CASES) {
      const oldestKey = this.caseCache.keys().next().value;
      this.caseCache.delete(oldestKey);
    }
  }

  getCachedCaseIds() {
    return Array.from(this.caseCache.keys());
  }

  /**
   * Computes alignment offset in seconds for a wet track based on case alignmentPolicy.
   * @param {any} caseObj
   * @param {number} sampleRate
   * @param {{stft?: {fftSize?: number, sampleRate?: number}, metrics?: {latencyMs?: number, latencySamples?: number}} | null} [candidate]
   */
  computeAlignmentOffsetSec(caseObj, sampleRate, candidate = null) {
    if (!caseObj || caseObj.alignmentPolicy !== 'stftLatencyCompensated') {
      return 0;
    }
    const latencyMs = candidate?.metrics?.latencyMs;
    if (Number.isFinite(latencyMs) && latencyMs >= 0) return latencyMs / 1000;
    const stft = { ...caseObj.stft, ...candidate?.stft };
    const latencySamples = candidate?.metrics?.latencySamples ?? Math.max(0, (stft.fftSize || 2048) - 1);
    // decodeAudioData may resample; latency belongs to the original render rate.
    return latencySamples / Math.max(8000, stft.sampleRate || sampleRate || 48000);
  }

  /**
   * Loads a case from manifest URLs (cached up to 3 cases via LRU).
   */
  async loadCaseFromUrls(caseObj, assetBasePrefix = './') {
    const gen = ++this.loadGen;
    const wasPlaying = this.isPlaying;
    this.pause();

    this.currentCase = caseObj;
    this.currentBundle = null;
    this.onStateChange(this.getSnapshot());
    const cached = this.caseCache.get(caseObj.caseId);
    if (cached) {
      this._touchLru(caseObj.caseId, cached);
      this._applyLoadedBundle(caseObj, cached, wasPlaying);
      return cached;
    }

    const ctx = this._ensureContext();
    const prefix = assetBasePrefix.endsWith('/') ? assetBasePrefix : `${assetBasePrefix}/`;
    const normalizeUrl = (rel) => `${prefix}${String(rel).replace(/^\.\//, '').replace(/^\/+/, '')}`;

    const trackSpecs = [
      { id: 'dry', url: normalizeUrl(caseObj.dryAudioPath) },
      ...caseObj.candidates.map((c) => ({ id: c.id, url: normalizeUrl(c.audioPath) })),
    ];

    const decodedList = await Promise.all(
      trackSpecs.map(async (spec) => {
        const ab = await this.fetchArrayBuffer(spec.url);
        const audioBuffer = await ctx.decodeAudioData(ab);
        return { id: spec.id, audioBuffer };
      })
    );

    if (gen !== this.loadGen) return null; // superseded by newer selection

    const bundle = this._buildBundle(caseObj, decodedList);
    this._touchLru(caseObj.caseId, bundle);
    this._applyLoadedBundle(caseObj, bundle, wasPlaying);
    return bundle;
  }

  /**
   * Loads pre-decoded AudioBuffers directly (used by Custom Audio offline worker renders).
   */
  loadDecodedBundle(caseObj, decodedEntries) {
    this.loadGen++;
    const wasPlaying = this.isPlaying;
    this.pause();
    this.currentCase = caseObj;
    const bundle = this._buildBundle(caseObj, decodedEntries);
    this._touchLru(caseObj.caseId, bundle);
    this._applyLoadedBundle(caseObj, bundle, wasPlaying);
    return bundle;
  }

  _buildBundle(caseObj, decodedList) {
    const tracks = new Map();
    const metricTracks = [];
    let minDur = Infinity;

    for (const item of decodedList) {
      const buf = item.audioBuffer;
      const sr = buf.sampleRate || 48000;
      const left = buf.getChannelData(0);
      const right = buf.numberOfChannels > 1 ? buf.getChannelData(1) : left;
      const metrics = computeActiveAudioMetrics(left, right, sr);
      const candidate = caseObj.candidates.find(c => c.id === item.id);
      const offsetSec = item.id === 'dry' ? 0 : this.computeAlignmentOffsetSec(caseObj, sr, candidate);
      const effectiveDur = Math.max(0.1, buf.duration - offsetSec);
      if (effectiveDur < minDur) minDur = effectiveDur;
      tracks.set(item.id, { id: item.id, buffer: buf, metrics, latencyOffsetSec: offsetSec });
      metricTracks.push({ id: item.id, left, right, sampleRate: sr, metrics });
    }

    const rmsMatch = computeRmsMatchingGains(metricTracks);
    return {
      caseId: caseObj.caseId,
      tracks,
      durationSec: Number.isFinite(minDur) ? minDur : 2.0,
      rmsMatch,
    };
  }

  _applyLoadedBundle(caseObj, bundle, autoResume = false) {
    this.currentBundle = bundle;
    this.durationSec = bundle.durationSec;
    this.loopStartSec = 0;
    this.loopEndSec = bundle.durationSec;
    this.playOffsetSec = 0;

    // Ensure active track exists in bundle; default to first candidate on initial load or case change
    if (!this.activeTrackId || !bundle.tracks.has(this.activeTrackId)) {
      this.activeTrackId = caseObj.candidates[0]?.id || 'dry';
    }

    for (const id of bundle.tracks.keys()) {
      this._ensureTrackGain(id);
    }
    this._updateAllTrackGains(true);
    this.onStateChange(this.getSnapshot());
    if (autoResume) {
      this.play();
    }
  }

  getTrackTrimGain(trackId) {
    if (!this.loudnessMatchEnabled || !this.currentBundle?.rmsMatch?.tracks?.[trackId]) {
      return 1.0;
    }
    return this.currentBundle.rmsMatch.tracks[trackId].gainLinear;
  }

  _updateAllTrackGains(immediate = false) {
    if (!this.ctx || !this.currentBundle) return;
    const now = this.ctx.currentTime;
    for (const [id, gNode] of this.trackGains.entries()) {
      const target = this.currentBundle.tracks.has(id) && id === this.activeTrackId
        ? this.getTrackTrimGain(id)
        : 0;
      if (immediate) {
        gNode.gain.cancelScheduledValues?.(now);
        gNode.gain.setValueAtTime(target, now);
      } else {
        gNode.gain.setTargetAtTime(target, now, MICROFADE_SEC / 3);
      }
    }
  }

  getCurrentPositionSec() {
    if (!this.isPlaying || !this.ctx) {
      return this.playOffsetSec;
    }
    const elapsed = Math.max(0, this.ctx.currentTime - this.playStartCtxTime);
    const span = Math.max(0.05, this.loopEndSec - this.loopStartSec);
    if (this.isLooping) {
      const rel = this.playOffsetSec - this.loopStartSec + elapsed;
      const wrapped = ((rel % span) + span) % span;
      return this.loopStartSec + wrapped;
    }
    const pos = this.playOffsetSec + elapsed;
    if (pos >= this.durationSec) {
      return this.durationSec;
    }
    return pos;
  }

  async play() {
    if (!this.currentBundle || this.currentBundle.tracks.size === 0) return false;
    const ctx = this._ensureContext();
    if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
      await ctx.resume();
    }

    // Strictly tear down any previous source nodes before starting new ones
    this._stopSourceNodes();
    this._stopLoopRaf();

    if (this.playOffsetSec >= this.durationSec - 0.01) {
      this.playOffsetSec = this.loopStartSec;
    }

    const startTime = ctx.currentTime + 0.02;
    this.playStartCtxTime = startTime;
    const basePos = Math.max(0, Math.min(this.durationSec - 0.01, this.playOffsetSec));

    for (const [id, track] of this.currentBundle.tracks.entries()) {
      const src = ctx.createBufferSource();
      src.buffer = track.buffer;
      src.loop = this.isLooping;
      const off = track.latencyOffsetSec;
      src.loopStart = Math.max(0, this.loopStartSec + off);
      src.loopEnd = Math.min(track.buffer.duration, this.loopEndSec + off);
      const gainNode = this._ensureTrackGain(id);
      src.connect(gainNode);
      const startOffset = Math.max(0, Math.min(track.buffer.duration - 0.005, basePos + off));
      src.start(startTime, startOffset);
      this.activeSourceNodes.set(id, src);
    }

    this.isPlaying = true;
    this._updateAllTrackGains(true);
    this._startSequentialTimer();
    this._scheduleTimeRaf();
    this.onStateChange(this.getSnapshot());
    return true;
  }

  pause() {
    if (!this.isPlaying) return;
    this.playOffsetSec = this.getCurrentPositionSec();
    this.isPlaying = false;
    this._stopSourceNodes();
    this._stopLoopRaf();
    this._stopSequentialTimer();
    this.onStateChange(this.getSnapshot());
  }

  stop() {
    this.isPlaying = false;
    this.playOffsetSec = this.loopStartSec;
    this._stopSourceNodes();
    this._stopLoopRaf();
    this._stopSequentialTimer();
    this.onTimeUpdate(this.playOffsetSec, this.durationSec);
    this.onStateChange(this.getSnapshot());
  }

  togglePlay() {
    if (this.isPlaying) {
      this.pause();
      return false;
    }
    this.play();
    return true;
  }

  seekTo(targetSec) {
    const clamped = Math.max(0, Math.min(this.durationSec - 0.01, targetSec));
    this.playOffsetSec = clamped;
    this.onTimeUpdate(clamped, this.durationSec);
    if (this.isPlaying) {
      this.play();
    } else {
      this.onStateChange(this.getSnapshot());
    }
  }

  setLooping(enabled) {
    const next = Boolean(enabled);
    if (next === this.isLooping) return;
    const pos = this.getCurrentPositionSec();
    const now = this.ctx?.currentTime ?? 0;
    this.isLooping = next;
    // A position outside the selected loop must start inside it, otherwise
    // the clock would wrap while AudioBufferSourceNode still plays outside.
    if (next && (pos < this.loopStartSec || pos >= this.loopEndSec)) {
      this.playOffsetSec = this.loopStartSec;
      if (this.isPlaying) this.play();
      else this.onStateChange(this.getSnapshot());
      return;
    }
    for (const [id, src] of this.activeSourceNodes.entries()) {
      src.loop = this.isLooping;
      const track = this.currentBundle?.tracks.get(id);
      if (track) {
        src.loopStart = Math.max(0, this.loopStartSec + track.latencyOffsetSec);
        src.loopEnd = Math.min(track.buffer.duration, this.loopEndSec + track.latencyOffsetSec);
      }
    }
    this.playOffsetSec = pos;
    if (this.isPlaying) this.playStartCtxTime = Math.max(now, this.playStartCtxTime);
    this.onStateChange(this.getSnapshot());
  }

  setLoopRegion(startSec, endSec) {
    const pos = this.getCurrentPositionSec();
    const s = Math.max(0, Math.min(this.durationSec - 0.1, startSec));
    const e = Math.max(s + 0.1, Math.min(this.durationSec, endSec));
    this.loopStartSec = s;
    this.loopEndSec = e;
    if (this.isPlaying) {
      this.playOffsetSec = Math.max(s, Math.min(e - 0.01, pos));
      this.play();
    } else {
      this.onStateChange(this.getSnapshot());
    }
  }

  /**
   * Switches active candidate/dry instantly via microfaded gain, preserving position & play state.
   */
  setActiveTrack(trackId) {
    if (!this.currentBundle || !this.currentBundle.tracks.has(trackId)) return false;
    if (this.activeTrackId === trackId) return true;
    this.activeTrackId = trackId;
    this._updateAllTrackGains(false);
    this.onStateChange(this.getSnapshot());
    return true;
  }

  setLoudnessMatching(enabled) {
    this.loudnessMatchEnabled = Boolean(enabled);
    this._updateAllTrackGains(false);
    this.onStateChange(this.getSnapshot());
  }

  setMasterVolume(vol) {
    this.masterVolume = Math.max(0, Math.min(1, vol));
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.masterVolume, this.ctx.currentTime, 0.015);
    }
  }

  setSequentialMode(enabled, intervalSec = 4.0) {
    this.sequentialEnabled = Boolean(enabled);
    this.sequentialIntervalSec = Math.max(1.0, intervalSec);
    if (this.sequentialEnabled && this.isPlaying) {
      this._startSequentialTimer();
    } else {
      this._stopSequentialTimer();
    }
    this.onStateChange(this.getSnapshot());
  }

  _scheduleTimeRaf() {
    if (typeof requestAnimationFrame !== 'function') return;
    const tick = () => {
      if (!this.isPlaying) return;
      const pos = this.getCurrentPositionSec();
      this.onTimeUpdate(pos, this.durationSec);
      if (!this.isLooping && pos >= this.durationSec - 0.005) {
        this.stop();
        return;
      }
      this._rafId = requestAnimationFrame(tick);
    };
    this._rafId = requestAnimationFrame(tick);
  }

  getSnapshot() {
    return {
      caseId: this.currentCase?.caseId || null,
      activeTrackId: this.activeTrackId,
      isPlaying: this.isPlaying,
      isLooping: this.isLooping,
      positionSec: this.getCurrentPositionSec(),
      durationSec: this.durationSec,
      loopStartSec: this.loopStartSec,
      loopEndSec: this.loopEndSec,
      loudnessMatchEnabled: this.loudnessMatchEnabled,
      sequentialEnabled: this.sequentialEnabled,
      activeNodeCount: this.activeSourceNodes.size,
      rmsMatch: this.currentBundle?.rmsMatch || null,
      alignmentPolicy: this.currentCase?.alignmentPolicy || null,
      alignmentOffsetSec: this.currentBundle?.tracks.get(this.activeTrackId)?.latencyOffsetSec || 0,
    };
  }
}
