# FFTPG — M7: Spectral Time & Transformation

**Branch**: `m7-spectral-time-transformation` (branched from M6.1 Part A closure `c05c6b6`)
**Scope**: Part A fixes for M6.1 + `SpectralTimeline` + 5 new modules (`granulator`, `looper`, `smear`, `scrambler`, `harmonizer`, expanding rack from `19 -> 24` modules and factory presets from `77 -> 95`).

---

## 1. Part A — M6.1 Remediations Delivered (`m6-1-performance-usability-closure` @ `c05c6b6`)

1. **`envelopeMorph` Continuity**: Standardized on **Alternative A (Envelope Output)** in `src/dsp/modulation/memory-sequencer.js`, caching steady-state smoothed envelopes and preserving `_xfadeFromIsEnvelope` across interrupted crossfades without sudden transitions to raw unsmoothed magnitude spectra.
2. **`MIDI Bindings` Policies**: Fixed condition ordering and conflict resolution in `src/dsp/modulation/midi-learn.js` and `src/dsp/runtime/spectral-processor.js` for explicit `'preserve'`, `'replace'`, and `'merge'` (`incomingWins` / `keepExisting`) policies.
3. **Causal `modulationAck` Ordering**: Added `ok`, `error`, `isLatestRequested` causal tracking in `src/audio/worklet/transitions.js`, `src/audio/engine.js`, and `src/main.js`, dropping stale out-of-order ACKs, protecting rapid UI sliders, surfacing rejections, and keeping revisions monotonic across preset recall and engine restart.
4. **Modulation Matrix Staging**: Added control-rate `stageCompileIfDirty(macroEngine)` in `src/dsp/modulation/modulation-matrix.js`, swapping pre-staged compiled route plans atomically while preserving explicit structural invariants and documenting residual worklet work in `docs/architecture/AUDIOWORKLET_PROTOCOL.md`.
5. **Contextual Manual Accuracy**: Audited and corrected `src/docs/user-guide-data.js`, `docs/user-guide/EFEITOS.md`, and `docs/user-guide/FUNDAMENTOS.md` (Quantizer is a tuned spectral mask, Pitch shifts frequencies, Resonator creates tuned modal banks, Harmonizer creates multi-voice pitch shifts; STFT sizes `512–4096`, Vocoder bands `8–48`).
6. **Expanded Browser E2E**: Extended `scripts/test-browser-e2e.ts` to verify base vs modulated effective slider values, route removal restoring exact base value, Memory Sequencer UI sequence creation, spectral source updates (`memSeq`), and full preset recall convergence.

## 2. Parts B–K — Core M7 Architecture & Capabilities

- **Spectral Timeline (`src/dsp/core/spectral-timeline.js`)**: Shared circular ring infrastructure (`magnitude`, `complex`, `magPhaseIf`) with 64-bit safe `slotSeq` overwrite protection, shortest-arc circular phase interpolation, invariant-safe `clear()`/`invalidate()`, atomic `exportAsset`/`importAsset` JSON serialization, and lazy allocation on consumers (`0 B` when bypassed).
- **24 Spectral Modules** (`granulator`, `looper`, `smear`, `scrambler`, `harmonizer` added to the 19 M2–M6.1 modules):
  - **Spectral Granulator**: Lazy-allocated timeline (`compact`/`standard`/`extended`), 4/6/8 voice pool, 6 envelopes, `source|propagate|diffuse` phase, per-grain pitch shift & `full|band|randomBand`, steal modes, transport sync, `inputA`/`inputB`/`loopOut`/`moduleInput`.
  - **Spectral Looper**: Independent timeline, explicit FSM (`EMPTY/ARMED/RECORDING/PLAYING/STOPPED/OVERDUBBING`), Global Transport quantized commands, exact fractional musical lengths + `capacityWarning`, 1× native phase fidelity, dual-read raised-cosine seam crossfade, variable speed/reverse/pingPong, 5 bounded overdub modes, `'loopOut'` bus (same-frame downstream / 1-frame causal upstream), Memory Bank export (`captureLooperToMemory`), and portable loop assets.
  - **Spectral Smear**: Exact `O(K)` prefix-sum `box`/`triangle` kernels & octave-scaled `gaussian` IIR, asymmetric directionality (`symmetric`, `upward`, `downward`, `harmonic`), 8-tap causal temporal history, Spectral Flux transient protection, and `energy`/`magnitude` conservation.
  - **Spectral Scrambler**: Sparse deterministic permutation maps (`bandShuffle`, `binShuffle`, `blockReverse`, `pairSwap`, `rotate`, `harmonicShuffle`, collision-normalized `kaleidoscope`), fixed DC/Nyquist, isolated PRNG untouched during bypass, crossfaded map evolution (`static/free/sync/trigger`), and live 16-bar preview telemetry.
  - **Spectral Harmonizer**: Shared single-pass Phase Vocoder analysis per channel + up to 4 parallel voices (`fixed` and `chordStack` presets), peak ROI phase locking, 48-band log formant preservation, causal semitone pitch glide (`hopSize / sampleRate`), clean jump phase re-seeding, transient bias/bypass, RMS energy/headroom normalization, and `linked`/`trueStereo` voice panning.
- **Pipeline, Modulation & Triggers**: Added `'loopOut'` to `spectral-source-provider.js`, 12 M7 trigger actions to `trigger-engine.js`, lazy activation hooks and causal `'loopOut'` snapshotting in `SpectralProcessor`, Worklet protocol/engine commands (`protocol.js`, `transitions.js`, `engine.js`), Resource Analyzer `memory.timelines` & `embeddedClassification` (`resource-model.js`), and Spectral IR optional `capacities` + temporal-buffer forbidden-key rejection (`validator.js`, `spectral-ir.js`).
- **UI, Presets & Docs**: Rendered 5 new Rack cards with live telemetry, expanded presets from `77 -> 95` (+18 M7 presets), expanded Portuguese User Guide (`src/docs/user-guide-data.js`, `docs/user-guide/*.md`), extended Audition Lab with 10 16s M7 demos (`m7-spectral-time-transformation`), and generated full 5-rep Node.js benchmarks (`regression/benchmark-m7.json`).

## 3. Strategic Restrictions Compliance

- Pure JavaScript ES modules throughout DSP/runtime; zero WASM, zero CMSIS-DSP, zero Spectral Compiler code generation.
- Zero redundant FFT/IFFT calls inserted between modules.
- Zero hot-path heap allocations inside `processBlock` / `processStereoStftFrame`.
- Zero fabricated ARM cycles, Flash sizes, MCU budgets, or simulated CI results.
