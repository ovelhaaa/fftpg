# Backend-Independent Spectral IR (M2)

## 1. Purpose

The **Spectral IR** (`src/ir/`) is the canonical, declarative, serializable representation of a spectral processing chain in FFTPG. It decouples **what a spectral algorithm does** from:
- UI layout, sliders, and canvas drawing tools;
- Web Audio / AudioWorklet messaging and anti-click transition state;
- Internal temporal DSP buffers (delay rings, phase accumulators, envelopes, PRNG states);
- Hardware, MCU, CMSIS-DSP, or vendor-specific details.

Today it enables deterministic preset/chain serialization and resource analysis; in M9+, it serves as the input contract for the **Spectral Compiler**.

## 2. Schema (`schemaVersion: 1`)

```json
{
  "kind": "fftpg.spectral-ir",
  "schemaVersion": 1,
  "metadata": {
    "name": "Daft Colono Classic",
    "description": "Vocoder clássico de 24 bandas em baixa latência (~21 ms)"
  },
  "stft": {
    "fftSize": 1024,
    "overlap": 4,
    "windowType": "hann"
  },
  "global": {
    "dryWet": 1.0
  },
  "routing": {
    "channels": 2,
    "inputs": ["mainStereo", "sidechain"],
    "outputs": ["mainStereo"],
    "usesSidechain": true
  },
  "chain": [
    {
      "id": "vocoder",
      "enabled": true,
      "parameters": {
        "bands": 24,
        "formantShift": 0,
        "mix": 1,
        "mode": "classic",
        "release": 0.035,
        "routing": "mainMod",
        "sibilance": 0.45
      }
    }
  ]
}
```

## 3. Strict Validation Rules (`src/ir/validator.js`)

`validateSpectralIR(ir)` enforces:
1. `kind === 'fftpg.spectral-ir'` and `schemaVersion === 1` (unknown versions rejected).
2. Valid STFT configuration via `validateStftConfig(fftSize, overlap, windowType)`.
3. Valid `global.dryWet` finite number in `[0, 1]`.
4. Valid stereo `routing` (`channels === 2`, `inputs` containing `'mainStereo'` and optionally `'sidechain'`, `outputs: ['mainStereo']`).
5. Non-empty `chain` containing only registered module IDs with zero duplicates, boolean `enabled`, and complete strictly validated `parameters` matching `MODULE_PARAM_SPECS[id]` (omitting `bypass`, which is represented canonically by `enabled`).
6. **Zero internal temporal state**: Rejects keys such as `delayReBuf`, `envMag`, `prevPhase`, `synthPhase`, `inputRing`, `rngState`, `persistent`, `scratch`.
7. **Zero hardware/MCU/vendor fields**: Rejects `mcu`, `targetMcu`, `cmsis`, `armCycles`, `cpuPercent`, `sramBytes`, `flashBytes`, `gpio`, `dma`, `i2s`, etc.
8. **Pure JSON data**: Rejects functions, symbols, `undefined`, `NaN`/`±Infinity`, TypedArrays, circular references, and non-plain host/DOM objects.

## 4. Deterministic Serialization & Bidirectional Migrations

- `serializeSpectralIR(ir)` recursively sorts all object keys lexicographically (`canonicalizeObject`) so semantically identical IRs always serialize to byte-identical JSON.
- `src/ir/migrations.js` provides lossless bidirectional adapters:
  - `legacyPresetToSpectralIR(presetOrJson)` — migrates v1 (6-module), 9-module, 10-module, and v2 (11-module) presets.
  - `spectralIRToLegacyPreset(ir)` / `spectralIRToRuntimeState(ir)`.
  - `runtimeStateToSpectralIR(state, metadata)`.
