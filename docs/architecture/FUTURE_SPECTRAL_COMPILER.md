# Future Spectral Compiler — Architectural Notes & ADRs (M2)

> **Scope notice**: M2 does **not** implement C/C++ code generation, CMSIS-DSP kernels, WASM migration, or MCU hardware wrappers. This document records the architectural decisions (ADRs) established in M2 so future milestones (M9–M11) can build a hardware-agnostic **Spectral Compiler** directly on top of the M2 modular architecture and Spectral IR.

## 1. Architectural Decision Records (ADRs)

### ADR-001: Keep JavaScript as the Primary Creative Exploration Runtime
- **Decision**: Retain Vanilla ES modules in the browser AudioWorklet as the creative sandbox for rapid spectral algorithm prototyping, visualization, and real-time tweaking.
- **Rationale**: Iterative musical sound design benefits from zero-compile-step experimentation, interactive 64-band curve drawing, and deterministic Node.js unit testing.

### ADR-002: Backend-Independent Spectral IR as Compiler Input Boundary
- **Decision**: Define `fftpg.spectral-ir` (`schemaVersion: 1`) as a pure, declarative, deterministic JSON representation containing STFT geometry, stereo/sidechain routing, ordered module chain, and strictly validated parameters — with zero UI, AudioWorklet, temporal buffer, or hardware fields.
- **Rationale**: Decouples creative authoring (M2–M8) from code emission (M9–M11). Any future backend (C++17/CMSIS-DSP, C99 portable float, WASM/SIMD) consumes the same validated IR.

### ADR-003: Hardware-Agnostic DSP Kernel Generation (No Board/Peripheral Coupling)
- **Decision**: The future Spectral Compiler (M9+) will emit portable, self-contained C/C++ DSP classes/structs using CMSIS-DSP math primitives (`arm_rfft_fast_f32`, `arm_cmplx_mag_f32`, etc.) operating solely on block buffers `(inL, inR, scIn, outL, outR, numSamples)`.
- **Rationale**: Eliminates vendor lock-in and board-support bloat (zero GPIO, DMA, SAI, I2S, or codec initialization inside generated DSP code).

### ADR-004: Explicit Separation of Persistent, Scratch, and Coefficient Storage
- **Decision**: Every M2 module partitions its memory into `persistent`, `scratch`, and `coefficients`.
- **Rationale**: Maps directly to embedded static allocation classes:
  - `coefficients` → `const` / read-only or slow control-rate update tables;
  - `persistent` → static per-instance state struct;
  - `scratch` → shared single-frame working pool reused across serial stages (`estimatedSpecializedBytes`).

### ADR-005: Shared Single-STFT Analysis/Synthesis & Domain Tracking
- **Decision**: Keep a single WOLA STFT analysis/synthesis pair per chain and declare `preferredRepresentation` (`polar`, `cartesian`, `either`) on every module descriptor.
- **Rationale**: Enables a future compiler pass to fuse adjacent cartesian/polar stages and eliminate redundant `atan2`/`hypot`/`cos`/`sin` conversions when chains only need complex arithmetic.

---

## 2. Algorithm Readiness Notes Across All 11 Modules

| Module | Domain | Memory Profile | Key Lowering Considerations for Future Compiler (M9+) |
| --- | --- | --- | --- |
| `filter` | Polar (magnitude only) | Low (`O(N)`) | Direct per-bin multiply with exponential smoother; trivial vectorization (`arm_mult_f32`). |
| `quantizer` | Polar (magnitude only) | Low (`O(N)`) | Static Gaussian mask recomputed only on `root`/`scale`/`sharpness` change; per-frame multiply. |
| `blur` | Polar | Low (`O(N)`) | Per-bin asymmetric envelope follower + freeze latch + independent `xorshift32` PRNG (`random` phase mode). |
| `delay` | Polar → Cartesian internal | **Heavy** (`O(N × T_2s)`) | 2s circular history (`~3.1 MB` at 48 kHz/2048/4x) + O(1) epoch array; future compiler should allow configurable `maxDelayMs` specialization to shrink static memory. |
| `pitch` | Polar (Phase Vocoder) | Medium (`O(N)`) | Laroche & Dolson peak detection + rigid region-of-influence transfer + `pvPeakAdvanced` guard; transcendental heavy (`atan2`/`cos`/`sin`). |
| `tracer` | Polar | Low (`O(N log K)` / Top-N) | Partial selection of top `N` magnitudes + contrast scaling; deterministic tie-breaking needed for bit-exact reference matching. |
| `decimator` | Polar | Low (`O(N)`) | Per-bin gate smoothing, contiguous bin grouping, and frame sample-and-hold buffers. |
| `phase` | Polar (phase only) | Minimal (`O(1)` persistent) | Zero-phase, π/n quantization, and independent `xorshift32` phase jitter; integer RNG ports bit-identically to C (`uint32_t`). |
| `pan` | Coupled Stereo Polar | Low (`O(N)`) | Equal-power stereo rotation (`cos`/`sin` smoothed pan angles) + optional LFO drift; mixes L/R magnitudes & phases cleanly. |
| `warp` | Polar (Phase Vocoder / Raw) | Medium (`O(N)`) | Non-linear frequency axis mapping (`stretch`, `wave`, `mirror`) with LFO and coherent/raw phase synthesis. |
| `vocoder` | Polar + Sidechain B | Low-Medium (`O(N)`) | Stereo-linked formant envelope extraction (8–48 log bands), formant shifting, sibilance noise injection (`xorshift32`), and `raw`/`phaseSwap` cross-synthesis. |
