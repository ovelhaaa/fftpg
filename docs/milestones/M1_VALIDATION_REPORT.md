# M1 / M1.1 Regression Validation Report

## 1. Provenance & Artifact Integrity

| Property | Pre-M1 Baseline (`baseline-metrics.json`) | Current M1.1 (`current-metrics.json`) |
| :--- | :--- | :--- |
| **Immutable Artifact** | `regression/baseline-metrics.json` (preserved untouched) | `regression/current-metrics.json` |
| **DSP Core SHA-256** | `0456502518ce9380` | `b8744b7476dd8628` |
| **Reference Git Commit** | `3c033944b1860ac24b1ba3fbdebf0ee9a1b50a34` | Local M1.1 working tree (no `.git` directory in container) |
| **Harness / Fixtures** | `fftpg-fixtures-v1`, seed `1597463007` | `fftpg-fixtures-v1`, seed `1597463007`, harness `5491fb600af16bd8` |
| **Format** | 48 kHz, 2.0 s, 128-sample blocks, 24 cases | 48 kHz, 2.0 s, 128-sample blocks, 24 cases + 3 M1.1 transition cases |

> **Important Limitation on Waveform Sample-by-Sample Diff in This Container**:  
> The pre-M1 baseline metrics manifest (`regression/baseline-metrics.json`, SHA `0456502518ce9380`) is preserved intact, but the binary WAV files under `public/regression-audio/baseline/` are not present in this non-git workspace and cannot be regenerated via `git show 3c033944b1860ac24b1ba3fbdebf0ee9a1b50a34:src/dsp/dsp-core.js` without a `.git` repository.  
> Consistent with M1.1 anti-false-positive rules, `npm run regression:compare` **refuses to fabricate `maxAbsDiff = 0` or `"Inalterado"`**: it marks all 24 waveform comparisons `status: "missing"`, sets `maxAbsDiff: null` and `diffRms: null`, reports all 24 missing baseline WAV paths in `compatibilityErrors`, and exits with non-zero code `1`.  
> In a full git clone of `ovelhaaa/fftpg`, run `npm run regression:all` to render both baseline and current raw `.f32` + `.wav` outputs and execute exact float32 sample-by-sample comparison.

## 2. Objective Manifest Metrics Comparison (Pre-M1 Baseline vs Current M1.1)

All 24 baseline and current cases produced **0 NaN/Inf events** (`nanOrInfCount = 0`).

### Unchanged / Neutral & Stateless Modules (Exact Metric Parity)

| Case ID | Baseline RMS (dBFS) | M1.1 RMS (dBFS) | Δ RMS (dB) | Baseline Peak | M1.1 Peak | Notes |
| :--- | :---: | :---: | :---: | :---: | :---: | :--- |
| `neutral-passthrough` | -16.92 | -16.92 | **0.00** | 0.476139 | 0.476139 | Exact unity COLA reconstruction |
| `preset-additive-ghost` | -23.20 | -23.20 | **0.00** | 0.271812 | 0.271812 | Exact metric match |
| `preset-phase-swap-hybrid` | -26.35 | -26.35 | **0.00** | 0.275721 | 0.275721 | Exact metric match |
| `mod-filter` | -21.40 | -21.40 | **0.00** | 0.345648 | 0.345648 | Static filter curve unchanged |
| `mod-quantizer` | -33.49 | -33.49 | **0.00** | 0.090806 | 0.090806 | Static gain table unchanged |
| `mod-blur` | -22.48 | -22.48 | **0.00** | 0.994097 | 0.994097 | Consistent steady-state metrics |
| `mod-delay` | -21.85 | -21.85 | **0.00** | 0.344209 | 0.344209 | Consistent steady-state metrics |
| `mod-tracer` | -19.70 | -19.70 | **0.00** | 0.321461 | 0.321461 | Stateless top-N selector unchanged |
| `mod-decimator` | -22.96 | -22.96 | **0.00** | 0.515200 | 0.515200 | Glitch character preserved |

### Intentional Architectural Corrections & Stereo Lockstep Differences

| Case ID | Priority | Baseline RMS (dBFS) | M1.1 RMS (dBFS) | Δ RMS (dB) | Baseline Peak | M1.1 Peak | Architectural Rationale |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| `mod-vocoder-stereo` (R-Only) | Yes | **-120.00 (silent)** | **-31.84** | **+88.16** | **0.000000** | **0.079703** | **Bug fixed**: Pre-M1 silenced R-only modulators; M1/M1.1 Stereo Linked envelope responds cleanly |
| `preset-shimmering-drone` | Yes | -26.78 | -26.82 | -0.04 | 0.260919 | 0.275152 | Stereo lockstep + Pitch/Delay smoothing & C1 saturation |
| `preset-dispersive-laser-delay` | No | -34.58 | -34.87 | -0.29 | 0.154994 | 0.207936 | C1 radial saturation + synchronized stereo |
| `preset-broken-codec-lofi` | Yes | -19.88 | -20.01 | -0.13 | 0.906383 | 0.828223 | Per-module independent PRNG + deterministic stereo lockstep |
| `preset-harmonic-noise-choir` | No | -37.34 | -37.34 | 0.00 | 0.074247 | 0.074060 | Shared Pan Drift clock across L/R |
| `preset-stereo-bin-prism` | No | -20.57 | -20.58 | -0.01 | 0.357336 | 0.357336 | Synchronized Pan + Delay + C1 limiter |
| `preset-glitch-frame-crusher` | No | -26.72 | -26.62 | +0.10 | 0.520517 | 0.528539 | Synchronized stereo lockstep, glitch preserved |
| `preset-tubular-bell-stretch` | Yes | -21.51 | -21.50 | +0.01 | 0.374344 | 0.375043 | Shared Warp LFO + cold-start phase fix |
| `preset-liquid-mirror-arp` | Yes | -9.31 | -9.29 | +0.02 | 0.995000 | 0.995000 | Synchronized Warp + Pan Drift L/R |
| `preset-daft-colono-classic` | No | -36.35 | -36.36 | -0.01 | 0.106447 | 0.126015 | Stereo Linked Vocoder + synced sidechain |
| `preset-robot-giant-formants` | No | -28.68 | -29.39 | -0.71 | 0.114304 | 0.116263 | Stereo Linked Vocoder L+R envelope |
| `mod-pitch` | Yes | -14.10 | -14.09 | +0.01 | 0.541377 | 0.607737 | Cold-start `hasPrevPitchPhase` fix |
| `mod-phase` | No | -14.71 | -14.69 | +0.02 | 0.558545 | 0.541879 | Dedicated `rngPhase` stream in L/R lockstep |
| `mod-pan` | Yes | -16.26 | -16.28 | -0.02 | 0.451546 | 0.399010 | Time-constant smoothing + synced L/R clock |
| `mod-warp` | Yes | -16.07 | -16.05 | +0.02 | 0.781128 | 0.688544 | Shared LFO + `hasPrevWarpPhase` cold-start fix |

## 3. M1.1 Direct-Audition Transition Cases (Rendered)

| Case ID | Peak | RMS (dBFS) | NaN/Inf | Purpose |
| :--- | :---: | :---: | :---: | :--- |
| `transition-stft-512-to-4096` | 0.521039 | -17.45 | 0 | Verify click-free live STFT resize with muted `WARM_UP` (`4095` samples) |
| `transition-delay-short-bypass` | 0.423743 | -27.05 | 0 | Verify 50 ms Spectral Delay bypass produces zero residual pre-bypass echoes |
| `transition-preset-recall-same-stft` | 0.362220 | -23.13 | 0 | Verify click-free preset recall with same STFT (`6ms / 8ms` micro-fade) |

## 4. Human Auditory Qualification Status

**Status**: **PENDING HUMAN LISTENING.**  
Automated metrics, waveform renders, and the production Audition Lab (`audition.html`) are ready, with 6 manual verdict choices defaulting to `Não avaliado` (`not_evaluated`). No automated script or agent may fabricate or pre-approve human perceptual verdicts.
