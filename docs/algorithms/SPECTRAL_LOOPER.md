# Spectral Looper (`src/dsp/modules/looper.js`)

## 1. Finite State Machine & Quantized Control

`Spectral Looper` manages explicit states: `EMPTY`, `ARMED`, `RECORDING`, `PLAYING`, `STOPPED`, `OVERDUBBING`.

Commands (`record`, `play`, `stop`, `overdub`, `clear`, `restart`) can run `'immediate'` or quantize to Global Transport boundaries (`'subdivision'`, `'beat'`, `'bar'`). Recording lengths support `free`, `fixedSec` (`0.25–8.0 s`), and `musical` (`1beat`, `2beats`, `1bar`, `2bars`, `4bars` derived from `transport.bpm` as floating-point frame lengths `exactLoopFramesFloat`). If a musical/fixed length exceeds `timeline.maxFrames`, `capacityWarning` triggers explicitly without silent truncation.

## 2. Playback, Speed & Seam Crossfade

- **1× Unity Fidelity**: When `speed === 1.0`, `direction === 'forward'`, and `pitchMode !== 'diffuse'`, native STFT frame phases are reproduced faithfully without spurious phase smear.
- **Variable Speed & Direction**: Fractional timeline interpolation supports `0.25x–2.0x`, `forward`, `reverse`, and `pingPong` within sub-regions `[loopStart, loopEnd]`. Non-1× playback propagates phase continuously (`pitchMode: 'phasePropagate'`).
- **Seam Crossfade (`seamMs`)**: Near the loop boundary (`regEnd`), a dual-read raised-cosine window blends `distFromEnd` with the loop wrap start (`regStart`) to prevent spectral step clicks.

## 3. Overdub Modes & Interoperability

Overdub modifies existing timeline slots with feedback attenuation and bounded energy normalization across five modes: `replace`, `magMix`, `energy`, `complex`, and `max`.

Outputs:
- In-place main stereo frame mix (`dry` + `wet`).
- Explicit `outputDescriptor` exposed to downstream modules (`'loopOut'`) and snapshotted into `_prevLoopOutDesc` for upstream consumers.
- `captureLooperFrameToMemory(slotId)` exports the current looper frame into `SpectralMemoryBank` (`M1..M8`), and `exportLooperAsset()` / `importLooperAsset()` serialize complete portable loop timelines.
