# Offline DSP Benchmarks — Pre-M1 vs M1 vs M1.1

> **Measurement Environment Disclaimer (CRITICAL)**  
> All measurements below were collected via `scripts/benchmark-dsp.ts` running **offline on the Node.js v22.23.5 V8 main thread (`linux/x64`)**. They are **NOT** real browser `AudioWorklet` real-time audio-thread measurements and do not capture browser IPC, OS audio driver jitter, or hardware power-state throttling.

## 1. Methodology

- **Block Size**: 128 samples (Web Audio render quantum).
- **Block Real-Time Budget**:
  - `44.1 kHz`: `2.9025 ms`
  - `48.0 kHz`: `2.6667 ms`
  - `96.0 kHz`: `1.3333 ms`
- **Artifacts**:
  - Pre-M1 Baseline (preserved untouched): `regression/benchmark-baseline.json` (`dspCoreSha256: 0456502518ce9380`, single-pass)
  - M1 Snapshot: `regression/benchmark-current.json` (`dspCoreSha256: 1e24cc42774db42e`, single-pass)
  - **M1.1 Repeated Qualification**: `regression/benchmark-m1-1.json` (`dspCoreSha256: b8744b7476dd8628`, **5 independent runs per scenario**, reporting mean ± stddev, CV%, P50, P95, P99, worst, memory footprint, STFT reconfig overhead, and worklet transition state-machine overhead).

Command used:

```bash
npm run benchmark:dsp -- --label=m1-1 --runs=5
```

## 2. Core Scenarios (M1.1 5-Run Mean ± SD vs Pre-M1 Baseline)

| Scenario | SR (kHz) | Budget (ms) | Pre-M1 Mean (ms) | M1.1 Mean ± SD (ms) | CV% | M1.1 P95 (ms) | M1.1 P99 (ms) | P99 % Budget | Mem (MB) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| Neutral Chain (N=2048, ov=4) | 44.1 | 2.903 | 0.248 | **0.200 ± 0.011** | 5.5% | 0.755 | 1.144 | 39.4% | 3.17 |
| Neutral Chain (N=2048, ov=4) | 48.0 | 2.667 | 0.229 | **0.197 ± 0.013** | 6.4% | 0.821 | 1.015 | 38.1% | 3.40 |
| Neutral Chain (N=2048, ov=4) | 96.0 | 1.333 | 0.252 | **0.195 ± 0.012** | 5.9% | 0.823 | 0.987 | 74.0% | 6.33 |
| Isolated: Filter EQ | 48.0 | 2.667 | 0.266 | **0.202 ± 0.009** | 4.5% | 0.792 | 1.209 | 45.4% | 3.40 |
| Isolated: Quantizer | 48.0 | 2.667 | 0.257 | **0.201 ± 0.014** | 7.1% | 0.777 | 1.123 | 42.1% | 3.40 |
| Isolated: Blur & Freeze | 48.0 | 2.667 | 0.256 | **0.199 ± 0.008** | 4.2% | 0.789 | 1.095 | 41.1% | 3.40 |
| Isolated: Spectral Delay (FB 0.85) | 48.0 | 2.667 | 0.345 | **0.315 ± 0.018** | 5.8% | 1.369 | 1.676 | 62.8% | 3.40 |
| Isolated: Pitch & Freq (+7 st, lock) | 48.0 | 2.667 | 0.317 | **0.266 ± 0.010** | 3.8% | 1.113 | 1.326 | 49.7% | 3.40 |
| Isolated: Tracer Top-N (24) | 48.0 | 2.667 | 0.259 | **0.206 ± 0.012** | 5.8% | 0.805 | 1.147 | 43.0% | 3.40 |
| Isolated: Gate & Decimator | 48.0 | 2.667 | 0.253 | **0.211 ± 0.010** | 4.8% | 0.887 | 1.142 | 42.8% | 3.40 |
| Isolated: Phase Mangler | 48.0 | 2.667 | 0.249 | **0.206 ± 0.012** | 5.8% | 0.829 | 1.144 | 42.9% | 3.40 |
| Isolated: Spectral Pan (Drift) | 48.0 | 2.667 | 0.246 | **0.221 ± 0.013** | 5.7% | 0.900 | 1.243 | 46.6% | 3.40 |
| Isolated: Stretch & Warp | 48.0 | 2.667 | 0.307 | **0.299 ± 0.010** | 3.4% | 1.197 | 1.528 | 57.3% | 3.40 |
| Isolated: Vocoder Classic + SC B (N=1024) | 48.0 | 2.667 | 0.278 | **0.262 ± 0.022** | 8.3% | 0.564 | 0.898 | 33.7% | 3.17 |
| Combo: Pitch + Warp | 48.0 | 2.667 | 0.408 | **0.364 ± 0.013** | 3.5% | 1.469 | 1.763 | 66.1% | 3.40 |
| Combo: Pan + Delay + Vocoder | 48.0 | 2.667 | 0.404 | **0.372 ± 0.009** | 2.5% | 1.516 | 1.802 | 67.6% | 3.40 |
| Preset: Shimmering Drone | 48.0 | 2.667 | 0.396 | **0.372 ± 0.023** | 6.3% | 1.633 | 1.896 | 71.1% | 3.40 |
| Preset: Harmonic Noise Choir (N=4096) | 48.0 | 2.667 | 0.272 | **0.241 ± 0.025** | 10.3% | 1.775 | 2.216 | 83.1% | 3.85 |
| Preset: Tubular Bell Stretch | 48.0 | 2.667 | 0.518 | **0.463 ± 0.011** | 2.4% | 1.904 | 2.192 | 82.2% | 3.40 |
| Preset: Daft Colono Classic (N=1024) | 48.0 | 2.667 | 0.318 | **0.241 ± 0.008** | 3.3% | 0.504 | 0.764 | 28.7% | 3.17 |
| Preset: Robot Giant Formants (N=1024) | 48.0 | 2.667 | 0.302 | **0.257 ± 0.005** | 1.8% | 0.526 | 0.797 | 29.9% | 3.17 |
| Stress: All 11 Modules Active (48 kHz) | 48.0 | 2.667 | 0.601 | **0.534 ± 0.014** | 2.7% | 2.151 | 2.508 | 94.1% | 3.40 |
| **Stress: All 11 Modules Active (96 kHz)** | 96.0 | 1.333 | 0.617 | **0.525 ± 0.015** | 2.8% | **2.155** | **2.466** | **185.0% (!)** | 6.33 |

*Note on P50 vs P95/P99*: For `N=2048, ov=4` (hop = 512 samples = four 128-sample blocks), 3 out of 4 blocks only copy into/out of ring buffers (`P50 ≈ 0.005 ms`), while every 4th block executes the full stereo STFT frame (`P95/P99`). This bursty hop-aligned cost is an explicit architectural target for M2 scheduling/WASM optimization.

## 3. STFT Reconfiguration & Worklet Transition Overhead (M1.1)

### Reconfiguration Cost (`configure()` outside steady audio loop)

| Config (`fftSize / overlap / window`) | Reconfig Mean ± SD (ms) | Reconfig Max (ms) | Memory (MB) |
| :--- | :---: | :---: | :---: |
| `512 / 2x / hann` | 1.770 ± 1.910 | 5.566 | 1.59 |
| `1024 / 4x / blackman` | 1.728 ± 0.063 | 1.848 | 3.17 |
| `2048 / 4x / hann` | 1.976 ± 0.302 | 2.354 | 3.40 |
| `4096 / 8x / hann` | 2.528 ± 0.327 | 3.149 | 6.79 |
| `2048 / 8x / rectangular` | 1.766 ± 0.216 | 2.195 | 6.33 |

### Worklet Transition State Machine Overhead (`FADE_OUT -> APPLY -> WARM_UP -> FADE_IN`)

- **Steady `RUNNING` block mean**: `0.2485 ms`
- **Transition window block mean**: `0.5145 ms`
- **Transition window P95**: `2.8593 ms`
- **Transition window Max** (includes `configure()` reallocation during muted `APPLY_CONFIGURATION`): `7.6708 ms`

## 4. M2 Optimization Flags

| Flagged Scenario | Budget (ms) | M1.1 P95 (ms) | M1.1 P99 (ms) | Exceeds Budget | Action for M2 |
| :--- | :---: | :---: | :---: | :---: | :--- |
| `all-11-active-96k` | 1.3333 | 2.1545 (`161.6%`) | 2.4659 (`185.0%`) | **Yes (P95 & P99)** | Primary target for M2 WASM/SIMD FFT & spectral kernel offloading and/or sub-frame work distribution |

All 44.1 kHz and 48 kHz scenarios (including `all-11-active-48k` at P99 `94.1%`) remain within the offline 128-sample block budget, and steady-state mean execution time in M1.1 is consistently faster than pre-M1 baseline with only `+0.02 MB` memory delta (`3.38 MB -> 3.40 MB` at `N=2048, 48 kHz`) for the extra per-module PRNG/epoch/smoothing buffers.
