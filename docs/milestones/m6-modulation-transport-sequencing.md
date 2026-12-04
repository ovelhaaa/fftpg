# FFTPG — M6: Modulation, Transport & Spectral Sequencing

## 1. GitHub Branch & PR Organization (M6.0 Sec 4)

Current cumulative branch lineage (preserved with zero duplicate commits or cherry-picks):

```text
main (82bfb52 — M2)
  └── m3-creative-spectral-operations (55c4b5f — M3)
        └── m4-spectral-memory-freeze-bloom (abd5487 — M4 hardened)
              └── m5-spectral-resonance-space (b24b77e — M5)
                    └── m6-modulation-transport-sequencing (M6.0 + M6)
```

`gh` CLI is not installed in this environment. Real GitHub comparison links for manual PR review/creation:
- Cumulative M3–M5 against `main`: `https://github.com/ovelhaaa/fftpg/compare/main...m5-spectral-resonance-space`
- M6 against `m5-spectral-resonance-space`: `https://github.com/ovelhaaa/fftpg/compare/m5-spectral-resonance-space...m6-modulation-transport-sequencing`
- Full M3–M6 cumulative against `main`: `https://github.com/ovelhaaa/fftpg/compare/main...m6-modulation-transport-sequencing`

## 2. Part A (M6.0): Targeted Fixes & Localized Optimizations

- **Diffusion Reverb Mid/Side Stereo Width (`src/dsp/modules/diffusion-reverb.js`)**: Replaced the non-orthogonal `[cos sin; sin cos]` matrix with exact Mid/Side width scaling (`Lout = 0.5*((1+w)*L + (1-w)*R)`, `Rout = 0.5*((1-w)*L + (1+w)*R)`), eliminating the +3 dB mono boost at `width=0`, ensuring `L === R` centering at `width=0`, non-expansive energy for `width in [0, 1]`, and smooth frame-rate transitions (`smoothedWidth`, `smoothedDensity`).
- **Diffusion Reverb Dynamic Pre-Delay Capacity**: Replaced fixed 16-frame pre-delay ring with `computePreDelayRingFrames(sampleRate, fftSize, overlap)` (power-of-2 capacity sized once in `prepare()`), delivering the full 150 ms pre-delay across FFT 512/1024/2048/4096 without runtime reallocations and reflected in the Resource Analyzer.
- **Diffusion Reverb Safe Parameter Transitions**: Marked `architecture` as `structural` (non-modulatable), added 4-frame dual-read crossfades for discrete `size` (layer delay) and `preDelay` tap changes, and smooth fade-clear on structural architecture switches.
- **Diffusion Reverb Localized Optimizations**: Shared 4096-entry sine LUT for FDN phase rotations, register-friendly scalar Hadamard locals, specialized 1-frame `compact` loop, and `Math.sqrt` norm computation.
- **Harmonic Resonator Lifecycle & Stereo Memory Peaks (`src/dsp/modules/resonator.js`)**: Implemented **Preserve Matching Modes** (within ~25 cents) on root/chord/scale/mode/partials/memory updates, zeroing retuned and deactivated partial slots; unified stereo RMS magnitude for both peak detection and parabolic sub-bin interpolation in Memory Resonator; added ~10-cent duplicate frequency deduplication across chord/scale octave extensions.
- **Feedback Matrix Temporal Normalization (`src/dsp/modules/feedback-matrix.js`)**: Added `timeMode: 'perFrame' | 'timeNormalized'` (default `'perFrame'` for 100% M5 preset compatibility). `'timeNormalized'` converts `feedback` relative to reference hop `512 / 48000 s` (`effFeedback = feedback^(hopSec / refHopSec)`), preserving physical T60 across FFT sizes and overlaps while remaining strictly `< 1.0`.
- **Resource Analyzer `slot.origin` Accounting (`src/dsp/core/spectral-memory-bank.js`, `src/dsp/resources/resource-model.js`)**: Accounted for `slot.origin` preserved grid snapshots alongside adapted slot buffers, capture scratch, occupied data, and specialized estimates.

### Before vs After Benchmark (48 kHz, FFT 2048, Overlap 4, 128-sample block, 3 runs)

| Scenario | Before Mean / P99 | After Mean / P99 | Delta (Mean / P99) |
|---|---:|---:|---:|
| Diffusion Reverb Compact | 0.721 ms / 3.517 ms | 0.426 ms / 2.182 ms | -40.9% / -38.0% |
| Diffusion Reverb Multi-Layer | 0.702 ms / 3.565 ms | 0.439 ms / 2.534 ms | -37.5% / -28.9% |
| Resonator + Bloom + Diffusion Reverb | 1.038 ms / 5.727 ms | 0.672 ms / 3.678 ms | -35.3% / -35.8% |
| Feedback Matrix + Diffusion Reverb | 0.858 ms / 4.349 ms | 0.579 ms / 3.049 ms | -32.5% / -29.9% |
| All 19 Modules Active | 1.690 ms / 8.813 ms | 1.413 ms / 7.654 ms | -16.4% / -13.2% |

*(Offline Node.js V8 measurements saved in `regression/benchmark-m6-before.json` and `regression/benchmark-m6-partA-after.json`.)*

## 3. Parts B–M: Modulation, Transport & Spectral Sequencing Architecture

All modulation subsystems are pure ES modules under `src/dsp/modulation/` with zero DOM, Web Audio, or timer dependencies, sample-clock driven, and zero hot-path allocations:

- **Global Transport & Tap Tempo** (`src/dsp/modulation/transport.js`): Differentiates continuous DSP clock (`dspSamplePosition`) from musical transport (`samplePosition`, `beatPosition`), preserves musical phase across BPM changes (20–300 BPM), shared straight/dotted/triplet musical divisions, and median-filtered Tap Tempo with bounce/timeout handling.
- **4 Independent LFOs** (`src/dsp/modulation/lfo-engine.js`): `lfo1..lfo4`, 11 waveforms, Free/Sync/OneShot, 0–360° phase offset, bipolar/unipolar polarity, optional smoothing, and independent deterministic xorshift32 PRNG per LFO.
- **2 Envelope Followers** (`src/dsp/modulation/envelope-follower.js`): `env1..env2`, Input A/B/Output/A-L/A-R, Peak/RMS/Spectral Energy (0 extra FFTs), `exp(-dt / tau)` Attack/Release, hysteresis gate, curves, invert, stereo modes, next-frame output feedback.
- **Spectral Modulation Sources** (`src/dsp/modulation/spectral-sources.js`): Lazy single-pass `bandLow/Mid/High` (relative/absolute), `spectralCentroid`, `spectralFlux`, `spectralFlatness`.
- **4 Assignable Macros** (`src/dsp/modulation/macros.js`): `macro1..macro4` with editable names, smoothing, multi-destination independent ranges, inversion, and transient-free persistence.
- **Compiled Modulation Matrix** (`src/dsp/modulation/modulation-matrix.js`): Up to 32 routes, Schema-derived destinations (`continuousSafe`, `continuousExpensive`, `discreteEvent`, `structural`), strict Base Value (`params`) vs Effective Value (`effectiveParams`) separation, normalized/exponential domains, Additive/Multiplicative/Absolute combine, 5 curves, DSP-side safety rejection of structural params and cyclic LFO loops, unidirectional P1 `ENV/MACRO -> LFO` support.
- **Dual Step Sequencers** (`src/dsp/modulation/step-sequencer.js`): `seq1..seq2`, 1–16 steps, Forward/Reverse/Ping-Pong/Random/Brownian, deterministic probability PRNG, skip policies preserving cycle duration, glide, and pair-preserving drift-free swing.
- **Spectral Memory Sequencer** (`src/dsp/modulation/memory-sequencer.js`): Sequences `M1..M8` references via logical source `'memSeq'` in `SpectralSourceProvider` (0 Sidechain B FFTs, zero slot copying), Step/Crossfade/MagnitudeMorph/EnvelopeMorph/Hold transitions, strict phase compatibility (`hasPhase: false` during crossfades), empty-slot policies (`hold`/`passthrough`/`skip`), compatible with Math, Morph, Selective Freeze, and Memory Resonator.
- **Musical Trigger Engine** (`src/dsp/modulation/trigger-engine.js`): Discrete musical commands with rising-edge hysteresis, rate limiting/coalescing, beat/subdivision/bar quantization, and personal Memory Slot overwrite protection (`allowOverwritePersonal: false` default).
- **MIDI Learn** (`src/dsp/modulation/midi-learn.js`): Platform-independent `normalizeRawMidiBytes` adapter + `MidiLearnManager` integrated with `AudioEngine`'s existing Web MIDI input listener.
- **Existing Module Sync**: `delay` (`syncMode: 'free' | 'sync'`, `syncDivision` clamped to memory capacity), `pan` (`syncMode` in drift mode), and safe continuous modulation of `warp`.
- **Spectral IR, Resource Analyzer & Presets**: Extended Spectral IR & validator with optional declarative `modulation` section; extended Resource Analyzer with `memory.modulation` and `slot.origin`; preserved all 61 legacy presets and added 8 dynamic M6 presets (69 total).
