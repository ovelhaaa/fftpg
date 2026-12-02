/**
 * Bidirectional Migration Adapters: Legacy Presets / Runtime State <-> Spectral IR (M2 Sec 23)
 *
 * Supports:
 * - v1 6-module presets
 * - intermediate 9-module and 10-module presets
 * - v2 11-module presets (including FACTORY_PRESETS entries)
 * - live runtime states (with Float32Array or plain number[] curves)
 */

import { migrateLegacyPresetState, parseAndValidatePresetJson } from '../dsp/presets.js';
import { stateToSpectralIR, spectralIRToState } from './spectral-ir.js';

/**
 * Migrates a legacy JSON preset string, raw preset object, or factory preset entry
 * into a validated schemaVersion=1 Spectral IR.
 */
export function legacyPresetToSpectralIR(presetOrJson) {
  if (typeof presetOrJson === 'string') {
    const migrated = parseAndValidatePresetJson(presetOrJson);
    return stateToSpectralIR(migrated);
  }

  if (!presetOrJson || typeof presetOrJson !== 'object') {
    throw new Error('Preset inválido para migração para Spectral IR.');
  }

  // Accept either a FACTORY_PRESETS entry { id, name, description, state } or a direct state object
  if (presetOrJson.state && typeof presetOrJson.state === 'object' && presetOrJson.state.global) {
    const migrated = migrateLegacyPresetState(presetOrJson.state);
    return stateToSpectralIR(migrated, {
      name: presetOrJson.name || migrated.presetName,
      description: presetOrJson.description || undefined,
    });
  }

  const migrated = migrateLegacyPresetState(presetOrJson);
  return stateToSpectralIR(migrated);
}

/**
 * Converts a validated Spectral IR back into a v2 preset state object
 * compatible with `serializePresetJson` and `parseAndValidatePresetJson`.
 */
export function spectralIRToLegacyPreset(ir) {
  return spectralIRToState(ir);
}

/**
 * Explicit adapter from runtime state to Spectral IR.
 */
export function runtimeStateToSpectralIR(state, metadataOverrides = {}) {
  return stateToSpectralIR(state, metadataOverrides);
}

/**
 * Explicit adapter from Spectral IR to runtime state.
 */
export function spectralIRToRuntimeState(ir) {
  return spectralIRToState(ir);
}
