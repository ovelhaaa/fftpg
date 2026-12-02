# Spectral Lab — FFT Playground (FFTPG)

Real-time stereo STFT spectral audio processor running inside a modular Web Audio `AudioWorkletProcessor`, implemented in pure Vanilla JavaScript with zero external audio/DSP frameworks and strict zero-heap-allocation processing inside the audio loop.

## Overview

- **11 reorderable spectral modules** in a single shared WOLA STFT pass (`Input Ring -> Window -> FFT -> Polar -> [Modular Chain] -> Cartesian -> IFFT -> Window -> Overlap-Add -> Output Ring`):
  1. `filter` — Spectral Filter EQ
  2. `quantizer` — Spectral Quantizer (Harmonic Sieve)
  3. `blur` — Spectral Blur & Freeze
  4. `delay` — Spectral Delay (per-bin ring memory + C1 radial saturation + O(1) epoch invalidation)
  5. `pitch` — Pitch & Frequency Shifter (Laroche & Dolson identity phase locking)
  6. `tracer` — Spectral Tracer Top-N
  7. `decimator` — Spectral Gate & Decimator
  8. `phase` — Phase Mangler
  9. `pan` — Spectral Pan (Stereo)
  10. `warp` — Spectral Stretch & Warp
  11. `vocoder` — Vocoder & Cross-Synthesis (Dual-Input Sidechain B + Stereo Linked envelopes)
- **12 factory presets** + lossless legacy preset JSON import compatibility (v1 6-mod, 9/10-mod, v2 11-mod).
- **Modular Creative DSP Architecture (M2)**:
  - Pure ES modular DSP engine under `src/dsp/{core,modules,registry,runtime,resources}/` with thin backwards-compatible facade `src/dsp/dsp-core.js` and unregistered module template `src/dsp/modules/_template.js`.
  - Consolidated `parameter-schema.js` and `MODULE_REGISTRY` as single source of truth across DSP, presets, IR, Resource Model, and AudioWorklet.
  - Backend-independent **Spectral IR** (`src/ir/`, `schemaVersion: 1`) with deterministic canonical JSON serialization, strict validation, and bidirectional legacy preset migrations.
  - Analytical **Resource Model** (`src/dsp/resources/resource-model.js`) with shared-buffer deduplication, Runtime vs Active vs Specialized memory separation, zero fabricated ARM cycles/CPU %, and discreet live readout inside the STFT Engine panel.
  - Real ES-module **AudioWorklet** runtime (`src/audio/worklet/{protocol,transitions,processor}.js`) eliminating `Function.toString()` Blob stringification in dev, production (`dist/assets/spectral-lab-worklet.js`), and Node.js tests.
- **Deterministic & Transactional Reliability (M1 + M1.1 + M2.0)**:
  - Synchronized stereo L/R STFT scheduling, independent per-module `xorshift32` PRNG streams, sample-clock transition machine (`FADE_OUT -> APPLY_CONFIGURATION -> WARM_UP -> FADE_IN`), preserved `WARM_UP`, causal `pendingOps` queue, 3-way `stateAck` sync, `transitionComplete` confirmation, strict pre-mutation STFT validation, and bounded AudioWorklet crash recovery.

## Local Development

Requires **Node.js 22+**.

```bash
npm ci --legacy-peer-deps
npm run dev
```

- Main app: `http://localhost:3000/`
- Audition Lab (A/B regression & transition listening): `http://localhost:3000/audition.html`

## NPM Scripts

| Script | Description |
| :--- | :--- |
| `npm run dev` | Start Vite dev server on port 3000 |
| `npm run build` | Build production multi-page bundle (`dist/index.html`, `dist/audition.html`, `dist/assets/spectral-lab-worklet.js`) |
| `npm run preview` | Preview production build locally |
| `npm run lint` | TypeScript typecheck (`tsc --noEmit`) |
| `npm test` | Run all 8 Node.js test suites (69 tests covering DSP core, M1/M1.1/M2.0 closure, AudioEngine lifecycle, M2 modular contract, Spectral IR, analytical Resource Model, and exact pre-M2 numerical equivalence) |
| `npm run benchmark:dsp` | Run repeated offline Node.js DSP microbenchmarks (`--label=<name> --runs=5`) |
| `npm run regression:baseline` | Render pre-M1 baseline from git commit (`3c033944b1860ac24b1ba3fbdebf0ee9a1b50a34`) |
| `npm run regression:current` | Render current DSP + transition audition WAVs |
| `npm run regression:compare` | Strictly compare baseline vs current (float32 raw `.f32` preferred, PCM16 fallback) |

## Documentation Index

- **Roadmap (M1–M11)**: [`docs/roadmap/FFTPG_ROADMAP.md`](docs/roadmap/FFTPG_ROADMAP.md)
- **M2 Modular Architecture**:
  - [`docs/architecture/MODULAR_DSP_ARCHITECTURE.md`](docs/architecture/MODULAR_DSP_ARCHITECTURE.md)
  - [`docs/architecture/MODULE_CONTRACT.md`](docs/architecture/MODULE_CONTRACT.md)
  - [`docs/architecture/SPECTRAL_FRAME_CONTEXT.md`](docs/architecture/SPECTRAL_FRAME_CONTEXT.md)
  - [`docs/architecture/MODULE_REGISTRY.md`](docs/architecture/MODULE_REGISTRY.md)
  - [`docs/architecture/SPECTRAL_IR.md`](docs/architecture/SPECTRAL_IR.md)
  - [`docs/architecture/RESOURCE_MODEL.md`](docs/architecture/RESOURCE_MODEL.md)
  - [`docs/architecture/FUTURE_SPECTRAL_COMPILER.md`](docs/architecture/FUTURE_SPECTRAL_COMPILER.md)
  - [`docs/architecture/AUDIOWORKLET_PROTOCOL.md`](docs/architecture/AUDIOWORKLET_PROTOCOL.md)
  - [`docs/architecture/STFT_FRAME_SCHEDULING.md`](docs/architecture/STFT_FRAME_SCHEDULING.md)
  - [`docs/architecture/DSP_STATE_LIFECYCLE.md`](docs/architecture/DSP_STATE_LIFECYCLE.md)
  - [`docs/architecture/PARAMETER_VALIDATION.md`](docs/architecture/PARAMETER_VALIDATION.md)
- **Developer Guides**:
  - [`docs/development/ADDING_NEW_MODULES.md`](docs/development/ADDING_NEW_MODULES.md)
  - [`docs/development/MODULE_TEMPLATE.md`](docs/development/MODULE_TEMPLATE.md)
- **Testing & Milestones**:
  - [`docs/testing/REGRESSION_HARNESS.md`](docs/testing/REGRESSION_HARNESS.md)
  - [`docs/testing/AUDITION_GUIDE.md`](docs/testing/AUDITION_GUIDE.md)
  - [`docs/testing/DSP_BENCHMARKS.md`](docs/testing/DSP_BENCHMARKS.md)
  - [`docs/milestones/M1_DSP_RELIABILITY.md`](docs/milestones/M1_DSP_RELIABILITY.md)
  - [`docs/milestones/M1_1_RELIABILITY_CLOSURE.md`](docs/milestones/M1_1_RELIABILITY_CLOSURE.md)
  - [`docs/milestones/M2_MODULAR_CREATIVE_FOUNDATION.md`](docs/milestones/M2_MODULAR_CREATIVE_FOUNDATION.md)
  - [`docs/milestones/M2_VALIDATION_REPORT.md`](docs/milestones/M2_VALIDATION_REPORT.md)
