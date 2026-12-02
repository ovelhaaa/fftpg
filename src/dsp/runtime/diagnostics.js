/**
 * Low-Cost Runtime DSP Diagnostics Counters (M1.5 / M2)
 * Mutated in-place inside audio processing with zero heap allocations.
 */

export function createDiagnostics() {
  return {
    nonFiniteInputs: 0,
    nonFiniteSpectral: 0,
    nonFiniteOutputs: 0,
    spectralLimitingEvents: 0,
    outputClippingEvents: 0,
    invalidParamEvents: 0,
    stateResets: 0,
    sidechainFftExecutions: 0,
  };
}

export function resetDiagnosticsCounters(diag) {
  diag.nonFiniteInputs = 0;
  diag.nonFiniteSpectral = 0;
  diag.nonFiniteOutputs = 0;
  diag.spectralLimitingEvents = 0;
  diag.outputClippingEvents = 0;
  diag.invalidParamEvents = 0;
  diag.stateResets = 0;
  diag.sidechainFftExecutions = 0;
}

export function snapshotDiagnostics(diag, runtimeMeta = {}) {
  return {
    nonFiniteInputs: diag.nonFiniteInputs,
    nonFiniteSpectral: diag.nonFiniteSpectral,
    nonFiniteOutputs: diag.nonFiniteOutputs,
    spectralLimitingEvents: diag.spectralLimitingEvents,
    outputClippingEvents: diag.outputClippingEvents,
    invalidParamEvents: diag.invalidParamEvents,
    stateResets: diag.stateResets,
    sidechainFftExecutions: diag.sidechainFftExecutions,
    frameIndex: runtimeMeta.frameIndex || 0,
    scFrameIndex: runtimeMeta.scFrameIndex !== undefined ? runtimeMeta.scFrameIndex : -1,
    scConnected: Boolean(runtimeMeta.scConnected),
    scRequired: Boolean(runtimeMeta.scRequired),
    scValid: Boolean(runtimeMeta.scValid),
  };
}
