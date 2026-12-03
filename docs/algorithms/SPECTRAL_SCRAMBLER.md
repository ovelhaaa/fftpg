# Spectral Scrambler (`src/dsp/modules/scrambler.js`)

## 1. Deterministic Bin & Band Permutations

`Spectral Scrambler` remaps active frequency regions (`[freqMin, freqMax]`) using sparse source-to-destination index maps (`prevMap`, `currMap`) while keeping DC (`k = 0`) and Nyquist (`k = K - 1`) fixed.

- **Grouping (`groupingMode`)**: `'logBands'` (musically proportioned logarithmic groups scaled by `groupSize`) or `'linearBins'` (uniform bin groups).
- **Permutation Modes**:
  - 6 **Bijective Modes** (strictly energy-conserving 1-to-1 group/bin mappings): `'bandShuffle'`, `'binShuffle'`, `'blockReverse'`, `'pairSwap'`, `'rotate'`, `'harmonicShuffle'`.
  - `'kaleidoscope'`: Symmetric mirror mapping normalized cleanly by source usage counts (`currSrcGain`, `1 / sqrt(useCount)`) so bin collisions remain bounded.

## 2. Isolated PRNG & Smooth Evolution

- Permutation seeds drive an isolated `xorshift32` PRNG (`rngState`) inside `scrambler.state.persistent`; while bypassed, the PRNG never advances, ensuring clean repeatability on re-enable or preset recall.
- **Temporal Evolution (`evolution`)**: `'static'`, `'free'` (`rate` Hz), `'sync'` (Global Transport `syncDivision`), or `'trigger'` (`scramblerReseed`). Map transitions crossfade linearly over `transitionMs` (`0–300 ms`) between `prevMap` and `currMap`.
- **Phase Policies (`phaseMode`)**: `'propagate'` (coherently advances destination bin phases using `omega`), `'transported'` (carries source phase), `'destination'` (retains destination bin phase), or `'diffuse'`.
