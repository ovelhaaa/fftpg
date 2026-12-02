# Milestone M1.1 — Reliability Closure & Regression Qualification

- **Target Scope**: Close all P0/P1/P2 transition, concurrency, lifecycle, and reproducibility gaps identified after M1 (`b744182697202cbfd8adca60f245d9482e63ed1f`) before starting M2.
- **Final Classification**: **`PASS WITH LIMITATIONS`** (all automated code, test, build, and browser reliability gates passed; human perceptual audition and git-checkout pre-M1 WAV regeneration remain external/human actions).

## 1. Defects Closed (P0 / P1 / P2)

### P0 — Critical Audio Continuity, Concurrency & Regression Integrity
1. **Sample-Clock Worklet Transition State Machine (`src/dsp/worklet-loader.js`)**:
   - Implemented explicit 5-state machine: `RUNNING -> FADE_OUT -> APPLY_CONFIGURATION -> WARM_UP -> FADE_IN -> RUNNING`.
   - Timing derived strictly from `sampleRate` (no block-count drift across 44.1 / 48 / 96 kHz): STFT `10ms / 12ms`, Preset `6ms / 8ms`, Topology `4ms / 5ms`.
   - Exact sample-boundary segment splitting using zero-allocation `processBlock(in, out, sc, startOffset, segLen)`.
   - Muted `WARM_UP` phase counts `engine.latencySamples` (`fftSize - 1`) effective samples after STFT resize or worklet recovery before ramping `FADE_IN`.
   - Two-phase protocol messages: `configured` (`status: 'applied'`) when DSP state commits, followed by `audioReady` (`status: 'ready'`) when `FADE_IN` completes.
   - Causal `postTransitionOps` queueing during `FADE_OUT` and deterministic superseding of back-to-back transitions; zero fades on ordinary continuous slider moves.
2. **Canonical `AudioEngine` State & Lifecycle Ordering (`src/audio/engine.js`)**:
   - Exported `ENGINE_STATES` (`IDLE`, `STARTING`, `RUNNING`, `STOPPING`, `FAILED`, `RECOVERING`).
   - Added canonical `requestedState`, `effectiveState`, `stateRevision`, `effectiveRevision`, `pendingTransactions`, and immutable state snapshots.
   - Causal ordering guaranteed: `flushPendingParams()` runs before `configure`, `chainOrder`, or `resetState`; `_clearPendingParamQueue()` cancels stale pre-preset throttled edits before `fullState`.
   - Stale `transactionId` acknowledgement filtering and transaction watchdog timeout (`onTransactionTimeout`).
   - Fixed `start()`-after-`stop()` race condition via monotonic `lifecycleGen` / `startInFlightGen` guards that abort superseded starts and close orphaned `AudioContext`s.
3. **Immediate O(1) Spectral Delay Bypass Epoch Invalidation (`src/dsp/dsp-core.js`)**:
   - Toggling `delay.bypass` from `false -> true` immediately invokes `resetModuleState('delay', 'RESET')` (incrementing `delayEpoch` in O(1) without touching user delay curves/params).
   - Verified across a 20-case matrix (`delayTime` 50ms–1.8s × bypass durations 5ms–100ms) with zero stale echo leakage upon re-enabling.
4. **Hardened Regression Harness (`scripts/render-regression.ts`)**:
   - Supports `--mode=baseline|current|compare|all` and `--baseline-commit=<sha>`.
   - Writes raw stereo `.f32` alongside `.wav` for float32 sample comparison (`float32Diff` separated from PCM16 `delta`).
   - Refuses to fabricate `diff = 0` or `"Inalterado"` when baseline WAVs are missing or lengths mismatch; records explicit `status: 'missing'` / `status: 'mismatch'` and exits with code `1`.
   - Preserves immutable pre-M1 artifacts (`regression/baseline-metrics.json`, `regression/benchmark-baseline.json`).

### P1 — Determinism, Validation, Recovery & Production Audition Lab
5. **Independent Per-Module Deterministic PRNGs (`src/dsp/dsp-core.js`)**:
   - Split single shared PRNG into `rngBlur`, `rngPhase`, and `rngVocoder` advancing in L/R stereo lockstep so enabling/changing Blur Freeze never alters Phase Mangler or Vocoder randomness.
6. **Vocoder Reset Semantics & Atomic `applyFullState()` (`src/dsp/dsp-core.js`)**:
   - Resets vocoder envelopes/sibilance on `bypass: false -> true`, `routing`, `mode`, or `bands` changes.
   - Atomic top-level validation in `applyFullState()` prevents partial mutation on invalid top-level inputs.
   - Explicit `IMPLEMENTED_STATE_POLICIES = ['RESET', 'PRESERVE']` and `RESERVED_STATE_POLICIES = ['SPILLOVER']` (which safely logs `invalidParamEvents` and falls back to `RESET`).
7. **Worklet Crash Recovery (`src/audio/engine.js`, `src/main.js`, `index.html`)**:
   - Bounded recovery on `onprocessorerror`: up to 1 automatic recovery attempt (lightweight node replacement on healthy `AudioContext`, full rebuild fallback, `forceWarmup: true`), transitioning to `FAILED` on repeated failure with explicit `#btn-recover-audio` ("Recuperar Motor DSP") manual recovery action.
8. **Production Multi-Page Audition Lab (`vite.config.ts`, `audition.html`, `src/audition.js`, `src/audition.css`)**:
   - Configured `base: './'` and multi-page Rollup entrypoints (`index.html` + `audition.html`).
   - Added **Prioritários (10)** and **Transições (3)** filters, listening-only **Compensar Latência** and **Igualar Loudness** (±12 dB clamped), WAV download links, provenance/mismatch banner, and the 6-option manual human verdict taxonomy (`Não avaliado` default) + JSON export.

### P2 — Reproducibility, Benchmarks & Documentation
9. **Reproducible CI & Lockfile**: Generated `package-lock.json`, added `.github/workflows/ci.yml` (Node 22, lint, test, multi-page build + artifact verification).
10. **Repeated Offline DSP Benchmarks (`scripts/benchmark-dsp.ts`)**: Added `--runs=5` mean ± stddev, CV%, worklet transition overhead metrics, and M2 attention flags (`regression/benchmark-m1-1.json`).
11. **Complete Documentation Suite**: Authored 12 architecture, roadmap, testing, benchmark, and milestone docs under `README.md` and `docs/`.

## 2. Automated Verification Summary

- **Unit & Integration Suites (`npm test`)**: **51 / 51 PASS** across:
  - `src/dsp/dsp-core.test.ts`
  - `src/dsp/m1-reliability.test.ts`
  - `src/dsp/m1-closure.test.ts`
  - `src/audio/engine-closure.test.ts`
- **Typecheck / Lint (`npm run lint`)**: PASS (`tsc --noEmit`).
- **Production Build (`npm run build`)**: PASS (`dist/index.html` + `dist/audition.html`).
- **Offline DSP Benchmarks (`regression/benchmark-m1-1.json`, 5 runs/scenario)**:
  - All 22 scenarios at 44.1 / 48 kHz (and Neutral 96 kHz) remain below block budget at P95 and P99.
  - **1 M2 Attention Flag**: `all-11-active-96k` (96 kHz, 1.333 ms block budget) reached P95 `2.155 ms` (`161.6%`) and P99 `2.466 ms` (`185.0%`), documented for M2/WASM optimization.

## 3. Explicit Limitations Preventing Unqualified `PASS`

1. **Human Auditory Qualification Pending**: The 10 priority A/B regression cases and 3 M1.1 transition WAVs require human listening in `audition.html`; no perceptual verdict was fabricated.
2. **Pre-M1 Baseline WAVs Absent in Non-Git Container**: `.git` is not present in this workspace, so `git show 3c033944...` cannot regenerate binary WAVs locally; `regression:compare` honestly exits `1` with `status: "missing"`. Run `npm run regression:all` in a git checkout of `ovelhaaa/fftpg` to populate both sides with raw `.f32` precision.
3. **Benchmarks Are Offline Node.js V8 Measurements**: Real browser `AudioWorklet` audio-thread jitter and OS audio scheduling overhead are not measured by `benchmark-dsp.ts`.
4. **No Git Commit / PR Created Here**: Because no `.git` repository exists in this container, branch/commit/PR publication must be executed in the local git workspace.
