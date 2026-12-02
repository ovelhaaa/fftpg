# Milestone M2 — Validation & Qualification Report

## 1. Automated Verification Summary

- **Unit, Integration & Equivalence Tests (`npm test`)**: **69 / 69 PASS (0 failed)**
  - `src/dsp/dsp.test.ts` (original DSP + modular worklet + preset round-trip)
  - `src/dsp/m1-reliability.test.ts` (WOLA 36 combos, variable quantums, stereo isolation, vocoder, delay, C1 limiter, smoothing, fuzzing, worklet protocol)
  - `src/dsp/m1-closure.test.ts` (sample-clock transitions, delay short-bypass matrix, SPILLOVER reservation, independent PRNG, M2.0 Sec 6 WARM_UP preservation, M2.0 Sec 7 causal configure queue)
  - `src/audio/engine-closure.test.ts` (main-thread lifecycle, causal state, recovery, M2.0 Sec 5 3-way sync, M2.0 Sec 8 strict STFT validation)
  - `src/dsp/m2-modules.test.ts` (all 11 standalone modules, `persistent`/`scratch`/`coefficients` separation, registry/schema/preset alignment, unregistered `_template.js`)
  - `src/ir/spectral-ir.test.ts` (lossless round-trip across all 12 factory presets, deterministic canonical JSON, legacy v1/10-mod migration, strict rejection of temporal/hardware/corrupted IRs)
  - `src/dsp/resources/resource-model.test.ts` (STFT analytical formulas across 44.1/48/96 kHz, delay 2s history + epochs, runtime/active/specialized ordering, shared deduplication, `< 5%` alignment against measured runtime TypedArrays, `opsPerFrameEstimate === null`)
  - `src/dsp/m2-equivalence.test.ts` (exact numerical comparison against frozen `/regression/pre-m2-dsp-core.snapshot.js` across all 36 WOLA configs, all 11 isolated modules + all Vocoder/Pitch/Warp modes, all 12 factory presets, all-11-active chain, and irregular quantums `[32, 37, 64, 128, 193, 256, 513]` — all `maxAbsDiff <= 1e-6`)

## 2. Offline Node.js DSP Benchmark Comparison (5 Runs per Scenario)

> **Methodology disclaimer**: Offline benchmarks run in Node.js (V8 main thread), **not** inside a real browser AudioWorklet real-time audio thread. They serve as reproducible relative performance indicators across milestones.

Artifacts preserved intact (none overwritten):
- Pre-M1 baseline: `regression/benchmark-baseline.json` (`sha256: 0456502518ce9380`)
- M1: `regression/benchmark-current.json` (`sha256: 1e24cc42774db42e`)
- M1.1: `regression/benchmark-m1-1.json` (`sha256: b8744b7476dd8628`)
- Pre-M2 (post-M2.0 monolithic): `regression/benchmark-pre-m2.json` (`sha256: b8744b7476dd8628`, 5 runs)
- **M2 Modular**: `regression/benchmark-m2.json` (`sha256: 0127f6c9ac7579f9`, 5 runs)

| Scenario | Pre-M2 Monolithic Mean±SD (ms) | M2 Modular Mean±SD (ms) | M2 P95 (ms) | M2 Budget % | M2 Mem (MB) | Delta |
| --- | --- | --- | --- | --- | --- | --- |
| Neutral Chain (48 kHz, N=2048, ov=4) | `0.203 ± 0.012` | `0.201 ± 0.009` | `0.808` | `7.5%` | `3.40` | `-1.0%` |
| Isolated: Filter EQ | `0.207 ± 0.011` | `0.204 ± 0.006` | `0.835` | `7.7%` | `3.40` | `-1.4%` |
| Isolated: Spectral Delay (FB 0.85) | `0.303 ± 0.010` | `0.314 ± 0.035` | `1.299` | `11.8%` | `3.40` | `+3.6%` (within SD) |
| Isolated: Pitch (+7 st, phaseLock) | `0.273 ± 0.007` | `0.275 ± 0.010` | `1.119` | `10.3%` | `3.40` | `+0.7%` |
| Isolated: Stretch & Warp | `0.289 ± 0.011` | `0.290 ± 0.005` | `1.165` | `10.9%` | `3.40` | `+0.3%` |
| Isolated: Vocoder Classic + SC B | `0.258 ± 0.014` | `0.260 ± 0.019` | `0.565` | `9.7%` | `3.17` | `+0.8%` |
| Stress: All 11 Active (48 kHz) | `0.575 ± 0.018` | `0.584 ± 0.012` | `2.415` | `21.9%` | `3.40` | `+1.6%` (within SD) |
| Stress: All 11 Active (96 kHz) | `0.569 ± 0.024` | `0.561 ± 0.013` | `2.351` | `42.1%` | `6.33` | `-1.4%` |
| Preset: Shimmering Drone | `0.371 ± 0.015` | `0.378 ± 0.008` | `1.573` | `14.2%` | `3.40` | `+1.9%` |
| Preset: Daft Colono Classic | `0.251 ± 0.010` | `0.253 ± 0.015` | `0.535` | `9.5%` | `3.17` | `+0.8%` |

**Conclusion**: Modularization introduces zero measurable performance penalty and preserves identical memory footprint (`3.40 MB` at 48 kHz / `6.33 MB` at 96 kHz).

## 3. Known Limitations (Honest Disclosure)

1. **No `.git` repository in workspace**: Git branch creation, commits, and PR links could not be executed in this workspace.
2. **Human auditory A/B listening pending**: Automated numerical equivalence against the pre-M2 snapshot (`maxAbsDiff <= 1e-6`) is verified, while subjective human listening sign-off remains a manual review step via `audition.html`.
3. **M2 Attention Flags (96 kHz P95/P99)**: As already observed in M1.1 and pre-M2, offline V8 main-thread P95/P99 for All-11-Active at 96 kHz (`2.351 ms` vs `1.333 ms` nominal 128-sample budget) remains logged as an explicit input for future optimization milestones.
