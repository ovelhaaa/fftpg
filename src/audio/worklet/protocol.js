/**
 * AudioWorklet Control Protocol Constants & Helpers (M2)
 *
 * Shared between the modular AudioWorklet runtime and main-thread engine/tests.
 * Zero DSP math here; pure message schema & control-rate helpers.
 */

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

export const WORKLET_MESSAGE_TYPES = Object.freeze({
  // Main thread -> Worklet
  CONFIGURE: 'configure',
  FULL_STATE: 'fullState',
  CHAIN_ORDER: 'chainOrder',
  PARAM: 'param',
  BATCH_PARAMS: 'batchParams',
  DRY_WET: 'dryWet',
  RESET_STATE: 'resetState',
  SET_MASTER_LIMITER: 'setMasterLimiter',
  GET_DIAGNOSTICS: 'getDiagnostics',
  GET_TRANSITION_STATE: 'getTransitionState',
  TRANSPORT_CONTROL: 'transportControl',
  TAP_TEMPO: 'tapTempo',
  SET_MODULATION_STATE: 'setModulationState',
  SET_MACRO_VALUE: 'setMacroValue',
  TRIGGER_MANUAL: 'triggerManual',
  MIDI_CONTROL_EVENT: 'midiControlEvent',
  MIDI_LEARN_ARM: 'midiLearnArm',
  MIDI_LEARN_CANCEL: 'midiLearnCancel',
  GRANULATOR_SPAWN: 'granulatorSpawn',
  GRANULATOR_CLEAR: 'granulatorClear',
  LOOPER_COMMAND: 'looperCommand',
  LOOPER_CAPTURE_MEMORY: 'looperCaptureMemory',
  LOOPER_EXPORT_ASSET: 'looperExportAsset',
  LOOPER_IMPORT_ASSET: 'looperImportAsset',
  SCRAMBLER_RESEED: 'scramblerReseed',

  // Worklet -> Main thread
  CONFIGURED: 'configured',
  AUDIO_READY: 'audioReady',
  TRANSITION_COMPLETE: 'transitionComplete',
  STATE_ACK: 'stateAck',
  MODULATION_ACK: 'modulationAck',
  MIDI_LEARN_STATUS: 'midiLearnStatus',
  LOOPER_EXPORT: 'looperExport',
  SPECTRUM: 'spectrum',
  DIAGNOSTICS: 'diagnostics',
  TRANSITION_STATE: 'transitionState',
});

export function cloneControlValue(val) {
  if (val instanceof Float32Array) return Array.from(val);
  if (Array.isArray(val)) return val.slice();
  return val;
}

export function buildConfigPayload(engine) {
  return {
    fftSize: engine.fftSize,
    overlap: engine.overlap,
    windowType: engine.windowType,
  };
}

/**
 * Control-rate only: snapshots lightweight parameter scalars/curves
 * (NEVER copies temporal DSP state buffers).
 */
export function snapshotParamsOnly(engine) {
  const out = {};
  const ids = Object.keys(engine.params);
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i];
    const src = engine.params[id];
    const dst = {};
    const keys = Object.keys(src);
    for (let k = 0; k < keys.length; k++) {
      const key = keys[k];
      dst[key] = cloneControlValue(src[key]);
    }
    out[id] = dst;
  }
  return out;
}

export function createAckCollector() {
  return {
    hasChanges: false,
    fullSnapshot: null,
    config: null,
    dryWet: undefined,
    chainOrder: undefined,
    updates: [],
  };
}

export function buildAppliedPayload(ackCollector) {
  const applied = {};
  if (ackCollector.fullSnapshot) applied.fullSnapshot = ackCollector.fullSnapshot;
  if (ackCollector.config) applied.config = ackCollector.config;
  if (ackCollector.dryWet !== undefined) applied.dryWet = ackCollector.dryWet;
  if (ackCollector.chainOrder !== undefined) applied.chainOrder = ackCollector.chainOrder;
  if (ackCollector.updates.length > 0) applied.updates = ackCollector.updates;
  return applied;
}
