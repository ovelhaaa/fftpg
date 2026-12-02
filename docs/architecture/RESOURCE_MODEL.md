# Analytical Resource Model (M2)

`src/dsp/resources/resource-model.js` provides deterministic, platform-independent analytical estimates of STFT timing, typed-array memory footprint, and chain dependencies.

## 1. Exact STFT Formulas

Given `(sampleRate, fftSize, overlap, windowType)`:

| Metric | Formula | Example (`48 kHz, N=2048, ov=4`) |
| --- | --- | --- |
| `hopSize` | `fftSize / overlap` | `512` samples |
| `numBins` | `(fftSize >> 1) + 1` | `1025` bins |
| `ringSize` | `fftSize * 2` | `4096` samples |
| `latencySamples` | `fftSize - 1` | `2047` samples |
| `latencyMs` | `((fftSize - 1) / sampleRate) * 1000` | `42.65 ms` |
| `binResolutionHz` | `sampleRate / fftSize` | `23.44 Hz` |
| `framesPerSecond` | `sampleRate / hopSize` | `93.75 fps` |
| `hopDurationMs` | `(hopSize / sampleRate) * 1000` | `10.67 ms` |

## 2. Shared Buffer Deduplication

Shared buffers are accounted for once in `analyzeStftResources()` and **never double-counted** inside individual modules:

- **STFT Main (`stftMainBytes`)**: Stereo input/output/dry rings (`2 × 3 × ringSize × 4 B`), analysis/synthesis windows (`2 × fftSize × 4 B`), Radix-2 bit-reversal + twiddle tables (`fftSize × 4 B + fftSize × 4 B`), main FFT scratch (`2 × fftSize × 4 B`).
- **STFT Sidechain (`stftSidechainBytes`)**: Mono `scInputRing` (`ringSize × 4 B`) + `scFftRe`/`scFftIm` (`2 × fftSize × 4 B`).
- **Frame Context (`frameContextBytes`)**: Main polar `magL/phaseL/magR/phaseR` (`4 × numBins × 4 B`) + Sidechain polar `scMag/scPhase` (`2 × numBins × 4 B`).
- **Shared Tables (`sharedTablesBytes`)**: `omega` (`numBins × 4 B`) + 64-band log LUT (`binBandLow`, `binBandHigh`, `binBandFrac` = `3 × numBins × 4 B`).
- **Visualizer (`visBytes`)**: `visPre`, `visPost`, `visPreAccum`, `visPostAccum` (`4 × numBins × 4 B`, runtime-only).

## 3. Three Distinct Memory Metrics

`analyzeChainResources(config, stateOrIR)` explicitly separates:

1. **`runtimeAllocatedBytes`**: Total typed-array memory allocated by the full 11-module JS playground (`totalSharedRuntimeBytes + sum(all 11 modules) + 768 B parameter curves`). At `48 kHz, N=2048, ov=4`, this is ~`3.40 MB`, dominated by `delay`'s 2-second per-bin circular history (`maxDelayFrames = ceil((2 * sr) / hop) + 2`).
2. **`activeAlgorithmBytes`**: Shared STFT/frame/tables (including sidechain buffers **only** if `usesSidechain === true`) plus **only active (non-bypassed)** modules. Excludes inactive modules and visualization accumulators.
3. **`estimatedSpecializedBytes`**: Hypothetical specialized serial chain keeping only active modules, omitting inactive modules, visualization buffers, and unused sidechain buffers, and pooling scratch buffers across sequential modules (`max(active scratch)` instead of `sum(active scratch)`).

Invariant guaranteed by unit tests:
```text
runtimeAllocatedBytes >= activeAlgorithmBytes >= estimatedSpecializedBytes
```

## 4. Strict Honesty Boundaries

- **No fabricated ARM cycles or CPU %**: `opsPerFrameEstimate` is explicitly `null` at both root and per-module levels.
- **No MCU/SRAM/Flash databases**: The model describes algorithm memory and STFT cadence in pure bytes and seconds, independent of any target hardware.
- **Discreet UI Readout**: The existing STFT Engine panel in `index.html` displays live `Latência (ms · smp)`, `Resolução / Bin`, `Hop / Cadência (fps)`, `Mem. Ativa / Runtime`, and `Cadeia / Dependências` (`SC`, `PV`, `RNG`) updated automatically on STFT, preset, bypass, and reorder changes.
