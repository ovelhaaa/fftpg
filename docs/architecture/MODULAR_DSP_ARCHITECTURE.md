# Modular DSP Architecture (M2)

## 1. Purpose

Milestone **M2 — Modular Creative DSP Foundation** replaces the legacy 3,280-line monolithic `createDspBundle()` inside `src/dsp/dsp-core.js` with a cleanly decomposed, ES-module DSP architecture while keeping **JavaScript as the primary creative experimentation runtime** and preserving exact numerical equivalence (`maxAbsDiff <= 1e-6`, verified against `/regression/pre-m2-dsp-core.snapshot.js`).

## 2. Directory Topology

```text
src/
├── dsp/
│   ├── dsp-core.js                 # Thin backwards-compatible ES facade (~93 lines)
│   ├── core/
│   │   ├── math.js                 # Constants, wrapPhase, C1 radial softLimitMagnitude, softClip, log band map
│   │   ├── prng.js                 # Independent per-module deterministic xorshift32 PRNG streams
│   │   ├── fft.js                  # In-place Radix-2 Cooley-Tukey FFT/IFFT (Float32Array)
│   │   ├── windows.js              # COLA analysis/synthesis window pairs (Hann, Blackman, Rectangular)
│   │   ├── spectral-frame.js       # Reusable zero-allocation SpectralFrameContext (stereo + sidechain)
│   │   └── stft.js                 # Synchronized stereo WOLA STFT engine core + on-demand mono sidechain
│   ├── modules/
│   │   ├── filter.js               # 64-band logarithmic Spectral Filter EQ
│   │   ├── quantizer.js            # Gaussian harmonic scale sieve (Spectral Quantizer)
│   │   ├── blur.js                 # Per-bin envelope follower & freeze (Blur & Freeze)
│   │   ├── delay.js                # Per-bin circular history up to 2s with O(1) epoch invalidation
│   │   ├── pitch.js                # Phase Vocoder (Laroche-Dolson peak locking) + linear Hz shift
│   │   ├── tracer.js               # Top-N spectral partial extractor / residual inverter
│   │   ├── decimator.js            # Spectral gate, bin grouping, and frame sample & hold
│   │   ├── phase.js                # Phase jitter, phase quantization (crush), and zero-phase mode
│   │   ├── pan.js                  # Equal-power stereo spectral panning (Curve, Alternate, Drift)
│   │   ├── warp.js                 # Non-linear frequency warping (Stretch, Wave, Mirror) + LFO
│   │   ├── vocoder.js              # Stereo-linked formant vocoder, Raw cross-synth, Phase Swap
│   │   └── _template.js            # Reusable reference template (NOT registered in main rack)
│   ├── registry/
│   │   ├── parameter-schema.js     # Single source of truth for global & 11-module parameter specs
│   │   └── module-registry.js      # Authoritative catalog of the 11 active modules & dependency inspector
│   ├── runtime/
│   │   ├── diagnostics.js          # DSP diagnostic counters (NaN sanitization, limiting, invalid params)
│   │   ├── state-lifecycle.js      # Explicit RESET / PRESERVE / reserved SPILLOVER policies & reorder analysis
│   │   └── spectral-processor.js   # Modular STFT orchestrator with precomputed executionPlan
│   └── resources/
│       └── resource-model.js       # Analytical STFT & chain memory/latency/dependency model
├── ir/
│   ├── spectral-ir.js              # Backend-independent declarative Spectral IR (schemaVersion: 1)
│   ├── validator.js                # Strict IR validator (rejects temporal state & hardware-specific fields)
│   └── migrations.js               # Bidirectional adapters (legacy v1/v2 presets & runtime state <-> IR)
└── audio/
    ├── engine.js                   # Main-thread Web Audio controller (3-way sync, lifecycle, recovery)
    └── worklet/
        ├── protocol.js             # Worklet control message types & control-rate helpers
        ├── transitions.js          # Sample-clock anti-click state machine (FADE_OUT/APPLY/WARM_UP/FADE_IN)
        └── processor.js            # Real ES AudioWorkletProcessor importing SpectralProcessor directly
```

## 3. Single Shared STFT Cycle

Every audio block flows through one synchronized stereo WOLA STFT loop with zero per-module FFT/IFFT duplication:

```text
Input Ring (L/R) ──► Analysis Window ──► Forward Radix-2 FFT ──► Polar (mag/phase L/R)
Sidechain Ring (B) ─► Analysis Window ──► Forward Radix-2 FFT ──► Polar (scMag/scPhase, on-demand)
                                                                         │
                                                                         ▼
                                               [Precomputed Execution Plan: 11 Modular Effects]
                                               (Active -> mod.process(), Bypassed -> mod.processBypass())
                                                                         │
                                                                         ▼
Output Ring (L/R) ◄── Overlap-Add ◄── Synthesis Window ◄── Inverse FFT ◄── Cartesian (re/im L/R)
```

## 4. Real-Time & Memory Invariants

- **Zero heap allocations on the audio thread**: `processBlock()`, `processStereoStftFrame()`, and `AudioWorkletProcessor.process()` allocate zero objects, arrays, or closures.
- **Explicit state separation**: Every module separates `persistent` (cross-frame state), `scratch` (ephemeral intra-frame workspace), and `coefficients` (precomputed parameter LUTs).
- **Precomputed execution plan**: `SpectralProcessor._rebuildExecutionPlan()` builds a flat array of module entries on control-rate `chainOrder`/bypass updates so the frame loop executes with zero string lookups or map allocations.
- **No `Function.toString()` Blob hacks**: The AudioWorklet runtime imports the exact same modular ES files in Vite dev (`src/audio/worklet/processor.js`), in production builds (bundled standalone ESM asset `dist/assets/spectral-lab-worklet.js`), and in Node.js test harnesses (`createSpectralLabWorkletProcessorClass`).
