# Module Registry & Consolidated Parameter Schema (M2)

## 1. Single Source of Truth

Prior to M2, module IDs, parameter bounds, enum lists, defaults, and topological flags were duplicated across `dsp-core.js`, `presets.js`, `worklet-loader.js`, and `engine.js`.

M2 consolidates these into two authoritative modules under `src/dsp/registry/`:

- **`src/dsp/registry/parameter-schema.js`**: Defines `VALID_MODULE_IDS`, `STATEFUL_MODULE_IDS`, `QUANTIZER_SCALES`, `PARAM_MUTABILITY`, `GLOBAL_PARAM_SPECS`, `MODULE_PARAM_SPECS`, `PARAM_SPECS`, `isTopologicalParameter()`, `validateStftConfig()`, `validateParamValue()`, `createDefaultState()`, `normalizeChainOrder()`, and `cloneState()`.
- **`src/dsp/registry/module-registry.js`**: Exports `MODULE_REGISTRY` containing strictly the **11 canonical spectral modules**.

## 2. Registered Modules (11 Canonical Effects)

| # | ID | Name | Stateful | Stochastic | Sidechain | Stereo Mode | Compiler Suitability |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `filter` | Spectral Filter EQ | No | No | No | Independent | `direct` |
| 2 | `quantizer` | Spectral Quantizer | No | No | No | Independent | `direct` |
| 3 | `blur` | Blur & Freeze | Yes | Yes | No | Independent | `needs-prng` |
| 4 | `delay` | Spectral Delay | Yes | No | No | Independent | `heavy-memory` |
| 5 | `pitch` | Pitch & Freq Shifter | Yes | No | No | Independent | `phase-vocoder` |
| 6 | `tracer` | Tracer (Top-N) | No | No | No | Independent | `direct` |
| 7 | `decimator` | Gate & Decimator | Yes | No | No | Independent | `direct` |
| 8 | `phase` | Phase Mangler | No | Yes | No | Independent | `needs-prng` |
| 9 | `pan` | Spectral Pan | Yes | No | No | Coupled Stereo | `direct` |
| 10 | `warp` | Stretch & Warp | Yes | No | No | Independent | `phase-vocoder` |
| 11 | `vocoder` | Vocoder / Cross-Synth | Yes | Yes | Yes | Stereo-Linked | `needs-prng` |

> **Scope invariant**: `src/dsp/modules/_template.js` is intentionally **not** registered in `MODULE_REGISTRY` or `VALID_MODULE_IDS` so the main rack keeps strictly the 11 production effects.

## 3. Registry API

- `MODULE_REGISTRY.list()` — Ordered array of all 11 module definitions.
- `MODULE_REGISTRY.listIds()` — Canonical `VALID_MODULE_IDS`.
- `MODULE_REGISTRY.listDescriptors()` — Metadata descriptors for all 11 modules.
- `MODULE_REGISTRY.has(id)` / `get(id)` / `getDescriptor(id)` / `getParameterSchema(id)`.
- `MODULE_REGISTRY.getStatefulIds()` / `getSidechainIds()` / `getStochasticIds()`.
- `MODULE_REGISTRY.prepareModule(id, config, shared, parameters)`.
- `MODULE_REGISTRY.estimateModuleResources(id, config, parameters)`.
- `MODULE_REGISTRY.inspectChainDependencies(chainOrder, modulesParams)` — Computes active module list, `usesSidechain`, `usesPhaseVocoder`, `usesStochastic`, and `statefulCount` for the Resource Model, Spectral IR, and UI readout.

## 4. Parameter Mutability Classes

Every parameter in `PARAM_SPECS` declares one of three mutability classes:

- **`realtime`**: Safe to update mid-stream with optional exponential smoothing (zero transition fade).
- **`topological`**: Alters active routing or algorithm topology (`bypass`, `vocoder.mode`, `vocoder.routing`, `warp.mode`, `pan.mode`); triggers a short sample-clock micro-fade in the AudioWorklet (`transitions.js`).
- **`structural`**: Alters STFT geometry (`fftSize`, `overlap`, `windowType`); triggers full `FADE_OUT -> APPLY_CONFIGURATION -> WARM_UP -> FADE_IN` transition.
