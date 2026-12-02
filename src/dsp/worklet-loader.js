/**
 * Creates a self-contained Blob URL for the SpectralLabWorkletProcessor.
 * Works across all browsers and environments with zero CORS or path issues.
 */

import { createDspBundle } from './dsp-core.js';

export function buildWorkletSource() {
  const bundleSource = createDspBundle.toString();

  return `
const __spectralDspBundle = (${bundleSource})();
const { SpectralProcessor } = __spectralDspBundle;

class SpectralLabWorkletProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const initialConfig = (options && options.processorOptions && options.processorOptions.initialConfig) || {};
    this.engine = new SpectralProcessor(sampleRate, initialConfig);

    this.port.onmessage = (event) => {
      const msg = event.data;
      if (!msg || typeof msg !== 'object') return;

      switch (msg.type) {
        case 'configure':
          this.engine.configure(msg.fftSize, msg.overlap, msg.windowType);
          this.port.postMessage({
            type: 'configured',
            fftSize: this.engine.fftSize,
            overlap: this.engine.overlap,
            windowType: this.engine.windowType,
            latencySamples: this.engine.latencySamples,
            sampleRate,
          });
          break;
        case 'dryWet':
          this.engine.dryWet = Math.max(0, Math.min(1, Number(msg.value) || 0));
          break;
        case 'chainOrder':
          this.engine.setChainOrder(msg.order);
          break;
        case 'param':
          this.engine.setModuleParam(msg.moduleId, msg.key, msg.value);
          break;
        case 'fullState':
          this.engine.applyFullState(msg.state);
          this.port.postMessage({
            type: 'configured',
            fftSize: this.engine.fftSize,
            overlap: this.engine.overlap,
            windowType: this.engine.windowType,
            latencySamples: this.engine.latencySamples,
            sampleRate,
          });
          break;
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
