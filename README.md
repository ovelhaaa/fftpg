# Spectral Lab — FFT Playground (FFTPG)

Real-time stereo STFT spectral audio processor running inside a Web Audio `AudioWorkletProcessor`, implemented in pure Vanilla JavaScript with zero external audio/DSP frameworks and strict zero-heap-allocation processing inside the audio loop.

## Overview

- **11 reorderable spectral modules** in a single STFT pass (`Input Ring -> Window -> FFT -> Polar -> [Modular Chain] -> Cartesian -> IFFT -> Window -> Overlap-Add -> Output Ring`):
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
- **12 factory presets** + legacy preset JSON import compatibility.
- **Deterministic & transactional DSP/Worklet architecture (M1 + M1.1)**:
  - Stereo L/R lockstep STFT scheduling (`processStereoStftFrame`).
  - Independent per-module deterministic xorshift32 PRNG streams (`rngBlur`, `rngPhase`, `rngVocoder`).
  - Sample-clock worklet transition state machine (`RUNNING -> FADE_OUT -> APPLY_CONFIGURATION -> WARM_UP -> FADE_IN -> RUNNING`) with two-phase `applied` / `audioReady` acknowledgements.
  - Canonical `AudioEngine` state lifecycle (`IDLE | STARTING | RUNNING | STOPPING | FAILED | RECOVERING`) with bounded automatic + manual worklet crash recovery.
  - Hardened regression harness, repeated offline DSP benchmarks, and multi-page production Audition Lab (`audition.html`).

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
| `npm run build` | Build production multi-page bundle (`dist/index.html` + `dist/audition.html`) |
| `npm run preview` | Preview production build locally |
| `npm run lint` | TypeScript typecheck (`tsc --noEmit`) |
| `npm test` | Run all 4 Node.js test suites (51 tests across DSP core, M1 reliability, M1.1 closure, and AudioEngine lifecycle) |
| `npm run regression:baseline` | Render pre-M1 baseline from git commit (`3c033944b1860ac24b1ba3fbdebf0ee9a1b50a34`) into `public/regression-audio/baseline/` |
| `npm run regression:current` | Render current DSP + 3 M1.1 transition WAVs into `public/regression-audio/current/` and `transitions/` |
| `npm run regression:compare` | Strictly compare baseline vs current (float32 raw `.f32` preferred, PCM16 fallback; fails on missing/incompatible artifacts) |
| `npm run regression:all` | Run `regression:baseline` + `regression:current` + `regression:compare` |
| `npm run benchmark:dsp` | Run repeated offline Node.js DSP microbenchmarks (`--label=<name> --runs=5`) |
| `npm run audition` | Print Audition Lab usage and URLs |

## Documentation Index

- **Roadmap**: [`docs/roadmap/FFTPG_ROADMAP.md`](docs/roadmap/FFTPG_ROADMAP.md)
- **Architecture**:
  - [`docs/architecture/STFT_FRAME_SCHEDULING.md`](docs/architecture/STFT_FRAME_SCHEDULING.md)
  - [`docs/architecture/DSP_STATE_LIFECYCLE.md`](docs/architecture/DSP_STATE_LIFECYCLE.md)
  - [`docs/architecture/AUDIOWORKLET_PROTOCOL.md`](docs/architecture/AUDIOWORKLET_PROTOCOL.md)
  - [`docs/architecture/PARAMETER_VALIDATION.md`](docs/architecture/PARAMETER_VALIDATION.md)
- **Testing & Qualification**:
  - [`docs/testing/REGRESSION_HARNESS.md`](docs/testing/REGRESSION_HARNESS.md)
  - [`docs/testing/AUDITION_GUIDE.md`](docs/testing/AUDITION_GUIDE.md)
  - [`docs/testing/DSP_BENCHMARKS.md`](docs/testing/DSP_BENCHMARKS.md)
- **Milestones**:
  - [`docs/milestones/M1_DSP_RELIABILITY.md`](docs/milestones/M1_DSP_RELIABILITY.md)
  - [`docs/milestones/M1_VALIDATION_REPORT.md`](docs/milestones/M1_VALIDATION_REPORT.md)
  - [`docs/milestones/M1_1_RELIABILITY_CLOSURE.md`](docs/milestones/M1_1_RELIABILITY_CLOSURE.md)
