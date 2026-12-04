# Spectral Smear (`src/dsp/modules/smear.js`)

## 1. Algorithm & Complexity

`Spectral Smear` implements controlled `O(K)` spectrotemporal smoothing per channel, distinct from temporal-only `Blur & Freeze` and unitary FDN `Diffusion Reverb`:

- **Frequency Smear (`O(K)` independent of octave width)**:
  - `'box'`: Exact prefix-sum window (`Float64Array` prefix sums for precision).
  - `'triangle'`: Two consecutive prefix-sum box passes.
  - `'gaussian'`: Forward/backward octave-scaled recursive IIR filters parameterized per bin (`radFloat` scaled across `freqMin..freqMax` with `lowWidth` / `highWidth` tilt).
- **Directional Modes**: `'symmetric'`, `'upward'` (causal sweep into higher bins), `'downward'` (anti-causal sweep into lower bins), `'harmonic'` (octave/sub-octave `0.5×` / `2×` coupling).
- **Causal Temporal Smear**: 8-tap exponentially weighted circular STFT history (`SMEAR_TIME_TAPS = 8`) with zero lookahead.

## 2. Transient Protection & Policies

- **Spectral Flux Detector**: Computes positive bin-magnitude flux normalized by total spectral energy; smooths baseline flux to derive `transientScore` in `[0, 1]`. Effective smear scales by `1 - transientProtection * transientScore`, keeping drum/plucked attacks crisp while smearing sustain tails.
- **Energy vs Magnitude Normalization (`energyMode`)**: `'energy'` smooths squared magnitudes `|X|^2` (Parseval-energy preserving before `sqrt`), while `'magnitude'` smooths linear amplitudes `|X|`.
- **Phase Policy (`phaseMode`)**: `'preserve'` (retains dry phases on active bins), `'coherentSpread'` (smooths complex `(Re, Im)` tensors along the same kernel), or `'diffuse'` (adds controlled deterministic phase spread).
