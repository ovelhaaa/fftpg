# Spectral Module Contract (M2)

Every spectral effect under `src/dsp/modules/` implements a uniform, self-contained module contract designed for:
1. Fast creative prototyping in JavaScript.
2. Independent unit testing outside the full `SpectralProcessor` runtime.
3. Clean future lowering into compiled backends (e.g., Spectral Compiler in M9+).

## 1. Required Exports

Each module exports a frozen module object (`export const <name>Module = Object.freeze({ ... })`) with seven required members:

| Member | Kind | Responsibility |
| --- | --- | --- |
| `descriptor` | Frozen metadata object | Identity, capabilities, stereo mode, statefulness, stochasticity, sidechain requirement, parameter schema reference, compiler suitability. |
| `prepare(config, shared, parameters)` | Function (control-rate) | Allocates all TypedArrays and scalar state for the active STFT configuration. Returns `{ persistent, scratch, coefficients, meta }`. |
| `reset(state, policy, shared, parameters)` | Function (control-rate) | Clears or preserves `persistent` temporal state according to `STATE_POLICIES` (`RESET` vs `PRESERVE`). |
| `updateParameters(state, parameters, shared, context)` | Function (control-rate) | Recomputes derived lookup tables (`coefficients`) when parameters change without reallocating buffers. |
| `process(frame, state, parameters, context)` | Function (audio hot path) | Mutates `frame` in place for active processing. **Strictly zero heap allocations.** |
| `processBypass(frame, state, parameters, context)` | Function (audio hot path) | Optional O(1) temporal maintenance while bypassed (e.g., aging out `delay` epochs or resetting phase-vocoder continuity flags). **Strictly zero heap allocations.** |
| `estimateResources(config, parameters)` | Function (analytical) | Returns exact analytical byte counts `{ persistentBytes, scratchBytes, coefficientBytes, totalBytes, opsPerFrameEstimate: null, ... }`. |

## 2. Descriptor Schema

```js
{
  id: 'filter',
  name: 'Spectral Filter EQ',
  shortName: 'Filter EQ',
  category: 'filtering',
  accentColor: '#38bdf8',
  version: '2.0.0',
  inputs: ['mainStereo'],             // or ['mainStereo', 'sidechain']
  outputs: ['mainStereo'],
  domain: 'polar',                    // 'polar' | 'cartesian' | 'either'
  preferredRepresentation: 'polar',
  stereoMode: 'independent-per-channel', // or 'coupled-stereo' | 'stereo-linked'
  stateful: false,
  stochastic: false,
  usesSidechain: false,
  latencyFrames: 0,
  resetOnBypass: false,
  resetOnReorder: false,
  supportedBackends: ['js-audioworklet', 'js-offline'],
  compilerSuitability: 'direct',      // 'direct' | 'needs-prng' | 'heavy-memory' | 'phase-vocoder'
  parameters: MODULE_PARAM_SPECS.filter,
}
```

## 3. Explicit State Classification

Every module's `prepare()` result MUST partition its working storage into three distinct namespaces:

- **`persistent`**: Data that survives across STFT frames (delay rings, epoch tables, phase-vocoder analysis/synthesis phases, envelope followers, smoothed scalar targets, per-module PRNG state, LFO phase). Must be cleared on `reset(..., 'RESET')`.
- **`scratch`**: Ephemeral intra-frame buffers overwritten before read on each frame (e.g., temporary shifted magnitude/phase arrays, top-N indices, peak-advance flags). Can be pooled/reused across serial modules in a specialized runtime.
- **`coefficients`**: Parameter-derived lookup tables updated only at control rate (e.g., `binFilterGain`, `binQuantMask`, `binDelayFrames`, `binPanAngle`).

## 4. Non-Negotiable Rules

1. **Zero allocations inside `process()` and `processBypass()`**: No `new Array`, `new Float32Array`, object literals, `.map()`, `.slice()`, or closures.
2. **Deterministic randomness**: Stochastic modules MUST own an independent `xorshift32` state in `state.persistent.rngState` seeded from `DEFAULT_RNG_SEEDS` (never `Math.random()`).
3. **Finite outputs**: Guard against division by zero, `NaN`, and `±Infinity`; radial spectral limiting uses `softLimitMagnitude()` from `src/dsp/core/math.js`.
4. **Honest resource estimates**: `estimateResources()` reports exact byte math and `opsPerFrameEstimate: null` — never fabricated ARM cycle counts or CPU percentages.
