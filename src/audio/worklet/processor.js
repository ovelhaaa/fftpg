/**
 * Modular AudioWorkletProcessor Entrypoint (M2)
 *
 * Imports the real modular DSP runtime (SpectralProcessor), transition controller,
 * and protocol definitions via standard ES module imports — eliminating legacy
 * `createDspBundle.toString()` stringification and Blob code generation.
 *
 * Exports `createSpectralLabWorkletProcessorClass` so Node.js test harnesses execute
 * the exact same modular class as Chromium's AudioWorkletGlobalScope.
 */

import { SpectralProcessor } from '../../dsp/runtime/spectral-processor.js';
import { WorkletTransitionController } from './transitions.js';

export function createSpectralLabWorkletProcessorClass(BaseAudioWorkletProcessor, getSampleRate) {
  return class SpectralLabWorkletProcessor extends BaseAudioWorkletProcessor {
    constructor(options) {
      super();
      const sr = typeof getSampleRate === 'function' ? getSampleRate() : 48000;
      const initialConfig =
        (options && options.processorOptions && options.processorOptions.initialConfig) || {};
      this.engine = new SpectralProcessor(sr, initialConfig);
      this.transitions = new WorkletTransitionController(this.engine, this.port, () =>
        typeof getSampleRate === 'function' ? getSampleRate() : sr
      );

      this.port.onmessage = (event) => {
        const msg = event && event.data;
        if (!msg || typeof msg !== 'object') return;
        this.transitions.handleMessage(msg);
      };
    }

    get transitionState() {
      return this.transitions.transitionState;
    }

    get transitionGain() {
      return this.transitions.transitionGain;
    }

    get warmupRemaining() {
      return this.transitions.warmupRemaining;
    }

    get warmupTotal() {
      return this.transitions.warmupTotal;
    }

    get fadeOutRemaining() {
      return this.transitions.fadeOutRemaining;
    }

    get fadeInRemaining() {
      return this.transitions.fadeInRemaining;
    }

    get activeTxId() {
      return this.transitions.activeTxId;
    }

    get activeRevision() {
      return this.transitions.activeRevision;
    }

    _getTransitionSnapshot() {
      return this.transitions.getTransitionSnapshot();
    }

    process(inputs, outputs) {
      const input = inputs[0] || [];
      const sidechain = inputs[1] || [];
      const output = outputs[0] || [];
      if (output.length === 0 || output[0].length === 0) {
        return true;
      }

      const hasVis = this.transitions.processBlockWithTransitions(input, output, sidechain);
      if (hasVis) {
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
        sc: frame.sc,
        mem: frame.mem,
        memSlotId: frame.memSlotId,
        scValid: frame.scValid,
        scConnected: frame.scConnected,
        scRequired: frame.scRequired,
        fftSize: frame.fftSize,
        sampleRate: frame.sampleRate,
        peakIn: frame.peakIn,
        peakOut: frame.peakOut,
        peakSc: frame.peakSc,
        memoryBank: this.engine.getMemoryBankSummary(),
        modulationTelemetry: this.engine.getModulationTelemetrySnapshot(),
      });
    }
  };
}

// Auto-register when executed inside a browser AudioWorkletGlobalScope
if (typeof AudioWorkletProcessor !== 'undefined' && typeof registerProcessor === 'function') {
  const SpectralLabWorkletProcessor = createSpectralLabWorkletProcessorClass(
    AudioWorkletProcessor,
    () => (typeof sampleRate === 'number' ? sampleRate : 48000)
  );
  registerProcessor('spectral-lab-processor', SpectralLabWorkletProcessor);
}
