# Spectral Timeline Infrastructure (`src/dsp/core/spectral-timeline.js`)

## 1. Purpose & Separation from Spectral Memory Bank

`SpectralTimeline` provides pre-allocated, deterministic circular ring storage of sequential STFT frames for temporal resynthesis algorithms (`granulator`, `looper`, and future time-spectral modules).

| Aspect | Spectral Memory Bank (`M1..M8`) | Spectral Timeline (`SpectralTimeline`) |
| --- | --- | --- |
| Temporal scope | Isolated stationary snapshots | Time-indexed sequence of continuous/looped STFT frames |
| Size model | Fixed 8 slots | Circular ring buffer up to `maxFrames` per consumer |
| Addressing | Slot ID (`M1..M8`) / `memSeq` | Monotonic logical `seq`, relative lookback, fractional interpolation |
| Overwrite safety | User protection flags (`isFactory`) | 64-bit safe monotonic `Float64Array` `slotSeq[slot] === idxSeq` verification |
| Sharing rule | Global shared bank | Independent per consumer by default (`inputs/filter` diffs along the chain) |

## 2. Representations & Memory Accounting (48 kHz, FFT 2048, Overlap 4x, K = 1025, 93.75 fps)

`SpectralTimeline` explicitly supports three representations:

- `'magnitude'`: Magnitude only (`M[k, m]`). Mono: `384,375 B/s` (`~375 KB/s`), Stereo: `768,750 B/s` (`~751 KB/s`). Useful for ultra-compact storage with phase reconstruction/diffusion.
- `'complex'`: Complex cartesian (`Re[k, m]`, `Im[k, m]`). Mono: `768,750 B/s`, Stereo: `1,537,500 B/s`. Exact bit-faithful 1x playback fidelity.
- `'magPhaseIf'`: Magnitude + Phase + Instantaneous Frequency (`M[k, m]`, `Phase[k, m]`, `Omega[k, m]`). Mono: `1,153,125 B/s`, Stereo: `2,306,250 B/s` (`~2.20 MB/s`). Supports phase-coherent speed scaling and fractional grain lookup without computing `atan2`/`unwrap` on every read voice.

All auxiliary ring metadata (`slotSeq: Float64Array(maxFrames)`) and single/stereo previous-frame phase scratch (`prevPhaseL/R`) are allocated during `constructor()`/`configure()`. Hot-path writes (`writeFramePolar`, `writeFrameComplex`) and reads (`readFrameBySeq`, `readFractionalBySeq`, `readRelative`, `readIndexed`) execute with **zero heap allocations**.

## 3. Circular Invariant & Overwrite Protection

- Every write assigns monotonic integer `seq = this.frameSeq++` at `slot = this.writePos`, storing `this.slotSeq[slot] = seq`.
- `clear()` and `invalidate()` preserve monotonic `frameSeq` and reset `this.writePos = this.frameSeq % this.maxFrames`, guaranteeing `slot === seq % maxFrames` across all clear/re-record cycles.
- Reads return explicit status constants:
  - `TIMELINE_READ_OK (0)`
  - `TIMELINE_READ_UNDERRUN (1)`
  - `TIMELINE_READ_OVERWRITTEN (2)` — prevents wrapped playback voices (e.g., slow Granulator grains) from reading newly overwritten audio frames.
  - `TIMELINE_READ_INVALID (3)` — triggered when STFT geometry changed incompatibly.

## 4. Fractional Interpolation & Assets

- **Magnitude / IF**: Linear interpolation `(1 - f) * v0 + f * v1`.
- **Phase**: Shortest-arc circular interpolation `wrapPhase(p0 + wrapPhase(p1 - p0) * f)`, eliminating angle-wrap cancellation across `±π`.
- **Portable Assets**: `exportAsset()` / `importAsset()` serialize validated `fftpg.spectral-timeline` JSON payloads bounded by explicit caps (`MAX_TIMELINE_ASSET_FRAMES = 4096`, `MAX_TIMELINE_ASSET_BYTES = 32 MB`) with atomic rejection on malformed/oversized imports.
