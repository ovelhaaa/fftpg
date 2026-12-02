# Milestone M2 — Modular Creative DSP Foundation

## 1. Executive Summary

Milestone **M2** transforms FFTPG from a monolithic DSP bundle into a modular, extensible, backend-independent creative spectral DSP platform while preserving 100% of the 11 effects, 12 factory presets, legacy preset compatibility, sonic character, A/B Audition Lab, and M1/M1.1 reliability guarantees.

## 2. Delivered Pillars

### Part A (M2.0) — Closure of Remaining M1.1 Gaps
- **3-Way State Synchronization (`stateAck` + `applied` deltas)**: Control-rate `stateAck` messages and sanitized `applied` payloads on `configured` keep `requestedState`, `effectiveState`, `effectiveRevision`, and real worklet DSP converged across params, `dryWet`, `chainOrder`, `configure`, `fullState`, and out-of-range clamping.
- **`WARM_UP` Preservation & Event Semantics**: Same-STFT `fullState` recalls or topological switches arriving during `WARM_UP` preserve remaining warm-up samples (`warmupRemaining`) and defer `audioReady` until warm-up finishes; `transitionComplete` (`status: 'settled'`) is emitted separately once `FADE_IN` reaches unity `1.0`.
- **Causal Preservation Across `configure`**: A single causally ordered `pendingOps` queue inside `WorkletTransitionController` guarantees `configure` during `FADE_OUT` never drops pending `chainOrder`, `bypass`, `mode`, `param`, `dryWet`, or `resetState` operations.
- **Strict STFT Validation**: `validateStftConfig()` validates `fftSize`, `overlap`, and `windowType` **before** mutating `requestedState` or incrementing `stateRevision`.
- **Pre-Modularization M2 Reference**: Frozen monolithic snapshot saved at `regression/pre-m2-dsp-core.snapshot.js` (`sha256: b8744b7476dd8628`) with 5-run benchmark at `regression/benchmark-pre-m2.json`.

### Part B — Modular DSP Core & 11 Independent Modules
- Decomposed `src/dsp/dsp-core.js` from 3,280 lines into a 93-line thin facade re-exporting pure ES modules under `src/dsp/core/`, `src/dsp/modules/` (all 11 effects + unregistered `_template.js`), `src/dsp/registry/`, `src/dsp/runtime/`, and `src/dsp/resources/`.
- Introduced `SpectralFrameContext` (`src/dsp/core/spectral-frame.js`), precomputed `executionPlan`, and explicit `persistent` / `scratch` / `coefficients` state separation per module.

### Part C — Module Registry & Consolidated Parameter Schema
- Single source of truth in `src/dsp/registry/parameter-schema.js` and `src/dsp/registry/module-registry.js`.
- Deduplicated `src/dsp/presets.js`, `src/audio/engine.js`, and `src/audio/worklet/transitions.js` against the centralized schema.

### Part D — Backend-Independent Spectral IR (`src/ir/`)
- Canonical `fftpg.spectral-ir` (`schemaVersion: 1`), strict validator rejecting temporal state & hardware/MCU fields, deterministic canonical JSON serialization, and lossless bidirectional migrations for v1 (6-mod), 9/10-mod, and v2 (11-mod) presets.

### Part E — Analytical Resource Model & Discreet UI Readout
- `src/dsp/resources/resource-model.js` computes exact STFT latency/resolution/cadence, shared-buffer deduplicated memory, and clean separation of `runtimeAllocatedBytes`, `activeAlgorithmBytes`, and `estimatedSpecializedBytes` with `opsPerFrameEstimate: null`.
- Integrated compact live readout inside the existing STFT Engine panel in `index.html`.

### Part F — Modular ES AudioWorklet Runtime
- Replaced legacy `createDspBundle.toString()` Blob stringification with real ES modules under `src/audio/worklet/{protocol,transitions,processor}.js`.
- Vite dev loads `src/audio/worklet/processor.js` directly as ESM; `vite build` bundles it via esbuild into standalone `dist/assets/spectral-lab-worklet.js` compatible with `base: './'`; Node.js tests execute `createSpectralLabWorkletProcessorClass` directly with zero `eval`/`new Function`.
