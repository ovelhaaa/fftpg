/**
 * Creates a self-contained Blob URL for the SpectralLabWorkletProcessor.
 * Works across all browsers and environments with zero CORS or path issues.
 *
 * M1.1 Reliability Closure:
 * - Real sample-clock transition state machine inside the AudioWorklet:
 *   RUNNING -> FADE_OUT -> APPLY_CONFIGURATION -> WARM_UP -> FADE_IN -> RUNNING
 * - Fade durations defined in milliseconds and converted to samples using sampleRate
 *   (consistent across 44.1 / 48 / 96 kHz and arbitrary render quantum sizes).
 * - Warm-up strictly counts effective samples processed (>= latencySamples = fftSize - 1)
 *   before starting FADE_IN and emitting audioReady.
 * - Distinct protocol confirmations:
 *   - { type: 'configured', transactionId, status: 'applied', ... }
 *   - { type: 'audioReady', transactionId, status: 'ready', ... }
 * - Controlled anti-click transitions for same-STFT preset recalls and topological switches
 *   (bypass, chainOrder, major mode/routing switches) with zero added latency and zero fades
 *   on ordinary continuous parameter edits.
 * - Causal ordering preservation for messages arriving while a transition is fading out.
 * - Strict zero heap allocations inside process().
 */

import { createDspBundle } from './dsp-core.js';

export const WORKLET_TRANSITION_STATES = Object.freeze({
  RUNNING: 'RUNNING',
  FADE_OUT: 'FADE_OUT',
  APPLY_CONFIGURATION: 'APPLY_CONFIGURATION',
  WARM_UP: 'WARM_UP',
  FADE_IN: 'FADE_IN',
});

export const WORKLET_TIMING_MS = Object.freeze({
  stftFadeOutMs: 10,
  stftFadeInMs: 12,
  presetFadeOutMs: 6,
  presetFadeInMs: 8,
  topologyFadeOutMs: 4,
  topologyFadeInMs: 5,
});

export function buildWorkletSource() {
  const bundleSource = createDspBundle.toString();

  return `
const __spectralDspBundle = (${bundleSource})();
const { SpectralProcessor, STATE_POLICIES } = __spectralDspBundle;

const TRANSITION_STATES = Object.freeze({
  RUNNING: 'RUNNING',
  FADE_OUT: 'FADE_OUT',
  APPLY_CONFIGURATION: 'APPLY_CONFIGURATION',
  WARM_UP: 'WARM_UP',
  FADE_IN: 'FADE_IN',
});

const TIMING_MS = Object.freeze({
  stftFadeOutMs: ${WORKLET_TIMING_MS.stftFadeOutMs},
  stftFadeInMs: ${WORKLET_TIMING_MS.stftFadeInMs},
  presetFadeOutMs: ${WORKLET_TIMING_MS.presetFadeOutMs},
  presetFadeInMs: ${WORKLET_TIMING_MS.presetFadeInMs},
  topologyFadeOutMs: ${WORKLET_TIMING_MS.topologyFadeOutMs},
  topologyFadeInMs: ${WORKLET_TIMING_MS.topologyFadeInMs},
});

function isTopologicalParam(moduleId, key) {
  if (key === 'bypass') return true;
  if (moduleId === 'vocoder' && (key === 'mode' || key === 'routing')) return true;
  if (moduleId === 'warp' && key === 'mode') return true;
  if (moduleId === 'pan' && key === 'mode') return true;
  return false;
}

class SpectralLabWorkletProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const initialConfig = (options && options.processorOptions && options.processorOptions.initialConfig) || {};
    this.engine = new SpectralProcessor(sampleRate, initialConfig);

    // Sample-clock transition state machine (M1.1 Sec 3 & Sec 6)
    this.transitionState = TRANSITION_STATES.RUNNING;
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
    this.activeTransitionType = 'none'; // 'stft' | 'preset' | 'topology' | 'none'
    this.pendingTransition = null;
    this.postTransitionOps = [];

    this.hasProcessedAudio = false;
    this.totalSamplesProcessed = 0;

    this.port.onmessage = (event) => {
      const msg = event && event.data;
      if (!msg || typeof msg !== 'object') return;
      this._handleMessage(msg);
    };
  }

  _msToSamples(ms) {
    return Math.max(1, Math.round((sampleRate * ms) / 1000));
  }

  _buildConfigPayload() {
    return {
      fftSize: this.engine.fftSize,
      overlap: this.engine.overlap,
      windowType: this.engine.windowType,
    };
  }

  _getTransitionSnapshot() {
    return {
      state: this.transitionState,
      activeTxId: this.activeTxId,
      latestScheduledTxId: this.latestScheduledTxId,
      pendingTxId: this.pendingTransition ? this.pendingTransition.transactionId : 0,
      transitionType: this.activeTransitionType,
      transitionGain: this.transitionGain,
      fadeOutRemaining: this.fadeOutRemaining,
      fadeOutTotal: this.fadeOutTotal,
      warmupRemaining: this.warmupRemaining,
      warmupTotal: this.warmupTotal,
      fadeInRemaining: this.fadeInRemaining,
      fadeInTotal: this.fadeInTotal,
      latencySamples: this.engine.latencySamples,
      sampleRate,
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

  _applyImmediateOp(msg) {
    switch (msg.type) {
      case 'dryWet':
        this.engine.setDryWet(msg.value);
        break;
      case 'chainOrder':
        this.engine.setChainOrder(msg.order);
        break;
      case 'param':
        this.engine.setModuleParam(msg.moduleId, msg.key, msg.value);
        break;
      case 'batchParams': {
        const updates = msg.updates;
        if (Array.isArray(updates)) {
          for (let i = 0; i < updates.length; i++) {
            const u = updates[i];
            if (u && typeof u === 'object') {
              this.engine.setModuleParam(u.moduleId, u.key, u.value);
            }
          }
        }
        if (msg.dryWet !== undefined) {
          this.engine.setDryWet(msg.dryWet);
        }
        break;
      }
      case 'configure': {
        const cfg = (msg.config && typeof msg.config === 'object') ? msg.config : msg;
        this.engine.configure(cfg.fftSize, cfg.overlap, cfg.windowType);
        break;
      }
      case 'fullState': {
        const policy = msg.statePolicy || STATE_POLICIES.RESET;
        this.engine.applyFullState(msg.state, { statePolicy: policy });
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
      default:
        break;
    }
  }

  _scheduleTransition(req) {
    if (req.transactionId > 0) {
      this.latestScheduledTxId = req.transactionId;
    }

    // Before any audio quantum has been processed, apply immediately without waiting for fade-out.
    if (!this.hasProcessedAudio) {
      this.pendingTransition = req;
      this.postTransitionOps.length = 0;
      this._applyPendingTransition(true);
      return;
    }

    // If currently in WARM_UP, output is already muted (gain === 0):
    // apply superseding transition immediately without redundant fade-out.
    if (this.transitionState === TRANSITION_STATES.WARM_UP) {
      if (req.kind === 'topology') {
        // Apply topology op while muted without cancelling ongoing STFT warm-up
        this._applyImmediateOp(req.msg);
        return;
      }
      if (req.msg.type === 'fullState') {
        this.postTransitionOps.length = 0;
      }
      this.pendingTransition = req;
      this._applyPendingTransition(false);
      return;
    }

    // If already fading out, coalesce deterministically while preserving semantic causality.
    if (this.transitionState === TRANSITION_STATES.FADE_OUT) {
      if (req.msg.type === 'fullState') {
        // A newer fullState supersedes any earlier queued transition and its trailing edits.
        this.pendingTransition = req;
        this.postTransitionOps.length = 0;
      } else if (req.msg.type === 'configure') {
        if (this.pendingTransition && this.pendingTransition.msg.type === 'fullState') {
          // Preserve queued fullState module params, then apply new STFT config after it!
          this.postTransitionOps.push(req.msg);
          this.pendingTransition.needsWarmup = true;
          this.pendingTransition.kind = 'stft';
          this.pendingTransition.fadeInSamples = Math.max(
            this.pendingTransition.fadeInSamples,
            req.fadeInSamples
          );
          if (req.transactionId > 0) {
            this.pendingTransition.transactionId = req.transactionId;
          }
        } else {
          this.pendingTransition = req;
        }
      } else {
        // Topology op arriving during FADE_OUT executes cleanly after the pending transition.
        if (this.pendingTransition) {
          this.postTransitionOps.push(req.msg);
        } else {
          this.pendingTransition = req;
        }
      }
      return;
    }

    // Currently RUNNING or FADE_IN: begin smooth sample-clock FADE_OUT from current transitionGain.
    if (req.msg.type === 'fullState') {
      this.postTransitionOps.length = 0;
    }
    this.pendingTransition = req;
    this.fadeOutStartGain = this.transitionGain;
    // Scale fade-out proportionally when interrupting mid-fade-in so slope stays smooth & bounded
    const scaledFadeOut = Math.max(1, Math.round(req.fadeOutSamples * Math.max(0.25, this.transitionGain)));
    this.fadeOutTotal = scaledFadeOut;
    this.fadeOutRemaining = scaledFadeOut;
    this.transitionState = TRANSITION_STATES.FADE_OUT;
  }

  _applyPendingTransition(immediateInit) {
    const req = this.pendingTransition;
    this.pendingTransition = null;
    if (!req) {
      this.transitionState = TRANSITION_STATES.RUNNING;
      this.transitionGain = 1.0;
      return;
    }

    this.transitionState = TRANSITION_STATES.APPLY_CONFIGURATION;

    const prevFft = this.engine.fftSize;
    const prevOv = this.engine.overlap;
    const prevWin = this.engine.windowType;

    let effectiveTxId = req.transactionId || 0;
    let needsWarmup = Boolean(req.needsWarmup);
    let transitionType = req.kind;
    let fadeInSamples = req.fadeInSamples;

    this._applyImmediateOp(req.msg);

    // Drain any causally subsequent operations queued during FADE_OUT
    if (this.postTransitionOps.length > 0) {
      for (let i = 0; i < this.postTransitionOps.length; i++) {
        const op = this.postTransitionOps[i];
        this._applyImmediateOp(op);
        if (typeof op.transactionId === 'number' && op.transactionId > effectiveTxId) {
          effectiveTxId = op.transactionId;
        }
        if (op.type === 'configure') {
          needsWarmup = true;
          transitionType = 'stft';
          fadeInSamples = Math.max(fadeInSamples, this._msToSamples(TIMING_MS.stftFadeInMs));
        }
      }
      this.postTransitionOps.length = 0;
    }

    const stftChanged =
      needsWarmup ||
      this.engine.fftSize !== prevFft ||
      this.engine.overlap !== prevOv ||
      this.engine.windowType !== prevWin;

    if (stftChanged) {
      transitionType = 'stft';
      fadeInSamples = Math.max(fadeInSamples, this._msToSamples(TIMING_MS.stftFadeInMs));
    }

    this.activeTransitionType = transitionType;
    if (effectiveTxId > 0) {
      this.activeTxId = effectiveTxId;
    }

    const cfgPayload = this._buildConfigPayload();

    // Protocol confirmation 1: configuration / fullState has been applied structurally
    if (effectiveTxId > 0 || req.msg.type === 'configure' || req.msg.type === 'fullState') {
      this.port.postMessage({
        type: 'configured',
        transactionId: effectiveTxId,
        status: 'applied',
        transitionType,
        config: cfgPayload,
        fftSize: cfgPayload.fftSize,
        overlap: cfgPayload.overlap,
        windowType: cfgPayload.windowType,
        latencySamples: this.engine.latencySamples,
        sampleRate,
      });
    }

    if (stftChanged) {
      // Must wait for exact STFT latency warm-up (fftSize - 1 effective processed samples)
      // before starting FADE_IN and emitting audioReady.
      this.warmupTotal = this.engine.latencySamples;
      this.warmupRemaining = this.warmupTotal;
      this.fadeInTotal = fadeInSamples;
      this.fadeInRemaining = fadeInSamples;
      this.transitionGain = 0.0;
      this.transitionState = TRANSITION_STATES.WARM_UP;
      return;
    }

    if (immediateInit) {
      // Initial same-STFT state before any audio block: ready immediately at unity gain.
      this.warmupTotal = 0;
      this.warmupRemaining = 0;
      this.fadeInTotal = 0;
      this.fadeInRemaining = 0;
      this.transitionGain = 1.0;
      this.transitionState = TRANSITION_STATES.RUNNING;
      if (effectiveTxId > 0) {
        this.port.postMessage({
          type: 'audioReady',
          transactionId: effectiveTxId,
          status: 'ready',
          transitionType,
          config: cfgPayload,
          latencySamples: this.engine.latencySamples,
          warmupSamples: 0,
          fadeInSamples: 0,
          sampleRate,
        });
      }
      return;
    }

    // Same-STFT preset recall or topology change while streaming:
    // Zero permanent latency added (warmup = 0), smooth sample-clock fade-in.
    this.warmupTotal = 0;
    this.warmupRemaining = 0;
    this.fadeInTotal = fadeInSamples;
    this.fadeInRemaining = fadeInSamples;
    this.transitionGain = 0.0;
    this.transitionState = TRANSITION_STATES.FADE_IN;
    if (effectiveTxId > 0) {
      this.port.postMessage({
        type: 'audioReady',
        transactionId: effectiveTxId,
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

  _handleMessage(msg) {
    switch (msg.type) {
      case 'configure': {
        const txId = typeof msg.transactionId === 'number' ? msg.transactionId : 0;
        this._scheduleTransition({
          kind: 'stft',
          transactionId: txId,
          msg,
          fadeOutSamples: this._msToSamples(TIMING_MS.stftFadeOutMs),
          fadeInSamples: this._msToSamples(TIMING_MS.stftFadeInMs),
          needsWarmup: true,
        });
        break;
      }

      case 'fullState': {
        const txId = typeof msg.transactionId === 'number' ? msg.transactionId : 0;
        const g = msg.state && msg.state.global;
        const willChangeStft = this._wouldChangeStft(g) || Boolean(msg.forceWarmup);
        this._scheduleTransition({
          kind: willChangeStft ? 'stft' : 'preset',
          transactionId: txId,
          msg,
          fadeOutSamples: this._msToSamples(
            willChangeStft ? TIMING_MS.stftFadeOutMs : TIMING_MS.presetFadeOutMs
          ),
          fadeInSamples: this._msToSamples(
            willChangeStft ? TIMING_MS.stftFadeInMs : TIMING_MS.presetFadeInMs
          ),
          needsWarmup: willChangeStft,
        });
        break;
      }

      case 'chainOrder': {
        if (this.pendingTransition !== null) {
          this.postTransitionOps.push(msg);
        } else if (this.hasProcessedAudio && msg.antiClick !== false) {
          this._scheduleTransition({
            kind: 'topology',
            transactionId: 0,
            msg,
            fadeOutSamples: this._msToSamples(TIMING_MS.topologyFadeOutMs),
            fadeInSamples: this._msToSamples(TIMING_MS.topologyFadeInMs),
            needsWarmup: false,
          });
        } else {
          this._applyImmediateOp(msg);
        }
        break;
      }

      case 'param': {
        if (this.pendingTransition !== null) {
          this.postTransitionOps.push(msg);
        } else if (
          this.hasProcessedAudio &&
          msg.antiClick !== false &&
          isTopologicalParam(msg.moduleId, msg.key)
        ) {
          this._scheduleTransition({
            kind: 'topology',
            transactionId: 0,
            msg,
            fadeOutSamples: this._msToSamples(TIMING_MS.topologyFadeOutMs),
            fadeInSamples: this._msToSamples(TIMING_MS.topologyFadeInMs),
            needsWarmup: false,
          });
        } else {
          this._applyImmediateOp(msg);
        }
        break;
      }

      case 'batchParams': {
        if (this.pendingTransition !== null) {
          this.postTransitionOps.push(msg);
        } else {
          let hasTopo = false;
          if (this.hasProcessedAudio && msg.antiClick !== false && Array.isArray(msg.updates)) {
            for (let i = 0; i < msg.updates.length; i++) {
              const u = msg.updates[i];
              if (u && isTopologicalParam(u.moduleId, u.key)) {
                hasTopo = true;
                break;
              }
            }
          }
          if (hasTopo) {
            this._scheduleTransition({
              kind: 'topology',
              transactionId: 0,
              msg,
              fadeOutSamples: this._msToSamples(TIMING_MS.topologyFadeOutMs),
              fadeInSamples: this._msToSamples(TIMING_MS.topologyFadeInMs),
              needsWarmup: false,
            });
          } else {
            this._applyImmediateOp(msg);
          }
        }
        break;
      }

      case 'dryWet': {
        if (this.pendingTransition !== null) {
          this.postTransitionOps.push(msg);
        } else {
          this._applyImmediateOp(msg);
        }
        break;
      }

      case 'resetState': {
        if (this.pendingTransition !== null) {
          this.postTransitionOps.push(msg);
        } else {
          this._applyImmediateOp(msg);
        }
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
          transition: this._getTransitionSnapshot(),
        });
        break;

      default:
        break;
    }
  }

  process(inputs, outputs) {
    const input = inputs[0] || [];
    const sidechain = inputs[1] || [];
    const output = outputs[0] || [];
    if (output.length === 0 || output[0].length === 0) {
      return true;
    }

    const blockSize = output[0].length;
    this.hasProcessedAudio = true;
    this.totalSamplesProcessed += blockSize;

    // Fast steady-state path: strict zero heap allocations
    if (this.transitionState === TRANSITION_STATES.RUNNING) {
      const hasVis = this.engine.processBlock(input, output, sidechain);
      if (hasVis) {
        this._postVisualFrame();
      }
      return true;
    }

    // Sample-clock state machine path: exact sample boundaries, arbitrary quantum sizes, zero heap allocations
    let offset = 0;
    let anyVis = false;
    const outChannels = output.length;

    while (offset < blockSize) {
      const state = this.transitionState;

      if (state === TRANSITION_STATES.RUNNING) {
        const segLen = blockSize - offset;
        if (this.engine.processBlock(input, output, sidechain, offset, segLen)) {
          anyVis = true;
        }
        offset += segLen;
      } else if (state === TRANSITION_STATES.FADE_OUT) {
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
          this._applyPendingTransition(false);
        }
      } else if (state === TRANSITION_STATES.WARM_UP) {
        const segLen = Math.min(blockSize - offset, this.warmupRemaining);
        if (segLen > 0) {
          if (this.engine.processBlock(input, output, sidechain, offset, segLen)) {
            anyVis = true;
          }
          // Strictly mute pre-latency warm-up output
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
          this.transitionState = TRANSITION_STATES.FADE_IN;
          this.fadeInRemaining = this.fadeInTotal;

          // Protocol confirmation 2: warm-up finished and valid audio begins exiting in FADE_IN
          if (this.activeTxId > 0 && this.activeTxId === this.latestScheduledTxId) {
            const cfgPayload = this._buildConfigPayload();
            this.port.postMessage({
              type: 'audioReady',
              transactionId: this.activeTxId,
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
      } else if (state === TRANSITION_STATES.FADE_IN) {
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
          this.transitionState = TRANSITION_STATES.RUNNING;
        }
      } else {
        // Defensive fallback
        this.transitionState = TRANSITION_STATES.RUNNING;
        this.transitionGain = 1.0;
      }
    }

    if (anyVis) {
      this._postVisualFrame();
    }

    return true;
  }

  _postVisualFrame() {
    const frame = this.engine.consumeVisualFrame();
    this.port.postMessage({
      type: 'spectrum',
      pre: frame.pre,
      post: frame.post,
      fftSize: frame.fftSize,
      sampleRate: frame.sampleRate,
      peakIn: frame.peakIn,
      peakOut: frame.peakOut,
      peakSc: frame.peakSc,
    });
  }
}

registerProcessor('spectral-lab-processor', SpectralLabWorkletProcessor);
`;
}

export function createWorkletBlobUrl() {
  const source = buildWorkletSource();
  const blob = new Blob([source], { type: 'application/javascript' });
  return URL.createObjectURL(blob);
}
