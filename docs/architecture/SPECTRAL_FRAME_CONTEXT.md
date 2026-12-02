# SpectralFrameContext (M2)

`src/dsp/core/spectral-frame.js` defines the reusable, zero-allocation frame structure passed through every spectral module during an STFT hop.

## 1. Design Goals

- **Pre-allocated once per STFT configuration**: Created inside `SpectralProcessor.configure()` and mutated in place on every hop.
- **Synchronized Stereo + Sidechain**: Carries left channel (`magL`, `phaseL`), right channel (`magR`, `phaseR`), and on-demand mono Sidechain B (`sidechain.mag`, `sidechain.phase`) locked to the exact same `frameIndex`.
- **Shared Analysis Tables**: Exposes immutable configuration tables (`shared.omega`, `shared.binBandLow`, `shared.binBandHigh`, `shared.binBandFrac`) once so modules never duplicate them.
- **Representation Metadata**: Declares `SPECTRAL_REPRESENTATIONS` (`polar`, `cartesian`, `either`) so modules document their preferred domain without forcing unnecessary per-module polar↔cartesian round-trips.

## 2. Runtime Structure

```js
{
  sampleRate,           // Hz (e.g. 44100, 48000, 96000)
  fftSize,              // 512 | 1024 | 2048 | 4096
  hopSize,              // fftSize / overlap
  overlap,              // 2 | 4 | 8
  windowType,           // 'hann' | 'blackman' | 'rectangular'
  numBins,              // (fftSize >> 1) + 1
  coherentGain,         // COLA coherent normalization scalar
  frameIndex,           // Monotonic STFT frame counter (mutated in place)
  representation,       // 'polar'

  // Structured stereo channel views
  channels: [
    { index: 0, mag: Float32Array(numBins), phase: Float32Array(numBins) },
    { index: 1, mag: Float32Array(numBins), phase: Float32Array(numBins) },
  ],

  // Flat hot-path aliases (zero extra indirection)
  magL, phaseL,
  magR, phaseR,

  // Synchronized Sidechain B descriptor
  sidechain: {
    connected: boolean,
    valid: boolean,
    frameIndex: number,
    mag: Float32Array(numBins),
    phase: Float32Array(numBins),
  },

  // Deduplicated shared configuration tables
  shared: {
    omega: Float32Array(numBins),       // 2π * k * hopSize / fftSize
    binBandLow: Int32Array(numBins),    // 64-band log LUT lower index
    binBandHigh: Int32Array(numBins),   // 64-band log LUT upper index
    binBandFrac: Float32Array(numBins), // 64-band log LUT linear fraction
  },
}
```

## 3. Lifecycle

1. **Creation**: `createSpectralFrameContext(config)` allocates all typed arrays once during `configure()`.
2. **Per-Hop Population**: `analyzeRingToPolar()` writes L/R polar spectra into `magL/phaseL` and `magR/phaseR`. When a sidechain-consuming module (`vocoder`) is active, `analyzeSidechainToPolar()` populates `sidechain.mag` and `sidechain.phase` aligned to the exact same hop boundary.
3. **In-Place Module Processing**: Each module in `executionPlan` reads and mutates `frame` in place.
4. **Reset**: `resetSpectralFrameBuffers(frame)` zeroes all polar buffers and invalidates `sidechain` on transport reset or STFT reconfiguration.
