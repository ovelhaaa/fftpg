# M5 Validation Report — Spectral Resonance & Space

**Classification:** **PASS WITH LIMITATIONS** *(technical qualification passed 92/92 tests, lint, build, 5-min stability, off-bin tuning, and 24-case legacy regression; human musical listening approval remains explicitly pending per policy).*

---

## 1. Automated Test Suite Summary

- **Total tests:** 92 passed, 0 failed (`npm test`)
- **TypeScript Lint (`tsc --noEmit`):** PASS (0 errors)
- **Production Build (`vite build`):** PASS (`dist/assets/spectral-lab-worklet.js` 236.74 kB, `dist/assets/main-*.js` 471.58 kB)
- **Legacy 24-case Regression (`npm run regression:compare`):** PASS (`ok=true`, `precision=float32`, all 24 legacy cases preserved)

## 2. Harmonic Resonator — Off-Bin Tuning Qualification

Measured via independent 16384-point Hann-windowed FFT with log-magnitude parabolic peak interpolation on impulse-excited single-mode tails (`masterLimiterEnabled: false`):

| Target Note | Target Freq (Hz) | STFT FFT Size | Bin Spacing (Hz) | Tolerance | Result |
|---|---:|---:|---:|---:|---|
| E2 | 82.41 Hz | 1024 | 46.88 Hz | < 5 cents | **PASS** |
| A2 | 110.00 Hz | 1024 | 46.88 Hz | < 5 cents | **PASS** |
| A2 | 110.00 Hz | 512 | 93.75 Hz | < 5 cents | **PASS** |
| F#3 | 185.00 Hz | 2048 | 23.44 Hz | < 5 cents | **PASS** |
| A2 | 110.00 Hz | 4096 | 11.72 Hz | < 5 cents | **PASS** |

## 3. Prolonged 5-Minute Offline Stability (300 s @ 48 kHz, `masterLimiterEnabled: false`)

| Module & Configuration | Duration | NaN / Inf | Bounded Peak (< 6.0) | Result |
|---|---:|---:|---|---|
| Infinite Bloom (`energy`, `infinite: true`, `captureGain: 2.0`, `diffusion: 0.35`, `maxEnergy: 1.2`) | 300 s | 0 | Verified < 6.0 | **PASS** |
| Spectral Feedback Matrix (`cyclic`, `feedback: 0.96` max, `transfer: 0.7`, `excitation: 1.5`, `maxEnergy: 1.5`) | 300 s | 0 | Verified < 6.0 | **PASS** |

## 4. Analytical Memory Footprint (FFT 2048, $K = 1025$, 48 kHz)

Verified exact match against measured `SpectralProcessor` TypedArray bytes (`resource-model.test.ts`):

| Module | Persistent | Scratch (Reusable) | Coefficients | Notes |
|---|---:|---:|---:|---|
| `resonator` | 9,224 B *(1,024 B modal state + 8,200 B `prevMag`)* | 33,320 B | 5,888 B | 64 stereo complex modes + 7-tap kernels |
| `diffusionReverb` | 803,600 B *(524.8 KB FDN rings + 262.4 KB pre-delay + 16.4 KB tail)* | 41,064 B | 20,516 B | Compact specialized export: **65,600 B** state |
| `feedbackMatrix` | 16,400 B | 16,408 B | 20,500 B | Sparse 2-tap routing (`O(K*2)`) |
| Full 19-Module JS Runtime | **4.80 MB** total TypedArrays | — | — | Includes 8 stereo Memory Bank slots + 2s Delay |

## 5. Offline Benchmarks (`regression/benchmark-m5.json`, 5 reps, Node.js 24, Windows x64)

*Note: Offline Node.js benchmarks are relative indicators, not real-time browser AudioWorklet CPU guarantees.*

Reference: 48 kHz, FFT 2048, overlap 4, block = 128 samples (theoretical block budget = 2.667 ms):

| Scenario | Mean ± SD (ms) | P95 (ms) | P99 (ms) | Budget % (Mean) |
|---|---:|---:|---:|---:|
| Neutral Chain (19-module runtime) | 0.095 ± 0.009 | 0.383 | 0.584 | 3.6% |
| Resonator Harmonic (16 modes) | 0.174 ± 0.015 | 0.846 | 1.000 | 6.5% |
| Resonator Chord (Max 64 modes) | 0.164 ± 0.009 | 0.827 | 0.980 | 6.1% |
| Resonator Memory Slot M4 (20 modes) | 0.190 ± 0.013 | 0.915 | 1.259 | 7.1% |
| Feedback Matrix Cyclic (Structured) | 0.210 ± 0.006 | 1.009 | 1.193 | 7.9% |
| Diffusion Reverb Compact (1-frame) | 0.301 ± 0.026 | 1.529 | 1.831 | 11.3% |
| Diffusion Reverb Multi-Layer FDN | 0.321 ± 0.045 | 1.613 | 1.934 | 12.0% |
| Combo: Resonator + Bloom + Reverb | 0.478 ± 0.020 | 2.267 | 2.732 | 17.9% |
| Combo: Feedback Matrix + Reverb | 0.368 ± 0.030 | 1.833 | 2.105 | 13.8% |
| Stress: All 19 Modules Active (48 kHz) | 0.871 ± 0.076 | 4.129 | 4.763 | 32.6% |
| Stress: All 19 Modules Active (96 kHz) | 1.004 ± 0.317 | 4.717 | 8.306 | 75.3% |

## 6. M5 Audition Lab Demos Rendered (`public/regression-audio/m5/`)

12 stereo 15-second WAV demonstrations integrated into `audition.html` (`m5ResonanceSpaceCases`):
- `m5-res-modal-percussion.wav`, `m5-res-sympathetic-guitar.wav`, `m5-res-inharmonic-bells.wav`, `m5-res-captured-memory.wav`
- `m5-rev-spectral-cathedral.wav`, `m5-rev-glass-atmosphere.wav`, `m5-rev-compact-chamber.wav`
- `m5-fbm-ascending-cascade.wav`, `m5-fbm-cyclic-orbit.wav`, `m5-fbm-mirror-structure.wav`
- `m5-combo-harmonic-cathedral.wav`, `m5-combo-spectral-regenerator.wav`

## 7. Known Limitations & Deferred P2 Items

1. **Human musical listening approval** has not yet been performed (audition WAVs are rendered and ready).
2. **Real-time stress at 96 kHz / FFT 4096:** All-19-modules stress and FFT 4096 Multi-Layer Reverb exceed the 128-sample block budget at P95/P99 in JS/Node.js (explicitly flagged in `benchmark-m5.json` for future native/WASM/CMSIS-DSP export).
3. **Spillover policy** remains reserved/unimplemented (safe fallback to `RESET`).
4. **Deferred P2 items:** Custom user-editable band matrix UI, Memory Profile damping inside Diffusion Reverb, and interactive canvas overlay for resonator mode frequencies.
5. **GitHub PRs / CI:** `gh` CLI is not installed in this local environment; branches `m4-spectral-memory-freeze-bloom` (with Part A fixes) and `m5-spectral-resonance-space` are cleanly organized locally.
