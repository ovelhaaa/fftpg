# Milestone M5 — Spectral Resonance & Space

## 1. Overview

Milestone **M5** expands FFTPG from 16 to **19 modular spectral DSP processors** and from 43 to **61 factory presets**, while first hardening all remaining M4 Memory Bank, Selective Freeze, and Infinite Bloom integrity issues on `m4-spectral-memory-freeze-bloom` before branching `m5-spectral-resonance-space`.

### Delivered Modules

1. **Harmonic Resonator (`resonator`)** — `src/dsp/modules/resonator.js`
   - Sparse Modal Spectral Resonator (up to 64 independent complex modes at continuous physical frequencies).
   - 7-tap window-coherent Fourier main-lobe kernel (`evaluateComplexWindowKernel`) achieving **< 5 cents** off-bin pitch accuracy even at low frequencies (82.4–185 Hz) and small FFT sizes (512–1024).
   - 5 tuning modes (`harmonic`, `chord`, `scale`, `inharmonic`, `memory`), 4 excitation modes (`direct`, `broadband`, `transient`, `continuous`), equal-power stereo spread, and revision-cached Memory Slot peak extraction.
2. **Spectral Diffusion Reverb (`diffusionReverb`)** — `src/dsp/modules/diffusion-reverb.js`
   - 4-layer Unitary Hadamard Spectral FDN supporting both `multiLayer` (coprime delays `[2, 3, 5, 7]` scaled by `size`) and `compact` (1-frame $O(K)$) architectures.
   - Exact unitary layer mixing $U(\theta) = \cos\theta I + j\sin\theta H_4$ ($\|U\|_2 = 1$ for all `density` $\in [0, 1]$) with convex real-endpoint mixing at DC/Nyquist.
   - Delay-compensated frequency-dependent T60 decay, non-expansive complex spectral diffusion, mode-dependent phase dispersion (`cloud`, `glass`, `darkSpace`, `harmonicSpace`), pre-delay, attack shaping, freeze, and mono-safe stereo width.
3. **Spectral Feedback Matrix (`feedbackMatrix`)** — `src/dsp/modules/feedback-matrix.js`
   - Sparse 2-tap fractional physical-frequency energy routing ($O(K)$ connections, 16.4 KiB routing table at FFT 2048 vs > 4 MiB dense).
   - Provable stability bound: weighted column sum $\|R\|_{1,w} \le 1.0$, retention ceiling $\text{feedback} \le 0.96$ ($D \le 0.9216 < 1$), exact unilateral-energy-conserving diffusion, double-buffered 1-frame temporal separation, optional Memory Slot weighting mask, and explicit `maxEnergy` ceiling.
   - 7 structured routing operators (`upward`, `downward`, `octaveCascade`, `harmonicCascade`, `mirror`, `cyclic`, `diffuse`).

### Shared Infrastructure (Part E)

- `src/dsp/core/spectral-diffusion.js` — exact unilateral Parseval energy-conserving and non-expansive complex diffusion stencils with balanced DC/Nyquist boundaries.
- `src/dsp/core/spectral-decay.js` — canonical T60-to-hop decay conversion, frequency-dependent decay tables, and stereo-linked unilateral complex energy ceilings.
- `src/dsp/core/spectral-resonance.js` — musical chord/scale tables, MIDI-to-Hz conversion, and exact analytical Fourier window kernels.
- `src/dsp/core/math.js` — `finiteOr()` and `isFiniteFloat32()` safety helpers.

### M4 Hardening Completed First (Part A, commit `abd5487`)

- **Atomic Memory Bank Import:** Full Parse → Validate → Prepare → Validate F32 → Atomic Commit pipeline; rejected imports leave the target slot bit-for-bit untouched.
- **True Stereo Integrity:** Added `phaseR`, `omegaInstantR`, `envBandsR`, fixed `channelMode: 'right'` phase source, enforced valid `(representation, channelMode, captureMode)` matrix, updated `SpectralSourceProvider`, `math.js`, `morph.js`, and `selective-freeze.js` to consume independent stereo channels.
- **STFT Reconfiguration:** Identical configs return early preserving phase/omega/revision; changed configs lazily snapshot `slot.origin` to prevent cumulative blurring across repeated reconfigurations.
- **Selective Freeze & Infinite Bloom:** Fixed zero-value parameter fallbacks (`diffusion=0`, `damping=0`, `threshold=0`), fixed first-frame premature phase advance, added dual-frame magnitude reliability for instantaneous frequency, replaced Bloom diffusion with exact unilateral energy-conserving diffusion, added phase initialization for newly diffused bins, and distinguished musical ~20 ms Clear from immediate internal Reset.
- **Factory Memory Slot Protection:** Tracked `isFactory` ownership on slots so loading presets never silently overwrites user captures.
