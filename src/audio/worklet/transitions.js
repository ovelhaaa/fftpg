/**
 * Sample-Clock AudioWorklet Transition State Machine (M1.1 + M2.0 + M2)
 *
 * Manages anti-click transitions purely on the audio-thread sample clock:
 *   RUNNING -> FADE_OUT -> APPLY_CONFIGURATION -> WARM_UP -> FADE_IN -> RUNNING
 *
 * Guarantees preserved from M1.1 & M2.0:
 * - Sample-accurate fades across 44.1 / 48 / 96 kHz and arbitrary render quantums.
 * - WARM_UP strictly counts effective processed samples (>= latencySamples = fftSize - 1).
 * - Same-STFT preset recalls or topological switches during WARM_UP NEVER cancel
 *   remaining warm-up samples; audioReady is deferred until warmupRemaining === 0.
 * - Single causally ordered pendingOps queue preserves chainOrder / bypass / mode /
 *   param / dryWet / resetState across configure during FADE_OUT.
 * - Three distinct protocol confirmations: configured (applied), audioReady (ready),
 *   transitionComplete (settled), plus control-rate stateAck for 3-way sync.
 * - Strict ZERO heap allocations inside processBlockWithTransitions() steady-state
 *   and transitions (control messages allocate only at control rate).
 */

import { isTopologicalParameter } from '../../dsp/registry/parameter-schema.js';
import { STATE_POLICIES } from '../../dsp/runtime/state-lifecycle.js';
import {
  WORKLET_MESSAGE_TYPES,
  WORKLET_TRANSITION_STATES,
  WORKLET_TIMING_MS,
  cloneControlValue,
  buildConfigPayload,
  snapshotParamsOnly,
  createAckCollector,
  buildAppliedPayload,
} from './protocol.js';

export class WorkletTransitionController {
  constructor(engine, port, getSampleRate) {
    this.engine = engine;
    this.port = port;
    this._getSampleRate = getSampleRate;

    /** @type {string} */
    this.transitionState = WORKLET_TRANSITION_STATES.RUNNING;
    this.transitionGain = 1.0;
    this.fadeOutStartGain = 1.0;
    this.fadeOutTotal = 0;
    this.fadeOutRemaining = 0;
    this.warmupTotal = 0;
    this.warmupRemaining = 0;
    this.fadeInTotal = 0;
    this.fadeInRemaining = 0;

    this.activeTxId = 0;
    this.latestScheduledTxId = 0;
    this.activeRevision = 0;
    this.activeTransitionType = 'none'; // 'stft' | 'preset' | 'topology' | 'none'

    // Single causally ordered operation queue (control-rate only)
    this.pendingOps = [];

    this.hasProcessedAudio = false;
    this.totalSamplesProcessed = 0;
  }

  _msToSamples(ms) {
    const sr = this._getSampleRate();
    return Math.max(1, Math.round((sr * ms) / 1000));
  }

  _getPendingTxId() {
    let maxTx = 0;
    for (let i = 0; i < this.pendingOps.length; i++) {
      const tx = this.pendingOps[i].transactionId || 0;
      if (tx > maxTx) maxTx = tx;
    }
    return maxTx;
  }

  getTransitionSnapshot() {
    return {
      state: this.transitionState,
      activeTxId: this.activeTxId,
      latestScheduledTxId: this.latestScheduledTxId,
      pendingTxId: this._getPendingTxId(),
      pendingOpCount: this.pendingOps.length,
      activeRevision: this.activeRevision,
      transitionType: this.activeTransitionType,
      transitionGain: this.transitionGain,
      fadeOutRemaining: this.fadeOutRemaining,
      fadeOutTotal: this.fadeOutTotal,
      warmupRemaining: this.warmupRemaining,
      warmupTotal: this.warmupTotal,
      fadeInRemaining: this.fadeInRemaining,
      fadeInTotal: this.fadeInTotal,
      latencySamples: this.engine.latencySamples,
      sampleRate: this._getSampleRate(),
      hasProcessedAudio: this.hasProcessedAudio,
      totalSamplesProcessed: this.totalSamplesProcessed,
    };
  }

  _wouldChangeStft(cfg) {
    if (!cfg || typeof cfg !== 'object') return false;
    const nextFft = cfg.fftSize !== undefined ? cfg.fftSize : this.engine.fftSize;
    const nextOv = cfg.overlap !== undefined ? cfg.overlap : this.engine.overlap;
    const nextWin = cfg.windowType !== undefined ? cfg.windowType : this.engine.windowType;
    return (
      nextFft !== this.engine.fftSize ||
      nextOv !== this.engine.overlap ||
      nextWin !== this.engine.windowType
    );
  }

  _applyImmediateOp(msg, ackCollector) {
    switch (msg.type) {
      case 'dryWet': {
        this.engine.setDryWet(msg.value);
        if (ackCollector) {
          ackCollector.dryWet = this.engine.dryWet;
          ackCollector.hasChanges = true;
        }
        break;
      }
      case 'chainOrder': {
        this.engine.setChainOrder(msg.order);
        if (ackCollector) {
          ackCollector.chainOrder = this.engine.chainOrder.slice();
          ackCollector.hasChanges = true;
        }
        break;
      }
      case 'param': {
        this.engine.setModuleParam(msg.moduleId, msg.key, msg.value);
        if (
          ackCollector &&
          this.engine.params[msg.moduleId] &&
          Object.prototype.hasOwnProperty.call(this.engine.params[msg.moduleId], msg.key)
        ) {
          ackCollector.updates.push({
            moduleId: msg.moduleId,
            key: msg.key,
            value: cloneControlValue(this.engine.params[msg.moduleId][msg.key]),
          });
          ackCollector.hasChanges = true;
        }
        break;
      }
      case 'batchParams': {
        const updates = msg.updates;
        if (Array.isArray(updates)) {
          for (let i = 0; i < updates.length; i++) {
            const u = updates[i];
            if (u && typeof u === 'object') {
              this.engine.setModuleParam(u.moduleId, u.key, u.value);
              if (
                ackCollector &&
                this.engine.params[u.moduleId] &&
                Object.prototype.hasOwnProperty.call(this.engine.params[u.moduleId], u.key)
              ) {
                ackCollector.updates.push({
                  moduleId: u.moduleId,
                  key: u.key,
                  value: cloneControlValue(this.engine.params[u.moduleId][u.key]),
                });
                ackCollector.hasChanges = true;
              }
            }
          }
        }
        if (msg.dryWet !== undefined) {
          this.engine.setDryWet(msg.dryWet);
          if (ackCollector) {
            ackCollector.dryWet = this.engine.dryWet;
            ackCollector.hasChanges = true;
          }
        }
        break;
      }
      case 'configure': {
        const cfg = msg.config && typeof msg.config === 'object' ? msg.config : msg;
        this.engine.configure(cfg.fftSize, cfg.overlap, cfg.windowType);
        if (ackCollector) {
          ackCollector.config = buildConfigPayload(this.engine);
          ackCollector.hasChanges = true;
        }
        break;
      }
      case 'fullState': {
        const policy = msg.statePolicy || STATE_POLICIES.RESET;
        const memoryPolicy = msg.memoryPolicy || 'PRESERVE';
        this.engine.applyFullState(msg.state, {
          statePolicy: policy,
          memoryPolicy,
          transportPolicy: msg.transportPolicy || 'preset',
          midiBindingsPolicy: msg.midiBindingsPolicy || 'preserve',
        });
        if (ackCollector) {
          const cfgPayload = buildConfigPayload(this.engine);
          ackCollector.fullSnapshot = {
            config: cfgPayload,
            dryWet: this.engine.dryWet,
            chainOrder: this.engine.chainOrder.slice(),
            modules: snapshotParamsOnly(this.engine),
            modulation: this.engine.exportModulationState(),
          };
          ackCollector.updates.length = 0;
          ackCollector.dryWet = this.engine.dryWet;
          ackCollector.chainOrder = this.engine.chainOrder.slice();
          ackCollector.config = cfgPayload;
          ackCollector.hasChanges = true;
        }
        break;
      }
      case 'resetState': {
        const scope = msg.scope || 'all';
        const policy = msg.policy || STATE_POLICIES.RESET;
        if (scope === 'transport') {
          this.engine.resetTransportState();
        } else if (scope === 'module' && typeof msg.moduleId === 'string') {
          this.engine.resetModuleState(msg.moduleId, policy);
        } else {
          this.engine.resetAllModuleStates(policy);
        }
        break;
      }
      case 'transportControl': {
        const action = msg.action;
        let ok = true;
        if (action === 'start') this.engine.transport.start();
        else if (action === 'pause') this.engine.transport.pause();
        else if (action === 'stop') this.engine.transport.stop();
        else if (action === 'restart') this.engine.transport.restart();
        else if (action === 'reset') this.engine.transport.reset();
        else if (action === 'resync') this.engine.transport.resyncPhase(msg.targetBeat || 0);
        if (msg.bpm !== undefined) ok = this.engine.transport.setBpm(msg.bpm) && ok;
        if (msg.timeSignatureNumerator !== undefined || msg.timeSignatureDenominator !== undefined) {
          ok =
            this.engine.transport.setTimeSignature(
              msg.timeSignatureNumerator,
              msg.timeSignatureDenominator
            ) && ok;
        }
        this.port.postMessage({
          type: WORKLET_MESSAGE_TYPES.MODULATION_ACK,
          revision: typeof msg.revision === 'number' ? msg.revision : 0,
          ok,
          status: ok ? 'applied' : 'rejected',
          error: ok ? null : 'Invalid transport parameters',
          reason: ok ? null : 'Invalid transport parameters',
          kind: 'transportControl',
          modulation: this.engine.exportModulationState(),
          transport: this.engine.transport.getSnapshot(),
        });
        break;
      }
      case 'tapTempo': {
        const tapRes = this.engine.tapTempoBeat(msg.timestampMs, msg.options || {});
        this.port.postMessage({
          type: WORKLET_MESSAGE_TYPES.MODULATION_ACK,
          revision: typeof msg.revision === 'number' ? msg.revision : 0,
          ok: tapRes.accepted,
          status: tapRes.accepted ? 'applied' : 'rejected',
          error: tapRes.accepted ? null : 'Tap tempo sample rejected',
          reason: tapRes.accepted ? null : 'Tap tempo sample rejected',
          kind: 'tapTempo',
          tapResult: tapRes,
          modulation: this.engine.exportModulationState(),
          transport: this.engine.transport.getSnapshot(),
        });
        break;
      }
      case 'setModulationState': {
        const ok = this.engine.applyModulationState(msg.modulation, msg.options || {});
        const reason = ok ? null : 'Invalid modulation state payload';
        this.port.postMessage({
          type: WORKLET_MESSAGE_TYPES.MODULATION_ACK,
          revision: typeof msg.revision === 'number' ? msg.revision : 0,
          ok,
          status: ok ? 'applied' : 'rejected',
          error: reason,
          reason,
          kind: 'setModulationState',
          modulation: this.engine.exportModulationState(),
          transport: this.engine.transport.getSnapshot(),
        });
        break;
      }
      case 'setMacroValue': {
        const ok = this.engine.macroEngine.setValue(msg.macroId, msg.value, Boolean(msg.snap));
        const reason = ok ? null : `Invalid macro value for ${String(msg.macroId)}`;
        this.port.postMessage({
          type: WORKLET_MESSAGE_TYPES.MODULATION_ACK,
          revision: typeof msg.revision === 'number' ? msg.revision : 0,
          ok,
          status: ok ? 'applied' : 'rejected',
          error: reason,
          reason,
          kind: 'setMacroValue',
          modulation: this.engine.exportModulationState(),
        });
        break;
      }
      case 'triggerManual':
        this.engine.triggerEngine.fireManual(msg.routeId || null);
        break;
      case 'midiLearnArm': {
        const res = this.engine.midiLearn.armLearn(msg.destination, msg.options || {});
        this.port.postMessage({
          type: WORKLET_MESSAGE_TYPES.MIDI_LEARN_STATUS,
          learning: this.engine.midiLearn.learning,
          learnTarget: this.engine.midiLearn.learnTarget,
          ok: res.ok,
          error: res.error,
          bindings: this.engine.midiLearn.exportConfig(),
        });
        break;
      }
      case 'midiLearnCancel':
        this.engine.midiLearn.cancelLearn();
        this.port.postMessage({
          type: WORKLET_MESSAGE_TYPES.MIDI_LEARN_STATUS,
          learning: false,
          learnTarget: null,
          ok: true,
          error: null,
          bindings: this.engine.midiLearn.exportConfig(),
        });
        break;
      default:
        break;
    }
  }

  _emitStateAck(revision, ackCollector) {
    if (!ackCollector || !ackCollector.hasChanges) return;
    const rev = typeof revision === 'number' && revision > 0 ? revision : this.activeRevision;
    if (rev > this.activeRevision) {
      this.activeRevision = rev;
    }
    this.port.postMessage({
      type: 'stateAck',
      revision: rev,
      applied: buildAppliedPayload(ackCollector),
    });
  }

  _scheduleTransition(req) {
    if (req.transactionId > 0) {
      this.latestScheduledTxId = req.transactionId;
    }

    // Before any audio quantum has been processed, apply immediately.
    if (!this.hasProcessedAudio) {
      if (req.msg.type === 'fullState') {
        this.pendingOps.length = 0;
      }
      this.pendingOps.push(req);
      this._applyPendingOps(true);
      return;
    }

    // During WARM_UP output is already muted (gain === 0): apply immediately while
    // PRESERVING any unfinished STFT warm-up obligation (M2.0 Sec 6).
    if (this.transitionState === WORKLET_TRANSITION_STATES.WARM_UP) {
      if (req.msg.type === 'fullState') {
        this.pendingOps.length = 0;
      }
      this.pendingOps.push(req);
      this._applyPendingOps(false);
      return;
    }

    // Already fading out: preserve strict causal arrival order in pendingOps (M2.0 Sec 7).
    if (this.transitionState === WORKLET_TRANSITION_STATES.FADE_OUT) {
      if (req.msg.type === 'fullState') {
        this.pendingOps.length = 0;
      }
      this.pendingOps.push(req);
      return;
    }

    // Currently RUNNING or FADE_IN: begin smooth sample-clock FADE_OUT from current gain.
    if (req.msg.type === 'fullState') {
      this.pendingOps.length = 0;
    }
    this.pendingOps.push(req);
    this.fadeOutStartGain = this.transitionGain;
    const scaledFadeOut = Math.max(
      1,
      Math.round(req.fadeOutSamples * Math.max(0.25, this.transitionGain))
    );
    this.fadeOutTotal = scaledFadeOut;
    this.fadeOutRemaining = scaledFadeOut;
    this.transitionState = WORKLET_TRANSITION_STATES.FADE_OUT;
  }

  _applyPendingOps(immediateInit) {
    if (this.pendingOps.length === 0) {
      if (this.transitionState !== WORKLET_TRANSITION_STATES.WARM_UP) {
        this.transitionState = WORKLET_TRANSITION_STATES.RUNNING;
        this.transitionGain = 1.0;
      }
      return;
    }

    const wasInWarmup = this.transitionState === WORKLET_TRANSITION_STATES.WARM_UP;
    const prevWarmupRemaining = this.warmupRemaining;
    const prevWarmupTotal = this.warmupTotal;
    const prevFadeInTotal = this.fadeInTotal;

    this.transitionState = WORKLET_TRANSITION_STATES.APPLY_CONFIGURATION;

    const prevFft = this.engine.fftSize;
    const prevOv = this.engine.overlap;
    const prevWin = this.engine.windowType;

    // Coalesce superseded configure ops within the same causal batch without dropping
    // chainOrder/param/dryWet/resetState operations.
    let lastConfigureIdx = -1;
    for (let i = 0; i < this.pendingOps.length; i++) {
      if (this.pendingOps[i].msg.type === 'configure') {
        lastConfigureIdx = i;
      }
    }

    let effectiveTxId = 0;
    let effectiveRevision = this.activeRevision;
    let effectiveModRevision = 0;
    let hadConfigure = false;
    let hadFullState = false;
    let anyForceWarmup = false;
    let fadeInSamples = 0;
    let transitionType = 'topology';

    const ackCollector = createAckCollector();

    for (let i = 0; i < this.pendingOps.length; i++) {
      const req = this.pendingOps[i];
      const msg = req.msg;

      if (typeof req.transactionId === 'number' && req.transactionId > effectiveTxId) {
        effectiveTxId = req.transactionId;
      }
      const msgRev =
        typeof req.revision === 'number'
          ? req.revision
          : typeof msg.revision === 'number'
            ? msg.revision
            : 0;
      if (msgRev > effectiveRevision) {
        effectiveRevision = msgRev;
      }
      if (typeof msg.modulationRevision === 'number' && msg.modulationRevision > effectiveModRevision) {
        effectiveModRevision = msg.modulationRevision;
      }
      if (typeof req.fadeInSamples === 'number' && req.fadeInSamples > fadeInSamples) {
        fadeInSamples = req.fadeInSamples;
      }
      if (msg.type === 'fullState') {
        hadFullState = true;
        if (msg.forceWarmup) anyForceWarmup = true;
      }
      if (msg.type === 'configure') {
        hadConfigure = true;
        if (i !== lastConfigureIdx) {
          continue;
        }
      }

      this._applyImmediateOp(msg, ackCollector);
    }
    this.pendingOps.length = 0;

    if (effectiveRevision > this.activeRevision) {
      this.activeRevision = effectiveRevision;
    }

    const stftChanged =
      this.engine.fftSize !== prevFft ||
      this.engine.overlap !== prevOv ||
      this.engine.windowType !== prevWin;

    const needsNewWarmup = stftChanged || hadConfigure || anyForceWarmup;

    if (needsNewWarmup) {
      transitionType = 'stft';
      fadeInSamples = Math.max(fadeInSamples, this._msToSamples(WORKLET_TIMING_MS.stftFadeInMs));
    } else if (hadFullState) {
      transitionType = 'preset';
      fadeInSamples = Math.max(fadeInSamples, this._msToSamples(WORKLET_TIMING_MS.presetFadeInMs));
    } else {
      transitionType = 'topology';
      fadeInSamples = Math.max(fadeInSamples, this._msToSamples(WORKLET_TIMING_MS.topologyFadeInMs));
    }

    if (!needsNewWarmup && wasInWarmup && prevWarmupRemaining > 0 && this.activeTransitionType === 'stft') {
      transitionType = 'stft';
    }
    this.activeTransitionType = transitionType;

    if (effectiveTxId > 0) {
      this.activeTxId = effectiveTxId;
    }

    const cfgPayload = buildConfigPayload(this.engine);
    const sampleRate = this._getSampleRate();

    // Protocol confirmation 1: configuration / fullState structurally applied
    if (effectiveTxId > 0 || hadConfigure || hadFullState) {
      this.port.postMessage({
        type: 'configured',
        transactionId: effectiveTxId,
        revision: effectiveRevision,
        modulationRevision: effectiveModRevision,
        status: 'applied',
        transitionType,
        config: cfgPayload,
        fftSize: cfgPayload.fftSize,
        overlap: cfgPayload.overlap,
        windowType: cfgPayload.windowType,
        latencySamples: this.engine.latencySamples,
        sampleRate,
        applied: buildAppliedPayload(ackCollector),
      });
    } else if (ackCollector.hasChanges) {
      this._emitStateAck(effectiveRevision, ackCollector);
    }

    if (needsNewWarmup) {
      this.warmupTotal = this.engine.latencySamples;
      this.warmupRemaining = this.warmupTotal;
      this.fadeInTotal = fadeInSamples;
      this.fadeInRemaining = fadeInSamples;
      this.transitionGain = 0.0;
      this.transitionState = WORKLET_TRANSITION_STATES.WARM_UP;
      return;
    }

    // M2.0 Sec 6: Preserve unfinished WARM_UP obligation!
    if (wasInWarmup && prevWarmupRemaining > 0) {
      this.warmupTotal = Math.max(prevWarmupTotal, prevWarmupRemaining);
      this.warmupRemaining = prevWarmupRemaining;
      this.fadeInTotal = Math.max(prevFadeInTotal, fadeInSamples);
      this.fadeInRemaining = this.fadeInTotal;
      this.transitionGain = 0.0;
      this.transitionState = WORKLET_TRANSITION_STATES.WARM_UP;
      return;
    }

    if (immediateInit) {
      this.warmupTotal = 0;
      this.warmupRemaining = 0;
      this.fadeInTotal = 0;
      this.fadeInRemaining = 0;
      this.transitionGain = 1.0;
      this.transitionState = WORKLET_TRANSITION_STATES.RUNNING;
      if (effectiveTxId > 0) {
        this.port.postMessage({
          type: 'audioReady',
          transactionId: effectiveTxId,
          revision: effectiveRevision,
          status: 'ready',
          transitionType,
          config: cfgPayload,
          latencySamples: this.engine.latencySamples,
          warmupSamples: 0,
          fadeInSamples: 0,
          sampleRate,
        });
        this.port.postMessage({
          type: 'transitionComplete',
          transactionId: effectiveTxId,
          revision: effectiveRevision,
          status: 'settled',
          transitionType,
          config: cfgPayload,
          latencySamples: this.engine.latencySamples,
          sampleRate,
        });
      }
      return;
    }

    // Same-STFT preset recall or topology change while streaming (not in warm-up)
    this.warmupTotal = 0;
    this.warmupRemaining = 0;
    this.fadeInTotal = fadeInSamples;
    this.fadeInRemaining = fadeInSamples;
    this.transitionGain = 0.0;
    this.transitionState = WORKLET_TRANSITION_STATES.FADE_IN;
    if (effectiveTxId > 0 && effectiveTxId === this.latestScheduledTxId) {
      this.port.postMessage({
        type: 'audioReady',
        transactionId: effectiveTxId,
        revision: effectiveRevision,
        status: 'ready',
        transitionType,
        config: cfgPayload,
        latencySamples: this.engine.latencySamples,
        warmupSamples: 0,
        fadeInSamples: this.fadeInTotal,
        sampleRate,
      });
    }
  }

  _enqueueNonTransitionOrApplyImmediate(msg) {
    const rev = typeof msg.revision === 'number' ? msg.revision : 0;
    if (this.transitionState === WORKLET_TRANSITION_STATES.FADE_OUT || this.pendingOps.length > 0) {
      this.pendingOps.push({
        kind: 'param',
        transactionId: 0,
        revision: rev,
        msg,
        fadeOutSamples: 0,
        fadeInSamples: 0,
        needsWarmup: false,
      });
      return;
    }

    const ackCollector = createAckCollector();
    this._applyImmediateOp(msg, ackCollector);
    if (ackCollector.hasChanges) {
      this._emitStateAck(rev, ackCollector);
    }
  }

  handleMessage(msg) {
    switch (msg.type) {
      case 'configure': {
        const txId = typeof msg.transactionId === 'number' ? msg.transactionId : 0;
        const rev = typeof msg.revision === 'number' ? msg.revision : 0;
        this._scheduleTransition({
          kind: 'stft',
          transactionId: txId,
          revision: rev,
          msg,
          fadeOutSamples: this._msToSamples(WORKLET_TIMING_MS.stftFadeOutMs),
          fadeInSamples: this._msToSamples(WORKLET_TIMING_MS.stftFadeInMs),
          needsWarmup: true,
        });
        break;
      }

      case 'fullState': {
        const txId = typeof msg.transactionId === 'number' ? msg.transactionId : 0;
        const rev = typeof msg.revision === 'number' ? msg.revision : 0;
        const g = msg.state && msg.state.global;
        const willChangeStft = this._wouldChangeStft(g) || Boolean(msg.forceWarmup);
        this._scheduleTransition({
          kind: willChangeStft ? 'stft' : 'preset',
          transactionId: txId,
          revision: rev,
          msg,
          fadeOutSamples: this._msToSamples(
            willChangeStft ? WORKLET_TIMING_MS.stftFadeOutMs : WORKLET_TIMING_MS.presetFadeOutMs
          ),
          fadeInSamples: this._msToSamples(
            willChangeStft ? WORKLET_TIMING_MS.stftFadeInMs : WORKLET_TIMING_MS.presetFadeInMs
          ),
          needsWarmup: willChangeStft,
        });
        break;
      }

      case 'chainOrder': {
        const rev = typeof msg.revision === 'number' ? msg.revision : 0;
        if (this.transitionState === WORKLET_TRANSITION_STATES.FADE_OUT || this.pendingOps.length > 0) {
          this.pendingOps.push({
            kind: 'topology',
            transactionId: 0,
            revision: rev,
            msg,
            fadeOutSamples: this._msToSamples(WORKLET_TIMING_MS.topologyFadeOutMs),
            fadeInSamples: this._msToSamples(WORKLET_TIMING_MS.topologyFadeInMs),
            needsWarmup: false,
          });
        } else if (this.hasProcessedAudio && msg.antiClick !== false) {
          this._scheduleTransition({
            kind: 'topology',
            transactionId: 0,
            revision: rev,
            msg,
            fadeOutSamples: this._msToSamples(WORKLET_TIMING_MS.topologyFadeOutMs),
            fadeInSamples: this._msToSamples(WORKLET_TIMING_MS.topologyFadeInMs),
            needsWarmup: false,
          });
        } else {
          this._enqueueNonTransitionOrApplyImmediate(msg);
        }
        break;
      }

      case 'param': {
        const rev = typeof msg.revision === 'number' ? msg.revision : 0;
        const isTopo = isTopologicalParameter(msg.moduleId, msg.key);
        if (this.transitionState === WORKLET_TRANSITION_STATES.FADE_OUT || this.pendingOps.length > 0) {
          this.pendingOps.push({
            kind: isTopo ? 'topology' : 'param',
            transactionId: 0,
            revision: rev,
            msg,
            fadeOutSamples: 0,
            fadeInSamples: isTopo ? this._msToSamples(WORKLET_TIMING_MS.topologyFadeInMs) : 0,
            needsWarmup: false,
          });
        } else if (this.hasProcessedAudio && msg.antiClick !== false && isTopo) {
          this._scheduleTransition({
            kind: 'topology',
            transactionId: 0,
            revision: rev,
            msg,
            fadeOutSamples: this._msToSamples(WORKLET_TIMING_MS.topologyFadeOutMs),
            fadeInSamples: this._msToSamples(WORKLET_TIMING_MS.topologyFadeInMs),
            needsWarmup: false,
          });
        } else {
          this._enqueueNonTransitionOrApplyImmediate(msg);
        }
        break;
      }

      case 'batchParams': {
        const rev = typeof msg.revision === 'number' ? msg.revision : 0;
        let hasTopo = false;
        if (Array.isArray(msg.updates)) {
          for (let i = 0; i < msg.updates.length; i++) {
            const u = msg.updates[i];
            if (u && isTopologicalParameter(u.moduleId, u.key)) {
              hasTopo = true;
              break;
            }
          }
        }
        if (this.transitionState === WORKLET_TRANSITION_STATES.FADE_OUT || this.pendingOps.length > 0) {
          this.pendingOps.push({
            kind: hasTopo ? 'topology' : 'param',
            transactionId: 0,
            revision: rev,
            msg,
            fadeOutSamples: 0,
            fadeInSamples: hasTopo ? this._msToSamples(WORKLET_TIMING_MS.topologyFadeInMs) : 0,
            needsWarmup: false,
          });
        } else if (hasTopo && this.hasProcessedAudio && msg.antiClick !== false) {
          this._scheduleTransition({
            kind: 'topology',
            transactionId: 0,
            revision: rev,
            msg,
            fadeOutSamples: this._msToSamples(WORKLET_TIMING_MS.topologyFadeOutMs),
            fadeInSamples: this._msToSamples(WORKLET_TIMING_MS.topologyFadeInMs),
            needsWarmup: false,
          });
        } else {
          this._enqueueNonTransitionOrApplyImmediate(msg);
        }
        break;
      }

      case 'dryWet':
      case 'resetState': {
        this._enqueueNonTransitionOrApplyImmediate(msg);
        break;
      }

      case 'setMasterLimiter':
        this.engine.setMasterLimiterEnabled(Boolean(msg.enabled));
        break;

      case 'getDiagnostics':
        this.port.postMessage({
          type: 'diagnostics',
          transactionId: typeof msg.transactionId === 'number' ? msg.transactionId : 0,
          diagnostics: this.engine.getDiagnostics(),
        });
        break;

      case 'getTransitionState':
        this.port.postMessage({
          type: 'transitionState',
          transactionId: typeof msg.transactionId === 'number' ? msg.transactionId : 0,
          transition: this.getTransitionSnapshot(),
        });
        break;

      case 'memoryCapture':
        this.engine.requestMemoryCapture(msg.slotId, msg.options || {});
        this.port.postMessage({ type: 'memoryBank', summary: this.engine.getMemoryBankSummary() });
        break;

      case 'memoryClear':
        this.engine.clearMemorySlot(msg.slotId);
        this.port.postMessage({ type: 'memoryBank', summary: this.engine.getMemoryBankSummary() });
        break;

      case 'memoryRename':
        this.engine.renameMemorySlot(msg.slotId, msg.name);
        this.port.postMessage({ type: 'memoryBank', summary: this.engine.getMemoryBankSummary() });
        break;

      case 'memoryCopy':
        this.engine.copyMemorySlot(msg.fromId, msg.toId);
        this.port.postMessage({ type: 'memoryBank', summary: this.engine.getMemoryBankSummary() });
        break;

      case 'memoryImport': {
        const res = this.engine.importMemoryAsset(msg.slotId, msg.asset, msg.options);
        this.port.postMessage({
          type: 'memoryBank',
          summary: this.engine.getMemoryBankSummary(),
          importResult: res,
        });
        break;
      }

      case 'memoryExport': {
        const asset = this.engine.exportMemoryAsset(msg.slotId);
        this.port.postMessage({
          type: 'memoryExport',
          slotId: msg.slotId,
          asset,
        });
        break;
      }

      case 'memorySelectVis':
        this.engine.setSelectedMemoryVisSlot(msg.slotId || null);
        break;

      case 'getMemoryBank':
        this.port.postMessage({ type: 'memoryBank', summary: this.engine.getMemoryBankSummary() });
        break;

      case 'selectiveFreezeCapture':
        this.engine.triggerSelectiveFreezeCapture();
        break;

      case 'bloomClear':
        this.engine.clearBloomMemory();
        break;

      case 'resonatorClear':
        this.engine.clearResonatorMemory();
        break;

      case 'reverbClear':
        this.engine.clearDiffusionReverbMemory();
        break;

      case 'feedbackMatrixClear':
        this.engine.clearFeedbackMatrixMemory();
        break;

      case 'granulatorSpawn': {
        const ok = this.engine.requestGranulatorSpawn();
        if (!ok || typeof msg.revision === 'number') {
          this.port.postMessage({
            type: WORKLET_MESSAGE_TYPES.MODULATION_ACK,
            revision: typeof msg.revision === 'number' ? msg.revision : 0,
            ok,
            status: ok ? 'applied' : 'rejected',
            error: ok ? null : 'Granulator spawn request rejected',
            reason: ok ? null : 'Granulator spawn request rejected',
            kind: 'granulatorSpawn',
          });
        }
        break;
      }

      case 'granulatorClear': {
        const ok = this.engine.clearGranulatorHistory();
        if (!ok || typeof msg.revision === 'number') {
          this.port.postMessage({
            type: WORKLET_MESSAGE_TYPES.MODULATION_ACK,
            revision: typeof msg.revision === 'number' ? msg.revision : 0,
            ok,
            status: ok ? 'applied' : 'rejected',
            error: ok ? null : 'Granulator clear rejected',
            reason: ok ? null : 'Granulator clear rejected',
            kind: 'granulatorClear',
          });
        }
        break;
      }

      case 'looperCommand': {
        const res = this.engine.sendLooperCommand(msg.action, msg.options || {});
        const ok = Boolean(res && res.ok);
        const reason = res && res.reason ? res.reason : null;
        this.port.postMessage({
          type: WORKLET_MESSAGE_TYPES.MODULATION_ACK,
          revision: typeof msg.revision === 'number' ? msg.revision : 0,
          ok,
          status: ok ? (res.queued ? 'queued' : 'applied') : 'rejected',
          error: ok ? null : (reason || 'Looper command rejected'),
          reason: ok ? null : (reason || 'Looper command rejected'),
          kind: 'looperCommand',
          action: msg.action,
          queued: Boolean(res && res.queued),
          looper: this.engine.getModulationTelemetrySnapshot().looper,
        });
        break;
      }

      case 'looperCaptureMemory': {
        const ok = this.engine.captureLooperToMemory(msg.slotId || 'M1');
        if (ok) {
          this.port.postMessage({ type: 'memoryBank', summary: this.engine.getMemoryBankSummary() });
        }
        const capErr =
          this.engine.moduleStates.looper &&
          this.engine.moduleStates.looper.persistent &&
          this.engine.moduleStates.looper.persistent.lastCaptureResult &&
          this.engine.moduleStates.looper.persistent.lastCaptureResult.error;
        this.port.postMessage({
          type: WORKLET_MESSAGE_TYPES.MODULATION_ACK,
          revision: typeof msg.revision === 'number' ? msg.revision : 0,
          ok,
          status: ok ? 'applied' : 'rejected',
          error: ok ? null : (capErr || 'Looper capture to memory rejected'),
          reason: ok ? null : (capErr || 'Looper capture to memory rejected'),
          kind: 'looperCaptureMemory',
        });
        break;
      }

      case 'looperExportAsset': {
        const asset = this.engine.exportLooperAsset(msg.options || {});
        this.port.postMessage({
          type: 'looperExport',
          asset,
        });
        break;
      }

      case 'looperImportAsset': {
        const res = this.engine.importLooperAsset(msg.asset);
        const ok = Boolean(res && res.ok);
        const err = res && res.error ? res.error : null;
        this.port.postMessage({
          type: WORKLET_MESSAGE_TYPES.MODULATION_ACK,
          revision: typeof msg.revision === 'number' ? msg.revision : 0,
          ok,
          status: ok ? 'applied' : 'rejected',
          error: ok ? null : (err || 'Looper asset import rejected'),
          reason: ok ? null : (err || 'Looper asset import rejected'),
          kind: 'looperImportAsset',
          looper: this.engine.getModulationTelemetrySnapshot().looper,
        });
        break;
      }

      case 'scramblerReseed': {
        const ok = this.engine.reseedScrambler(msg.seed);
        if (!ok || typeof msg.revision === 'number') {
          this.port.postMessage({
            type: WORKLET_MESSAGE_TYPES.MODULATION_ACK,
            revision: typeof msg.revision === 'number' ? msg.revision : 0,
            ok,
            status: ok ? 'applied' : 'rejected',
            error: ok ? null : 'Scrambler reseed rejected',
            reason: ok ? null : 'Scrambler reseed rejected',
            kind: 'scramblerReseed',
          });
        }
        break;
      }

      // M6 Modulation, Transport, Sequencing, Trigger & MIDI Learn commands (causally ordered!)
      case 'transportControl':
      case 'tapTempo':
      case 'setModulationState':
      case 'setMacroValue':
      case 'triggerManual':
      case 'midiLearnArm':
      case 'midiLearnCancel':
        this._enqueueNonTransitionOrApplyImmediate(msg);
        break;

      case 'midiControlEvent': {
        const res = this.engine.handleMidiControlEvent(msg.event);
        if (res && res.learnedBinding) {
          this.port.postMessage({
            type: WORKLET_MESSAGE_TYPES.MIDI_LEARN_STATUS,
            learning: this.engine.midiLearn.learning,
            learnTarget: this.engine.midiLearn.learnTarget,
            learnedBinding: res.learnedBinding,
            ok: true,
            error: null,
            bindings: this.engine.midiLearn.exportConfig(),
          });
        }
        break;
      }

      default:
        break;
    }
  }

  /**
   * Real-time audio-thread block runner.
   * Strict ZERO heap allocations in steady-state and transitions.
   * Returns true if a visualization frame is ready to post.
   */
  processBlockWithTransitions(input, output, sidechain) {
    const blockSize = output[0].length;
    this.hasProcessedAudio = true;
    this.totalSamplesProcessed += blockSize;

    // Fast steady-state path: strict zero heap allocations
    if (this.transitionState === WORKLET_TRANSITION_STATES.RUNNING) {
      return this.engine.processBlock(input, output, sidechain);
    }

    // Sample-clock transition state machine path
    let offset = 0;
    let anyVis = false;
    const outChannels = output.length;
    const sampleRate = this._getSampleRate();

    while (offset < blockSize) {
      const state = this.transitionState;

      if (state === WORKLET_TRANSITION_STATES.RUNNING) {
        const segLen = blockSize - offset;
        if (this.engine.processBlock(input, output, sidechain, offset, segLen)) {
          anyVis = true;
        }
        offset += segLen;
      } else if (state === WORKLET_TRANSITION_STATES.FADE_OUT) {
        const segLen = Math.min(blockSize - offset, this.fadeOutRemaining);
        if (segLen > 0) {
          if (this.engine.processBlock(input, output, sidechain, offset, segLen)) {
            anyVis = true;
          }
          const total = this.fadeOutTotal;
          const startG = this.fadeOutStartGain;
          const invTotal = total > 0 ? startG / total : 0;
          let rem = this.fadeOutRemaining;
          for (let j = 0; j < segLen; j++) {
            rem--;
            const g = rem * invTotal;
            const idx = offset + j;
            for (let ch = 0; ch < outChannels; ch++) {
              output[ch][idx] *= g;
            }
          }
          this.fadeOutRemaining = rem;
          this.transitionGain = rem * invTotal;
          offset += segLen;
        }
        if (this.fadeOutRemaining <= 0) {
          this.fadeOutRemaining = 0;
          this.transitionGain = 0.0;
          this._applyPendingOps(false);
        }
      } else if (state === WORKLET_TRANSITION_STATES.WARM_UP) {
        const segLen = Math.min(blockSize - offset, this.warmupRemaining);
        if (segLen > 0) {
          if (this.engine.processBlock(input, output, sidechain, offset, segLen)) {
            anyVis = true;
          }
          for (let ch = 0; ch < outChannels; ch++) {
            const outCh = output[ch];
            for (let j = 0; j < segLen; j++) {
              outCh[offset + j] = 0;
            }
          }
          this.warmupRemaining -= segLen;
          offset += segLen;
        }
        if (this.warmupRemaining <= 0) {
          this.warmupRemaining = 0;
          this.transitionGain = 0.0;
          this.transitionState = WORKLET_TRANSITION_STATES.FADE_IN;
          this.fadeInRemaining = this.fadeInTotal;

          if (this.activeTxId > 0 && this.activeTxId === this.latestScheduledTxId) {
            const cfgPayload = buildConfigPayload(this.engine);
            this.port.postMessage({
              type: 'audioReady',
              transactionId: this.activeTxId,
              revision: this.activeRevision,
              status: 'ready',
              transitionType: this.activeTransitionType,
              config: cfgPayload,
              latencySamples: this.engine.latencySamples,
              warmupSamples: this.warmupTotal,
              fadeInSamples: this.fadeInTotal,
              sampleRate,
            });
          }
        }
      } else if (state === WORKLET_TRANSITION_STATES.FADE_IN) {
        const segLen = Math.min(blockSize - offset, this.fadeInRemaining);
        if (segLen > 0) {
          if (this.engine.processBlock(input, output, sidechain, offset, segLen)) {
            anyVis = true;
          }
          const total = this.fadeInTotal;
          const invTotal = total > 0 ? 1 / total : 1;
          let done = total - this.fadeInRemaining;
          for (let j = 0; j < segLen; j++) {
            const g = done * invTotal;
            const idx = offset + j;
            for (let ch = 0; ch < outChannels; ch++) {
              output[ch][idx] *= g;
            }
            done++;
          }
          this.fadeInRemaining = total - done;
          this.transitionGain = done * invTotal;
          offset += segLen;
        }
        if (this.fadeInRemaining <= 0) {
          this.fadeInRemaining = 0;
          this.transitionGain = 1.0;
          this.transitionState = WORKLET_TRANSITION_STATES.RUNNING;

          if (this.activeTxId > 0 && this.activeTxId === this.latestScheduledTxId) {
            const cfgPayload = buildConfigPayload(this.engine);
            this.port.postMessage({
              type: 'transitionComplete',
              transactionId: this.activeTxId,
              revision: this.activeRevision,
              status: 'settled',
              transitionType: this.activeTransitionType,
              config: cfgPayload,
              latencySamples: this.engine.latencySamples,
              sampleRate,
            });
          }
        }
      } else {
        this.transitionState = WORKLET_TRANSITION_STATES.RUNNING;
        this.transitionGain = 1.0;
      }
    }

    return anyVis;
  }
}
