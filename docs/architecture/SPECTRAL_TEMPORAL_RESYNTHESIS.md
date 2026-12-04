# Temporal & Spectrotemporal Resynthesis Architecture (M7)

## 1. Zero-Redundant-FFT Pipeline Integrity

All five M7 modules (`granulator`, `looper`, `smear`, `scrambler`, `harmonizer`) execute directly inside `SpectralProcessor.processStereoStftFrame()` on shared polar spectral buffers (`frame.magL/R`, `frame.phaseL/R`, `frame.shared.omega`). No extra forward/inverse FFTs are inserted between modules.

## 2. Independent Timelines vs Causal `'loopOut'` Bus

Chain modules receive distinct processed spectra depending on chain order (`A -> Filter -> Granulator -> Resonator -> Looper`), so `granulator` and `looper` own independent `SpectralTimeline` instances rather than aliasing one mutable history.

When sharing the Looper output explicitly via `'loopOut'`:

- **Downstream consumers** (positioned after `looper` in `chainOrder`, such as `Looper -> Granulator` or `Looper -> Morph`) receive `looper.state.persistent.outputDescriptor` synchronously on the current STFT frame.
- **Upstream consumers** (positioned before `looper` in `chainOrder`) read a pre-allocated 1-frame-delayed snapshot `_prevLoopOutDesc`, avoiding zero-delay algebraic feedback loops.
- **`inputA` capture** for `granulator.source === 'inputA'` copies input magnitudes/phases into pre-allocated scratch buffers only when active and configured for `'inputA'`.

## 3. Lazy Memory Allocation

Because stereo `magPhaseIf` timelines require megabytes per second (1.5–4.5 MB depending on profile/FFT size), `granulator` and `looper` start with `allocated = false` while `bypass === true` (`0 B` allocated runtime overhead) and allocate strictly on activation (`bypass: false`) or `onParamChange`, while still reporting `projectedTimelineBytes` and `estimateTimelineMemoryMatrix()` in the Resource Analyzer.

## 4. C/C++ Embedded Specialization Taxonomy

Each module declares an explicit `embeddedClassification`:

- **`embeddedFriendly`**: `smear`, `scrambler` — deterministic `O(K)` per-frame cost, small fixed state, zero timeline buffers.
- **`memoryIntensive`**: `granulator`, `looper` — low/moderate ALU cost (`O(K)` or `O(V * K)`), constrained primarily by SDRAM/PSRAM requirements scaled by `capacityProfile` and `fftSize`.
- **`cpuIntensive`**: `harmonizer` — moderate `O(K)` shared analysis + `O(K * V_active)` Phase Vocoder voice synthesis.
