/**
 * Web Audio Engine for Spectral Lab
 * Manages AudioContext, Blob-loaded AudioWorkletNode, and all 3 audio sources:
 * 1. Internal Generator (Synth Pad/Arp, Percussion Loop, Pink Noise)
 * 2. Local Audio File Player (Play/Pause with resume offset, Loop)
 * 3. Live Microphone / Interface Input (echoCancellation/noiseSuppression/autoGainControl OFF)
 */

import { createWorkletBlobUrl } from '../dsp/worklet-loader.js';

export class SpectralAudioEngine {
  constructor(callbacks = {}) {
    this.callbacks = callbacks;
    this.ctx = null;
    this.workletNode = null;
    this.inputGainNode = null;
    this.sidechainGainNode = null;
    this.masterGainNode = null;
    this.isRunning = false;

    // Source state (Main Channel A)
    this.sourceType = 'internal'; // 'internal' | 'file' | 'mic'
    this.internalMode = 'synth'; // 'synth' | 'perc' | 'pink'
    this.inputGain = 1.0;
    this.micGain = 1.0;

    // Sidechain B state (Carrier / Modulator B)
    this.sidechainSourceType = 'synth'; // 'synth' | 'file' | 'noise'
    this.sidechainGain = 1.0;

    // Polyphonic Vocoder Synth state (up to 8 voices)
    this.vocSynthBus = null;
    this.vocSynthShelf = null;
    this.vocoderWave = 'sawtooth'; // 'sawtooth' | 'square' | 'supersaw'
    this.vocoderHold = false;
    this.midiSustainDown = false;
    this.activeVoices = new Map(); // midiNote -> { oscs, gainNode, startedAt, releaseTimer }
    this.heldKeys = new Set();
    this.latchedKeys = new Set();
    this.chordReleaseTimer = null;

    // Web MIDI state
    this.midiAccess = null;

    // Sidechain File B player state
    this.scFileBuffer = null;
    this.scFileName = '';
    this.scFileSourceNode = null;
    this.scFileLoop = true;
    this.scFilePlaying = false;
    this.scFileStartTime = 0;
    this.scFileOffset = 0;

    // Sidechain Pink Noise node
    this.scNoiseNode = null;

    // Internal generator nodes/timers
    this.genGain = null;
    this.genTimer = null;
    this.genNodes = [];
    this.synthFilter = null;
    this.synthLfo = null;
    this.synthStep = 0;
    this.percStep = 0;
    this.nextNoteTime = 0;
    this.pinkBuffer = null;
    this.noiseBuffer = null;

    // File player state
    this.fileBuffer = null;
    this.fileName = '';
    this.fileSourceNode = null;
    this.fileLoop = true;
    this.filePlaying = false;
    this.fileStartTime = 0;
    this.fileOffset = 0;

    // Mic state
    this.micStream = null;
    this.micSourceNode = null;
    this.micGainNode = null;

    // Anti-click transactional STFT reconfiguration tracking (M1.8)
    this.masterNominalGain = 0.85;
    this.requestedConfig = { fftSize: 2048, overlap: 4, windowType: 'hann' };
    this.effectiveConfig = { fftSize: 2048, overlap: 4, windowType: 'hann' };
    this.currentStftSig = { fftSize: 2048, overlap: 4, windowType: 'hann' };
    this.reconfigTxCounter = 0;
    this.activeTxId = 0;
    this.pendingReconfigTimer = null;
    this.fadeRestoreTimer = null;
    this.awaitingReconfigFadeIn = false;
    this.queuedReconfigBuilder = null;

    // Lifecycle & async race protection generation counters (M1.9)
    this.lifecycleGen = 0;
    this.startInFlightPromise = null;
    this.micGen = 0;
    this.fileDecodeGen = 0;
    this.scFileDecodeGen = 0;

    // Coalesced high-rate parameter update queue (M1.9)
    this.pendingParamUpdates = new Map(); // `${moduleId}:${key}` -> { moduleId, key, value }
    this.pendingDryWet = null;
    this.paramFlushScheduled = false;
    this.paramFlushHandle = null;

    // Direct output recorder state
    this.recordDestNode = null;
    this.mediaRecorder = null;
    this.recordedChunks = [];
    this.isRecording = false;
    this.recordStartTime = 0;
    this.recordMimeType = '';
    this.recordStopResolver = null;

    // Pending initial DSP state
    this.lastState = null;
  }

  async _cleanupFailedContext(ctxToClose) {
    this.workletNode = null;
    this.inputGainNode = null;
    this.sidechainGainNode = null;
    this.vocSynthBus = null;
    this.vocSynthShelf = null;
    this.masterGainNode = null;
    this.recordDestNode = null;
    if (this.ctx === ctxToClose) {
      this.ctx = null;
    }
    if (ctxToClose) {
      try {
        await ctxToClose.close();
      } catch {
        // ignore close errors
      }
    }
  }

  async start(initialState) {
    this.lastState = initialState;

    // Coalesce concurrent start() calls cleanly (M1.9)
    if (this.startInFlightPromise) {
      return this.startInFlightPromise;
    }

    const myGen = ++this.lifecycleGen;

    const runStart = async () => {
      if (this.isRunning && this.ctx) {
        if (this.ctx.state === 'suspended') {
          await this.ctx.resume();
        }
        return;
      }

      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) {
        throw new Error('Web Audio API não é suportada neste navegador.');
      }

      if (!this.ctx) {
        const freshCtx = new AudioCtx({ latencyHint: 'interactive' });
        this.ctx = freshCtx;
        const blobUrl = createWorkletBlobUrl();
        try {
          try {
            await freshCtx.audioWorklet.addModule(blobUrl);
          } finally {
            URL.revokeObjectURL(blobUrl);
          }

          // Abort cleanly if stop() was called during async addModule()
          if (myGen !== this.lifecycleGen) {
            await this._cleanupFailedContext(freshCtx);
            return;
          }

          this.inputGainNode = freshCtx.createGain();
          this.inputGainNode.gain.value = this.inputGain;

          this.sidechainGainNode = freshCtx.createGain();
          this.sidechainGainNode.gain.value = this.sidechainGain;

          // Polyphonic Vocoder Synth bus -> +4 dB high-shelf at 2500 Hz -> sidechainGainNode
          this.vocSynthBus = freshCtx.createGain();
          this.vocSynthBus.gain.value = 0.72;
          this.vocSynthShelf = freshCtx.createBiquadFilter();
          this.vocSynthShelf.type = 'highshelf';
          this.vocSynthShelf.frequency.value = 2500;
          this.vocSynthShelf.gain.value = 4.0;
          this.vocSynthBus.connect(this.vocSynthShelf);
          this.vocSynthShelf.connect(this.sidechainGainNode);

          this.workletNode = new AudioWorkletNode(freshCtx, 'spectral-lab-processor', {
            numberOfInputs: 2,
            numberOfOutputs: 1,
            outputChannelCount: [2],
            channelCount: 2,
            channelCountMode: 'explicit',
            processorOptions: {
              initialConfig: initialState ? initialState.global : {},
            },
          });

          this.workletNode.onprocessorerror = (event) => {
            this.restoreMasterGainSafe();
            this.clearReconfigTimers();
            const errMsg =
              (event && event.message) ||
              'Erro interno no AudioWorklet DSP. Tente reiniciar o motor de áudio.';
            if (this.callbacks.onProcessorError) {
              this.callbacks.onProcessorError(errMsg);
            }
          };

          this.workletNode.port.onmessage = (event) => {
            const msg = event && event.data;
            if (!msg) return;
            if (msg.type === 'spectrum' && this.callbacks.onSpectrum) {
              this.callbacks.onSpectrum(msg);
            } else if (msg.type === 'configured') {
              this.handleWorkletConfigured(msg);
            }
          };

          this.masterGainNode = freshCtx.createGain();
          this.masterGainNode.gain.value = this.masterNominalGain;

          this.inputGainNode.connect(this.workletNode, 0, 0);
          this.sidechainGainNode.connect(this.workletNode, 0, 1);
          this.workletNode.connect(this.masterGainNode);
          this.masterGainNode.connect(freshCtx.destination);

          if (initialState && initialState.global) {
            const initSig = {
              fftSize: initialState.global.fftSize || 2048,
              overlap: initialState.global.overlap || 4,
              windowType: initialState.global.windowType || 'hann',
            };
            this.requestedConfig = { ...initSig };
            this.effectiveConfig = { ...initSig };
            this.currentStftSig = { ...initSig };
          }

          if (initialState) {
            const txId = ++this.reconfigTxCounter;
            this.activeTxId = txId;
            this.workletNode.port.postMessage({
              type: 'fullState',
              transactionId: txId,
              state: initialState,
              statePolicy: 'RESET',
            });
          }
        } catch (err) {
          await this._cleanupFailedContext(freshCtx);
          throw err;
        }
      } else {
        // Resuming after stop(): reset transport/temporal DSP state cleanly (M1.4)
        this.resetWorkletState('transport');
      }

      if (myGen !== this.lifecycleGen || !this.ctx) return;

      if (this.ctx.state === 'suspended') {
        await this.ctx.resume();
      }

      if (myGen !== this.lifecycleGen) {
        if (this.ctx && this.ctx.state === 'running') {
          await this.ctx.suspend();
        }
        return;
      }

      this.isRunning = true;
      await this.activateCurrentSource();
      if (myGen !== this.lifecycleGen || !this.isRunning) return;
      this.activateSidechainSource();
    };

    const promise = runStart();
    this.startInFlightPromise = promise;
    try {
      await promise;
    } finally {
      if (this.startInFlightPromise === promise) {
        this.startInFlightPromise = null;
      }
    }
  }

  async stop() {
    this.lifecycleGen++;
    if (this.isRecording) {
      await this.stopRecording();
    }

    this.isRunning = false;
    this.flushPendingParams();
    this.clearReconfigTimers();
    this.stopInternalGenerator();
    this.stopFileSource(true);
    this.stopMic();
    this.vocoderAllNotesOff();
    this.stopSidechainFileSource(true);
    this.stopSidechainNoise();

    this.resetWorkletState('transport');
    this.restoreMasterGainSafe();

    if (this.ctx && this.ctx.state === 'running') {
      await this.ctx.suspend();
    }
  }

  getSampleRate() {
    return this.ctx ? this.ctx.sampleRate : 48000;
  }

  restoreMasterGainSafe() {
    if (!this.ctx || !this.masterGainNode) return;
    const now = this.ctx.currentTime;
    this.masterGainNode.gain.cancelScheduledValues(now);
    this.masterGainNode.gain.setValueAtTime(this.masterNominalGain, now);
  }

  clearReconfigTimers() {
    if (this.pendingReconfigTimer !== null) {
      window.clearTimeout(this.pendingReconfigTimer);
      this.pendingReconfigTimer = null;
    }
    if (this.fadeRestoreTimer !== null) {
      window.clearTimeout(this.fadeRestoreTimer);
      this.fadeRestoreTimer = null;
    }
    this.awaitingReconfigFadeIn = false;
    this.queuedReconfigBuilder = null;
  }

  handleWorkletConfigured(msg) {
    const txId = typeof msg.transactionId === 'number' ? msg.transactionId : 0;

    // Ignore stale transaction confirmations when a newer transaction is active (M1.8)
    if (txId > 0 && this.activeTxId > 0 && txId < this.activeTxId) {
      return;
    }

    const cfg = msg.config || {
      fftSize: msg.fftSize,
      overlap: msg.overlap,
      windowType: msg.windowType,
    };
    if (cfg.fftSize && cfg.overlap && cfg.windowType) {
      this.effectiveConfig = {
        fftSize: cfg.fftSize,
        overlap: cfg.overlap,
        windowType: cfg.windowType,
      };
      this.currentStftSig = { ...this.effectiveConfig };
    }

    // If a newer coalesced reconfiguration was queued while waiting, dispatch it immediately
    if (this.queuedReconfigBuilder) {
      const nextBuilder = this.queuedReconfigBuilder;
      this.queuedReconfigBuilder = null;
      this._dispatchTransactionalMessage(nextBuilder);
      return;
    }

    this.fadeInMasterAfterReconfig(txId);
    if (this.callbacks.onConfigured) {
      this.callbacks.onConfigured(msg);
    }
  }

  fadeInMasterAfterReconfig(txId = 0) {
    if (txId > 0 && this.activeTxId > 0 && txId < this.activeTxId) return;
    if (!this.awaitingReconfigFadeIn) return;
    this.awaitingReconfigFadeIn = false;
    if (this.fadeRestoreTimer !== null) {
      window.clearTimeout(this.fadeRestoreTimer);
      this.fadeRestoreTimer = null;
    }
    if (!this.ctx || !this.masterGainNode) return;
    const now = this.ctx.currentTime;
    this.masterGainNode.gain.cancelScheduledValues(now);
    const current = Math.max(0.0001, this.masterGainNode.gain.value);
    this.masterGainNode.gain.setValueAtTime(current, now);
    this.masterGainNode.gain.linearRampToValueAtTime(this.masterNominalGain, now + 0.015);
  }

  _dispatchTransactionalMessage(buildMessageFn) {
    if (!this.workletNode) {
      this.restoreMasterGainSafe();
      return;
    }
    this.flushPendingParams();
    const txId = ++this.reconfigTxCounter;
    this.activeTxId = txId;
    const payload = buildMessageFn(txId);
    this.workletNode.port.postMessage(payload);

    if (this.fadeRestoreTimer !== null) {
      window.clearTimeout(this.fadeRestoreTimer);
    }
    // Guaranteed master gain restoration safety fallback (M1.8)
    this.fadeRestoreTimer = window.setTimeout(() => {
      this.fadeRestoreTimer = null;
      if (this.activeTxId === txId) {
        this.fadeInMasterAfterReconfig(txId);
      }
    }, 250);
  }

  scheduleMasterFadeForReconfig(buildMessageFn) {
    if (!this.workletNode) return;

    // If audio context is not actively running, apply immediately with gain restored
    if (!this.ctx || !this.masterGainNode || this.ctx.state !== 'running') {
      this.clearReconfigTimers();
      this.restoreMasterGainSafe();
      this.flushPendingParams();
      const txId = ++this.reconfigTxCounter;
      this.activeTxId = txId;
      this.workletNode.port.postMessage(buildMessageFn(txId));
      return;
    }

    // Coalesce rapid STFT / preset reconfiguration requests (M1.8)
    if (this.pendingReconfigTimer !== null) {
      this.queuedReconfigBuilder = buildMessageFn;
      return;
    }
    if (this.awaitingReconfigFadeIn) {
      // Master is already faded down awaiting prior tx; supersede & dispatch latest immediately
      this.queuedReconfigBuilder = null;
      this._dispatchTransactionalMessage(buildMessageFn);
      return;
    }

    const now = this.ctx.currentTime;
    this.masterGainNode.gain.cancelScheduledValues(now);
    const current = Math.max(0.0001, this.masterGainNode.gain.value);
    this.masterGainNode.gain.setValueAtTime(current, now);
    this.masterGainNode.gain.linearRampToValueAtTime(0.0001, now + 0.01);

    this.awaitingReconfigFadeIn = true;
    this.queuedReconfigBuilder = buildMessageFn;
    this.pendingReconfigTimer = window.setTimeout(() => {
      this.pendingReconfigTimer = null;
      const latestBuilder = this.queuedReconfigBuilder;
      this.queuedReconfigBuilder = null;
      if (latestBuilder) {
        this._dispatchTransactionalMessage(latestBuilder);
      } else {
        this.fadeInMasterAfterReconfig();
      }
    }, 11);
  }

  // --- Coalesced Worklet Messaging (M1.9) ---

  _scheduleParamFlush() {
    if (this.paramFlushScheduled) return;
    this.paramFlushScheduled = true;
    const flush = () => {
      this.paramFlushScheduled = false;
      this.paramFlushHandle = null;
      this.flushPendingParams();
    };
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      this.paramFlushHandle = window.requestAnimationFrame(flush);
    } else {
      this.paramFlushHandle = setTimeout(flush, 16);
    }
  }

  flushPendingParams() {
    if (this.paramFlushScheduled && this.paramFlushHandle !== null) {
      if (typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(this.paramFlushHandle);
      } else {
        clearTimeout(this.paramFlushHandle);
      }
      this.paramFlushScheduled = false;
      this.paramFlushHandle = null;
    }

    const hasParams = this.pendingParamUpdates.size > 0;
    const hasDryWet = this.pendingDryWet !== null;
    if (!hasParams && !hasDryWet) return;

    const updates = hasParams ? Array.from(this.pendingParamUpdates.values()) : [];
    const dryWet = this.pendingDryWet;
    this.pendingParamUpdates.clear();
    this.pendingDryWet = null;

    if (!this.workletNode) return;
    const msg = { type: 'batchParams', updates };
    if (dryWet !== null) {
      msg.dryWet = dryWet;
    }
    this.workletNode.port.postMessage(msg);
  }

  resetWorkletState(scope = 'all', moduleId = null, policy = 'RESET') {
    if (!this.workletNode) return;
    this.flushPendingParams();
    this.workletNode.port.postMessage({
      type: 'resetState',
      scope,
      moduleId,
      policy,
    });
  }

  configureStft(fftSize, overlap, windowType) {
    this.requestedConfig = { fftSize, overlap, windowType };
    this.currentStftSig = { fftSize, overlap, windowType };
    if (!this.workletNode) return;
    this.scheduleMasterFadeForReconfig((txId) => ({
      type: 'configure',
      transactionId: txId,
      config: { fftSize, overlap, windowType },
      fftSize,
      overlap,
      windowType,
      resetState: true,
    }));
  }

  setDryWet(value) {
    if (!this.workletNode) return;
    this.pendingDryWet = value;
    this._scheduleParamFlush();
  }

  setChainOrder(order) {
    if (!this.workletNode) return;
    this.flushPendingParams();
    this.workletNode.port.postMessage({
      type: 'chainOrder',
      order,
    });
  }

  setModuleParam(moduleId, key, value) {
    if (!this.workletNode) return;
    // Coalesce high-rate updates preserving final value per (moduleId, key) (M1.9)
    const clonedValue = Array.isArray(value) ? value.slice() : value;
    this.pendingParamUpdates.set(`${moduleId}:${key}`, {
      moduleId,
      key,
      value: clonedValue,
    });
    this._scheduleParamFlush();
  }

  applyFullState(state, statePolicy = 'RESET') {
    this.lastState = state;
    if (!this.workletNode) return;

    const g = (state && state.global) || {};
    const nextFft = g.fftSize || this.effectiveConfig.fftSize;
    const nextOverlap = g.overlap || this.effectiveConfig.overlap;
    const nextWindow = g.windowType || this.effectiveConfig.windowType;

    const willReconfigure =
      nextFft !== this.effectiveConfig.fftSize ||
      nextOverlap !== this.effectiveConfig.overlap ||
      nextWindow !== this.effectiveConfig.windowType ||
      nextFft !== this.requestedConfig.fftSize ||
      nextOverlap !== this.requestedConfig.overlap ||
      nextWindow !== this.requestedConfig.windowType;

    this.requestedConfig = {
      fftSize: nextFft,
      overlap: nextOverlap,
      windowType: nextWindow,
    };
    this.currentStftSig = { ...this.requestedConfig };

    // Drop stale pending slider updates superseded by fullState
    this.pendingParamUpdates.clear();
    this.pendingDryWet = null;

    if (willReconfigure) {
      this.scheduleMasterFadeForReconfig((txId) => ({
        type: 'fullState',
        transactionId: txId,
        state,
        statePolicy,
      }));
    } else {
      const txId = ++this.reconfigTxCounter;
      this.activeTxId = txId;
      this.workletNode.port.postMessage({
        type: 'fullState',
        transactionId: txId,
        state,
        statePolicy,
      });
    }
  }

  setInputGain(gain) {
    this.inputGain = Math.max(0, Math.min(2, gain));
    if (this.inputGainNode && this.ctx) {
      this.inputGainNode.gain.setTargetAtTime(this.inputGain, this.ctx.currentTime, 0.015);
    }
  }

  setMicGain(gain) {
    this.micGain = Math.max(0, Math.min(2.5, gain));
    if (this.micGainNode && this.ctx) {
      this.micGainNode.gain.setTargetAtTime(this.micGain, this.ctx.currentTime, 0.015);
    }
  }

  // --- Source switching ---

  async setSourceType(type) {
    if (!['internal', 'file', 'mic'].includes(type)) return;
    const changed = this.sourceType !== type;
    if (changed && this.sourceType === 'file' && this.filePlaying && this.ctx && this.fileBuffer) {
      // Preserve file playback position when switching away from File A (M1.9)
      const elapsed = this.ctx.currentTime - this.fileStartTime;
      const dur = this.fileBuffer.duration;
      this.fileOffset = this.fileLoop
        ? (this.fileOffset + elapsed) % dur
        : Math.min(dur, this.fileOffset + elapsed);
    }
    this.sourceType = type;
    if (!this.isRunning) return;
    if (changed) {
      // Reset temporal module state on audio source switch (M1.4)
      this.resetWorkletState('all', null, 'RESET');
    }
    await this.activateCurrentSource();
  }

  setInternalMode(mode) {
    if (!['synth', 'perc', 'pink'].includes(mode)) return;
    this.internalMode = mode;
    if (this.isRunning && this.sourceType === 'internal') {
      this.stopInternalGenerator();
      this.startInternalGenerator();
    }
  }

  async activateCurrentSource() {
    this.stopInternalGenerator();
    this.stopFileSource(false);
    this.stopMic();

    if (this.sourceType === 'internal') {
      this.startInternalGenerator();
    } else if (this.sourceType === 'file') {
      if (this.fileBuffer && this.filePlaying) {
        this.startFileSourceFromOffset();
      }
    } else if (this.sourceType === 'mic') {
      await this.startMic();
    }
  }

  // --- 1. Internal Generator ---

  ensureBuffers() {
    if (!this.ctx) return;
    const sr = this.ctx.sampleRate;

    if (!this.pinkBuffer) {
      const length = sr * 4;
      const buf = this.ctx.createBuffer(2, length, sr);
      for (let ch = 0; ch < 2; ch++) {
        const data = buf.getChannelData(ch);
        let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
        for (let i = 0; i < length; i++) {
          const white = Math.random() * 2 - 1;
          b0 = 0.99886 * b0 + white * 0.0555179;
          b1 = 0.99332 * b1 + white * 0.0750759;
          b2 = 0.96900 * b2 + white * 0.1538520;
          b3 = 0.86650 * b3 + white * 0.3104856;
          b4 = 0.55000 * b4 + white * 0.5329522;
          b5 = -0.7616 * b5 - white * 0.0168980;
          const pink = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.065;
          b6 = white * 0.115926;
          data[i] = Math.max(-0.9, Math.min(0.9, pink));
        }
      }
      this.pinkBuffer = buf;
    }

    if (!this.noiseBuffer) {
      const length = sr * 1;
      const buf = this.ctx.createBuffer(1, length, sr);
      const data = buf.getChannelData(0);
      for (let i = 0; i < length; i++) {
        data[i] = Math.random() * 2 - 1;
      }
      this.noiseBuffer = buf;
    }
  }

  startInternalGenerator() {
    if (!this.ctx || !this.inputGainNode) return;
    this.ensureBuffers();

    this.genGain = this.ctx.createGain();
    this.genGain.gain.value = 0.72;
    this.genGain.connect(this.inputGainNode);

    if (this.internalMode === 'pink') {
      const src = this.ctx.createBufferSource();
      src.buffer = this.pinkBuffer;
      src.loop = true;
      src.connect(this.genGain);
      src.start();
      this.genNodes.push(src);
    } else if (this.internalMode === 'synth') {
      this.startSynthPadArp();
    } else if (this.internalMode === 'perc') {
      this.startPercussionLoop();
    }
  }

  startSynthPadArp() {
    const ctx = this.ctx;

    // Master lowpass filter with slow LFO for evolving harmonic richness
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 1850;
    filter.Q.value = 2.4;
    filter.connect(this.genGain);
    this.synthFilter = filter;

    const lfo = ctx.createOscillator();
    const lfoGain = ctx.createGain();
    lfo.type = 'sine';
    lfo.frequency.value = 0.16;
    lfoGain.gain.value = 1150;
    lfo.connect(lfoGain);
    lfoGain.connect(filter.frequency);
    lfo.start();
    this.synthLfo = lfo;
    this.genNodes.push(lfo, lfoGain, filter);

    // Rich harmonic chord progression (Cm9 -> Abmaj7 -> Fm9 -> G7sus4)
    const chords = [
      [130.81, 196.0, 233.08, 293.66, 311.13], // Cm9
      [103.83, 155.56, 207.65, 246.94, 311.13], // Abmaj7
      [87.31, 130.81, 174.61, 207.65, 261.63], // Fm9
      [98.0, 146.83, 196.0, 261.63, 293.66], // G7sus4
    ];
    const arpOrder = [0, 2, 3, 4, 2, 1, 3, 4];

    this.synthStep = 0;
    const stepSec = 0.24;
    const lookaheadMs = 25;
    const scheduleAheadSec = 0.1;
    this.nextNoteTime = ctx.currentTime + 0.02;

    const scheduleStep = (time) => {
      const chordIdx = Math.floor(this.synthStep / 8) % chords.length;
      const stepInBar = this.synthStep % 8;
      const chord = chords[chordIdx];

      // Trigger lush warm saw pad on beat 0 of every bar
      if (stepInBar === 0) {
        chord.slice(0, 4).forEach((freq, idx) => {
          const oscA = ctx.createOscillator();
          const oscB = ctx.createOscillator();
          const noteGain = ctx.createGain();
          const pan = ctx.createStereoPanner();

          oscA.type = 'sawtooth';
          oscB.type = 'sawtooth';
          oscA.frequency.setValueAtTime(freq, time);
          oscB.frequency.setValueAtTime(freq * 1.0045, time); // subtle detune
          pan.pan.setValueAtTime((idx - 1.5) * 0.35, time);

          noteGain.gain.setValueAtTime(0.0001, time);
          noteGain.gain.linearRampToValueAtTime(0.075, time + 0.38);
          noteGain.gain.exponentialRampToValueAtTime(0.045, time + 1.6);
          noteGain.gain.exponentialRampToValueAtTime(0.0001, time + 2.05);

          oscA.connect(noteGain);
          oscB.connect(noteGain);
          noteGain.connect(pan);
          pan.connect(filter);

          oscA.start(time);
          oscB.start(time);
          oscA.stop(time + 2.1);
          oscB.stop(time + 2.1);
        });
      }

      // Crisp upper sawtooth arpeggio pulse for melodic harmonics
      const arpFreq = chord[arpOrder[stepInBar]] * 2;
      const arpOsc = ctx.createOscillator();
      const arpGain = ctx.createGain();
      const arpPan = ctx.createStereoPanner();

      arpOsc.type = 'sawtooth';
      arpOsc.frequency.setValueAtTime(arpFreq, time);
      arpPan.pan.setValueAtTime(Math.sin(this.synthStep * 0.7) * 0.55, time);

      arpGain.gain.setValueAtTime(0.0001, time);
      arpGain.gain.linearRampToValueAtTime(0.085, time + 0.012);
      arpGain.gain.exponentialRampToValueAtTime(0.0001, time + 0.22);

      arpOsc.connect(arpGain);
      arpGain.connect(arpPan);
      arpPan.connect(filter);

      arpOsc.start(time);
      arpOsc.stop(time + 0.24);

      this.synthStep++;
    };

    const schedulerTick = () => {
      if (!this.isRunning || this.sourceType !== 'internal' || this.internalMode !== 'synth') {
        return;
      }
      const now = ctx.currentTime;
      // Guard against background-tab timer throttling causing note bursts
      if (now - this.nextNoteTime > 0.25) {
        this.nextNoteTime = now + 0.02;
      }
      while (this.nextNoteTime < now + scheduleAheadSec) {
        scheduleStep(this.nextNoteTime);
        this.nextNoteTime += stepSec;
      }
    };

    schedulerTick();
    this.genTimer = window.setInterval(schedulerTick, lookaheadMs);
  }

  startPercussionLoop() {
    const ctx = this.ctx;
    this.percStep = 0;
    const stepSec = 0.122; // ~123 BPM 16th-note grid
    const lookaheadMs = 25;
    const scheduleAheadSec = 0.1;
    this.nextNoteTime = ctx.currentTime + 0.02;

    const triggerKick = (time, accent = 1) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(155, time);
      osc.frequency.exponentialRampToValueAtTime(44, time + 0.09);

      gain.gain.setValueAtTime(0.65 * accent, time);
      gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.24);

      osc.connect(gain);
      gain.connect(this.genGain);
      osc.start(time);
      osc.stop(time + 0.25);
    };

    const triggerSnare = (time, accent = 1) => {
      // Filtered noise burst
      const noise = ctx.createBufferSource();
      noise.buffer = this.noiseBuffer;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(1950, time);
      bp.Q.value = 0.9;

      const nGain = ctx.createGain();
      nGain.gain.setValueAtTime(0.42 * accent, time);
      nGain.gain.exponentialRampToValueAtTime(0.0001, time + 0.14);

      noise.connect(bp);
      bp.connect(nGain);
      nGain.connect(this.genGain);
      noise.start(time);
      noise.stop(time + 0.15);

      // Tonal body
      const body = ctx.createOscillator();
      const bGain = ctx.createGain();
      body.type = 'triangle';
      body.frequency.setValueAtTime(210, time);
      body.frequency.exponentialRampToValueAtTime(125, time + 0.06);
      bGain.gain.setValueAtTime(0.28 * accent, time);
      bGain.gain.exponentialRampToValueAtTime(0.0001, time + 0.09);

      body.connect(bGain);
      bGain.connect(this.genGain);
      body.start(time);
      body.stop(time + 0.1);
    };

    const triggerHat = (time, open = false) => {
      const noise = ctx.createBufferSource();
      noise.buffer = this.noiseBuffer;
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.setValueAtTime(7200, time);

      const gain = ctx.createGain();
      const dur = open ? 0.16 : 0.042;
      gain.gain.setValueAtTime(open ? 0.22 : 0.16, time);
      gain.gain.exponentialRampToValueAtTime(0.0001, time + dur);

      noise.connect(hp);
      hp.connect(gain);
      gain.connect(this.genGain);
      noise.start(time);
      noise.stop(time + dur + 0.01);
    };

    const scheduleStep = (time) => {
      const s = this.percStep % 16;

      if (s === 0 || s === 6 || s === 8 || s === 14) {
        triggerKick(time, s === 0 || s === 8 ? 1.0 : 0.78);
      }
      if (s === 4 || s === 12) {
        triggerSnare(time, 1.0);
      } else if (s === 15) {
        triggerSnare(time, 0.35);
      }
      if (s % 2 === 0) {
        triggerHat(time, s === 10);
      } else if (s === 3 || s === 11) {
        triggerHat(time, false);
      }

      this.percStep++;
    };

    const schedulerTick = () => {
      if (!this.isRunning || this.sourceType !== 'internal' || this.internalMode !== 'perc') {
        return;
      }
      const now = ctx.currentTime;
      // Guard against background-tab timer throttling causing drum bursts
      if (now - this.nextNoteTime > 0.25) {
        this.nextNoteTime = now + 0.02;
      }
      while (this.nextNoteTime < now + scheduleAheadSec) {
        scheduleStep(this.nextNoteTime);
        this.nextNoteTime += stepSec;
      }
    };

    schedulerTick();
    this.genTimer = window.setInterval(schedulerTick, lookaheadMs);
  }

  stopInternalGenerator() {
    if (this.genTimer !== null) {
      window.clearInterval(this.genTimer);
      this.genTimer = null;
    }
    for (const node of this.genNodes) {
      try {
        if (typeof node.stop === 'function') node.stop();
      } catch {
        // already stopped
      }
      try {
        node.disconnect();
      } catch {
        // already disconnected
      }
    }
    this.genNodes = [];
    if (this.genGain) {
      try {
        this.genGain.disconnect();
      } catch {
        // ignore
      }
      this.genGain = null;
    }
  }

  // --- 2. Local File Player ---

  async loadAudioFile(file) {
    if (!file) return null;
    const decodeGen = ++this.fileDecodeGen;
    const arrayBuffer = await file.arrayBuffer();
    if (decodeGen !== this.fileDecodeGen) return null;

    // Create a temporary or active context for decoding
    let decodeCtx = this.ctx;
    let tempCtx = null;
    if (!decodeCtx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      tempCtx = new AudioCtx();
      decodeCtx = tempCtx;
    }

    try {
      const audioBuffer = await decodeCtx.decodeAudioData(arrayBuffer.slice(0));
      // Ignore stale decode result if a newer file load started (M1.9)
      if (decodeGen !== this.fileDecodeGen) return null;

      this.stopFileSource(true);
      this.fileBuffer = audioBuffer;
      this.fileName = file.name;
      this.fileOffset = 0;
      this.filePlaying = false;

      return {
        name: file.name,
        duration: audioBuffer.duration,
        sampleRate: audioBuffer.sampleRate,
        channels: audioBuffer.numberOfChannels,
      };
    } finally {
      if (tempCtx) {
        try {
          await tempCtx.close();
        } catch {
          // ignore
        }
      }
    }
  }

  setFileLoop(loop) {
    this.fileLoop = Boolean(loop);
    if (this.fileSourceNode) {
      this.fileSourceNode.loop = this.fileLoop;
    }
  }

  toggleFilePlayback() {
    if (!this.fileBuffer || !this.ctx || !this.isRunning) return false;

    if (this.filePlaying) {
      // Pause and save current offset
      const elapsed = this.ctx.currentTime - this.fileStartTime;
      const dur = this.fileBuffer.duration;
      this.fileOffset = this.fileLoop ? (this.fileOffset + elapsed) % dur : Math.min(dur, this.fileOffset + elapsed);
      this.stopFileSource(false);
      this.filePlaying = false;
    } else {
      if (this.fileOffset >= this.fileBuffer.duration - 0.02) {
        this.fileOffset = 0;
      }
      this.filePlaying = true;
      if (this.sourceType === 'file') {
        this.startFileSourceFromOffset();
      }
    }
    return this.filePlaying;
  }

  startFileSourceFromOffset() {
    if (!this.ctx || !this.fileBuffer || !this.inputGainNode) return;
    this.stopFileSource(false);

    const src = this.ctx.createBufferSource();
    src.buffer = this.fileBuffer;
    src.loop = this.fileLoop;
    src.connect(this.inputGainNode);

    const offset = Math.max(0, Math.min(this.fileBuffer.duration, this.fileOffset));
    this.fileStartTime = this.ctx.currentTime;
    src.start(0, offset);

    src.onended = () => {
      if (this.fileSourceNode === src && !this.fileLoop) {
        this.filePlaying = false;
        this.fileOffset = 0;
        this.fileSourceNode = null;
        if (this.callbacks.onFileEnded) {
          this.callbacks.onFileEnded();
        }
      }
    };

    this.fileSourceNode = src;
  }

  stopFileSource(resetOffset = false) {
    if (this.fileSourceNode) {
      const node = this.fileSourceNode;
      this.fileSourceNode = null;
      node.onended = null;
      try {
        node.stop();
      } catch {
        // ignore
      }
      try {
        node.disconnect();
      } catch {
        // ignore
      }
    }
    if (resetOffset) {
      this.fileOffset = 0;
      this.filePlaying = false;
    }
  }

  getFilePlaybackPosition() {
    if (!this.fileBuffer) return { current: 0, duration: 0 };
    const dur = this.fileBuffer.duration;
    if (!this.filePlaying || !this.ctx || !this.fileSourceNode) {
      return { current: this.fileOffset, duration: dur };
    }
    const elapsed = this.ctx.currentTime - this.fileStartTime;
    const pos = this.fileLoop ? (this.fileOffset + elapsed) % dur : Math.min(dur, this.fileOffset + elapsed);
    return { current: pos, duration: dur };
  }

  // --- 3. Live Microphone / Audio Interface Input ---

  async startMic() {
    if (!this.ctx || !this.inputGainNode) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      const err = new Error('Captura de áudio (getUserMedia) indisponível neste navegador.');
      if (this.callbacks.onMicError) this.callbacks.onMicError(err.message);
      return;
    }

    // Generation guard against concurrent getUserMedia races & track leaks (M1.9)
    const reqGen = ++this.micGen;

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
        video: false,
      });

      // Discard & stop tracks if stopMic(), another startMic(), or source change happened in flight
      if (reqGen !== this.micGen || !this.isRunning || this.sourceType !== 'mic' || !this.ctx || !this.inputGainNode) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      // Clean any previous mic nodes before attaching
      if (this.micStream) {
        this.micStream.getTracks().forEach((t) => t.stop());
      }
      if (this.micSourceNode) {
        try { this.micSourceNode.disconnect(); } catch { /* ignore */ }
      }
      if (this.micGainNode) {
        try { this.micGainNode.disconnect(); } catch { /* ignore */ }
      }

      this.micStream = stream;
      this.micSourceNode = this.ctx.createMediaStreamSource(stream);
      this.micGainNode = this.ctx.createGain();
      this.micGainNode.gain.value = this.micGain;

      this.micSourceNode.connect(this.micGainNode);
      this.micGainNode.connect(this.inputGainNode);

      if (this.callbacks.onMicReady) {
        const track = stream.getAudioTracks()[0];
        this.callbacks.onMicReady(track ? track.label || 'Microfone Ativo' : 'Microfone Ativo');
      }
    } catch (err) {
      if (reqGen !== this.micGen) return;
      const msg =
        err && err.name === 'NotAllowedError'
          ? 'Permissão de microfone negada. Libere o acesso no navegador para usar a entrada ao vivo.'
          : err && err.name === 'NotFoundError'
            ? 'Nenhum microfone ou interface de áudio foi encontrado.'
            : `Erro ao abrir entrada de áudio: ${err && err.message ? err.message : 'desconhecido'}`;
      if (this.callbacks.onMicError) this.callbacks.onMicError(msg);
    }
  }

  stopMic() {
    this.micGen++;
    if (this.micSourceNode) {
      try {
        this.micSourceNode.disconnect();
      } catch {
        // ignore
      }
      this.micSourceNode = null;
    }
    if (this.micGainNode) {
      try {
        this.micGainNode.disconnect();
      } catch {
        // ignore
      }
      this.micGainNode = null;
    }
    if (this.micStream) {
      this.micStream.getTracks().forEach((t) => t.stop());
      this.micStream = null;
    }
  }

  // --- 4. Direct Master Output Recorder (MediaStreamDestination + MediaRecorder) ---

  pickRecordingMimeType() {
    if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
      return '';
    }
    const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'];
    for (let i = 0; i < candidates.length; i++) {
      if (MediaRecorder.isTypeSupported(candidates[i])) {
        return candidates[i];
      }
    }
    return '';
  }

  formatRecordingFilename(mimeType) {
    const d = new Date();
    const pad2 = (n) => String(n).padStart(2, '0');
    const stamp =
      `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-` +
      `${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`;
    const ext = mimeType && mimeType.includes('mp4') ? 'mp4' : 'webm';
    return `spectral-lab-take-${stamp}.${ext}`;
  }

  startRecording() {
    if (this.isRecording) return true;
    if (!this.ctx || !this.masterGainNode) {
      throw new Error('O motor de áudio precisa estar ativo para gravar.');
    }
    if (typeof MediaRecorder === 'undefined' || typeof this.ctx.createMediaStreamDestination !== 'function') {
      throw new Error('Gravação direta (MediaRecorder) não é suportada neste navegador.');
    }

    if (!this.recordDestNode) {
      this.recordDestNode = this.ctx.createMediaStreamDestination();
      this.masterGainNode.connect(this.recordDestNode);
    }

    const mimeType = this.pickRecordingMimeType();
    this.recordMimeType = mimeType;
    this.recordedChunks = [];

    const options = mimeType ? { mimeType } : undefined;
    const recorder = new MediaRecorder(this.recordDestNode.stream, options);
    this.mediaRecorder = recorder;

    recorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) {
        this.recordedChunks.push(event.data);
      }
    };

    recorder.onerror = (event) => {
      this.isRecording = false;
      this.mediaRecorder = null;
      const errMsg = (event && event.error && event.error.message) || 'Erro durante a gravação.';
      if (this.callbacks.onRecordingError) {
        this.callbacks.onRecordingError(errMsg);
      }
      if (this.recordStopResolver) {
        const resolve = this.recordStopResolver;
        this.recordStopResolver = null;
        resolve(null);
      }
    };

    recorder.onstop = () => {
      const chunks = this.recordedChunks.slice();
      this.recordedChunks = [];
      this.isRecording = false;
      this.mediaRecorder = null;

      let filename = null;
      if (chunks.length > 0) {
        const finalMime = this.recordMimeType || (chunks[0] && chunks[0].type) || 'audio/webm';
        const blob = new Blob(chunks, { type: finalMime });
        filename = this.formatRecordingFilename(finalMime);

        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);

        if (this.callbacks.onRecordingSaved) {
          this.callbacks.onRecordingSaved(filename, blob.size);
        }
      } else if (this.callbacks.onRecordingSaved) {
        this.callbacks.onRecordingSaved(null, 0);
      }

      if (this.recordStopResolver) {
        const resolve = this.recordStopResolver;
        this.recordStopResolver = null;
        resolve(filename);
      }
    };

    this.recordStartTime = performance.now();
    this.isRecording = true;
    recorder.start(200);
    return true;
  }

  stopRecording() {
    if (!this.isRecording || !this.mediaRecorder) {
      this.isRecording = false;
      return Promise.resolve(null);
    }

    return new Promise((resolve) => {
      this.recordStopResolver = resolve;
      try {
        if (this.mediaRecorder.state !== 'inactive') {
          this.mediaRecorder.stop();
        } else {
          this.isRecording = false;
          this.mediaRecorder = null;
          this.recordStopResolver = null;
          resolve(null);
        }
      } catch {
        this.isRecording = false;
        this.mediaRecorder = null;
        this.recordStopResolver = null;
        resolve(null);
      }
    });
  }

  getRecordingElapsedSec() {
    if (!this.isRecording) return 0;
    return Math.max(0, (performance.now() - this.recordStartTime) / 1000);
  }

  // --- 5. Sidechain / Carrier (Channel B) ---

  setSidechainGain(gain) {
    this.sidechainGain = Math.max(0, Math.min(2.0, Number(gain) || 0));
    if (this.sidechainGainNode && this.ctx) {
      this.sidechainGainNode.gain.setTargetAtTime(this.sidechainGain, this.ctx.currentTime, 0.015);
    }
  }

  setSidechainSourceType(type) {
    if (!['synth', 'file', 'noise'].includes(type)) return;
    if (this.sidechainSourceType === type) return;
    if (this.sidechainSourceType === 'file' && this.scFilePlaying && this.ctx && this.scFileBuffer) {
      // Preserve File B playback position when switching away (M1.9)
      const elapsed = this.ctx.currentTime - this.scFileStartTime;
      const dur = this.scFileBuffer.duration;
      this.scFileOffset = this.scFileLoop
        ? (this.scFileOffset + elapsed) % dur
        : Math.min(dur, this.scFileOffset + elapsed);
    }
    this.sidechainSourceType = type;
    if (!this.isRunning) {
      if (type !== 'synth') {
        this.vocoderAllNotesOff();
      }
      return;
    }
    this.activateSidechainSource();
  }

  activateSidechainSource() {
    if (!this.ctx || !this.sidechainGainNode) return;
    if (this.sidechainSourceType !== 'synth') {
      this.vocoderAllNotesOff();
    }
    if (this.sidechainSourceType !== 'file') {
      this.stopSidechainFileSource(false);
    }
    if (this.sidechainSourceType !== 'noise') {
      this.stopSidechainNoise();
    }

    if (this.sidechainSourceType === 'noise') {
      this.startSidechainNoise();
    } else if (this.sidechainSourceType === 'file') {
      if (this.scFileBuffer && this.scFilePlaying) {
        this.startSidechainFileFromOffset();
      }
    }
  }

  // --- 5a. Sidechain Pink Noise ---

  startSidechainNoise() {
    if (!this.ctx || !this.sidechainGainNode) return;
    this.stopSidechainNoise();
    this.ensureBuffers();
    if (!this.pinkBuffer) return;

    const src = this.ctx.createBufferSource();
    src.buffer = this.pinkBuffer;
    src.loop = true;
    src.connect(this.sidechainGainNode);
    src.start();
    this.scNoiseNode = src;
  }

  stopSidechainNoise() {
    if (this.scNoiseNode) {
      const node = this.scNoiseNode;
      this.scNoiseNode = null;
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
  }

  // --- 5b. Sidechain Audio File B ---

  async loadSidechainFile(file) {
    if (!file) return null;
    const decodeGen = ++this.scFileDecodeGen;
    const arrayBuffer = await file.arrayBuffer();
    if (decodeGen !== this.scFileDecodeGen) return null;

    let decodeCtx = this.ctx;
    let tempCtx = null;
    if (!decodeCtx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      tempCtx = new AudioCtx();
      decodeCtx = tempCtx;
    }

    try {
      const audioBuffer = await decodeCtx.decodeAudioData(arrayBuffer.slice(0));
      // Ignore stale decode result if a newer File B load started (M1.9)
      if (decodeGen !== this.scFileDecodeGen) return null;

      this.stopSidechainFileSource(true);
      this.scFileBuffer = audioBuffer;
      this.scFileName = file.name;
      this.scFileOffset = 0;
      this.scFilePlaying = false;

      return {
        name: file.name,
        duration: audioBuffer.duration,
        sampleRate: audioBuffer.sampleRate,
        channels: audioBuffer.numberOfChannels,
      };
    } finally {
      if (tempCtx) {
        try {
          await tempCtx.close();
        } catch {
          // ignore
        }
      }
    }
  }

  setSidechainFileLoop(loop) {
    this.scFileLoop = Boolean(loop);
    if (this.scFileSourceNode) {
      this.scFileSourceNode.loop = this.scFileLoop;
    }
  }

  toggleSidechainFilePlayback() {
    if (!this.scFileBuffer || !this.ctx || !this.isRunning) return false;

    if (this.scFilePlaying) {
      const elapsed = this.ctx.currentTime - this.scFileStartTime;
      const dur = this.scFileBuffer.duration;
      this.scFileOffset = this.scFileLoop
        ? (this.scFileOffset + elapsed) % dur
        : Math.min(dur, this.scFileOffset + elapsed);
      this.stopSidechainFileSource(false);
      this.scFilePlaying = false;
    } else {
      if (this.scFileOffset >= this.scFileBuffer.duration - 0.02) {
        this.scFileOffset = 0;
      }
      this.scFilePlaying = true;
      if (this.sidechainSourceType === 'file') {
        this.startSidechainFileFromOffset();
      }
    }
    return this.scFilePlaying;
  }

  startSidechainFileFromOffset() {
    if (!this.ctx || !this.scFileBuffer || !this.sidechainGainNode) return;
    this.stopSidechainFileSource(false);

    const src = this.ctx.createBufferSource();
    src.buffer = this.scFileBuffer;
    src.loop = this.scFileLoop;
    src.connect(this.sidechainGainNode);

    const offset = Math.max(0, Math.min(this.scFileBuffer.duration, this.scFileOffset));
    this.scFileStartTime = this.ctx.currentTime;
    src.start(0, offset);

    src.onended = () => {
      if (this.scFileSourceNode === src && !this.scFileLoop) {
        this.scFilePlaying = false;
        this.scFileOffset = 0;
        this.scFileSourceNode = null;
        if (this.callbacks.onSidechainFileEnded) {
          this.callbacks.onSidechainFileEnded();
        }
      }
    };

    this.scFileSourceNode = src;
  }

  stopSidechainFileSource(resetOffset = false) {
    if (this.scFileSourceNode) {
      const node = this.scFileSourceNode;
      this.scFileSourceNode = null;
      node.onended = null;
      try {
        node.stop();
      } catch {
        // ignore
      }
      try {
        node.disconnect();
      } catch {
        // ignore
      }
    }
    if (resetOffset) {
      this.scFileOffset = 0;
      this.scFilePlaying = false;
    }
  }

  getSidechainFilePlaybackPosition() {
    if (!this.scFileBuffer) return { current: 0, duration: 0 };
    const dur = this.scFileBuffer.duration;
    if (!this.scFilePlaying || !this.ctx || !this.scFileSourceNode) {
      return { current: this.scFileOffset, duration: dur };
    }
    const elapsed = this.ctx.currentTime - this.scFileStartTime;
    const pos = this.scFileLoop
      ? (this.scFileOffset + elapsed) % dur
      : Math.min(dur, this.scFileOffset + elapsed);
    return { current: pos, duration: dur };
  }

  // --- 5c. Polyphonic Vocoder Synth (8-voice, Hold, Sustain, Voice Stealing) ---

  emitVocoderNotesChange() {
    if (this.callbacks.onVocoderNotesChange) {
      this.callbacks.onVocoderNotesChange(Array.from(this.activeVoices.keys()));
    }
  }

  releaseVoiceNode(voice, releaseSec = 0.09) {
    if (!voice || !this.ctx) return;
    const now = this.ctx.currentTime;
    const gainParam = voice.gainNode.gain;
    try {
      gainParam.cancelScheduledValues(now);
      const currentVal = Math.max(0.0001, gainParam.value);
      gainParam.setValueAtTime(currentVal, now);
      gainParam.exponentialRampToValueAtTime(0.0001, now + Math.max(0.012, releaseSec));
    } catch {
      // ignore scheduling issues
    }
    const stopTime = now + Math.max(0.015, releaseSec) + 0.015;
    voice.oscs.forEach((osc, idx) => {
      if (idx === 0) {
        osc.onended = () => {
          voice.oscs.forEach((o) => {
            try {
              o.disconnect();
            } catch {
              // ignore
            }
          });
          try {
            voice.gainNode.disconnect();
          } catch {
            // ignore
          }
        };
      }
      try {
        osc.stop(stopTime);
      } catch {
        // already stopped
      }
    });
  }

  spawnVocoderVoice(midiNote, velocity = 0.8) {
    if (!this.ctx || !this.vocSynthBus) return null;
    const now = this.ctx.currentTime;
    const freq = 440 * Math.pow(2, (midiNote - 69) / 12);
    const vel = Math.max(0.05, Math.min(1.0, Number(velocity) || 0.8));

    const gainNode = this.ctx.createGain();
    let oscs = [];
    let targetGain = 0.24 * vel;

    if (this.vocoderWave === 'supersaw') {
      const detunes = [-9, 0, 9];
      targetGain = 0.14 * vel;
      oscs = detunes.map((cents) => {
        const osc = this.ctx.createOscillator();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(freq, now);
        osc.detune.setValueAtTime(cents, now);
        osc.connect(gainNode);
        osc.start(now);
        return osc;
      });
    } else {
      const osc = this.ctx.createOscillator();
      osc.type = this.vocoderWave === 'square' ? 'square' : 'sawtooth';
      targetGain = (this.vocoderWave === 'square' ? 0.2 : 0.24) * vel;
      osc.frequency.setValueAtTime(freq, now);
      osc.connect(gainNode);
      osc.start(now);
      oscs = [osc];
    }

    gainNode.gain.setValueAtTime(0.0001, now);
    gainNode.gain.linearRampToValueAtTime(targetGain, now + 0.008);
    gainNode.connect(this.vocSynthBus);

    return {
      midiNote,
      velocity: vel,
      oscs,
      gainNode,
      startedAt: performance.now(),
    };
  }

  clearChordReleaseTimer() {
    if (this.chordReleaseTimer !== null) {
      window.clearTimeout(this.chordReleaseTimer);
      this.chordReleaseTimer = null;
    }
  }

  vocoderNoteOn(midiNote, velocity = 0.8) {
    const note = Math.max(0, Math.min(127, Math.round(Number(midiNote) || 0)));
    if (!this.ctx || !this.vocSynthBus || !this.isRunning) return;
    if (this.sidechainSourceType !== 'synth') return;

    this.clearChordReleaseTimer();

    // If Hold is on and user presses a fresh note after releasing all keys, clear previous latched chord
    if (this.vocoderHold && this.heldKeys.size === 0 && this.latchedKeys.size > 0) {
      for (const latchedNote of Array.from(this.latchedKeys)) {
        if (latchedNote !== note) {
          const prevVoice = this.activeVoices.get(latchedNote);
          if (prevVoice) {
            this.releaseVoiceNode(prevVoice, 0.05);
            this.activeVoices.delete(latchedNote);
          }
        }
      }
      this.latchedKeys.clear();
    }

    this.heldKeys.add(note);
    this.latchedKeys.delete(note);

    // Retrigger existing voice cleanly
    const existing = this.activeVoices.get(note);
    if (existing) {
      this.releaseVoiceNode(existing, 0.015);
      this.activeVoices.delete(note);
    }

    // Voice stealing (max 8 polyphonic voices): drop oldest voice
    while (this.activeVoices.size >= 8) {
      let oldestNote = null;
      let oldestTime = Infinity;
      for (const [n, v] of this.activeVoices.entries()) {
        if (v.startedAt < oldestTime) {
          oldestTime = v.startedAt;
          oldestNote = n;
        }
      }
      if (oldestNote === null) break;
      const stolen = this.activeVoices.get(oldestNote);
      if (stolen) this.releaseVoiceNode(stolen, 0.02);
      this.activeVoices.delete(oldestNote);
      this.latchedKeys.delete(oldestNote);
    }

    const voice = this.spawnVocoderVoice(note, velocity);
    if (voice) {
      this.activeVoices.set(note, voice);
      this.emitVocoderNotesChange();
    }
  }

  vocoderNoteOff(midiNote) {
    const note = Math.max(0, Math.min(127, Math.round(Number(midiNote) || 0)));
    this.heldKeys.delete(note);

    if (!this.activeVoices.has(note)) return;

    if (this.vocoderHold || this.midiSustainDown) {
      this.latchedKeys.add(note);
      return;
    }

    const voice = this.activeVoices.get(note);
    this.activeVoices.delete(note);
    this.latchedKeys.delete(note);
    if (voice) {
      this.releaseVoiceNode(voice, 0.09);
    }
    this.emitVocoderNotesChange();
  }

  vocoderAllNotesOff() {
    this.clearChordReleaseTimer();
    this.heldKeys.clear();
    this.latchedKeys.clear();
    for (const voice of this.activeVoices.values()) {
      this.releaseVoiceNode(voice, 0.04);
    }
    this.activeVoices.clear();
    this.emitVocoderNotesChange();
  }

  setVocoderWave(wave) {
    if (!['sawtooth', 'square', 'supersaw'].includes(wave)) return;
    if (this.vocoderWave === wave) return;
    this.vocoderWave = wave;

    // Live re-voice any currently sustaining voices so waveform change is immediately audible
    if (this.ctx && this.vocSynthBus && this.activeVoices.size > 0) {
      const currentEntries = Array.from(this.activeVoices.entries());
      for (const [note, oldVoice] of currentEntries) {
        this.releaseVoiceNode(oldVoice, 0.02);
        const newVoice = this.spawnVocoderVoice(note, oldVoice.velocity);
        if (newVoice) {
          this.activeVoices.set(note, newVoice);
        }
      }
      this.emitVocoderNotesChange();
    }
  }

  setVocoderHold(enabled) {
    this.vocoderHold = Boolean(enabled);
    if (this.vocoderHold) {
      this.clearChordReleaseTimer();
      // Latch any currently sounding voices that aren't physically held
      for (const note of this.activeVoices.keys()) {
        if (!this.heldKeys.has(note)) {
          this.latchedKeys.add(note);
        }
      }
      return;
    }

    // Releasing Hold when sustain pedal is up frees all latched non-held notes
    if (!this.midiSustainDown && this.latchedKeys.size > 0) {
      let changed = false;
      for (const note of Array.from(this.latchedKeys)) {
        if (!this.heldKeys.has(note)) {
          const voice = this.activeVoices.get(note);
          if (voice) {
            this.releaseVoiceNode(voice, 0.09);
            this.activeVoices.delete(note);
            changed = true;
          }
          this.latchedKeys.delete(note);
        }
      }
      if (changed) this.emitVocoderNotesChange();
    }
  }

  playVocoderChord(midiNotesArray) {
    if (!Array.isArray(midiNotesArray) || midiNotesArray.length === 0) return;
    if (!this.ctx || !this.vocSynthBus || !this.isRunning) return;
    if (this.sidechainSourceType !== 'synth') return;

    this.clearChordReleaseTimer();
    this.heldKeys.clear();
    this.latchedKeys.clear();
    for (const voice of this.activeVoices.values()) {
      this.releaseVoiceNode(voice, 0.04);
    }
    this.activeVoices.clear();

    const uniqueNotes = Array.from(
      new Set(midiNotesArray.map((n) => Math.max(0, Math.min(127, Math.round(Number(n) || 0)))))
    ).slice(0, 8);

    for (const note of uniqueNotes) {
      const voice = this.spawnVocoderVoice(note, 0.78);
      if (voice) {
        this.activeVoices.set(note, voice);
        this.latchedKeys.add(note);
      }
    }
    this.emitVocoderNotesChange();

    // If Hold is off (and sustain pedal up), gently release chord after 2.4s so quick auditions still ring richly
    if (!this.vocoderHold && !this.midiSustainDown) {
      this.chordReleaseTimer = window.setTimeout(() => {
        this.chordReleaseTimer = null;
        if (this.vocoderHold || this.midiSustainDown) return;
        let changed = false;
        for (const note of uniqueNotes) {
          if (!this.heldKeys.has(note) && this.activeVoices.has(note)) {
            const v = this.activeVoices.get(note);
            this.activeVoices.delete(note);
            this.latchedKeys.delete(note);
            if (v) this.releaseVoiceNode(v, 0.16);
            changed = true;
          }
        }
        if (changed) this.emitVocoderNotesChange();
      }, 2400);
    }
  }

  // --- 5d. Web MIDI API Support ---

  async initMidi() {
    if (typeof navigator === 'undefined' || typeof navigator.requestMIDIAccess !== 'function') {
      const status = {
        supported: false,
        connected: false,
        deviceName: '',
        inputCount: 0,
        error: 'Web MIDI indisponível neste navegador.',
      };
      if (this.callbacks.onMidiStatus) this.callbacks.onMidiStatus(status);
      return status;
    }

    try {
      if (!this.midiAccess) {
        this.midiAccess = await navigator.requestMIDIAccess({ sysex: false });
        this.midiAccess.onstatechange = () => this.bindMidiInputs();
      }
      return this.bindMidiInputs();
    } catch (err) {
      const status = {
        supported: true,
        connected: false,
        deviceName: '',
        inputCount: 0,
        error: `Acesso MIDI negado ou indisponível: ${(err && err.message) || 'erro'}`,
      };
      if (this.callbacks.onMidiStatus) this.callbacks.onMidiStatus(status);
      return status;
    }
  }

  bindMidiInputs() {
    if (!this.midiAccess) {
      return { supported: false, connected: false, deviceName: '', inputCount: 0 };
    }
    const inputs = Array.from(this.midiAccess.inputs.values());
    const activeNames = [];

    for (const input of inputs) {
      input.onmidimessage = (event) => this.handleMidiMessage(event);
      if (input.state === 'connected') {
        activeNames.push(input.name || 'Controlador MIDI');
      }
    }

    const status = {
      supported: true,
      connected: activeNames.length > 0,
      deviceName: activeNames[0] || '',
      inputCount: activeNames.length,
      error: '',
    };
    if (this.callbacks.onMidiStatus) this.callbacks.onMidiStatus(status);
    return status;
  }

  handleMidiMessage(event) {
    const data = event && event.data;
    if (!data || data.length < 2) return;
    const status = data[0];
    const cmd = status & 0xf0;
    const data1 = data[1];
    const data2 = data.length > 2 ? data[2] : 0;

    if (cmd === 0x90 && data2 > 0) {
      // Note On
      if (this.isRunning && this.sidechainSourceType === 'synth') {
        this.vocoderNoteOn(data1, data2 / 127);
      }
    } else if (cmd === 0x80 || (cmd === 0x90 && data2 === 0)) {
      // Note Off
      this.vocoderNoteOff(data1);
    } else if (cmd === 0xb0 && data1 === 64) {
      // Sustain Pedal (CC 64)
      const down = data2 >= 64;
      this.midiSustainDown = down;
      if (!down && !this.vocoderHold && this.latchedKeys.size > 0) {
        let changed = false;
        for (const note of Array.from(this.latchedKeys)) {
          if (!this.heldKeys.has(note)) {
            const voice = this.activeVoices.get(note);
            if (voice) {
              this.releaseVoiceNode(voice, 0.09);
              this.activeVoices.delete(note);
              changed = true;
            }
            this.latchedKeys.delete(note);
          }
        }
        if (changed) this.emitVocoderNotesChange();
      }
    }
  }
}
