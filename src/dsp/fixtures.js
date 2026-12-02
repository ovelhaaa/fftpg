/**
 * Deterministic Reference Audio Signal Fixtures for M1 DSP Regression & Qualification Testing.
 * Uses a fixed-seed Mulberry32 PRNG so every signal is bit-for-bit reproducible across runs.
 */

export const DEFAULT_PRNG_SEED = 0x5f3759df;

export function createSeededRng(seed = DEFAULT_PRNG_SEED) {
  let state = seed >>> 0;
  return function nextRandom() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Generates a deterministic stereo reference buffer pair { left, right, sidechain?, description, isStereo }.
 */
export function generateReferenceSignal(signalId, sampleRate = 48000, durationSec = 2.0, seed = DEFAULT_PRNG_SEED) {
  const numSamples = Math.max(256, Math.round(sampleRate * durationSec));
  const left = new Float32Array(numSamples);
  const right = new Float32Array(numSamples);
  const rng = createSeededRng(seed);
  const twoPi = 2 * Math.PI;

  switch (signalId) {
    case 'impulse': {
      // Single unit impulse at sample 256 so pre-ring / latency is clearly visible
      const pos = Math.min(256, numSamples - 1);
      left[pos] = 0.8;
      right[pos] = 0.8;
      return { id: signalId, left, right, isStereo: false, description: 'Impulso unitário (0.8) em n=256' };
    }

    case 'binAlignedSine': {
      // Bin 20 at N=2048 -> 20 * sr / 2048 (~468.75 Hz at 48k)
      const freq = (20 * sampleRate) / 2048;
      for (let i = 0; i < numSamples; i++) {
        const s = 0.5 * Math.sin((twoPi * freq * i) / sampleRate);
        left[i] = s;
        right[i] = s;
      }
      return { id: signalId, left, right, isStereo: false, description: `Seno alinhado ao bin 20 (${freq.toFixed(2)} Hz)` };
    }

    case 'binMisalignedSine': {
      // Bin 20.37 at N=2048 -> non-integer bin frequency for phase vocoder & leakage testing
      const freq = (20.37 * sampleRate) / 2048;
      for (let i = 0; i < numSamples; i++) {
        const s = 0.5 * Math.sin((twoPi * freq * i) / sampleRate);
        left[i] = s;
        right[i] = s;
      }
      return { id: signalId, left, right, isStereo: false, description: `Seno desalinhado de bin (${freq.toFixed(2)} Hz)` };
    }

    case 'multitone': {
      const freqs = [110, 220, 440, 880, 1760, 3520, 7040];
      const amps = [0.16, 0.14, 0.14, 0.11, 0.09, 0.07, 0.05];
      for (let i = 0; i < numSamples; i++) {
        let s = 0;
        for (let k = 0; k < freqs.length; k++) {
          s += amps[k] * Math.sin((twoPi * freqs[k] * i) / sampleRate + k * 0.43);
        }
        left[i] = s;
        right[i] = s;
      }
      return { id: signalId, left, right, isStereo: false, description: 'Multitom harmônico (110 Hz–7040 Hz)' };
    }

    case 'logSweep': {
      const f0 = 60;
      const f1 = Math.min(12000, sampleRate * 0.42);
      const T = numSamples / sampleRate;
      const k = Math.log(f1 / f0) / T;
      for (let i = 0; i < numSamples; i++) {
        const t = i / sampleRate;
        const phase = (twoPi * f0 / k) * (Math.exp(k * t) - 1);
        const env = Math.min(1, i / 256) * Math.min(1, (numSamples - 1 - i) / 256);
        const s = 0.45 * env * Math.sin(phase);
        left[i] = s;
        right[i] = s;
      }
      return { id: signalId, left, right, isStereo: false, description: 'Varredura logarítmica (60 Hz–12 kHz)' };
    }

    case 'whiteNoise': {
      for (let i = 0; i < numSamples; i++) {
        const s = (rng() * 2 - 1) * 0.35;
        left[i] = s;
        right[i] = s;
      }
      return { id: signalId, left, right, isStereo: false, description: 'Ruído branco determinístico (PRNG fixo)' };
    }

    case 'pinkNoise': {
      let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
      for (let i = 0; i < numSamples; i++) {
        const white = rng() * 2 - 1;
        b0 = 0.99886 * b0 + white * 0.0555179;
        b1 = 0.99332 * b1 + white * 0.0750759;
        b2 = 0.96900 * b2 + white * 0.1538520;
        b3 = 0.86650 * b3 + white * 0.3104856;
        b4 = 0.55000 * b4 + white * 0.5329522;
        b5 = -0.7616 * b5 - white * 0.0168980;
        const pink = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.055;
        b6 = white * 0.115926;
        const s = Math.max(-0.8, Math.min(0.8, pink));
        left[i] = s;
        right[i] = s;
      }
      return { id: signalId, left, right, isStereo: false, description: 'Ruído rosa determinístico (Paul Kellet)' };
    }

    case 'impulseTrain': {
      const period = Math.max(64, Math.round(sampleRate * 0.25));
      for (let i = 128; i < numSamples; i += period) {
        left[i] = 0.75;
        right[i] = 0.75;
      }
      return { id: signalId, left, right, isStereo: false, description: 'Trem de impulsos periódicos (4 Hz)' };
    }

    case 'syntheticPerc': {
      // Rhythmic kick + snare + hi-hat pattern for transient/vocoder/delay testing
      const stepSamples = Math.round(sampleRate * 0.125); // 120 BPM 16th notes
      for (let i = 0; i < numSamples; i++) {
        const step = Math.floor(i / stepSamples) % 16;
        const local = i % stepSamples;
        const t = local / sampleRate;
        let s = 0;

        // Kick on 0, 6, 8, 14
        if (step === 0 || step === 6 || step === 8 || step === 14) {
          const f = 52 + 110 * Math.exp(-t * 38);
          const env = Math.exp(-t * 14);
          s += 0.5 * env * Math.sin(twoPi * f * t);
        }
        // Snare on 4, 12
        if (step === 4 || step === 12) {
          const env = Math.exp(-t * 22);
          const noise = (rng() * 2 - 1) * 0.38;
          const body = 0.25 * Math.sin(twoPi * 195 * t);
          s += env * (noise + body);
        } else {
          // Consume rng consistently per sample
          rng();
        }
        // Hi-hat on even steps
        if (step % 2 === 0) {
          const env = Math.exp(-t * 65);
          const hNoise = (rng() * 2 - 1) - 0.5 * (rng() * 2 - 1);
          s += 0.18 * env * hNoise;
        }
        const clamped = Math.max(-0.82, Math.min(0.82, s));
        left[i] = clamped;
        right[i] = clamped;
      }
      return { id: signalId, left, right, isStereo: false, description: 'Percussão sintética com transientes (bumbo/caixa/chimbal)' };
    }

    case 'harmonicChords': {
      // Cm9 -> Abmaj7 rich polyphonic harmonic chord pad (band-limited additive saw approximation)
      const chords = [
        [130.81, 196.0, 233.08, 293.66, 311.13],
        [103.83, 155.56, 207.65, 246.94, 311.13],
      ];
      const half = Math.floor(numSamples / 2);
      for (let i = 0; i < numSamples; i++) {
        const chord = i < half ? chords[0] : chords[1];
        const localIdx = i < half ? i : i - half;
        const env = Math.min(1, localIdx / (sampleRate * 0.04)) * Math.min(1, (half - localIdx) / (sampleRate * 0.04));
        let sL = 0;
        let sR = 0;
        for (let n = 0; n < chord.length; n++) {
          const baseF = chord[n];
          const pan = (n / (chord.length - 1)) * 0.6 - 0.3;
          let voice = 0;
          for (let h = 1; h <= 6; h++) {
            voice += (1 / h) * Math.sin((twoPi * baseF * h * i) / sampleRate);
          }
          sL += voice * (0.5 - pan * 0.5);
          sR += voice * (0.5 + pan * 0.5);
        }
        left[i] = Math.max(-0.8, Math.min(0.8, sL * env * 0.14));
        right[i] = Math.max(-0.8, Math.min(0.8, sR * env * 0.14));
      }
      return { id: signalId, left, right, isStereo: true, description: 'Acordes harmônicos estéreo (Cm9 → Abmaj7)' };
    }

    case 'decorrelatedStereo': {
      // Independent PRNG streams + complementary spectral content in L and R
      const rngR = createSeededRng((seed ^ 0x9e3779b9) >>> 0);
      for (let i = 0; i < numSamples; i++) {
        const t = i / sampleRate;
        left[i] = 0.25 * Math.sin(twoPi * 330 * t) + 0.15 * Math.sin(twoPi * 1320 * t) + (rng() * 2 - 1) * 0.12;
        right[i] = 0.25 * Math.sin(twoPi * 495 * t) + 0.15 * Math.sin(twoPi * 1980 * t) + (rngR() * 2 - 1) * 0.12;
      }
      return { id: signalId, left, right, isStereo: true, description: 'Sinal estéreo descorrelacionado (L/R independentes)' };
    }

    case 'leftOnly': {
      for (let i = 0; i < numSamples; i++) {
        const t = i / sampleRate;
        left[i] = 0.35 * Math.sin(twoPi * 440 * t) + 0.2 * Math.sin(twoPi * 1320 * t);
        right[i] = 0;
      }
      return { id: signalId, left, right, isStereo: true, description: 'Estéreo apenas no canal Esquerdo (L ativo, R mudo)' };
    }

    case 'rightOnly': {
      for (let i = 0; i < numSamples; i++) {
        const t = i / sampleRate;
        left[i] = 0;
        right[i] = 0.35 * Math.sin(twoPi * 587.33 * t) + 0.2 * Math.sin(twoPi * 1762 * t);
      }
      return { id: signalId, left, right, isStereo: true, description: 'Estéreo apenas no canal Direito (L mudo, R ativo)' };
    }

    case 'sidechainCarrier': {
      // Rich harmonic sawtooth chord carrier with slow formant/amplitude movement for Vocoder testing
      const freqs = [130.81, 196.0, 261.63, 311.13];
      for (let i = 0; i < numSamples; i++) {
        const t = i / sampleRate;
        let s = 0;
        for (let f = 0; f < freqs.length; f++) {
          const ph = ((i * freqs[f]) / sampleRate) % 1;
          s += (2 * ph - 1) * 0.18;
        }
        const amp = 0.8 + 0.2 * Math.sin(twoPi * 1.2 * t);
        const val = Math.max(-0.8, Math.min(0.8, s * amp));
        left[i] = val;
        right[i] = val;
      }
      return { id: signalId, left, right, isStereo: false, description: 'Portadora harmônica Sidechain B (acorde sawtooth)' };
    }

    case 'sidechainModulator': {
      // Time-varying vocal-like sweeping formant modulator for Sidechain B (sidechainMod routing)
      for (let i = 0; i < numSamples; i++) {
        const t = i / sampleRate;
        const gate = 0.5 + 0.5 * Math.sin(twoPi * 2.5 * t);
        const f1 = 420 + 280 * Math.sin(twoPi * 0.75 * t);
        const f2 = 1400 + 600 * Math.cos(twoPi * 0.55 * t);
        const s = gate * (0.3 * Math.sin(twoPi * f1 * t) + 0.22 * Math.sin(twoPi * f2 * t));
        left[i] = s;
        right[i] = s;
      }
      return { id: signalId, left, right, isStereo: false, description: 'Modulador variante no tempo Sidechain B' };
    }

    default:
      throw new Error(`Unknown reference signal ID: ${signalId}`);
  }
}

export const ALL_REFERENCE_SIGNAL_IDS = [
  'impulse',
  'binAlignedSine',
  'binMisalignedSine',
  'multitone',
  'logSweep',
  'whiteNoise',
  'pinkNoise',
  'impulseTrain',
  'syntheticPerc',
  'harmonicChords',
  'decorrelatedStereo',
  'leftOnly',
  'rightOnly',
];
