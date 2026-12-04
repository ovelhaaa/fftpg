/**
 * Web Audio Engine for Spectral Lab
 * Manages AudioContext, Blob-loaded AudioWorkletNode, and all 3 audio sources:
 * 1. Internal Generator (Synth Pad/Arp, Percussion Loop, Pink Noise)
 * 2. Local Audio File Player (Play/Pause with resume offset, Loop)
 * 3. Live Microphone / Interface Input (echoCancellation/noiseSuppression/autoGainControl OFF)
 *
 * M1.1 Reliability Closure:
 * - Explicit engine lifecycle state machine: IDLE, STARTING, RUNNING, STOPPING, FAILED, RECOVERING
 * - Canonical main-thread state model (requestedState, effectiveState, stateRevision, transactionId)
 *   with immutable worklet snapshots and strict semantic causal ordering
 * - Two-phase worklet confirmation handling: configured (applied) vs audioReady (ready)
 * - Real AudioWorklet failure handling & bounded recovery (max 1 automatic attempt + manual option)
 *   without duplicate nodes, listeners, timers, or leaked MediaStreams
 */

import { getWorkletModuleUrl } from '../dsp/worklet-loader.js';
import { cloneState, createDefaultState } from '../dsp/presets.js';
import {
  createDefaultModulationState,
  cloneModulationState,
  mergeModulationPatch,
} from '../dsp/modulation/default-state.js';
import { normalizeRawMidiBytes } from '../dsp/modulation/midi-learn.js';
import {
  GLOBAL_PARAM_SPECS,
  validateStftConfig,
} from '../dsp/registry/parameter-schema.js';

export const ENGINE_STATES = Object.freeze({
  IDLE: 'IDLE',
  STARTING: 'STARTING',
  RUNNING: 'RUNNING',
  STOPPING: 'STOPPING',
  FAILED: 'FAILED',
  RECOVERING: 'RECOVERING',
});

export const VALID_STFT_FFT_SIZES = GLOBAL_PARAM_SPECS.fftSize.values;
export const VALID_STFT_OVERLAPS = GLOBAL_PARAM_SPECS.overlap.values;
export const VALID_STFT_WINDOW_TYPES = GLOBAL_PARAM_SPECS.windowType.values;

export { validateStftConfig };

function safeSetTimeout(fn, ms) {
  return globalThis.setTimeout(fn, ms);
}

function safeClearTimeout(id) {
  if (id !== null && id !== undefined) {
    globalThis.clearTimeout(id);
  }
}

function mergeMidiBindingArrays(existing, incoming, conflictPolicy = 'incomingWins') {
  const result = Array.isArray(existing) ? existing.map((b) => ({ ...b })) : [];
  if (!Array.isArray(incoming)) return result;
  for (let i = 0; i < incoming.length; i++) {
    const raw = incoming[i];
    if (!raw || typeof raw !== 'object') continue;
    const cand = { ...raw };
    const candChan = cand.channel === undefined || cand.channel === null ? 0 : cand.channel;
    let idx = result.findIndex(
      (b) =>
        (b.channel === undefined ? 0 : b.channel) === candChan &&
        b.messageType === cand.messageType &&
        b.controller === cand.controller &&
        b.destination === cand.destination
    );
    if (idx < 0 && cand.id) {
      idx = result.findIndex((b) => b.id === cand.id);
    }
    if (idx >= 0) {
      if (conflictPolicy !== 'keepExisting') {
        cand.id = cand.id || result[idx].id;
        result[idx] = cand;
      }
    } else {
      result.push(cand);
    }
  }
  return result;
}

export class SpectralAudioEngine {
  constructor(callbacks = {}) {
    this.callbacks = callbacks;

    // Optional DI overrides for deterministic Node.js integration tests
    this._AudioContextClass = callbacks.AudioContextClass || null;
    this._AudioWorkletNodeClass = callbacks.AudioWorkletNodeClass || null;
    this._createWorkletBlobUrl =
      callbacks.getWorkletModuleUrl || callbacks.createWorkletBlobUrl || getWorkletModuleUrl;
    this._txTimeoutMs = typeof callbacks.transactionTimeoutMs === 'number'
      ? callbacks.transactionTimeoutMs
      : 2500;

    this.ctx = null;
    this.workletNode = null;
    this.workletModuleLoaded = false;
    this.inputGainNode = null;
    this.sidechainGainNode = null;
    this.masterGainNode = null;

    // Explicit engine lifecycle state machine (M1.1 Sec 7)
    this.engineState = ENGINE_STATES.IDLE;
    this.isRunning = false;
    this.lastError = null;
    this.autoRecoveryAttempted = false;
    this.recoveryAttempts = 0;
    this.recoveryInFlightPromise = null;
    this.awaitingRecoveryAudioReadyTxId = 0;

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

    // Canonical main-thread state & semantic transaction tracking (M1.1 Sec 4 / M6.1 Part D)
    this.masterNominalGain = 0.85;
    this.requestedState = createDefaultState();
    this.requestedState.modulation = createDefaultModulationState();
    this.effectiveState = createDefaultState();
    this.effectiveState.modulation = createDefaultModulationState();
    this.stateRevision = 0;
    this.effectiveRevision = 0;
    this.modulationRevision = 0;
    this.effectiveModulationRevision = 0;
    this.latestModulationTelemetry = null;
    this.midiLearnState = { learning: false, learnTarget: null, bindings: [] };
    this._pendingMidiLearnArm = null;
    this._pendingFactoryMemoryImports = new Map();
    this._requestedTempoRevision = 0;
    this.requestedConfig = { fftSize: 2048, overlap: 4, windowType: 'hann' };
    this.effectiveConfig = { fftSize: 2048, overlap: 4, windowType: 'hann' };
    this.currentStftSig = { fftSize: 2048, overlap: 4, windowType: 'hann' };

    this.reconfigTxCounter = 0;
    this.activeTxId = 0;
    this.lastAppliedTxId = 0;
    this.lastAudioReadyTxId = 0;
    this.lastTransitionCompleteTxId = 0;
    this.pendingTransactions = new Map(); // txId -> { revision, snapshot, applied, ready, settled }
    this.txTimeoutTimer = null;

    // Lifecycle & async race protection generation counters (M1.9 / M1.1 Sec 7)
    this.lifecycleGen = 0;
    this.startInFlightPromise = null;
    this.startInFlightGen = 0;
    this.micGen = 0;
    this.fileDecodeGen = 0;
    this.scFileDecodeGen = 0;

    // Coalesced high-rate parameter update queue (M1.9 / M1.1 Sec 4 / M2.0 Sec 5)
    this.pendingParamUpdates = new Map(); // `${moduleId}:${key}` -> { moduleId, key, value }
    this.pendingDryWet = null;
    this.pendingParamRevision = 0;
    this.paramFlushScheduled = false;
    this.paramFlushHandle = null;
    this.paramFlushUsesRaf = false;

    // Direct output recorder state
    this.recordDestNode = null;
    this.mediaRecorder = null;
    this.recordedChunks = [];
    this.isRecording = false;
    this.recordStartTime = 0;
    this.recordMimeType = '';
    this.recordStopResolver = null;

    // Backwards-compatible alias for canonical requestedState
    this.lastState = this.requestedState;
  }

  getEngineState() {
    return this.engineState;
  }

  _setEngineState(nextState, detail = null) {
    const prevState = this.engineState;
    this.engineState = nextState;
    this.isRunning = nextState === ENGINE_STATES.RUNNING;
    if (prevState !== nextState || detail !== null) {
      if (this.callbacks.onEngineStateChange) {
        this.callbacks.onEngineStateChange({
          state: nextState,
          previousState: prevState,
          detail,
          error: this.lastError,
          autoRecoveryAttempted: this.autoRecoveryAttempted,
          recoveryAttempts: this.recoveryAttempts,
        });
      }
    }
  }

  _resolveAudioContextClass() {
    if (this._AudioContextClass) return this._AudioContextClass;
    if (typeof window !== 'undefined') {
      return window.AudioContext || window.webkitAudioContext || null;
    }
    return globalThis.AudioContext || null;
  }

  _resolveAudioWorkletNodeClass() {
    if (this._AudioWorkletNodeClass) return this._AudioWorkletNodeClass;
    if (typeof window !== 'undefined' && window.AudioWorkletNode) {
      return window.AudioWorkletNode;
    }
    return globalThis.AudioWorkletNode || null;
  }

  _normalizeStateSnapshot(state) {
    const base = createDefaultState();
    if (!state || typeof state !== 'object') {
      base.modulation = createDefaultModulationState();
      return base;
    }
    const cloned = cloneState(state);
    if (cloned.presetName) base.presetName = cloned.presetName;
    if (cloned.global && typeof cloned.global === 'object') {
      Object.assign(base.global, cloned.global);
    }
    if (Array.isArray(cloned.chainOrder)) {
      base.chainOrder = cloned.chainOrder.slice();
    }
    if (cloned.modules && typeof cloned.modules === 'object') {
      for (const id of Object.keys(base.modules)) {
        if (cloned.modules[id] && typeof cloned.modules[id] === 'object') {
          Object.assign(base.modules[id], cloned.modules[id]);
        }
      }
    }
    if (cloned.memoryAssets && typeof cloned.memoryAssets === 'object') {
      base.memoryAssets = cloned.memoryAssets;
    }
    if (cloned.auditionSettings) base.auditionSettings = cloned.auditionSettings;
    if (cloned.modulation && typeof cloned.modulation === 'object') {
      base.modulation = cloneModulationState(cloned.modulation);
    }
    return base;
  }

  _cancelParamFlushSchedule() {
    if (this.paramFlushScheduled && this.paramFlushHandle !== null) {
      if (this.paramFlushUsesRaf && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(this.paramFlushHandle);
      } else {
        safeClearTimeout(this.paramFlushHandle);
      }
      this.paramFlushScheduled = false;
      this.paramFlushHandle = null;
      this.paramFlushUsesRaf = false;
    }
  }

  _clearPendingParamQueue() {
    this._cancelParamFlushSchedule();
    this.pendingParamUpdates.clear();
    this.pendingDryWet = null;
    this.pendingParamRevision = 0;
  }

  clearReconfigTimers() {
    if (this.txTimeoutTimer !== null) {
      safeClearTimeout(this.txTimeoutTimer);
      this.txTimeoutTimer = null;
    }
    this.pendingTransactions.clear();
    this.awaitingRecoveryAudioReadyTxId = 0;
  }

  _armTransactionWatchdog(txId) {
    if (this.txTimeoutTimer !== null) {
      safeClearTimeout(this.txTimeoutTimer);
      this.txTimeoutTimer = null;
    }
    if (this._txTimeoutMs <= 0) return;
    this.txTimeoutTimer = safeSetTimeout(() => {
      this.txTimeoutTimer = null;
      if (this.activeTxId !== txId) return;
      const entry = this.pendingTransactions.get(txId);
      if (!entry || (entry.applied && entry.ready)) return;
      // Only flag timeout if engine is supposed to be actively running or recovering
      if (this.engineState !== ENGINE_STATES.RUNNING && this.engineState !== ENGINE_STATES.RECOVERING) {
        return;
      }
      if (this.awaitingRecoveryAudioReadyTxId === txId) {
        this.awaitingRecoveryAudioReadyTxId = 0;
        this.restoreMasterGainSafe();
      }
      if (this.callbacks.onTransactionTimeout) {
        this.callbacks.onTransactionTimeout({
          transactionId: txId,
          applied: entry.applied,
          ready: entry.ready,
          requestedConfig: { ...this.requestedConfig },
        });
      }
    }, this._txTimeoutMs);
  }

  _detachAndDisposeWorkletNode() {
    this._cancelParamFlushSchedule();
    this.clearReconfigTimers();

    if (this.masterGainNode && this.ctx) {
      try {
        const now = this.ctx.currentTime;
        this.masterGainNode.gain.cancelScheduledValues(now);
        this.masterGainNode.gain.setValueAtTime(0, now);
      } catch {
        // ignore if context closed
      }
    }

    const oldNode = this.workletNode;
    this.workletNode = null;

    if (oldNode) {
      oldNode.onprocessorerror = null;
      if (oldNode.port) {
        oldNode.port.onmessage = null;
        try {
          if (typeof oldNode.port.close === 'function') {
            oldNode.port.close();
          }
        } catch {
          // ignore
        }
      }
      if (this.inputGainNode) {
        try {
          this.inputGainNode.disconnect(oldNode);
        } catch {
          // ignore
        }
      }
      if (this.sidechainGainNode) {
        try {
          this.sidechainGainNode.disconnect(oldNode);
        } catch {
          // ignore
        }
      }
      try {
        oldNode.disconnect();
      } catch {
        // ignore
      }
    }
  }

  _attachWorkletNode(ctx, stateSnapshot) {
    const WorkletNodeCtor = this._resolveAudioWorkletNodeClass();
    if (!WorkletNodeCtor) {
      throw new Error('AudioWorkletNode não é suportado neste navegador.');
    }

    const node = new WorkletNodeCtor(ctx, 'spectral-lab-processor', {
      numberOfInputs: 2,
      numberOfOutputs: 1,
      outputChannelCount: [2],
      channelCount: 2,
      channelCountMode: 'explicit',
      processorOptions: {
        initialConfig: stateSnapshot && stateSnapshot.global ? { ...stateSnapshot.global } : {},
      },
    });

    node.onprocessorerror = (event) => {
      // Ignore stale events from a previously detached/disposed worklet node
      if (this.workletNode !== node) return;
      this._handleWorkletFailure(event);
    };

    node.port.onmessage = (event) => {
      // Ignore stale messages from a previously detached/disposed worklet node
      if (this.workletNode !== node) return;
      const msg = event && event.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'spectrum') {
        if (msg.modulationTelemetry) {
          this.latestModulationTelemetry = msg.modulationTelemetry;
          if (this.callbacks.onModulationTelemetry) {
            this.callbacks.onModulationTelemetry(msg.modulationTelemetry);
          }
        }
        if (this.callbacks.onSpectrum) {
          this.callbacks.onSpectrum(msg);
        }
      } else if (msg.type === 'configured') {
        this.handleWorkletConfigured(msg);
      } else if (msg.type === 'audioReady') {
        this.handleWorkletAudioReady(msg);
      } else if (msg.type === 'transitionComplete') {
        this.handleWorkletTransitionComplete(msg);
      } else if (msg.type === 'stateAck') {
        this.handleWorkletStateAck(msg);
      } else if (msg.type === 'modulationAck') {
        this.handleWorkletModulationAck(msg);
      } else if (msg.type === 'midiLearnStatus') {
        this.handleWorkletMidiLearnStatus(msg);
      } else if (msg.type === 'diagnostics' && this.callbacks.onDiagnostics) {
        this.callbacks.onDiagnostics(msg);
      } else if (msg.type === 'memoryBank' && this.callbacks.onMemoryBank) {
        this.callbacks.onMemoryBank(msg.summary, msg.importResult || null);
      } else if (msg.type === 'memoryExport' && this.callbacks.onMemoryExport) {
        this.callbacks.onMemoryExport(msg.slotId, msg.asset);
      } else if (msg.type === 'looperExport' && this.callbacks.onLooperExport) {
        this.callbacks.onLooperExport(msg.asset);
      }
    };

    this.workletNode = node;
    this.inputGainNode.connect(node, 0, 0);
    this.sidechainGainNode.connect(node, 0, 1);
    node.connect(this.masterGainNode);
    return node;
  }

  async _createFreshContextAndGraph(stateSnapshot, expectedGen) {
    const AudioCtx = this._resolveAudioContextClass();
    if (!AudioCtx) {
      throw new Error('Web Audio API não é suportada neste navegador.');
    }

    const freshCtx = new AudioCtx({ latencyHint: 'interactive' });
    this.ctx = freshCtx;
    this.workletModuleLoaded = false;

    const workletUrl = this._createWorkletBlobUrl();
    try {
      try {
        await freshCtx.audioWorklet.addModule(workletUrl);
      } finally {
        if (
          typeof URL !== 'undefined' &&
          typeof URL.revokeObjectURL === 'function' &&
          typeof workletUrl === 'string' &&
          workletUrl.startsWith('blob:')
        ) {
          try {
            URL.revokeObjectURL(workletUrl);
          } catch {
            // ignore
          }
        }
      }

      if (expectedGen !== this.lifecycleGen) {
        await this._cleanupFailedContext(freshCtx);
        return false;
      }

      this.workletModuleLoaded = true;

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

      this.masterGainNode = freshCtx.createGain();
      this.masterGainNode.gain.value = this.masterNominalGain;
      this.masterGainNode.connect(freshCtx.destination);

      this._attachWorkletNode(freshCtx, stateSnapshot);
      return true;
    } catch (err) {
      await this._cleanupFailedContext(freshCtx);
      throw err;
    }
  }

  async _cleanupFailedContext(ctxToClose) {
    this._detachAndDisposeWorkletNode();
    this.inputGainNode = null;
    this.sidechainGainNode = null;
    this.vocSynthBus = null;
    this.vocSynthShelf = null;
    this.masterGainNode = null;
    this.recordDestNode = null;
    this.workletModuleLoaded = false;
    this.pinkBuffer = null;
    this.noiseBuffer = null;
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
    if (initialState) {
      this.requestedState = this._normalizeStateSnapshot(initialState);
      this.lastState = this.requestedState;
      this.stateRevision++;
      this._requestedTempoRevision = ++this.modulationRevision;
      this.requestedConfig = {
        fftSize: this.requestedState.global.fftSize,
        overlap: this.requestedState.global.overlap,
        windowType: this.requestedState.global.windowType,
      };
      this.currentStftSig = { ...this.requestedConfig };
    }

    // Coalesce ONLY when an active, non-aborted start() of the SAME generation is in flight (M1.1 Sec 7 fix)
    if (
      this.startInFlightPromise &&
      this.startInFlightGen === this.lifecycleGen &&
      this.engineState === ENGINE_STATES.STARTING
    ) {
      return this.startInFlightPromise;
    }

    // If recovery is currently in flight, wait for it to settle cleanly before starting
    if (this.recoveryInFlightPromise) {
      try {
        await this.recoveryInFlightPromise;
      } catch {
        // proceed to fresh start
      }
      if (this.engineState === ENGINE_STATES.RUNNING && this.ctx && this.workletNode) {
        return;
      }
    }

    const myGen = ++this.lifecycleGen;
    this.lastError = null;
    this.autoRecoveryAttempted = false;
    this._setEngineState(ENGINE_STATES.STARTING, 'starting');

    const runStart = async () => {
      try {
        const snapshot = cloneState(this.requestedState);

        if (!this.ctx || this.ctx.state === 'closed' || !this.workletNode) {
          if (this.ctx) {
            await this._cleanupFailedContext(this.ctx);
          }
          const created = await this._createFreshContextAndGraph(snapshot, myGen);
          if (!created || myGen !== this.lifecycleGen) {
            return;
          }

          this.effectiveConfig = {
            fftSize: snapshot.global.fftSize,
            overlap: snapshot.global.overlap,
            windowType: snapshot.global.windowType,
          };
          this.currentStftSig = { ...this.effectiveConfig };

          this._postTransactionalFullState(snapshot, 'RESET', false);
        } else {
          // Resuming after stop(): reset transport/temporal DSP state & sync canonical state
          this.restoreMasterGainSafe();
          this.resetWorkletState('transport');
          this._postTransactionalFullState(snapshot, 'RESET', false);
        }

        if (myGen !== this.lifecycleGen || !this.ctx) return;

        if (this.ctx.state === 'suspended') {
          await this.ctx.resume();
        }

        if (myGen !== this.lifecycleGen) {
          if (this.ctx && this.ctx.state === 'running') {
            try {
              await this.ctx.suspend();
            } catch {
              // ignore
            }
          }
          return;
        }

        this._setEngineState(ENGINE_STATES.RUNNING, 'started');
        await this.activateCurrentSource();
        if (myGen !== this.lifecycleGen || this.engineState !== ENGINE_STATES.RUNNING) return;
        this.activateSidechainSource();
      } catch (err) {
        if (myGen === this.lifecycleGen) {
          this.lastError = (err && err.message) || String(err);
          this._setEngineState(ENGINE_STATES.FAILED, 'start_failed');
        }
        throw err;
      }
    };

    const promise = runStart();
    this.startInFlightPromise = promise;
    this.startInFlightGen = myGen;
    try {
      await promise;
    } finally {
      if (this.startInFlightPromise === promise) {
        this.startInFlightPromise = null;
        this.startInFlightGen = 0;
      }
    }
  }

  async stop() {
    this.lifecycleGen++;
    this._setEngineState(ENGINE_STATES.STOPPING, 'stopping');

    if (this.isRecording) {
      await this.stopRecording();
    }

    this._clearPendingParamQueue();
    this.clearReconfigTimers();
    this.stopInternalGenerator();
    this.stopFileSource(true);
    this.stopMic();
    this.vocoderAllNotesOff();
    this.stopSidechainFileSource(true);
    this.stopSidechainNoise();

    if (this.workletNode) {
      this.resetWorkletState('transport');
    }
    this.restoreMasterGainSafe();

    if (this.ctx && this.ctx.state === 'running') {
      try {
        await this.ctx.suspend();
      } catch {
        // ignore
      }
    }

    this._setEngineState(ENGINE_STATES.IDLE, 'stopped');
  }

  // --- Real AudioWorklet Failure & Recovery (M1.1 Sec 7) ---

  _handleWorkletFailure(event) {
    const errMsg =
      (event && event.message) ||
      'Erro interno no AudioWorklet DSP.';
    this.lastError = errMsg;

    // 1. Safely mute, disconnect, and dispose the faulty AudioWorkletNode immediately
    this._detachAndDisposeWorkletNode();
    this._setEngineState(ENGINE_STATES.FAILED, 'processorerror');

    const willAutoRecover = !this.autoRecoveryAttempted;
    if (this.callbacks.onProcessorError) {
      this.callbacks.onProcessorError(errMsg, {
        recovering: willAutoRecover,
        canManualRecover: true,
        autoRecoveryAttempted: this.autoRecoveryAttempted,
      });
    }

    // 2. Bounded automatic recovery: at most 1 automatic attempt to prevent infinite crash loops
    if (willAutoRecover) {
      this.autoRecoveryAttempted = true;
      void this.recoverWorklet({ automatic: true });
    }
  }

  async recoverWorklet({ automatic = false } = {}) {
    if (this.recoveryInFlightPromise) {
      return this.recoveryInFlightPromise;
    }
    if (this.engineState === ENGINE_STATES.IDLE || this.engineState === ENGINE_STATES.STOPPING) {
      return false;
    }

    // Manual recovery resets the automatic retry latch once healthy recovery is explicitly requested
    if (!automatic) {
      this.autoRecoveryAttempted = false;
    }

    const myGen = this.lifecycleGen;
    this.recoveryAttempts++;
    this._setEngineState(ENGINE_STATES.RECOVERING, automatic ? 'auto_recovery' : 'manual_recovery');

    const runRecovery = async () => {
      try {
        this._detachAndDisposeWorkletNode();
        this._clearPendingParamQueue();

        const snapshot = cloneState(this.requestedState);
        let rebuiltFullContext = false;

        // Prefer lightweight worklet node replacement on the existing healthy AudioContext
        // so existing MediaStream / decoded buffers are preserved with zero duplication.
        if (this.ctx && this.ctx.state !== 'closed' && this.workletModuleLoaded && this.inputGainNode && this.sidechainGainNode && this.masterGainNode) {
          try {
            this._attachWorkletNode(this.ctx, snapshot);
          } catch {
            rebuiltFullContext = true;
          }
        } else {
          rebuiltFullContext = true;
        }

        if (rebuiltFullContext) {
          // Stop all active source nodes & tracks cleanly before recreating context (zero leaks)
          this.stopInternalGenerator();
          this.stopFileSource(false);
          this.stopMic();
          this.vocoderAllNotesOff();
          this.stopSidechainFileSource(false);
          this.stopSidechainNoise();

          if (this.ctx) {
            await this._cleanupFailedContext(this.ctx);
          }
          if (myGen !== this.lifecycleGen) return false;

          const created = await this._createFreshContextAndGraph(snapshot, myGen);
          if (!created || myGen !== this.lifecycleGen) return false;

          // Keep output muted until recovered worklet warms up
          if (this.masterGainNode && this.ctx) {
            const now = this.ctx.currentTime;
            this.masterGainNode.gain.cancelScheduledValues(now);
            this.masterGainNode.gain.setValueAtTime(0, now);
          }
        }

        if (myGen !== this.lifecycleGen || !this.ctx || !this.workletNode) {
          return false;
        }

        if (this.ctx.state === 'suspended') {
          await this.ctx.resume();
        }
        if (myGen !== this.lifecycleGen) return false;

        // Restore full canonical state with forced warm-up so audio fades in cleanly after STFT warm-up
        const txId = this._postTransactionalFullState(snapshot, 'RESET', true);
        this.awaitingRecoveryAudioReadyTxId = txId;

        if (rebuiltFullContext) {
          await this.activateCurrentSource();
          if (myGen !== this.lifecycleGen) return false;
          this.activateSidechainSource();
        }

        // Restore master gain smoothly once worklet is wired (worklet itself keeps output muted during WARM_UP)
        if (this.masterGainNode && this.ctx) {
          const now = this.ctx.currentTime;
          this.masterGainNode.gain.cancelScheduledValues(now);
          this.masterGainNode.gain.setValueAtTime(this.masterNominalGain, now);
        }

        this.lastError = null;
        this._setEngineState(ENGINE_STATES.RUNNING, automatic ? 'recovered_auto' : 'recovered_manual');
        if (this.callbacks.onRecovered) {
          this.callbacks.onRecovered({
            automatic,
            rebuiltFullContext,
            transactionId: txId,
            recoveryAttempts: this.recoveryAttempts,
          });
        }
        return true;
      } catch (err) {
        if (myGen !== this.lifecycleGen) return false;
        this._detachAndDisposeWorkletNode();
        const errMsg = (err && err.message) || 'Falha ao recuperar o motor AudioWorklet.';
        this.lastError = errMsg;
        this._setEngineState(ENGINE_STATES.FAILED, 'recovery_failed');
        if (this.callbacks.onProcessorError) {
          this.callbacks.onProcessorError(errMsg, {
            recovering: false,
            canManualRecover: true,
            recoveryFailed: true,
          });
        }
        return false;
      }
    };

    const promise = runRecovery();
    this.recoveryInFlightPromise = promise;
    try {
      return await promise;
    } finally {
      if (this.recoveryInFlightPromise === promise) {
        this.recoveryInFlightPromise = null;
      }
    }
  }

  getSampleRate() {
    return this.ctx ? this.ctx.sampleRate : 48000;
  }

  restoreMasterGainSafe() {
    if (!this.ctx || !this.masterGainNode) return;
    try {
      const now = this.ctx.currentTime;
      this.masterGainNode.gain.cancelScheduledValues(now);
      this.masterGainNode.gain.setValueAtTime(this.masterNominalGain, now);
    } catch {
      // ignore if closed
    }
  }

  // --- Confirmed DSP Delta Application & Protocol Confirmations (M1.1 + M2.0 Sec 5/6) ---

  _applyConfirmedDeltaToEffectiveState(applied) {
    if (!applied || typeof applied !== 'object') return;
    if (applied.fullSnapshot && typeof applied.fullSnapshot === 'object') {
      const snap = applied.fullSnapshot;
      if (snap.config) {
        this.effectiveState.global.fftSize = snap.config.fftSize;
        this.effectiveState.global.overlap = snap.config.overlap;
        this.effectiveState.global.windowType = snap.config.windowType;
      }
      if (typeof snap.dryWet === 'number') {
        this.effectiveState.global.dryWet = snap.dryWet;
      }
      if (Array.isArray(snap.chainOrder)) {
        this.effectiveState.chainOrder = snap.chainOrder.slice();
      }
      if (snap.modules && typeof snap.modules === 'object') {
        for (const id of Object.keys(snap.modules)) {
          if (!this.effectiveState.modules[id]) {
            this.effectiveState.modules[id] = {};
          }
          const src = snap.modules[id];
          const dst = this.effectiveState.modules[id];
          for (const key of Object.keys(src)) {
            dst[key] = Array.isArray(src[key]) ? src[key].slice() : src[key];
          }
        }
      }
      if (snap.modulation && typeof snap.modulation === 'object') {
        this.effectiveState.modulation = cloneModulationState(snap.modulation);
      }
    }
    if (applied.config && typeof applied.config === 'object') {
      this.effectiveState.global.fftSize = applied.config.fftSize;
      this.effectiveState.global.overlap = applied.config.overlap;
      this.effectiveState.global.windowType = applied.config.windowType;
      this.effectiveConfig = {
        fftSize: applied.config.fftSize,
        overlap: applied.config.overlap,
        windowType: applied.config.windowType,
      };
      this.currentStftSig = { ...this.effectiveConfig };
    }
    if (typeof applied.dryWet === 'number') {
      this.effectiveState.global.dryWet = applied.dryWet;
    }
    if (Array.isArray(applied.chainOrder)) {
      this.effectiveState.chainOrder = applied.chainOrder.slice();
    }
    if (Array.isArray(applied.updates)) {
      for (let i = 0; i < applied.updates.length; i++) {
        const u = applied.updates[i];
        if (!u || typeof u !== 'object') continue;
        if (!this.effectiveState.modules[u.moduleId]) {
          this.effectiveState.modules[u.moduleId] = {};
        }
        this.effectiveState.modules[u.moduleId][u.key] = Array.isArray(u.value)
          ? u.value.slice()
          : u.value;
      }
    }
  }

  handleWorkletStateAck(msg) {
    const rev = typeof msg.revision === 'number' ? msg.revision : 0;
    if (rev > 0 && rev < this.effectiveRevision) {
      return;
    }
    this._applyConfirmedDeltaToEffectiveState(msg.applied);
    if (rev > this.effectiveRevision) {
      this.effectiveRevision = rev;
    }
    if (this.callbacks.onStateSync) {
      this.callbacks.onStateSync({
        revision: this.effectiveRevision,
        effectiveState: this.effectiveState,
        applied: msg.applied || null,
      });
    }
  }

  handleWorkletModulationAck(msg) {
    const rev = typeof msg.revision === 'number' ? msg.revision : 0;
    const status = msg.status === 'rejected' || msg.ok === false ? 'rejected' : 'applied';
    const ok = status === 'applied';

    // Strictly ignore out-of-order / stale ACKs older than already applied effective revision
    if (rev > 0 && rev < this.effectiveModulationRevision) {
      return;
    }

    if (ok && msg.modulation && typeof msg.modulation === 'object') {
      this.effectiveState.modulation = cloneModulationState(msg.modulation);
      if (rev > this.effectiveModulationRevision) {
        this.effectiveModulationRevision = rev;
      }
    }

    const isLatestRequested = rev === 0 || rev >= this.modulationRevision;
    // Tap tempo is computed by the DSP. Adopt its acknowledged BPM without
    // overwriting newer explicit tempo edits or unrelated pending controls.
    const acknowledgedBpm = msg.modulation?.transport?.bpm;
    if (ok && rev > 0 && rev >= this._requestedTempoRevision &&
        (msg.kind === 'tapTempo' || isLatestRequested) &&
        Number.isFinite(acknowledgedBpm)) {
      this._ensureRequestedModulation().transport.bpm = acknowledgedBpm;
    }
    if (this.callbacks.onModulationAck) {
      this.callbacks.onModulationAck({
        ...msg,
        ok,
        status,
        error: msg.error || msg.reason || null,
        isLatestRequested,
        requestedRevision: this.modulationRevision,
        effectiveRevision: this.effectiveModulationRevision,
      });
    }
  }

  handleWorkletMidiLearnStatus(msg) {
    const bindings = Array.isArray(msg.bindings) ? msg.bindings.map((b) => ({ ...b })) : [];
    this.midiLearnState = {
      learning: Boolean(msg.learning),
      learnTarget: msg.learnTarget || null,
      bindings,
    };
    if (msg.learnedBinding) {
      if (!this.requestedState.modulation) {
        this.requestedState.modulation = createDefaultModulationState();
      }
      this.requestedState.modulation.midiBindings = bindings.map((b) => ({ ...b }));
      if (!this.effectiveState.modulation) {
        this.effectiveState.modulation = createDefaultModulationState();
      }
      this.effectiveState.modulation.midiBindings = bindings.map((b) => ({ ...b }));
    }
    if (this.callbacks.onMidiLearnStatus) {
      this.callbacks.onMidiLearnStatus(msg);
    }
  }

  handleWorkletConfigured(msg) {
    const txId = typeof msg.transactionId === 'number' ? msg.transactionId : 0;

    // Strictly ignore stale transaction confirmations when a newer transaction is active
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
      this.effectiveState.global.fftSize = cfg.fftSize;
      this.effectiveState.global.overlap = cfg.overlap;
      this.effectiveState.global.windowType = cfg.windowType;
    }

    if (txId > 0) {
      this.lastAppliedTxId = Math.max(this.lastAppliedTxId, txId);
      const entry = this.pendingTransactions.get(txId);
      if (entry) {
        entry.applied = true;
        if (entry.snapshot && !(msg.applied && msg.applied.fullSnapshot)) {
          // Baseline from entry snapshot only when worklet didn't provide an authoritative fullSnapshot
          this.effectiveState = cloneState(entry.snapshot);
        }
        if (entry.revision > this.effectiveRevision) {
          this.effectiveRevision = entry.revision;
        }
        // Clean up superseded older entries
        for (const key of Array.from(this.pendingTransactions.keys())) {
          if (key < txId) this.pendingTransactions.delete(key);
        }
      }
    }

    // Apply authoritative DSP-sanitized snapshot & any causally drained trailing updates
    if (msg.applied) {
      this._applyConfirmedDeltaToEffectiveState(msg.applied);
    }
    const msgRev = typeof msg.revision === 'number' ? msg.revision : 0;
    if (msgRev > this.effectiveRevision) {
      this.effectiveRevision = msgRev;
    }
    const msgModRev = typeof msg.modulationRevision === 'number' ? msg.modulationRevision : 0;
    if (msgModRev > this.effectiveModulationRevision) {
      this.effectiveModulationRevision = msgModRev;
    }

    // A queued factory asset belongs to the latest requested preset and must
    // be imported only after its STFT configuration has actually been applied.
    if (this.workletNode && txId > 0 && txId === this.activeTxId) {
      const pending = Array.from(this._pendingFactoryMemoryImports.values());
      this._pendingFactoryMemoryImports.clear();
      for (const entry of pending) {
        this.workletNode.port.postMessage({ type: 'memoryImport', ...entry });
      }
    }

    if (this.callbacks.onConfigured) {
      this.callbacks.onConfigured(msg);
    }
  }

  handleWorkletAudioReady(msg) {
    const txId = typeof msg.transactionId === 'number' ? msg.transactionId : 0;

    // Strictly ignore stale audioReady events from superseded transactions
    if (txId > 0 && this.activeTxId > 0 && txId < this.activeTxId) {
      return;
    }

    if (txId > 0) {
      this.lastAudioReadyTxId = Math.max(this.lastAudioReadyTxId, txId);
      const entry = this.pendingTransactions.get(txId);
      if (entry) {
        entry.ready = true;
        this.pendingTransactions.delete(txId);
      }
      if (txId === this.activeTxId && this.txTimeoutTimer !== null) {
        safeClearTimeout(this.txTimeoutTimer);
        this.txTimeoutTimer = null;
      }
      if (this.awaitingRecoveryAudioReadyTxId === txId) {
        this.awaitingRecoveryAudioReadyTxId = 0;
        this.restoreMasterGainSafe();
      }
    }

    if (this.callbacks.onAudioReady) {
      this.callbacks.onAudioReady(msg);
    }
  }

  handleWorkletTransitionComplete(msg) {
    const txId = typeof msg.transactionId === 'number' ? msg.transactionId : 0;
    if (txId > 0 && this.activeTxId > 0 && txId < this.activeTxId) {
      return;
    }
    if (txId > 0) {
      this.lastTransitionCompleteTxId = Math.max(this.lastTransitionCompleteTxId, txId);
    }
    if (this.callbacks.onTransitionComplete) {
      this.callbacks.onTransitionComplete(msg);
    }
  }

  // --- Coalesced Worklet Messaging with Strict Causal Ordering (M1.1 Sec 4 / M2.0 Sec 5) ---

  _scheduleParamFlush() {
    if (this.paramFlushScheduled) return;
    this.paramFlushScheduled = true;
    const flush = () => {
      this.paramFlushScheduled = false;
      this.paramFlushHandle = null;
      this.paramFlushUsesRaf = false;
      this.flushPendingParams();
    };
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      this.paramFlushUsesRaf = true;
      this.paramFlushHandle = window.requestAnimationFrame(flush);
    } else {
      this.paramFlushUsesRaf = false;
      this.paramFlushHandle = safeSetTimeout(flush, 16);
    }
  }

  flushPendingParams() {
    this._cancelParamFlushSchedule();

    const hasParams = this.pendingParamUpdates.size > 0;
    const hasDryWet = this.pendingDryWet !== null;
    if (!hasParams && !hasDryWet) return;

    const updates = hasParams ? Array.from(this.pendingParamUpdates.values()) : [];
    const dryWet = this.pendingDryWet;
    const revision = this.pendingParamRevision || this.stateRevision;
    this.pendingParamUpdates.clear();
    this.pendingDryWet = null;
    this.pendingParamRevision = 0;

    if (!this.workletNode) return;
    const msg = { type: 'batchParams', revision, updates };
    if (dryWet !== null) {
      msg.dryWet = dryWet;
    }
    this.workletNode.port.postMessage(msg);
  }

  _postTransactionalFullState(immutableSnapshot, statePolicy = 'RESET', forceWarmup = false, recallOptions = {}) {
    if (!this.workletNode) return 0;
    const txId = ++this.reconfigTxCounter;
    this.activeTxId = txId;
    const revision = this.stateRevision;
    this.pendingTransactions.set(txId, {
      revision,
      snapshot: cloneState(immutableSnapshot),
      applied: false,
      ready: false,
      settled: false,
    });
    this.workletNode.port.postMessage({
      type: 'fullState',
      transactionId: txId,
      revision,
      modulationRevision: this.modulationRevision,
      state: immutableSnapshot,
      statePolicy,
      memoryPolicy: recallOptions.memoryPolicy || 'PRESERVE',
      transportPolicy: recallOptions.transportPolicy || 'preset',
      midiBindingsPolicy: recallOptions.midiBindingsPolicy || 'preserve',
      forceWarmup: Boolean(forceWarmup),
    });
    this._armTransactionWatchdog(txId);
    if (this._pendingMidiLearnArm) {
      const pending = this._pendingMidiLearnArm;
      this._pendingMidiLearnArm = null;
      this.workletNode.port.postMessage({
        type: 'midiLearnArm',
        destination: pending.destination,
        options: pending.options || {},
      });
    }
    return txId;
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

  configureStft(fftSizeOrObj, overlap, windowType) {
    let fftSize = fftSizeOrObj;
    let nextOverlap = overlap;
    let nextWindow = windowType;

    if (fftSizeOrObj && typeof fftSizeOrObj === 'object') {
      fftSize = fftSizeOrObj.fftSize !== undefined ? fftSizeOrObj.fftSize : this.requestedState.global.fftSize;
      nextOverlap = fftSizeOrObj.overlap !== undefined ? fftSizeOrObj.overlap : this.requestedState.global.overlap;
      nextWindow = fftSizeOrObj.windowType !== undefined ? fftSizeOrObj.windowType : this.requestedState.global.windowType;
    } else {
      if (nextOverlap === undefined) nextOverlap = this.requestedState.global.overlap;
      if (nextWindow === undefined) nextWindow = this.requestedState.global.windowType;
    }

    // M2.0 Sec 8: Validate STFT configuration BEFORE mutating requestedState or bumping revision!
    const check = validateStftConfig(fftSize, nextOverlap, nextWindow);
    if (!check.valid) {
      if (this.callbacks.onInvalidConfig) {
        this.callbacks.onInvalidConfig({
          method: 'configureStft',
          reason: check.reason,
          input: { fftSize, overlap: nextOverlap, windowType: nextWindow },
        });
      }
      return false;
    }

    // 1. Update canonical requestedState immediately (preserving all modules & chainOrder!)
    this.requestedState.global.fftSize = fftSize;
    this.requestedState.global.overlap = nextOverlap;
    this.requestedState.global.windowType = nextWindow;
    this.stateRevision++;
    this.requestedConfig = { fftSize, overlap: nextOverlap, windowType: nextWindow };
    this.currentStftSig = { fftSize, overlap: nextOverlap, windowType: nextWindow };

    if (!this.workletNode) return true;

    // 2. Flush any earlier parameter edits BEFORE dispatching configure so causal order is exact
    this.flushPendingParams();

    // 3. Dispatch immutable transactional configure directly to worklet sample-clock state machine
    const txId = ++this.reconfigTxCounter;
    this.activeTxId = txId;
    const revision = this.stateRevision;
    this.pendingTransactions.set(txId, {
      revision,
      snapshot: cloneState(this.requestedState),
      applied: false,
      ready: false,
      settled: false,
    });
    this.workletNode.port.postMessage({
      type: 'configure',
      transactionId: txId,
      revision,
      config: { fftSize, overlap: nextOverlap, windowType: nextWindow },
      fftSize,
      overlap: nextOverlap,
      windowType: nextWindow,
      resetState: true,
    });
    this._armTransactionWatchdog(txId);
    return true;
  }

  setDryWet(value) {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      if (this.callbacks.onInvalidConfig) {
        this.callbacks.onInvalidConfig({ method: 'setDryWet', reason: `dryWet inválido: ${String(value)}`, input: value });
      }
      return false;
    }
    const clamped = Math.max(0, Math.min(1, value));
    this.requestedState.global.dryWet = clamped;
    this.stateRevision++;
    if (!this.workletNode) return true;
    this.pendingDryWet = clamped;
    this.pendingParamRevision = this.stateRevision;
    this._scheduleParamFlush();
    return true;
  }

  setChainOrder(order) {
    if (!Array.isArray(order)) {
      if (this.callbacks.onInvalidConfig) {
        this.callbacks.onInvalidConfig({ method: 'setChainOrder', reason: 'chainOrder deve ser um array', input: order });
      }
      return false;
    }
    const clonedOrder = order.slice();
    this.requestedState.chainOrder = clonedOrder.slice();
    this.stateRevision++;
    if (!this.workletNode) return true;
    // Flush earlier param edits first so chainOrder applies in exact causal order
    this.flushPendingParams();
    this.workletNode.port.postMessage({
      type: 'chainOrder',
      revision: this.stateRevision,
      order: clonedOrder,
    });
    return true;
  }

  setModuleParam(moduleId, key, value) {
    if (typeof moduleId !== 'string' || typeof key !== 'string') return false;
    const clonedValue = Array.isArray(value) ? value.slice() : value;
    // Always mutate canonical requestedState immediately so latest user intent is never lost
    if (this.requestedState.modules && this.requestedState.modules[moduleId]) {
      this.requestedState.modules[moduleId][key] = Array.isArray(clonedValue)
        ? clonedValue.slice()
        : clonedValue;
    }
    this.stateRevision++;

    if (!this.workletNode) return true;
    // Coalesce high-rate updates preserving final value per (moduleId, key)
    this.pendingParamUpdates.set(`${moduleId}:${key}`, {
      moduleId,
      key,
      value: clonedValue,
    });
    this.pendingParamRevision = this.stateRevision;
    this._scheduleParamFlush();
    return true;
  }

  applyFullState(state, statePolicyOrOptions = 'RESET') {
    const opts =
      typeof statePolicyOrOptions === 'string'
        ? { statePolicy: statePolicyOrOptions }
        : statePolicyOrOptions || {};
    const statePolicy = opts.statePolicy || 'RESET';
    const prevMod = this.requestedState && this.requestedState.modulation
      ? cloneModulationState(this.requestedState.modulation)
      : createDefaultModulationState();

    // 1. Canonicalize & snapshot immediately (immutable snapshot decouples from later UI mutations!)
    const normalized = this._normalizeStateSnapshot(state);
    // Keep canonical requestedState.modulation synced (resetting to defaults when loading static preset,
    // while honoring midiBindingsPolicy/transportPolicy and passing clean preset snapshot to worklet)
    const dispatchSnapshot = cloneState(normalized);
    const midiPolicy =
      opts.midiBindingsPolicy === 'replace' || opts.midiBindingsPolicy === 'merge'
        ? opts.midiBindingsPolicy
        : 'preserve';
    if (!normalized.modulation) {
      const resetMod = createDefaultModulationState();
      if (opts.transportPolicy === 'preserve') {
        resetMod.transport = { ...prevMod.transport };
      }
      if (midiPolicy !== 'replace') {
        resetMod.midiBindings = prevMod.midiBindings.map((b) => ({ ...b }));
      }
      normalized.modulation = resetMod;
    } else if (midiPolicy === 'preserve') {
      normalized.modulation.midiBindings = prevMod.midiBindings.map((b) => ({ ...b }));
    } else if (midiPolicy === 'merge') {
      normalized.modulation.midiBindings = mergeMidiBindingArrays(
        prevMod.midiBindings,
        normalized.modulation.midiBindings,
        opts.midiConflictPolicy || 'incomingWins'
      );
    }

    this.requestedState = normalized;
    this.lastState = this.requestedState;
    this.stateRevision++;
    this.modulationRevision++;
    this._requestedTempoRevision = this.modulationRevision;
    // A newer full recall supersedes not-yet-dispatched factory assets.
    this._pendingFactoryMemoryImports.clear();

    const nextFft = normalized.global.fftSize;
    const nextOverlap = normalized.global.overlap;
    const nextWindow = normalized.global.windowType;

    this.requestedConfig = {
      fftSize: nextFft,
      overlap: nextOverlap,
      windowType: nextWindow,
    };
    this.currentStftSig = { ...this.requestedConfig };

    // 2. Discard any pending slider updates that belonged to the PREVIOUS state BEFORE this preset recall!
    this._clearPendingParamQueue();

    if (!this.workletNode) return;

    // 3. Dispatch immutable snapshot immediately to worklet sample-clock state machine.
    //    Any subsequent setModuleParam / configureStft / setChainOrder arrives AFTER this message.
    this._postTransactionalFullState(dispatchSnapshot, statePolicy, false, opts);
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
    this.genTimer = globalThis.setInterval(schedulerTick, lookaheadMs);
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
    this.genTimer = globalThis.setInterval(schedulerTick, lookaheadMs);
  }

  stopInternalGenerator() {
    if (this.genTimer !== null) {
      globalThis.clearInterval(this.genTimer);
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
      const AudioCtx = this._resolveAudioContextClass();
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
        globalThis.setTimeout(() => URL.revokeObjectURL(url), 1000);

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
      const AudioCtx = this._resolveAudioContextClass();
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
      globalThis.clearTimeout(this.chordReleaseTimer);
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
      this.chordReleaseTimer = globalThis.setTimeout(() => {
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

    // M6 Part L: forward platform-independent Normalized Control Event to DSP worklet
    const normEvent = normalizeRawMidiBytes(
      data,
      event && typeof event.timeStamp === 'number' ? event.timeStamp : Date.now()
    );
    if (normEvent && this.workletNode) {
      this.workletNode.port.postMessage({ type: 'midiControlEvent', event: normEvent });
    }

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

  // --- M4 Spectral Memory Bank, Selective Freeze & Infinite Bloom Commands ---

  requestMemoryCapture(slotId, options = {}) {
    if (!this.workletNode) return false;
    this.workletNode.port.postMessage({ type: 'memoryCapture', slotId, options });
    return true;
  }

  clearMemorySlot(slotId) {
    if (!this.workletNode) return false;
    this.workletNode.port.postMessage({ type: 'memoryClear', slotId });
    return true;
  }

  renameMemorySlot(slotId, name) {
    if (!this.workletNode) return false;
    this.workletNode.port.postMessage({ type: 'memoryRename', slotId, name });
    return true;
  }

  copyMemorySlot(fromId, toId) {
    if (!this.workletNode) return false;
    this.workletNode.port.postMessage({ type: 'memoryCopy', fromId, toId });
    return true;
  }

  importMemoryAsset(slotId, asset, options = {}) {
    const pendingTx = this.pendingTransactions.get(this.activeTxId);
    if (options.isFactory && (!this.workletNode || (pendingTx && !pendingTx.applied))) {
      this._pendingFactoryMemoryImports.set(slotId, {
        slotId, asset: structuredClone(asset), options: { ...options },
      });
      return true;
    }
    if (!this.workletNode) return false;
    this.workletNode.port.postMessage({ type: 'memoryImport', slotId, asset, options });
    return true;
  }

  exportMemoryAsset(slotId) {
    if (!this.workletNode) return false;
    this.workletNode.port.postMessage({ type: 'memoryExport', slotId });
    return true;
  }

  setSelectedMemoryVisSlot(slotId) {
    if (!this.workletNode) return false;
    this.workletNode.port.postMessage({ type: 'memorySelectVis', slotId: slotId || null });
    return true;
  }

  triggerSelectiveFreezeCapture() {
    if (!this.workletNode) return false;
    this.workletNode.port.postMessage({ type: 'selectiveFreezeCapture' });
    return true;
  }

  clearBloomMemory() {
    if (!this.workletNode) return false;
    this.workletNode.port.postMessage({ type: 'bloomClear' });
    return true;
  }

  clearResonatorMemory() {
    if (!this.workletNode) return false;
    this.workletNode.port.postMessage({ type: 'resonatorClear' });
    return true;
  }

  clearDiffusionReverbMemory() {
    if (!this.workletNode) return false;
    this.workletNode.port.postMessage({ type: 'reverbClear' });
    return true;
  }

  clearFeedbackMatrixMemory() {
    if (!this.workletNode) return false;
    this.workletNode.port.postMessage({ type: 'feedbackMatrixClear' });
    return true;
  }

  requestGranulatorSpawn() {
    if (!this.workletNode) return false;
    this.workletNode.port.postMessage({ type: 'granulatorSpawn' });
    return true;
  }

  clearGranulatorHistory() {
    if (!this.workletNode) return false;
    this.workletNode.port.postMessage({ type: 'granulatorClear' });
    return true;
  }

  sendLooperCommand(action, options = {}) {
    if (!this.workletNode) return false;
    this.workletNode.port.postMessage({ type: 'looperCommand', action, options });
    return true;
  }

  captureLooperToMemory(slotId = 'M1') {
    if (!this.workletNode) return false;
    this.workletNode.port.postMessage({ type: 'looperCaptureMemory', slotId });
    return true;
  }

  exportLooperAsset(options = {}) {
    if (!this.workletNode) return false;
    this.workletNode.port.postMessage({ type: 'looperExportAsset', options });
    return true;
  }

  importLooperAsset(asset) {
    if (!this.workletNode) return false;
    this.workletNode.port.postMessage({ type: 'looperImportAsset', asset });
    return true;
  }

  reseedScrambler(seed = undefined) {
    if (!this.workletNode) return false;
    this.workletNode.port.postMessage({ type: 'scramblerReseed', seed });
    return true;
  }

  // --- M6 Global Transport, Modulation, Macros, Triggers & MIDI Learn ---

  _ensureRequestedModulation() {
    if (!this.requestedState.modulation || typeof this.requestedState.modulation !== 'object') {
      this.requestedState.modulation = createDefaultModulationState();
    }
    return this.requestedState.modulation;
  }

  setTransport(payload = {}) {
    const mod = this._ensureRequestedModulation();
    if (!mod.transport) mod.transport = createDefaultModulationState().transport;
    if (payload.action === 'start' || payload.action === 'restart') mod.transport.playing = true;
    else if (payload.action === 'pause' || payload.action === 'stop') mod.transport.playing = false;
    if (typeof payload.bpm === 'number' && Number.isFinite(payload.bpm)) {
      mod.transport.bpm = Math.max(20, Math.min(300, payload.bpm));
    }
    if (typeof payload.timeSignatureNumerator === 'number' && Number.isFinite(payload.timeSignatureNumerator)) {
      mod.transport.timeSignatureNumerator = payload.timeSignatureNumerator;
    }
    if (typeof payload.timeSignatureDenominator === 'number' && Number.isFinite(payload.timeSignatureDenominator)) {
      mod.transport.timeSignatureDenominator = payload.timeSignatureDenominator;
    }
    this.stateRevision++;
    this.modulationRevision++;
    if (typeof payload.bpm === 'number' && Number.isFinite(payload.bpm)) {
      this._requestedTempoRevision = this.modulationRevision;
    }
    if (!this.workletNode) return true;
    this.flushPendingParams();
    this.workletNode.port.postMessage({
      type: 'transportControl',
      revision: this.modulationRevision,
      ...payload,
    });
    return true;
  }

  tapTempo(timestampMs = Date.now(), options = {}) {
    if (!this.workletNode) return false;
    this.modulationRevision++;
    this.workletNode.port.postMessage({
      type: 'tapTempo',
      revision: this.modulationRevision,
      timestampMs,
      options,
    });
    return true;
  }

  setModulationState(modulation, options = {}) {
    if (!modulation || typeof modulation !== 'object') return false;
    const mode = options && options.mode === 'patch' ? 'patch' : 'replace';
    const current = this._ensureRequestedModulation();
    const midiPolicy =
      options.midiBindingsPolicy === 'preserve' ||
      options.midiBindingsPolicy === 'replace' ||
      options.midiBindingsPolicy === 'merge'
        ? options.midiBindingsPolicy
        : mode === 'patch' && Array.isArray(modulation.midiBindings)
          ? 'replace'
          : 'preserve';
    if (mode === 'patch') {
      const merged = mergeModulationPatch(current, modulation);
      if (Array.isArray(modulation.midiBindings)) {
        if (midiPolicy === 'preserve') {
          merged.midiBindings = current.midiBindings ? current.midiBindings.map((b) => ({ ...b })) : [];
        } else if (midiPolicy === 'merge') {
          merged.midiBindings = mergeMidiBindingArrays(
            current.midiBindings,
            modulation.midiBindings,
            options.midiConflictPolicy || 'incomingWins'
          );
        }
      }
      this.requestedState.modulation = merged;
    } else {
      const next = mergeModulationPatch(createDefaultModulationState(), modulation);
      if (midiPolicy === 'preserve') {
        next.midiBindings = current.midiBindings ? current.midiBindings.map((b) => ({ ...b })) : [];
      } else if (midiPolicy === 'merge') {
        next.midiBindings = mergeMidiBindingArrays(
          current.midiBindings,
          modulation.midiBindings,
          options.midiConflictPolicy || 'incomingWins'
        );
      }
      this.requestedState.modulation = next;
    }
    this.stateRevision++;
    this.modulationRevision++;
    if (mode === 'replace' || typeof modulation.transport?.bpm === 'number') {
      this._requestedTempoRevision = this.modulationRevision;
    }
    if (!this.workletNode) return true;
    this.flushPendingParams();
    this.workletNode.port.postMessage({
      type: 'setModulationState',
      revision: this.modulationRevision,
      // Keep the canonical merged state for recovery, but never re-import
      // unrelated LFOs, seeds, or transport settings for a sparse patch.
      modulation: cloneModulationState(mode === 'patch' ? modulation : this.requestedState.modulation),
      options: { ...options, mode, midiBindingsPolicy: midiPolicy },
    });
    return true;
  }

  setMacroValue(macroId, value, snap = false) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return false;
    const clamped = Math.max(0, Math.min(1, value));
    const mod = this._ensureRequestedModulation();
    if (Array.isArray(mod.macros)) {
      const m = mod.macros.find((x, idx) => x.id === macroId || idx === macroId);
      if (m) m.value = clamped;
    }
    this.stateRevision++;
    this.modulationRevision++;
    if (!this.workletNode) return true;
    this.workletNode.port.postMessage({
      type: 'setMacroValue',
      revision: this.modulationRevision,
      macroId,
      value: clamped,
      snap,
    });
    return true;
  }

  triggerManual(routeId = null) {
    if (!this.workletNode) return false;
    this.workletNode.port.postMessage({ type: 'triggerManual', routeId });
    return true;
  }

  armMidiLearn(destination, options = {}) {
    if (!this.workletNode) {
      this._pendingMidiLearnArm = { destination, options };
      return true;
    }
    this.workletNode.port.postMessage({ type: 'midiLearnArm', destination, options });
    return true;
  }

  cancelMidiLearn() {
    this._pendingMidiLearnArm = null;
    if (!this.workletNode) return true;
    this.workletNode.port.postMessage({ type: 'midiLearnCancel' });
    return true;
  }
}
