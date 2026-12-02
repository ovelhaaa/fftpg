# Milestone M1 — DSP Reliability & Architectural Hardening

- **Pre-M1 Baseline Reference**: `3c033944b1860ac24b1ba3fbdebf0ee9a1b50a34` (`dspCoreSha256: 0456502518ce9380`)
- **M1 Implementation Reference**: `b744182697202cbfd8adca60f245d9482e63ed1f` (`dspCoreSha256: 1e24cc42774db42e`)

## Summary of M1 Architectural Improvements

Milestone M1 hardened the core STFT DSP engine (`src/dsp/dsp-core.js`), AudioWorklet bridge (`src/dsp/worklet-loader.js`), and `AudioEngine` controller (`src/audio/engine.js`) while preserving all 11 modules, 12 factory presets, and zero-allocation real-time audio loop discipline:

1. **Synchronized Stereo STFT Scheduling**: Replaced independent per-channel frame progression with a single synchronized `processStereoStftFrame()` cycle so L and R always share the same frame index, LFO phase, pan drift clock, and sidechain frame.
2. **Temporally Consistent Sidechain**: Added `sidechainFrameIndex` tracking so the mono sidechain STFT analysis is evaluated exactly once per synchronized stereo frame rather than drifting across channels.
3. **Stereo Linked Vocoder Envelopes**: Fixed the pre-M1 defect where a right-channel-only modulator produced complete silence (`-120 dBFS`) by computing Stereo Linked L+R modulator energy.
4. **Logical Delay Epoch Invalidation**: Introduced `delayEpoch` counters per channel to invalidate stale spectral delay memory in O(1) without allocating or zero-filling multi-megabyte ring buffers inside the audio loop.
5. **Continuous C1 Spectral Saturation**: Replaced hard-clamped radial limiting in Spectral Delay / Vocoder feedback paths with smooth C1-continuous saturation (`tanh`-based soft ceiling) preserving phase direction.
6. **Parameter Validation & Diagnostics**: Added strict finite-number clamping, enum validation, `invalidParamEvents` / `nanGuardEvents` counters, and time-constant exponential smoothing independent of hop size.
7. **Transactional Reconfiguration Protocol**: Introduced `transactionId`-tagged worklet messages (`configure`, `fullState`, `chainOrder`, `resetState`) and initial fade protection.
8. **Regression Harness & Audition Lab**: Introduced the 24-case deterministic regression harness (`scripts/render-regression.ts`), offline benchmark suite (`scripts/benchmark-dsp.ts`), and browser A/B audition page (`audition.html`).

## Gaps Identified in M1 Technical Review (Closed in M1.1)

The technical review validated M1's architecture as sound, but identified critical reliability and reproducibility defects that blocked closure before M2:

- **Transition & Warm-Up Artifacts (P0)**: Block-counted fades varied with `sampleRate`, `configure()` could execute mid-block without sample-accurate splitting, and `FADE_IN` began before `engine.latencySamples` (`fftSize - 1`) warmed up after STFT reconfiguration.
- **State/Concurrency Races (P0)**: No canonical `requestedState` vs `effectiveState` model in `AudioEngine`, throttled parameter updates could be reordered across `configure`/`fullState` transactions, and `start()` right after `stop()` could race against teardown.
- **Short Delay Bypass Residual Echoes (P0)**: Bypassing Spectral Delay briefly (`5ms–100ms`) did not immediately invalidate `delayEpoch`, allowing stale pre-bypass echoes to leak back upon re-enabling.
- **Shared PRNG Coupling (P1)**: A single shared PRNG allowed one module (e.g., Blur Freeze) to perturb the random stream of unrelated modules (e.g., Phase Mangler).
- **Worklet Crash Recovery (P1)**: `onprocessorerror` left the audio engine stuck without automatic bounded recovery or user recovery action.
- **Regression Comparison Integrity (P0)**: Missing baseline WAVs could produce false `diff = 0` / `"Inalterado"` classifications, and `audition.html` was not included in the multi-page Vite production build.

All of the above gaps were addressed in **[M1.1 Reliability Closure & Regression Qualification](./M1_1_RELIABILITY_CLOSURE.md)**.
