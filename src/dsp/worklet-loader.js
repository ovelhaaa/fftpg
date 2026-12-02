/**
 * Creates a self-contained Blob URL for the SpectralLabWorkletProcessor.
 * Works across all browsers and environments with zero CORS or path issues.
 * Implements M1.8 transactional reconfiguration protocol, M1.9 coalesced batchParams,
 * M1.4 explicit state reset commands, and M1.5 diagnostics reporting.
 */

import { createDspBundle } from './dsp-core.js';

export function buildWorkletSource() {
  const bundleSource = createDspBundle.toString();

  return `
const __spectralDspBundle = (${bundleSource})();
const { SpectralProcessor, STATE_POLICIES } = __spectralDspBundle;

class SpectralLabWorkletProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const initialConfig = (options && options.processorOptions && options.processorOptions.initialConfig) || {};
    this.engine = new SpectralProcessor(sampleRate, initialConfig);

    // Worklet-side short anti-click fade-in ramp after STFT reconfiguration (M1.8)
    this.reconfigFadeLen = 64;
    this.reconfigFadePos = this.reconfigFadeLen;
    this.lastTransactionId = 0;

    this.port.onmessage = (event) => {
      const msg = event && event.data;
      if (!msg || typeof msg !== 'object') return;

      switch (msg.type) {
        case 'configure': {
          const txId = typeof msg.transactionId === 'number' ? msg.transactionId : 0;
          const cfg = (msg.config && typeof msg.config === 'object') ? msg.config : msg;
          this.engine.configure(cfg.fftSize, cfg.overlap, cfg.windowType);
          this.reconfigFadePos = 0;
          this.lastTransactionId = txId;
          this.port.postMessage({
            type: 'configured',
            transactionId: txId,
            status: 'ready',
            config: {
              fftSize: this.engine.fftSize,
              overlap: this.engine.overlap,
              windowType: this.engine.windowType,
            },
            fftSize: this.engine.fftSize,
            overlap: this.engine.overlap,
            windowType: this.engine.windowType,
            latencySamples: this.engine.latencySamples,
            sampleRate,
          });
          break;
        }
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
        case 'fullState': {
          const txId = typeof msg.transactionId === 'number' ? msg.transactionId : 0;
          const prevFft = this.engine.fftSize;
          const prevOv = this.engine.overlap;
          const prevWin = this.engine.windowType;
          const policy = msg.statePolicy || STATE_POLICIES.RESET;
          this.engine.applyFullState(msg.state, { statePolicy: policy });
          if (
            this.engine.fftSize !== prevFft ||
            this.engine.overlap !== prevOv ||
            this.engine.windowType !== prevWin
          ) {
            this.reconfigFadePos = 0;
          }
          this.lastTransactionId = txId;
          this.port.postMessage({
            type: 'configured',
            transactionId: txId,
            status: 'ready',
            config: {
              fftSize: this.engine.fftSize,
              overlap: this.engine.overlap,
              windowType: this.engine.windowType,
            },
            fftSize: this.engine.fftSize,
            overlap: this.engine.overlap,
            windowType: this.engine.windowType,
            latencySamples: this.engine.latencySamples,
            sampleRate,
          });
          break;
        }
        default:
          break;
      }
    };
  }

  process(inputs, outputs) {
    const input = inputs[0] || [];
    const sidechain = inputs[1] || [];
    const output = outputs[0] || [];
    const hasVis = this.engine.processBlock(input, output, sidechain);

    // Apply short fade-in ramp immediately following an STFT buffer reconfiguration
    if (this.reconfigFadePos < this.reconfigFadeLen && output.length > 0) {
      const len = output[0].length;
      const fadeLen = this.reconfigFadeLen;
      const invFadeLen = 1 / fadeLen;
      let pos = this.reconfigFadePos;
      for (let i = 0; i < len && pos < fadeLen; i++, pos++) {
        const g = pos * invFadeLen;
        for (let ch = 0; ch < output.length; ch++) {
          output[ch][i] *= g;
        }
      }
      this.reconfigFadePos = pos;
    }

    if (hasVis) {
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

    return true;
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
