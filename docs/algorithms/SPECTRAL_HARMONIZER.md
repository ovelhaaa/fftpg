# Spectral Harmonizer (`src/dsp/modules/harmonizer.js`)

## 1. Shared-Analysis Multi-Voice Phase Vocoder Architecture

Unlike stacking 4 independent Pitch Shifter instances (which repeats FFT bin analysis 4×), `Spectral Harmonizer` performs Phase Vocoder analysis **once per channel per frame** and synthesizes up to 4 parallel voices (`v1..v4`) from those shared descriptors:

1. Instantaneous frequency per bin `trueFreq[k] = omega[k] + wrapPhase(phase[k] - prevInPhase[k] - omega[k])` (rad/hop).
2. Spectral flux transient detector (`transientScore`).
3. Peak detection (`mag[k] > peakFloor && mag[k] > mag[k-1] && mag[k] >= mag[k+1]`) and valley-delimited Regions of Interest (`roiStart..roiEnd`).
4. Optional shared 48-band logarithmic spectral envelope + residual computation (`computeSpectralResidual` with `floorAbs = Math.max(1e-5, peakMag * 0.015)`).

Complexity scales cleanly as `O(K + K * V_active)` instead of `V_active * (Analysis + Synthesis)`.

## 2. Musical Features & Controls

- **Modes**:
  - `'fixed'`: Per-voice `vNEnabled`, `vNSemitones` (`-24..+24`), `vNFine` (`-100..+100 cents`), `vNGain` (`0..1`), `vNPan` (`-1..+1`).
  - `'chordStack'`: Chord interval presets (`octave`, `fifth`, `major`, `minor`, `sus4`, `dom7`, `maj7`, `min7`) mapped across `v1..v4` while respecting individual enable, fine-tuning, gain, and pan.
- **Phase Locking (`phaseLock: 'peak' | 'off'`)**: Rigid peak ROI phase translation (`dstBin = dstPeak + (k - p)`) preserves mainlobe shape and avoids spectral holes inside shifted partials.
- **Formant Preservation (`formantPreserve`)**: Blends unpreserved shifted magnitudes with `residual[k] * sourceEnv[dstBin]` (or channel-normalized ratio in `'linked'` stereo mode) to keep vowel/instrument resonance stationary across intervals.
- **Pitch Glide & Clean Jumps**: Exponential log-frequency (semitone) smoothing parameterized by exact `(hopSize / sampleRate) * 1000` ms over `glideMs`; when `glideMs <= 0.5 ms` and intervals jump `>= 0.5 st`, voice synthesis phases re-seed cleanly to input phases to suppress sweep artifacts.
- **Transients, Normalization & Stereo**: `transientMode` (`'ignore' | 'bypass' | 'dryBias'`), `normMode` (`'energy'` RMS conservation, `'headroom'` linear sum limit, or `'off'`), and `'linked'` vs `'trueStereo'` equal-power voice panning.
