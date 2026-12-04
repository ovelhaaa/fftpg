# Spectral Granulator (`src/dsp/modules/granulator.js`)

## 1. Algorithm Summary

`Spectral Granulator` captures incoming STFT frames (from `moduleInput`, `inputA`, `inputB`, or `loopOut`) into an independent `SpectralTimeline` circular buffer and overlaps up to `maxVoices` independent spectral grains (`compact`: 4v / 0.5s mono `'magnitude'`, `standard`: 6v / 2.0s stereo `'magPhaseIf'`, `extended`: 8v / 4.0s stereo `'magPhaseIf'`).

## 2. Voice Lifecycle & Scheduling

- **Spawning**: Driven by continuous `density` (`0.5–30 grains/s`), Global Transport clock subdivision (`syncMode: 'sync'`, `syncDivision`), or manual/Trigger events (`requestGranulatorSpawn` / `granulatorSpawn`).
- **Voice Stealing**: Enforces bounded `O(V * K)` work with configurable `voiceSteal` policies: `oldest`, `quietest`, or `skip`.
- **Overwrite Detection**: Each grain tracks its timeline read position `sourcePosition + direction * ageFrames * playbackRate`. If the backing ring wraps past a voice, `TIMELINE_READ_OVERWRITTEN` terminates that voice cleanly and increments `overwrittenDropCount` instead of reading wrapped artifacts.

## 3. Per-Grain Spectral Shaping

- **Envelopes**: `hann`, `triangle`, `trapezoid`, `exp`, `revExp`, `gaussian`.
- **Frequency Pitch Shifting**: Fractional bin scaling `k * 2^(pitch / 12)` (per-grain pitch = `pitchSemitones ± pitchJitter`) with bin normalization.
- **Band Selection**: `full`, static `[freqMin, freqMax]` sub-band (`band`), or random spectral sub-band per grain (`randomBand`).
- **Phase Policy**: `source` (preserves stored frame phases), `propagate` (advances grain phases via `omegaInstant * rate * pitchRatio`), or `diffuse` (decorrelated randomized texture phases).
- **Determinism**: Uses an isolated `xorshift32` PRNG (`seed`) untouched when bypassed or by external modulation.
