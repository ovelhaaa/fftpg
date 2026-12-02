/**
 * Modular AudioWorklet Loader (M2)
 *
 * Replaces legacy `createDspBundle.toString()` Blob stringification with real
 * ES module AudioWorklet loading:
 * - In Vite dev (`import.meta.env.DEV`): resolves directly to
 *   `src/audio/worklet/processor.js` so the AudioWorklet loads live modular ES files.
 * - In production builds (`import.meta.env.PROD`): resolves to the bundled standalone
 *   ESM worklet asset `./spectral-lab-worklet.js` emitted alongside the app bundle
 *   in `dist/assets/` (compatible with `base: './'` and subpath hosting).
 * - In Node.js tests: exports `createSpectralLabWorkletProcessorClass` directly so
 *   tests execute the exact same modular ES AudioWorkletProcessor class without `eval`.
 */

import {
  WORKLET_TRANSITION_STATES,
  WORKLET_TIMING_MS,
  WORKLET_MESSAGE_TYPES,
} from '../audio/worklet/protocol.js';
import { createSpectralLabWorkletProcessorClass } from '../audio/worklet/processor.js';

export {
  WORKLET_TRANSITION_STATES,
  WORKLET_TIMING_MS,
  WORKLET_MESSAGE_TYPES,
  createSpectralLabWorkletProcessorClass,
};

/**
 * Returns the URL to pass to `audioContext.audioWorklet.addModule(url)`.
 */
export function getWorkletModuleUrl() {
  const isProd =
    typeof import.meta !== 'undefined' &&
    Boolean(import.meta.env && import.meta.env.PROD);

  if (isProd) {
    // Variable prevents Vite from attempting static resolution against src/dsp/
    // while resolving cleanly against dist/assets/main-*.js at runtime.
    const bundledWorkletFilename = './spectral-lab-worklet.js';
    return new URL(bundledWorkletFilename, import.meta.url).href;
  }

  // Dev server & Node: point directly to the modular ES AudioWorklet entrypoint.
  const devEntrypoint = '../audio/worklet/processor.js';
  return new URL(devEntrypoint, import.meta.url).href;
}

/**
 * Backwards-compatible alias for getWorkletModuleUrl().
 * Retained so existing DI hooks (`callbacks.createWorkletBlobUrl`) keep working.
 */
export function createWorkletBlobUrl() {
  return getWorkletModuleUrl();
}
