# M7 Validation Report — Spectral Time & Transformation

**Important Distinction**: Automated tests and Node.js offline benchmarks verify **technical** execution, determinism, numerical bounds, pitch accuracy via zero-padded FFT, zero regressions across legacy suites, and Resource Analyzer byte accuracy. **Musical quality** (subjective blend smoothness, artifact acceptability across real instruments/vocals, aesthetic balance of presets) **requires human listening in the Audition Lab** (`audition.html` → filter *M7 Tempo & Transformação*).

---

## 1. Automated Verification Summary

| Suite / Check | Result | Scope Covered |
| --- | --- | --- |
| `npm test` | **PASS (125 / 125)** | M1–M6.1 regression + M7 Part A (4/4), M7 Timeline/Granulator/Looper, M7 Smear/Scrambler/Harmonizer, Zero-padded FFT tuning, Resource Model (4/4), Spectral IR (4/4) |
| `npm run lint` (`tsc --noEmit`) | **PASS (0 errors)** | TypeScript check across scripts, TypeScript test suites, and JS JSDoc definitions |
| `npm run build` (`vite build`) | **PASS** | Clean production build + AudioWorklet worker bundle (`dist/`) |
| `npm run regression:compare` | **PASS (`ok=true`)** | 24 legacy regression cases verified against baseline (`precision=float32`) + 10 new 16s M7 Audition demos |
| `npx tsx scripts/test-browser-e2e.ts` | **PASS (0 errors)** | Real Chromium CDP: 24 Rack cards, Worklet startup, M6 & M7 preset recall convergence, Looper REC button dispatch, Audition Lab M6 (10) & M7 (10) demo filtering |

## 2. Independent Zero-Padded FFT Harmonizer Tuning Qualification

Measured on steady off-bin `440.0 Hz` sinusoid at `sampleRate = 48000 Hz`, `fftSize = 2048`, `overlap = 4` (`N_win = 16384` Hann window, `N_zp = 65536` Radix-2 FFT + 3-point parabolic log-magnitude interpolation):

- Single voice `+7 st` (expected `659.26 Hz`): asserted `|error| < 12 cents` -> **PASS**
- Single voice `+12 st` (expected `880.00 Hz`): asserted `|error| < 12 cents` -> **PASS**
- Single voice `-5 st` (expected `329.63 Hz`): asserted `|error| < 12 cents` -> **PASS**
- Chord stack `'major'` (`+4, +7, +12 st` simultaneous): all 3 shifted peaks within `±15 cents` -> **PASS**

## 3. Node.js Offline Performance Benchmarks (`regression/benchmark-m7.json`, `runs=5`, 48 kHz, `N=2048`, `ov=4`, `budget=2.667 ms`)

*Note: Offline Node.js V8 main-thread indicators; not browser real-time AudioWorklet timing guarantees.*

| Scenario | Mean ± SD (ms) | P95 (ms) | P99 (ms) | Budget% (Mean) | Mem (MB) |
| --- | --- | --- | --- | --- | --- |
| Neutral Chain (48k, N=2048, ov=4) | 0.097 ± 0.005 | 0.391 | 0.521 | 3.6% | 5.56 |
| M6.1 Critical Chain (Unmod / Mod N=2048) | 0.236 / 0.242 | 0.948 / 0.978 | 1.049 / 1.009 | 8.8% / 9.1% | 5.56 |
| M7 Granulator Compact / Standard / Extended | 0.152 / 0.166 / 0.162 | 0.622 / 0.672 / 0.648 | 0.705 / 0.775 / 0.749 | 5.7% / 6.2% / 6.1% | 5.84 / 10.11 / 14.52 |
| M7 Spectral Looper Standard Playing | 0.154 ± 0.011 | 0.616 | 0.984 | 5.8% | 14.52 |
| M7 Spectral Smear Gaussian | 0.154 ± 0.004 | 0.615 | 0.744 | 5.8% | 5.56 |
| M7 Spectral Scrambler BandShuffle | 0.101 ± 0.003 | 0.406 | 0.523 | 3.8% | 5.56 |
| M7 Harmonizer 2 Voices / 4 Voices + Formants | 0.167 / 0.214 | 0.672 / 0.869 | 0.743 / 1.030 | 6.3% / 8.0% | 5.56 / 5.56 |
| M7 Chain 1: Looper -> Granulator (`loopOut`) | 0.301 ± 0.028 | 1.243 | 1.734 | 11.3% | 19.07 |
| M7 Chain 2: Harmonizer -> Smear -> Diff Reverb | 0.290 ± 0.005 | 1.173 | 1.229 | 10.9% | 5.56 |
| M7 Chain 3: Scrambler -> Smear | 0.165 ± 0.010 | 0.653 | 0.884 | 6.2% | 5.56 |
| M7 Chain 4: Granulator -> Resonator | 0.194 ± 0.004 | 0.784 | 0.885 | 7.3% | 10.11 |
| M7 Chain 5: Looper -> Morph (`loopOut`) | 0.174 ± 0.007 | 0.704 | 0.968 | 6.5% | 14.52 |
| Stress: All 24 Modules Active (48k, N=2048) | 0.755 ± 0.062 | 3.068 | 4.068 | 28.3% | 7.07 |

**Observations**:
- Harmonizer cost scaling: adding 2 extra voices + 48-band formant preservation increases mean time by only `0.047 ms` (`0.167 -> 0.214 ms`) due to shared single-pass analysis.
- Only full-rack stress benchmarks (`all-19-active-48k`, `all-19-active-96k`, `all-24-active-48k`) trigger `m2AttentionFlags` (>100% single-block offline P95/P99). Individual M7 effects and all 5 priority chains remain well inside budget.

## 4. Technical Classification & Known Limitations

- **`SpectralTimeline`**: **PASS** — circular ring invariants, overwrite detection, fractional circular phase interpolation, asset serialization, and memory accounting verified.
- **`Spectral Granulator`**: **PASS WITH LIMITATIONS** — voice bounds, stealing, overwrite drops, determinism, and lazy allocation pass; heavy overlaps with fast negative rate on short `compact` mono rings drop grains intentionally on ring wrap (`overwrittenDropCount`).
- **`Spectral Looper`**: **PASS WITH LIMITATIONS** — FSM, quantized transitions, 1× fidelity, reverse/pingPong, bounded overdub, `capacityWarning`, `captureToMemory`, and causal `loopOut` pass; stereo `extended` 8.0s timeline consumes `~14.52 MB` at FFT 2048 (`4x` overlap), constraining memory-limited embedded targets (`memoryIntensive`).
- **`Spectral Smear`**: **PASS** — O(K) kernels, directional asymmetry, causal 8-tap time history, and Spectral Flux transient protection verified (`embeddedFriendly`).
- **`Spectral Scrambler`**: **PASS** — 6 bijective energy-preserving modes, collision-normalized `kaleidoscope`, fixed DC/Nyquist, and isolated PRNG verified (`embeddedFriendly`).
- **`Spectral Harmonizer`**: **PASS WITH LIMITATIONS** — fixed & chordStack modes, shared analysis, <12c steady off-bin tuning, formant preservation, and causal glide verified; does NOT perform automatic diatonic pitch-tracking (`mode` is `fixed | chordStack` only), and complex polyphonic dense chords still share Phase Vocoder mainlobe collision trade-offs when voices overlap closely.
- **Musical Evaluation**: Requires human audition via `audition.html` (10 new M7 demos rendered to `public/regression-audio/m7/`).
