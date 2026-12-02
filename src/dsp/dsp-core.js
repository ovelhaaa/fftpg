/**
 * Spectral Lab — Pure Vanilla JS Real-Time DSP Core (M1 Reliability Architecture)
 * Self-contained bundle factory so both unit tests and Blob AudioWorklet
 * execute the exact same minified-safe DSP code with zero external dependencies.
 * Strict zero heap allocations inside processBlock() / processStereoStftFrame() / processStftFrame().
 */

export function createDspBundle() {
  const TWO_PI = Math.PI * 2;
  const HALF_PI = Math.PI * 0.5;
  const QUARTER_PI = Math.PI * 0.25;
  const SQRT2 = Math.SQRT2;
  const NUM_BANDS = 64;
  const MIN_FREQ = 20;
  const MAX_FREQ = 20000;

  const VALID_MODULE_IDS = [
    'filter',
    'quantizer',
    'blur',
    'delay',
    'pitch',
    'tracer',
    'decimator',
    'phase',
    'pan',
    'warp',
    'vocoder',
  ];

  const STATEFUL_MODULE_IDS = [
    'blur',
    'delay',
    'pitch',
    'decimator',
    'pan',
    'warp',
    'vocoder',
  ];

  /**
   * Explicit DSP state lifecycle policies.
   * - RESET: implemented (clears/invalidates temporal DSP history deterministically).
   * - PRESERVE: implemented (retains temporal DSP history across ordinary edits).
   * - SPILLOVER: reserved / NOT YET IMPLEMENTED in M1/M1.1. Passing SPILLOVER
   *   records an invalidParamEvents diagnostic and falls back safely to RESET.
   */
  const STATE_POLICIES = Object.freeze({
    RESET: 'RESET',
    PRESERVE: 'PRESERVE',
    SPILLOVER: 'SPILLOVER',
  });

  const IMPLEMENTED_STATE_POLICIES = Object.freeze([
    STATE_POLICIES.RESET,
    STATE_POLICIES.PRESERVE,
  ]);

  const RESERVED_STATE_POLICIES = Object.freeze([
    STATE_POLICIES.SPILLOVER,
  ]);

  const DEFAULT_RNG_SEEDS = Object.freeze({
    shared: 0x13579bdf,
    blur: 0x13579bdf,
    phase: 0x2468ace1,
    vocoder: 0x9e3779b9,
  });

  const QUANTIZER_SCALES = {
    minorPentatonic: [0, 3, 5, 7, 10],
    majorPentatonic: [0, 2, 4, 7, 9],
    naturalMinor: [0, 2, 3, 5, 7, 8, 10],
    major: [0, 2, 4, 5, 7, 9, 11],
    dorian: [0, 2, 3, 5, 7, 9, 10],
    minor9: [0, 2, 3, 7, 10],
    wholeTone: [0, 2, 4, 6, 8, 10],
    fifthOctave: [0, 7],
  };

  /**
   * Single source of truth for DSP parameter allowlist, types, enums, and bounds (M1.7).
   * Shared by SpectralProcessor boundary validation, presets, and tests.
   */
  const PARAM_SPECS = Object.freeze({
    global: Object.freeze({
      fftSize: Object.freeze({ type: 'enum', values: [512, 1024, 2048, 4096], default: 2048 }),
      overlap: Object.freeze({ type: 'enum', values: [2, 4, 8], default: 4 }),
      windowType: Object.freeze({ type: 'enum', values: ['hann', 'blackman', 'rectangular'], default: 'hann' }),
      dryWet: Object.freeze({ type: 'number', min: 0, max: 1, default: 1.0 }),
    }),
    filter: Object.freeze({
      bypass: Object.freeze({ type: 'boolean', default: false }),
      curveDb: Object.freeze({ type: 'array', length: NUM_BANDS, min: -60, max: 6, default: 0 }),
    }),
    quantizer: Object.freeze({
      bypass: Object.freeze({ type: 'boolean', default: true }),
      root: Object.freeze({ type: 'int', min: 0, max: 11, default: 0 }),
      scale: Object.freeze({ type: 'enum', values: Object.keys(QUANTIZER_SCALES), default: 'minor9' }),
      depth: Object.freeze({ type: 'number', min: 0, max: 1, default: 0.85 }),
      sharpness: Object.freeze({ type: 'number', min: 0.1, max: 1.0, default: 0.65 }),
    }),
    blur: Object.freeze({
      bypass: Object.freeze({ type: 'boolean', default: true }),
      attack: Object.freeze({ type: 'number', min: 0, max: 3, default: 0.05 }),
      release: Object.freeze({ type: 'number', min: 0, max: 3, default: 0.35 }),
      freeze: Object.freeze({ type: 'boolean', default: false }),
      phaseMode: Object.freeze({ type: 'enum', values: ['random', 'propagate'], default: 'random' }),
    }),
    delay: Object.freeze({
      bypass: Object.freeze({ type: 'boolean', default: true }),
      curve: Object.freeze({ type: 'array', length: NUM_BANDS, min: 0, max: 1, default: 0.25 }),
      feedback: Object.freeze({ type: 'number', min: 0, max: 0.92, default: 0.45 }),
      spread: Object.freeze({ type: 'number', min: -1, max: 1, default: 0.0 }),
      mix: Object.freeze({ type: 'number', min: 0, max: 1, default: 0.6 }),
    }),
    pitch: Object.freeze({
      bypass: Object.freeze({ type: 'boolean', default: true }),
      pitchSemitones: Object.freeze({ type: 'number', min: -12, max: 12, default: 0 }),
      freqShiftHz: Object.freeze({ type: 'number', min: -500, max: 500, default: 0 }),
      phaseLock: Object.freeze({ type: 'boolean', default: true }),
    }),
    tracer: Object.freeze({
      bypass: Object.freeze({ type: 'boolean', default: true }),
      topN: Object.freeze({ type: 'int', min: 1, max: 128, default: 24 }),
      invert: Object.freeze({ type: 'boolean', default: false }),
      contrast: Object.freeze({ type: 'number', min: -1, max: 1, default: 0.0 }),
    }),
    decimator: Object.freeze({
      bypass: Object.freeze({ type: 'boolean', default: true }),
      gateThresh: Object.freeze({ type: 'number', min: 0, max: 1, default: 0.0 }),
      gateSmooth: Object.freeze({ type: 'number', min: 0, max: 1, default: 0.5 }),
      binGroup: Object.freeze({ type: 'int', min: 1, max: 16, default: 1 }),
      frameHold: Object.freeze({ type: 'int', min: 1, max: 32, default: 1 }),
    }),
    phase: Object.freeze({
      bypass: Object.freeze({ type: 'boolean', default: true }),
      jitter: Object.freeze({ type: 'number', min: 0, max: 1, default: 0.0 }),
      crush: Object.freeze({ type: 'int', min: 0, max: 16, default: 0 }),
      zeroPhase: Object.freeze({ type: 'boolean', default: false }),
    }),
    pan: Object.freeze({
      bypass: Object.freeze({ type: 'boolean', default: true }),
      mode: Object.freeze({ type: 'enum', values: ['curve', 'alternate', 'drift'], default: 'curve' }),
      width: Object.freeze({ type: 'number', min: 0, max: 1, default: 0.85 }),
      rate: Object.freeze({ type: 'number', min: 0.05, max: 2.0, default: 0.25 }),
      curvePan: Object.freeze({ type: 'array', length: NUM_BANDS, min: -1, max: 1, default: 0 }),
    }),
    warp: Object.freeze({
      bypass: Object.freeze({ type: 'boolean', default: true }),
      mode: Object.freeze({ type: 'enum', values: ['stretch', 'wave', 'mirror'], default: 'stretch' }),
      amount: Object.freeze({ type: 'number', min: -1, max: 1, default: 0.0 }),
      pivotHz: Object.freeze({ type: 'number', min: 80, max: 4000, default: 440 }),
      lfoRate: Object.freeze({ type: 'number', min: 0, max: 2.0, default: 0.0 }),
      mix: Object.freeze({ type: 'number', min: 0, max: 1, default: 1.0 }),
      phaseMode: Object.freeze({ type: 'enum', values: ['vocoder', 'raw'], default: 'vocoder' }),
    }),
    vocoder: Object.freeze({
      bypass: Object.freeze({ type: 'boolean', default: true }),
      mode: Object.freeze({ type: 'enum', values: ['classic', 'raw', 'phaseSwap'], default: 'classic' }),
      routing: Object.freeze({ type: 'enum', values: ['mainMod', 'sidechainMod'], default: 'mainMod' }),
      bands: Object.freeze({ type: 'enum', values: [8, 16, 24, 32, 48], default: 24 }),
      formantShift: Object.freeze({ type: 'number', min: -12, max: 12, default: 0.0 }),
      release: Object.freeze({ type: 'number', min: 0.005, max: 0.5, default: 0.035 }),
      sibilance: Object.freeze({ type: 'number', min: 0, max: 1, default: 0.4 }),
      mix: Object.freeze({ type: 'number', min: 0, max: 1, default: 1.0 }),
    }),
  });

  function wrapPhase(p) {
    if (!Number.isFinite(p)) return 0;
    let x = p;
    if (x > Math.PI || x <= -Math.PI) {
      x = x - TWO_PI * Math.round(x / TWO_PI);
    }
    return x;
  }

  /**
   * C1-continuous, strictly monotonic radial spectral magnitude soft-limiter (M1.5).
   * - Linear unity (f(m) = m, f'(m) = 1) for 0 <= m <= knee.
   * - Smooth hyperbolic saturation f(m) = knee + (ceiling - knee) * tanh((m - knee) / (ceiling - knee))
   *   for m > knee, preserving f(knee) = knee and f'(knee+) = f'(knee-) = 1.
   * - Strictly bounded < ceiling for all finite inputs; returns 0 for <= 0 or non-finite inputs.
   */
  function softLimitMagnitude(magnitude, knee, ceiling) {
    if (!Number.isFinite(magnitude) || magnitude <= 0) return 0;
    if (!Number.isFinite(knee) || !Number.isFinite(ceiling) || ceiling <= 0) return 0;
    const safeKnee = knee < 0 ? 0 : knee >= ceiling ? ceiling * 0.85 : knee;
    if (magnitude <= safeKnee) return magnitude;
    const headroom = ceiling - safeKnee;
    if (headroom <= 1e-12) return safeKnee;
    const limited = safeKnee + headroom * Math.tanh((magnitude - safeKnee) / headroom);
    // Guard IEEE-754 float saturation where tanh(x >= 19) rounds to exactly 1.0
    const strictMax = ceiling - headroom * 1e-7;
    return limited < strictMax ? limited : strictMax;
  }

  function softClip(x) {
    if (!Number.isFinite(x)) return 0;
    const knee = 0.85;
    const ceiling = 0.995;
    const headroom = ceiling - knee;
    if (x > knee) {
      return knee + headroom * Math.tanh((x - knee) / headroom);
    }
    if (x < -knee) {
      return -knee + headroom * Math.tanh((x + knee) / headroom);
    }
    return x;
  }

  function clamp(v, min, max) {
    return v < min ? min : v > max ? max : v;
  }

  /**
   * In-place Radix-2 Cooley-Tukey FFT & IFFT operating strictly on Float32Array.
   * Zero heap allocations during forward() / inverse().
   */
  class Radix2FFT {
    constructor(size) {
      if ((size & (size - 1)) !== 0 || size < 2) {
        throw new Error('FFT size must be a power of 2 >= 2');
      }
      this.size = size;
      this.half = size >> 1;
      this.invSize = 1 / size;
      this.bits = Math.round(Math.log2(size));

      this.bitRev = new Uint32Array(size);
      for (let i = 0; i < size; i++) {
        let rev = 0;
        let x = i;
        for (let b = 0; b < this.bits; b++) {
          rev = (rev << 1) | (x & 1);
          x >>= 1;
        }
        this.bitRev[i] = rev;
      }

      this.cosTable = new Float32Array(this.half);
      this.sinTable = new Float32Array(this.half);
      for (let k = 0; k < this.half; k++) {
        const angle = (TWO_PI * k) / size;
        this.cosTable[k] = Math.cos(angle);
        this.sinTable[k] = Math.sin(angle);
      }
    }

    forward(re, im) {
      const n = this.size;
      const bitRev = this.bitRev;
      const cosTable = this.cosTable;
      const sinTable = this.sinTable;

      for (let i = 0; i < n; i++) {
        const j = bitRev[i];
        if (j > i) {
          let tmp = re[i];
          re[i] = re[j];
          re[j] = tmp;
          tmp = im[i];
          im[i] = im[j];
          im[j] = tmp;
        }
      }

      for (let len = 2; len <= n; len <<= 1) {
        const halfLen = len >> 1;
        const step = n / len;
        for (let i = 0; i < n; i += len) {
          let tableIdx = 0;
          for (let j = 0; j < halfLen; j++) {
            const c = cosTable[tableIdx];
            const s = -sinTable[tableIdx];
            tableIdx += step;

            const idx1 = i + j;
            const idx2 = idx1 + halfLen;
            const r2 = re[idx2];
            const i2 = im[idx2];
            const tRe = r2 * c - i2 * s;
            const tIm = r2 * s + i2 * c;

            re[idx2] = re[idx1] - tRe;
            im[idx2] = im[idx1] - tIm;
            re[idx1] += tRe;
            im[idx1] += tIm;
          }
        }
      }
    }

    inverse(re, im) {
      const n = this.size;
      const bitRev = this.bitRev;
      const cosTable = this.cosTable;
      const sinTable = this.sinTable;
      const invN = this.invSize;

      for (let i = 0; i < n; i++) {
        const j = bitRev[i];
        if (j > i) {
          let tmp = re[i];
          re[i] = re[j];
          re[j] = tmp;
          tmp = im[i];
          im[i] = im[j];
          im[j] = tmp;
        }
      }

      for (let len = 2; len <= n; len <<= 1) {
        const halfLen = len >> 1;
        const step = n / len;
        for (let i = 0; i < n; i += len) {
          let tableIdx = 0;
          for (let j = 0; j < halfLen; j++) {
            const c = cosTable[tableIdx];
            const s = sinTable[tableIdx];
            tableIdx += step;

            const idx1 = i + j;
            const idx2 = idx1 + halfLen;
            const r2 = re[idx2];
            const i2 = im[idx2];
            const tRe = r2 * c - i2 * s;
            const tIm = r2 * s + i2 * c;

            re[idx2] = re[idx1] - tRe;
            im[idx2] = im[idx1] - tIm;
            re[idx1] += tRe;
            im[idx1] += tIm;
          }
        }
      }

      for (let i = 0; i < n; i++) {
        re[i] *= invN;
        im[i] *= invN;
      }
    }
  }

  /**
   * Builds analysis and COLA-normalized synthesis windows so that
   * sum_{k=0..overlap-1} winA[(n + k*hop) % N] * winS[(n + k*hop) % N] === 1.0
   * identically for every sample n across Hann, Blackman, and Rectangular windows.
   */
  function createWindowPair(fftSize, overlap, windowType) {
    const winA = new Float32Array(fftSize);
    const winS = new Float32Array(fftSize);
    const hopSize = fftSize / overlap;

    for (let n = 0; n < fftSize; n++) {
      const phase = (TWO_PI * (n + 0.5)) / fftSize;
      let w = 1.0;
      if (windowType === 'hann') {
        w = 0.5 * (1.0 - Math.cos(phase));
      } else if (windowType === 'blackman') {
        w = 0.42 - 0.5 * Math.cos(phase) + 0.08 * Math.cos(2.0 * phase);
        if (w < 1e-6) w = 1e-6;
      } else {
        w = 1.0;
      }
      winA[n] = w;
      winS[n] = w;
    }

    const colaDenom = new Float32Array(hopSize);
    for (let p = 0; p < hopSize; p++) {
      let sum = 0;
      for (let k = 0; k < overlap; k++) {
        const idx = p + k * hopSize;
        sum += winA[idx] * winS[idx];
      }
      colaDenom[p] = sum > 1e-9 ? sum : 1.0;
    }

    for (let n = 0; n < fftSize; n++) {
      winS[n] = winS[n] / colaDenom[n % hopSize];
    }

    let sumWinA = 0;
    for (let n = 0; n < fftSize; n++) sumWinA += winA[n];
    const coherentGain = sumWinA / fftSize;

    return { winA, winS, coherentGain };
  }

  /**
   * Maps each FFT bin (0 .. fftSize/2) to the 64 logarithmic bands (20 Hz - 20 kHz).
   */
  function buildLogBandMap(fftSize, sampleRate, numBands = NUM_BANDS) {
    const numBins = (fftSize >> 1) + 1;
    const binBandLow = new Int32Array(numBins);
    const binBandHigh = new Int32Array(numBins);
    const binBandFrac = new Float32Array(numBins);

    const logMin = Math.log10(MIN_FREQ);
    const logMax = Math.log10(MAX_FREQ);
    const logSpan = logMax - logMin;
    const binHz = sampleRate / fftSize;

    for (let k = 0; k < numBins; k++) {
      const freq = Math.max(MIN_FREQ, Math.min(MAX_FREQ, k * binHz));
      const pos = ((Math.log10(freq) - logMin) / logSpan) * (numBands - 1);
      const lo = clamp(Math.floor(pos), 0, numBands - 1);
      const hi = clamp(lo + 1, 0, numBands - 1);
      binBandLow[k] = lo;
      binBandHigh[k] = hi;
      binBandFrac[k] = pos - lo;
    }

    return { binBandLow, binBandHigh, binBandFrac };
  }

  /**
   * Core Synchronized Stereo STFT + 11-Module Reorderable Spectral Processor (with Dual-Input Sidechain).
   * Zero heap allocations inside processBlock() / processStereoStftFrame() / processStftFrame().
   */
  class SpectralProcessor {
    constructor(sampleRate = 48000, initialConfig = {}) {
      this.sampleRate = Number.isFinite(sampleRate) && sampleRate >= 8000 ? sampleRate : 48000;
      this.maxChannels = 2;

      // Low-cost runtime reliability diagnostic counters (M1.5)
      this.diagnostics = {
        nonFiniteInputs: 0,
        nonFiniteSpectral: 0,
        nonFiniteOutputs: 0,
        spectralLimitingEvents: 0,
        outputClippingEvents: 0,
        invalidParamEvents: 0,
        stateResets: 0,
      };

      // Global STFT settings
      this.fftSize = PARAM_SPECS.global.fftSize.values.includes(initialConfig.fftSize)
        ? initialConfig.fftSize
        : 2048;
      this.overlap = PARAM_SPECS.global.overlap.values.includes(initialConfig.overlap)
        ? initialConfig.overlap
        : 4;
      this.windowType = PARAM_SPECS.global.windowType.values.includes(initialConfig.windowType)
        ? initialConfig.windowType
        : 'hann';

      const initDryWet =
        initialConfig.dryWet !== undefined && Number.isFinite(Number(initialConfig.dryWet))
          ? clamp(Number(initialConfig.dryWet), 0, 1)
          : 1.0;
      this._dryWetTarget = initDryWet;
      this.dryWetCurrent = initDryWet;
      this.dryWetSampleAlpha = Math.exp(-1 / (this.sampleRate * 0.01)); // 10 ms time constant

      // Output protection toggle (M1.10): enabled by default in app, disableable in test harness
      this.masterLimiterEnabled =
        initialConfig.masterLimiterEnabled !== undefined
          ? Boolean(initialConfig.masterLimiterEnabled)
          : true;

      // Smoothing control flag (M1.6)
      this.paramSmoothingEnabled =
        initialConfig.paramSmoothingEnabled !== undefined
          ? Boolean(initialConfig.paramSmoothingEnabled)
          : true;
      this._inStftLoop = false;

      // Shared synchronized stereo STFT sample/frame clock (M1.2 / M1.3)
      this.writePos = 0;
      this.hopCounter = 0;
      this.frameIndex = 0;
      this.scFrameIndex = -1;
      this.scConnected = false;

      // Module execution order (11 modules, deduplicated)
      this.chainOrder = VALID_MODULE_IDS.slice();
      if (Array.isArray(initialConfig.chainOrder)) {
        this.setChainOrder(initialConfig.chainOrder, { skipReset: true });
      }

      // Module parameters
      this.params = {
        filter: {
          bypass: false,
          curveDb: new Float32Array(NUM_BANDS),
        },
        quantizer: {
          bypass: true,
          root: 0,
          scale: 'minor9',
          depth: 0.85,
          sharpness: 0.65,
        },
        blur: {
          bypass: true,
          attack: 0.05,
          release: 0.35,
          freeze: false,
          phaseMode: 'random',
        },
        delay: {
          bypass: true,
          curve: new Float32Array(NUM_BANDS),
          feedback: 0.45,
          spread: 0.0,
          mix: 0.6,
        },
        pitch: {
          bypass: true,
          pitchSemitones: 0,
          freqShiftHz: 0,
          phaseLock: true,
        },
        tracer: {
          bypass: true,
          topN: 24,
          invert: false,
          contrast: 0.0,
        },
        decimator: {
          bypass: true,
          gateThresh: 0.0,
          gateSmooth: 0.5,
          binGroup: 1,
          frameHold: 1,
        },
        phase: {
          bypass: true,
          jitter: 0.0,
          crush: 0,
          zeroPhase: false,
        },
        pan: {
          bypass: true,
          mode: 'curve',
          width: 0.85,
          rate: 0.25,
          curvePan: new Float32Array(NUM_BANDS),
        },
        warp: {
          bypass: true,
          mode: 'stretch',
          amount: 0.0,
          pivotHz: 440,
          lfoRate: 0.0,
          mix: 1.0,
          phaseMode: 'vocoder',
        },
        vocoder: {
          bypass: true,
          mode: 'classic',
          routing: 'mainMod',
          bands: 24,
          formantShift: 0.0,
          release: 0.035,
          sibilance: 0.4,
          mix: 1.0,
        },
      };

      for (let b = 0; b < NUM_BANDS; b++) {
        this.params.delay.curve[b] = 0.25;
      }

      // Smoothed frame-level scalar parameters (M1.6)
      this.smoothedDelayFeedback = this.params.delay.feedback;
      this.smoothedDelayMix = this.params.delay.mix;
      this.smoothedPitchSemitones = this.params.pitch.pitchSemitones;
      this.smoothedFreqShiftHz = this.params.pitch.freqShiftHz;
      this.smoothedWarpAmount = this.params.warp.amount;
      this.smoothedVocoderMix = this.params.vocoder.mix;

      // Fast deterministic independent xorshift32 PRNG streams (zero allocations, M1.1 Sec 10)
      this.rngState = DEFAULT_RNG_SEEDS.shared;
      this.rngBlur = DEFAULT_RNG_SEEDS.blur;
      this.rngPhase = DEFAULT_RNG_SEEDS.phase;
      this.rngVocoder = DEFAULT_RNG_SEEDS.vocoder;

      // Shared LFO phases (advanced once per synchronized stereo STFT frame)
      this.panDriftPhase = 0;
      this.warpLfoPhase = 0;

      // Telemetry / visualizer throttle
      this.visIntervalSamples = Math.max(128, Math.floor(this.sampleRate / 30));
      this.visSampleCounter = 0;
      this.visPending = false;
      this.peakIn = 0;
      this.peakOut = 0;
      this.peakSc = 0;

      this.configure(this.fftSize, this.overlap, this.windowType);
    }

    get dryWet() {
      return this._dryWetTarget;
    }

    set dryWet(value) {
      this.setDryWet(value);
    }

    setDryWet(value, snap = false) {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        this.diagnostics.invalidParamEvents++;
        return false;
      }
      const clamped = clamp(value, 0, 1);
      if (clamped !== value) {
        this.diagnostics.invalidParamEvents++;
      }
      this._dryWetTarget = clamped;
      if (snap || this.frameIndex === 0 || !this.paramSmoothingEnabled) {
        this.dryWetCurrent = clamped;
      }
      return true;
    }

    setMasterLimiterEnabled(enabled) {
      this.masterLimiterEnabled = Boolean(enabled);
    }

    getDiagnostics() {
      return {
        nonFiniteInputs: this.diagnostics.nonFiniteInputs,
        nonFiniteSpectral: this.diagnostics.nonFiniteSpectral,
        nonFiniteOutputs: this.diagnostics.nonFiniteOutputs,
        spectralLimitingEvents: this.diagnostics.spectralLimitingEvents,
        outputClippingEvents: this.diagnostics.outputClippingEvents,
        invalidParamEvents: this.diagnostics.invalidParamEvents,
        stateResets: this.diagnostics.stateResets,
        frameIndex: this.frameIndex,
        scFrameIndex: this.scFrameIndex,
        scConnected: this.scConnected,
      };
    }

    resetDiagnostics() {
      this.diagnostics.nonFiniteInputs = 0;
      this.diagnostics.nonFiniteSpectral = 0;
      this.diagnostics.nonFiniteOutputs = 0;
      this.diagnostics.spectralLimitingEvents = 0;
      this.diagnostics.outputClippingEvents = 0;
      this.diagnostics.invalidParamEvents = 0;
      this.diagnostics.stateResets = 0;
    }

    _stepRng(state) {
      let x = state | 0;
      x ^= x << 13;
      x ^= x >>> 17;
      x ^= x << 5;
      return x;
    }

    nextRandom() {
      const x = this._stepRng(this.rngState);
      this.rngState = x;
      return (x >>> 0) / 4294967296;
    }

    nextRandomBlur() {
      const x = this._stepRng(this.rngBlur);
      this.rngBlur = x;
      return (x >>> 0) / 4294967296;
    }

    nextRandomPhase() {
      const x = this._stepRng(this.rngPhase);
      this.rngPhase = x;
      return (x >>> 0) / 4294967296;
    }

    nextRandomVocoder() {
      const x = this._stepRng(this.rngVocoder);
      this.rngVocoder = x;
      return (x >>> 0) / 4294967296;
    }

    resetPrngStates() {
      this.rngState = DEFAULT_RNG_SEEDS.shared;
      this.rngBlur = DEFAULT_RNG_SEEDS.blur;
      this.rngPhase = DEFAULT_RNG_SEEDS.phase;
      this.rngVocoder = DEFAULT_RNG_SEEDS.vocoder;
    }

    configure(fftSize, overlap, windowType) {
      const validFft = PARAM_SPECS.global.fftSize.values.includes(fftSize) ? fftSize : 2048;
      const validOverlap = PARAM_SPECS.global.overlap.values.includes(overlap) ? overlap : 4;
      const validWindow = PARAM_SPECS.global.windowType.values.includes(windowType)
        ? windowType
        : 'hann';

      if (fftSize !== undefined && !PARAM_SPECS.global.fftSize.values.includes(fftSize)) {
        this.diagnostics.invalidParamEvents++;
      }
      if (overlap !== undefined && !PARAM_SPECS.global.overlap.values.includes(overlap)) {
        this.diagnostics.invalidParamEvents++;
      }
      if (windowType !== undefined && !PARAM_SPECS.global.windowType.values.includes(windowType)) {
        this.diagnostics.invalidParamEvents++;
      }

      this.fftSize = validFft;
      this.overlap = validOverlap;
      this.windowType = validWindow;
      this.hopSize = validFft / validOverlap;
      this.numBins = (validFft >> 1) + 1;
      this.latencySamples = validFft - 1;

      // Time-constant smoothing coefficients based on hop duration in seconds (M1.6)
      const hopSec = this.hopSize / this.sampleRate;
      this.frameSmoothAlpha = Math.exp(-hopSec / 0.018); // 18 ms for scalar params & filter
      this.panSmoothAlpha = Math.exp(-hopSec / 0.025); // 25 ms for Spectral Pan angles

      this.fft = new Radix2FFT(validFft);
      const { winA, winS, coherentGain } = createWindowPair(validFft, validOverlap, validWindow);
      this.winA = winA;
      this.winS = winS;
      this.coherentGain = coherentGain;

      // Ring buffers: size = 2 * N (always power of 2)
      this.ringSize = validFft * 2;
      this.ringMask = this.ringSize - 1;

      // Reset synchronized STFT clock & deterministic PRNG streams
      this.writePos = 0;
      this.hopCounter = 0;
      this.frameIndex = 0;
      this.scFrameIndex = -1;
      this.panDriftPhase = 0;
      this.warpLfoPhase = 0;
      this.resetPrngStates();

      // Band mapping
      const map = buildLogBandMap(validFft, this.sampleRate, NUM_BANDS);
      this.binBandLow = map.binBandLow;
      this.binBandHigh = map.binBandHigh;
      this.binBandFrac = map.binBandFrac;

      // Filter linear gain per bin (target + smoothed)
      this.binFilterGain = new Float32Array(this.numBins);
      this.binFilterGainCurrent = new Float32Array(this.numBins);
      this.updateFilterGains();
      this.binFilterGainCurrent.set(this.binFilterGain);

      // Spectral Quantizer gain lookup table per bin
      this.binQuantizerGain = new Float32Array(this.numBins);
      this.updateQuantizerGains();

      // Spectral Pan lookup tables per bin (pre-allocated)
      this.binPanAngle = new Float32Array(this.numBins);
      this.binDriftOffset = new Float32Array(this.numBins);
      for (let k = 0; k < this.numBins; k++) {
        const bandPos = (this.binBandLow[k] + this.binBandFrac[k]) / (NUM_BANDS - 1);
        this.binDriftOffset[k] = bandPos * TWO_PI * 2.0;
      }
      this.updatePanAngles();

      // Delay time per bin (in frames, up to 2.0 seconds)
      this.maxDelayFrames = Math.max(8, Math.ceil((2.0 * this.sampleRate) / this.hopSize) + 2);
      this.binDelayFrames = new Int32Array(this.numBins);
      this.updateDelayBins();

      // Expected phase advance per hop for Phase Vocoder
      this.omega = new Float32Array(this.numBins);
      for (let k = 0; k < this.numBins; k++) {
        this.omega[k] = (TWO_PI * k * this.hopSize) / validFft;
      }

      // Per-channel state (strictly pre-allocated for L and R)
      this.channels = [];
      for (let ch = 0; ch < this.maxChannels; ch++) {
        const panSmoothedAngle = new Float32Array(this.numBins);
        panSmoothedAngle.fill(QUARTER_PI);

        const decimatorGateEnv = new Float32Array(this.numBins);
        decimatorGateEnv.fill(1.0);

        this.channels.push({
          inputRing: new Float32Array(this.ringSize),
          outputRing: new Float32Array(this.ringSize),
          dryDelayRing: new Float32Array(this.ringSize),
          writePos: 0,
          hopCounter: 0,

          // Per-channel spectral frame buffers (allows lockstep stereo module execution)
          mag: new Float32Array(this.numBins),
          phase: new Float32Array(this.numBins),

          // Blur & Freeze state
          envMag: new Float32Array(this.numBins),
          frozenMag: new Float32Array(this.numBins),
          frozenPhase: new Float32Array(this.numBins),
          frozenPhaseDelta: new Float32Array(this.numBins),
          prevBlurPhase: new Float32Array(this.numBins),
          hasPrevBlurPhase: false,
          wasFrozen: false,
          freezeMix: 0,

          // Spectral Delay circular frame buffer + O(1) logical epoch table (M1.4)
          delayReBuf: new Float32Array(this.maxDelayFrames * this.numBins),
          delayImBuf: new Float32Array(this.maxDelayFrames * this.numBins),
          delaySlotEpoch: new Uint32Array(this.maxDelayFrames),
          delayEpoch: 1,
          delayWriteFrame: 0,

          // Phase Vocoder state + cold-start / mode-toggle continuity guards (M1.6)
          prevInPhase: new Float32Array(this.numBins),
          synthPhase: new Float32Array(this.numBins),
          hasPrevPitchPhase: false,
          lastPitchPhaseLock: this.params.pitch.phaseLock,

          // Gate & Decimator state
          decimatorHoldMag: new Float32Array(this.numBins),
          decimatorGateEnv,
          decimatorCounter: 0,

          // Spectral Pan temporal angle smoothing
          panSmoothedAngle,

          // Spectral Stretch & Warp per-channel state + cold-start guard (M1.6)
          warpPrevInPhase: new Float32Array(this.numBins),
          warpSynthPhase: new Float32Array(this.numBins),
          hasPrevWarpPhase: false,
          warpLfoPhase: 0,
        });
      }

      // Shared scratch buffers (zero alloc per frame)
      this.fftRe = new Float32Array(validFft);
      this.fftIm = new Float32Array(validFft);
      // Keep legacy single-channel mag/phase aliases pointing to ch0 for direct test inspection
      this.mag = this.channels[0].mag;
      this.phase = this.channels[0].phase;

      // Phase vocoder scratch buffers (zero alloc per frame)
      this.pvTrueFreq = new Float32Array(this.numBins);
      this.pvInPhaseCopy = new Float32Array(this.numBins);
      this.pvInMagCopy = new Float32Array(this.numBins);
      this.pvOutRe = new Float32Array(this.numBins);
      this.pvOutIm = new Float32Array(this.numBins);
      this.pvPeakList = new Int32Array(this.numBins);
      this.pvPeakAdvanced = new Uint8Array(this.numBins);

      // Spectral Stretch & Warp shared scratch buffers (zero alloc per frame)
      this.warpTrueFreq = new Float32Array(this.numBins);
      this.warpOutMag = new Float32Array(this.numBins);
      this.warpOutPhase = new Float32Array(this.numBins);
      this.warpInMagCopy = new Float32Array(this.numBins);
      this.warpInPhaseCopy = new Float32Array(this.numBins);

      // Dual-Input Sidechain B mono analysis buffers (zero alloc per frame)
      this.scInputRing = new Float32Array(this.ringSize);
      this.scFftRe = new Float32Array(validFft);
      this.scFftIm = new Float32Array(validFft);
      this.scMag = new Float32Array(this.numBins);
      this.scPhase = new Float32Array(this.numBins);

      // Vocoder & Cross-Synthesis pre-allocated buffers (zero alloc per frame)
      this.vocBandRaw = new Float32Array(64);
      this.vocBandEnv = new Float32Array(64);
      this.vocBandBinCount = new Int32Array(64);
      this.vocBinToBand = new Int32Array(this.numBins);
      this.vocBinPos = new Float32Array(this.numBins);
      this.vocCarrierTilt = new Float32Array(this.numBins);
      this.vocOutMag = new Float32Array(this.numBins);
      this.vocOutPhase = new Float32Array(this.numBins);
      this.vocInMagCopy = new Float32Array(this.numBins);
      this.vocInPhaseCopy = new Float32Array(this.numBins);
      this.vocInMagCopyR = new Float32Array(this.numBins);
      this.vocInPhaseCopyR = new Float32Array(this.numBins);
      this.vocSibGain = 0;

      // Soft +3 dB/octave carrier pre-emphasis table anchored at 300 Hz
      const binHz = this.sampleRate / validFft;
      this.vocCarrierTilt[0] = 0.7;
      for (let k = 1; k < this.numBins; k++) {
        const freq = k * binHz;
        const tilt = Math.pow(Math.max(80, freq) / 300, 0.5);
        this.vocCarrierTilt[k] = clamp(tilt, 0.55, 4.0);
      }
      this.vocHfStartBin = clamp(Math.round(3200 / binHz), 1, this.numBins - 2);
      this.vocSibStartBin = clamp(Math.round(3000 / binHz), 1, this.numBins - 2);

      // Tracer Top-N scratch buffers (min-heap up to 128)
      this.heapMag = new Float32Array(130);
      this.heapIdx = new Int32Array(130);
      this.keepMask = new Uint8Array(this.numBins);

      // Visualization buffers (latest frame Pre-FX and Post-FX in linear magnitude)
      this.visPre = new Float32Array(this.numBins);
      this.visPost = new Float32Array(this.numBins);
      this.visPreAccum = new Float32Array(this.numBins);
      this.visPostAccum = new Float32Array(this.numBins);
      this.visAccumCount = 0;
      this.visSampleCounter = 0;
      this.visPending = false;
      this.peakIn = 0;
      this.peakOut = 0;
      this.peakSc = 0;

      this.updateBlurCoeffs();
      this.updateVocoderBandMap();
      this.updateVocoderCoeffs();
      this.snapSmoothers();
    }

    snapSmoothers() {
      this.dryWetCurrent = this._dryWetTarget;
      if (this.binFilterGainCurrent && this.binFilterGain) {
        this.binFilterGainCurrent.set(this.binFilterGain);
      }
      this.smoothedDelayFeedback = this.params.delay.feedback;
      this.smoothedDelayMix = this.params.delay.mix;
      this.smoothedPitchSemitones = this.params.pitch.pitchSemitones;
      this.smoothedFreqShiftHz = this.params.pitch.freqShiftHz;
      this.smoothedWarpAmount = this.params.warp.amount;
      this.smoothedVocoderMix = this.params.vocoder.mix;
      if (this.channels && this.binPanAngle) {
        for (let c = 0; c < this.channels.length; c++) {
          this.channels[c].panSmoothedAngle.set(this.binPanAngle);
        }
      }
    }

    stepFrameSmoothers() {
      if (!this.paramSmoothingEnabled || this.frameIndex <= 1) {
        this.binFilterGainCurrent.set(this.binFilterGain);
        this.smoothedDelayFeedback = this.params.delay.feedback;
        this.smoothedDelayMix = this.params.delay.mix;
        this.smoothedPitchSemitones = this.params.pitch.pitchSemitones;
        this.smoothedFreqShiftHz = this.params.pitch.freqShiftHz;
        this.smoothedWarpAmount = this.params.warp.amount;
        this.smoothedVocoderMix = this.params.vocoder.mix;
        return;
      }

      const a = this.frameSmoothAlpha;
      const b = 1 - a;

      if (!this.params.filter.bypass) {
        const cur = this.binFilterGainCurrent;
        const tgt = this.binFilterGain;
        const n = this.numBins;
        for (let k = 0; k < n; k++) {
          cur[k] = cur[k] * a + tgt[k] * b;
        }
      } else {
        this.binFilterGainCurrent.set(this.binFilterGain);
      }

      this.smoothedDelayFeedback = this.smoothedDelayFeedback * a + this.params.delay.feedback * b;
      this.smoothedDelayMix = this.smoothedDelayMix * a + this.params.delay.mix * b;
      this.smoothedPitchSemitones = this.smoothedPitchSemitones * a + this.params.pitch.pitchSemitones * b;
      this.smoothedFreqShiftHz = this.smoothedFreqShiftHz * a + this.params.pitch.freqShiftHz * b;
      this.smoothedWarpAmount = this.smoothedWarpAmount * a + this.params.warp.amount * b;
      this.smoothedVocoderMix = this.smoothedVocoderMix * a + this.params.vocoder.mix * b;
    }

    // --- Explicit DSP State Lifecycle (M1.4) ---

    resetModuleState(moduleId, policy = STATE_POLICIES.RESET) {
      if (policy === STATE_POLICIES.PRESERVE) return true;
      if (policy === STATE_POLICIES.SPILLOVER) {
        // SPILLOVER is reserved / unimplemented in M1.1: log diagnostic and apply safe RESET
        this.diagnostics.invalidParamEvents++;
        policy = STATE_POLICIES.RESET;
      } else if (policy !== STATE_POLICIES.RESET) {
        this.diagnostics.invalidParamEvents++;
        return false;
      }
      if (!this.channels || this.channels.length === 0) return false;

      switch (moduleId) {
        case 'delay':
          for (let c = 0; c < this.channels.length; c++) {
            const ch = this.channels[c];
            ch.delayEpoch = (ch.delayEpoch + 1) >>> 0;
            if (ch.delayEpoch === 0) {
              ch.delaySlotEpoch.fill(0);
              ch.delayEpoch = 1;
            }
            ch.delayWriteFrame = 0;
          }
          this.smoothedDelayFeedback = this.params.delay.feedback;
          this.smoothedDelayMix = this.params.delay.mix;
          this.diagnostics.stateResets++;
          break;

        case 'blur':
          this.rngBlur = DEFAULT_RNG_SEEDS.blur;
          for (let c = 0; c < this.channels.length; c++) {
            const ch = this.channels[c];
            ch.envMag.fill(0);
            ch.frozenMag.fill(0);
            ch.frozenPhase.fill(0);
            ch.frozenPhaseDelta.fill(0);
            ch.prevBlurPhase.fill(0);
            ch.hasPrevBlurPhase = false;
            ch.wasFrozen = false;
            ch.freezeMix = 0;
          }
          this.diagnostics.stateResets++;
          break;

        case 'pitch':
          for (let c = 0; c < this.channels.length; c++) {
            const ch = this.channels[c];
            ch.prevInPhase.fill(0);
            ch.synthPhase.fill(0);
            ch.hasPrevPitchPhase = false;
            ch.lastPitchPhaseLock = this.params.pitch.phaseLock;
          }
          this.smoothedPitchSemitones = this.params.pitch.pitchSemitones;
          this.smoothedFreqShiftHz = this.params.pitch.freqShiftHz;
          this.diagnostics.stateResets++;
          break;

        case 'warp':
          this.warpLfoPhase = 0;
          for (let c = 0; c < this.channels.length; c++) {
            const ch = this.channels[c];
            ch.warpPrevInPhase.fill(0);
            ch.warpSynthPhase.fill(0);
            ch.hasPrevWarpPhase = false;
            ch.warpLfoPhase = 0;
          }
          this.smoothedWarpAmount = this.params.warp.amount;
          this.diagnostics.stateResets++;
          break;

        case 'decimator':
          for (let c = 0; c < this.channels.length; c++) {
            const ch = this.channels[c];
            ch.decimatorHoldMag.fill(0);
            ch.decimatorGateEnv.fill(1.0);
            ch.decimatorCounter = 0;
          }
          this.diagnostics.stateResets++;
          break;

        case 'pan':
          this.panDriftPhase = 0;
          for (let c = 0; c < this.channels.length; c++) {
            this.channels[c].panSmoothedAngle.set(this.binPanAngle);
          }
          this.diagnostics.stateResets++;
          break;

        case 'phase':
          this.rngPhase = DEFAULT_RNG_SEEDS.phase;
          this.diagnostics.stateResets++;
          break;

        case 'vocoder':
          this.rngVocoder = DEFAULT_RNG_SEEDS.vocoder;
          this.vocBandRaw.fill(0);
          this.vocBandEnv.fill(0);
          this.vocSibGain = 0;
          this.smoothedVocoderMix = this.params.vocoder.mix;
          this.diagnostics.stateResets++;
          break;

        default:
          return false;
      }
      return true;
    }

    resetAllModuleStates(policy = STATE_POLICIES.RESET) {
      if (policy === STATE_POLICIES.PRESERVE) return true;
      if (policy === STATE_POLICIES.SPILLOVER) {
        this.diagnostics.invalidParamEvents++;
        policy = STATE_POLICIES.RESET;
      } else if (policy !== STATE_POLICIES.RESET) {
        this.diagnostics.invalidParamEvents++;
        return false;
      }
      this.resetPrngStates();
      for (let i = 0; i < STATEFUL_MODULE_IDS.length; i++) {
        this.resetModuleState(STATEFUL_MODULE_IDS[i], policy);
      }
      return true;
    }

    resetTransportState() {
      this.writePos = 0;
      this.hopCounter = 0;
      this.frameIndex = 0;
      this.scFrameIndex = -1;
      this.scConnected = false;
      this.panDriftPhase = 0;
      this.warpLfoPhase = 0;
      this.resetPrngStates();

      if (this.channels) {
        for (let c = 0; c < this.channels.length; c++) {
          const ch = this.channels[c];
          ch.inputRing.fill(0);
          ch.outputRing.fill(0);
          ch.dryDelayRing.fill(0);
          ch.mag.fill(0);
          ch.phase.fill(0);
          ch.writePos = 0;
          ch.hopCounter = 0;
        }
      }
      if (this.scInputRing) this.scInputRing.fill(0);
      if (this.scMag) this.scMag.fill(0);
      if (this.scPhase) this.scPhase.fill(0);
      if (this.visPreAccum) this.visPreAccum.fill(0);
      if (this.visPostAccum) this.visPostAccum.fill(0);
      if (this.visPre) this.visPre.fill(0);
      if (this.visPost) this.visPost.fill(0);
      this.visAccumCount = 0;
      this.visSampleCounter = 0;
      this.visPending = false;
      this.peakIn = 0;
      this.peakOut = 0;
      this.peakSc = 0;

      this.resetAllModuleStates(STATE_POLICIES.RESET);
      this.snapSmoothers();
    }

    updateFilterGains() {
      const curve = this.params.filter.curveDb;
      const numBins = this.numBins;
      const loArr = this.binBandLow;
      const hiArr = this.binBandHigh;
      const fracArr = this.binBandFrac;
      const out = this.binFilterGain;

      for (let k = 0; k < numBins; k++) {
        const db = curve[loArr[k]] * (1 - fracArr[k]) + curve[hiArr[k]] * fracArr[k];
        out[k] = db <= -59.5 ? 0.0 : Math.pow(10, db / 20);
      }
    }

    updateQuantizerGains() {
      const q = this.params.quantizer;
      const root = ((Math.round(q.root) % 12) + 12) % 12;
      const intervals = QUANTIZER_SCALES[q.scale] || QUANTIZER_SCALES.minor9;
      const depth = clamp(Number(q.depth) || 0, 0, 1);
      const sharp = clamp(Number(q.sharpness) || 0.5, 0.1, 1.0);
      const sharpNorm = (sharp - 0.1) / 0.9;
      const sigma = 0.45 - sharpNorm * (0.45 - 0.06);
      const invTwoSigmaSq = 0.5 / (sigma * sigma);

      const numBins = this.numBins;
      const binHz = this.sampleRate / this.fftSize;
      const out = this.binQuantizerGain;
      const numNotes = intervals.length;

      out[0] = 1 - depth;

      for (let k = 1; k < numBins; k++) {
        const freq = k * binHz;
        const midi = 69 + 12 * Math.log2(freq / 440);
        let pc = (midi - root) % 12;
        if (pc < 0) pc += 12;

        let minDist = 6.0;
        for (let i = 0; i < numNotes; i++) {
          let d = pc - intervals[i];
          if (d < 0) d = -d;
          if (d > 6.0) d = 12.0 - d;
          if (d < minDist) minDist = d;
        }

        const g = Math.exp(-minDist * minDist * invTwoSigmaSq);
        out[k] = (1 - depth) + depth * g;
      }
    }

    updatePanAngles() {
      const p = this.params.pan;
      const width = clamp(Number(p.width) || 0, 0, 1);
      const mode = p.mode;
      const curve = p.curvePan;
      const numBins = this.numBins;
      const loArr = this.binBandLow;
      const hiArr = this.binBandHigh;
      const fracArr = this.binBandFrac;
      const out = this.binPanAngle;

      out[0] = QUARTER_PI;

      if (mode === 'alternate') {
        for (let k = 1; k < numBins; k++) {
          const pan = (k & 1) === 0 ? -1.0 : 1.0;
          out[k] = (pan * width + 1.0) * QUARTER_PI;
        }
      } else {
        for (let k = 1; k < numBins; k++) {
          const basePan = curve[loArr[k]] * (1 - fracArr[k]) + curve[hiArr[k]] * fracArr[k];
          const eff = clamp(basePan * width, -1.0, 1.0);
          out[k] = (eff + 1.0) * QUARTER_PI;
        }
      }
    }

    updateDelayBins() {
      const curve = this.params.delay.curve;
      const spread = this.params.delay.spread;
      const numBins = this.numBins;
      const loArr = this.binBandLow;
      const hiArr = this.binBandHigh;
      const fracArr = this.binBandFrac;
      const maxUsable = this.maxDelayFrames - 2;
      const framesPerTwoSec = Math.min(maxUsable, Math.floor((2.0 * this.sampleRate) / this.hopSize));

      for (let k = 0; k < numBins; k++) {
        const lo = loArr[k];
        const hi = hiArr[k];
        const frac = fracArr[k];
        const bandPos = (lo + frac) / (NUM_BANDS - 1);
        const baseNorm = curve[lo] * (1 - frac) + curve[hi] * frac;
        const tilted = clamp(baseNorm + spread * (bandPos - 0.5), 0, 1);
        this.binDelayFrames[k] = Math.round(tilted * framesPerTwoSec);
      }
    }

    updateBlurCoeffs() {
      const hopSec = this.hopSize / this.sampleRate;
      const atk = this.params.blur.attack;
      const rel = this.params.blur.release;
      this.blurAttackCoeff = atk <= 0.0005 ? 0.0 : Math.exp(-hopSec / atk);
      this.blurReleaseCoeff = rel <= 0.0005 ? 0.0 : Math.exp(-hopSec / rel);
    }

    updateVocoderBandMap() {
      const validBands = PARAM_SPECS.vocoder.bands.values;
      const rawBands = Math.round(Number(this.params.vocoder.bands) || 24);
      const bands = validBands.includes(rawBands) ? rawBands : 24;
      this.vocActiveBands = bands;

      const counts = this.vocBandBinCount;
      const binToBand = this.vocBinToBand;
      const binPos = this.vocBinPos;
      counts.fill(0);

      const numBins = this.numBins;
      const binHz = this.sampleRate / this.fftSize;
      const logMin = Math.log2(80);
      const logMax = Math.log2(14000);
      const logSpan = logMax - logMin;
      const maxBand = bands - 1;
      const maxBin = numBins - 2;

      binToBand[0] = 0;
      binPos[0] = 0;

      for (let k = 1; k < numBins; k++) {
        const freq = clamp(k * binHz, 80, 14000);
        const norm = (Math.log2(freq) - logMin) / logSpan;
        const pos = clamp(norm * maxBand, 0, maxBand);
        const b = clamp(Math.round(pos), 0, maxBand);
        binPos[k] = pos;
        binToBand[k] = b;
        if (k <= maxBin) {
          counts[b]++;
        }
      }
    }

    updateVocoderCoeffs() {
      const hopSec = this.hopSize / this.sampleRate;
      const rel = clamp(Number(this.params.vocoder.release) || 0.035, 0.005, 0.5);
      this.vocReleaseCoeff = Math.exp(-hopSec / rel);
    }

    // --- Strict Boundary Validation (M1.7) ---

    setChainOrder(order, options = {}) {
      if (!Array.isArray(order)) {
        this.diagnostics.invalidParamEvents++;
        return false;
      }

      const prevOrder = this.chainOrder ? this.chainOrder.slice() : VALID_MODULE_IDS.slice();
      const deduped = [];
      for (let i = 0; i < order.length; i++) {
        const id = order[i];
        if (typeof id === 'string' && VALID_MODULE_IDS.includes(id)) {
          if (!deduped.includes(id)) {
            deduped.push(id);
          } else {
            this.diagnostics.invalidParamEvents++;
          }
        } else {
          this.diagnostics.invalidParamEvents++;
        }
      }
      for (let i = 0; i < VALID_MODULE_IDS.length; i++) {
        const id = VALID_MODULE_IDS[i];
        if (!deduped.includes(id)) deduped.push(id);
      }

      this.chainOrder = deduped;

      // Conservative reset for stateful modules whose predecessor sequence changed (M1.4)
      if (!options.skipReset && this.channels && this.frameIndex > 0) {
        for (let i = 0; i < STATEFUL_MODULE_IDS.length; i++) {
          const modId = STATEFUL_MODULE_IDS[i];
          const oldIdx = prevOrder.indexOf(modId);
          const newIdx = deduped.indexOf(modId);
          if (oldIdx !== newIdx) {
            this.resetModuleState(modId, STATE_POLICIES.RESET);
          } else {
            // Check if any predecessor order changed
            let predChanged = false;
            for (let j = 0; j < newIdx; j++) {
              if (prevOrder[j] !== deduped[j]) {
                predChanged = true;
                break;
              }
            }
            if (predChanged) {
              this.resetModuleState(modId, STATE_POLICIES.RESET);
            }
          }
        }
      }

      return true;
    }

    setModuleParam(moduleId, key, value) {
      if (typeof moduleId !== 'string' || typeof key !== 'string') {
        this.diagnostics.invalidParamEvents++;
        return false;
      }
      if (
        !Object.prototype.hasOwnProperty.call(this.params, moduleId) ||
        !Object.prototype.hasOwnProperty.call(PARAM_SPECS, moduleId)
      ) {
        this.diagnostics.invalidParamEvents++;
        return false;
      }
      const mod = this.params[moduleId];
      const modSpecs = PARAM_SPECS[moduleId];
      if (!mod || !modSpecs || !Object.prototype.hasOwnProperty.call(modSpecs, key)) {
        this.diagnostics.invalidParamEvents++;
        return false;
      }

      const spec = modSpecs[key];
      if (!spec || typeof spec !== 'object') {
        this.diagnostics.invalidParamEvents++;
        return false;
      }

      if (spec.type === 'array') {
        if (!value || (!Array.isArray(value) && !ArrayBuffer.isView(value))) {
          this.diagnostics.invalidParamEvents++;
          return false;
        }
        if (value.length !== spec.length) {
          this.diagnostics.invalidParamEvents++;
          return false;
        }
        const targetArr = mod[key];
        for (let i = 0; i < spec.length; i++) {
          const raw = value[i];
          if (typeof raw !== 'number' || !Number.isFinite(raw)) {
            this.diagnostics.invalidParamEvents++;
            continue;
          }
          const clamped = clamp(raw, spec.min, spec.max);
          if (clamped !== raw) {
            this.diagnostics.invalidParamEvents++;
          }
          targetArr[i] = clamped;
        }
        if (moduleId === 'filter' && key === 'curveDb') {
          this.updateFilterGains();
          if (this.frameIndex === 0) this.binFilterGainCurrent.set(this.binFilterGain);
        } else if (moduleId === 'delay' && key === 'curve') {
          this.updateDelayBins();
        } else if (moduleId === 'pan' && key === 'curvePan') {
          this.updatePanAngles();
        }
        return true;
      }

      if (spec.type === 'boolean') {
        if (typeof value !== 'boolean') {
          this.diagnostics.invalidParamEvents++;
          return false;
        }
        const prevVal = mod[key];
        mod[key] = value;

        // Explicit lifecycle transitions on bypass changes (M1.1 Sec 5 & Sec 11)
        if (key === 'bypass' && prevVal !== value) {
          if (moduleId === 'delay' && value === true) {
            // Immediate O(1) logical epoch invalidation prevents stale pre-bypass echo recovery
            // even on ultra-short bypasses (1 frame / 10ms / 100ms), while preserving delay curves & params.
            this.resetModuleState('delay', STATE_POLICIES.RESET);
          } else if (moduleId === 'vocoder' && value === true) {
            this.vocBandRaw.fill(0);
            this.vocBandEnv.fill(0);
            this.vocSibGain = 0;
          }
        }
        return true;
      }

      if (spec.type === 'enum') {
        if (!spec.values.includes(value)) {
          this.diagnostics.invalidParamEvents++;
          return false;
        }
        const prevVal = mod[key];
        mod[key] = value;
        if (moduleId === 'quantizer' && key === 'scale') {
          this.updateQuantizerGains();
        } else if (moduleId === 'pan' && key === 'mode') {
          this.updatePanAngles();
        } else if (moduleId === 'vocoder') {
          if (key === 'bands') {
            this.updateVocoderBandMap();
          }
          if (prevVal !== value && (key === 'bands' || key === 'routing' || key === 'mode')) {
            this.vocBandRaw.fill(0);
            this.vocBandEnv.fill(0);
            this.vocSibGain = 0;
          }
        }
        return true;
      }

      if (spec.type === 'number' || spec.type === 'int') {
        if (typeof value !== 'number' || !Number.isFinite(value)) {
          this.diagnostics.invalidParamEvents++;
          return false;
        }
        let validated = spec.type === 'int' ? Math.round(value) : value;
        const clamped = clamp(validated, spec.min, spec.max);
        if (clamped !== validated) {
          this.diagnostics.invalidParamEvents++;
        }
        mod[key] = clamped;

        if (moduleId === 'blur' && (key === 'attack' || key === 'release')) {
          this.updateBlurCoeffs();
        } else if (moduleId === 'delay' && key === 'spread') {
          this.updateDelayBins();
        } else if (
          moduleId === 'quantizer' &&
          (key === 'root' || key === 'depth' || key === 'sharpness')
        ) {
          this.updateQuantizerGains();
        } else if (moduleId === 'pan' && key === 'width') {
          this.updatePanAngles();
        } else if (moduleId === 'vocoder' && key === 'release') {
          this.updateVocoderCoeffs();
        }

        // Snap smoothers if parameter is set before frame 0 (initial setup / offline tests)
        if (this.frameIndex === 0) {
          this.snapSmoothers();
        }
        return true;
      }

      this.diagnostics.invalidParamEvents++;
      return false;
    }

    applyFullState(state, options = {}) {
      // Atomic top-level validation before mutating any state (M1.1 Sec 11.2)
      if (!state || typeof state !== 'object' || Array.isArray(state)) {
        this.diagnostics.invalidParamEvents++;
        return false;
      }
      const rawPolicy = options && options.statePolicy !== undefined
        ? options.statePolicy
        : STATE_POLICIES.RESET;
      if (
        rawPolicy !== STATE_POLICIES.RESET &&
        rawPolicy !== STATE_POLICIES.PRESERVE &&
        rawPolicy !== STATE_POLICIES.SPILLOVER
      ) {
        this.diagnostics.invalidParamEvents++;
        return false;
      }
      if (
        state.global !== undefined &&
        (!state.global || typeof state.global !== 'object' || Array.isArray(state.global))
      ) {
        this.diagnostics.invalidParamEvents++;
        return false;
      }
      if (
        state.modules !== undefined &&
        (!state.modules || typeof state.modules !== 'object' || Array.isArray(state.modules))
      ) {
        this.diagnostics.invalidParamEvents++;
        return false;
      }
      if (state.chainOrder !== undefined && !Array.isArray(state.chainOrder)) {
        this.diagnostics.invalidParamEvents++;
        return false;
      }

      let statePolicy = rawPolicy;
      if (statePolicy === STATE_POLICIES.SPILLOVER) {
        // Reserved / unimplemented policy: log diagnostic and apply safe RESET
        this.diagnostics.invalidParamEvents++;
        statePolicy = STATE_POLICIES.RESET;
      }
      let reconfigured = false;

      if (state.global && typeof state.global === 'object') {
        const g = state.global;
        const nextFft =
          g.fftSize !== undefined && PARAM_SPECS.global.fftSize.values.includes(g.fftSize)
            ? g.fftSize
            : this.fftSize;
        const nextOverlap =
          g.overlap !== undefined && PARAM_SPECS.global.overlap.values.includes(g.overlap)
            ? g.overlap
            : this.overlap;
        const nextWindow =
          g.windowType !== undefined && PARAM_SPECS.global.windowType.values.includes(g.windowType)
            ? g.windowType
            : this.windowType;

        if (g.fftSize !== undefined && !PARAM_SPECS.global.fftSize.values.includes(g.fftSize)) {
          this.diagnostics.invalidParamEvents++;
        }
        if (g.overlap !== undefined && !PARAM_SPECS.global.overlap.values.includes(g.overlap)) {
          this.diagnostics.invalidParamEvents++;
        }
        if (g.windowType !== undefined && !PARAM_SPECS.global.windowType.values.includes(g.windowType)) {
          this.diagnostics.invalidParamEvents++;
        }

        if (g.dryWet !== undefined) {
          this.setDryWet(g.dryWet, true);
        }

        const needReconfig =
          nextFft !== this.fftSize ||
          nextOverlap !== this.overlap ||
          nextWindow !== this.windowType;

        if (needReconfig) {
          this.configure(nextFft, nextOverlap, nextWindow);
          reconfigured = true;
        }
      }

      if (state.chainOrder !== undefined) {
        this.setChainOrder(state.chainOrder, { skipReset: true });
      }

      if (state.modules && typeof state.modules === 'object') {
        const modKeys = Object.keys(state.modules);
        for (let i = 0; i < modKeys.length; i++) {
          const id = modKeys[i];
          const modState = state.modules[id];
          if (
            !Object.prototype.hasOwnProperty.call(this.params, id) ||
            !modState ||
            typeof modState !== 'object'
          ) {
            this.diagnostics.invalidParamEvents++;
            continue;
          }
          const paramKeys = Object.keys(modState);
          for (let j = 0; j < paramKeys.length; j++) {
            const key = paramKeys[j];
            this.setModuleParam(id, key, modState[key]);
          }
        }
      }

      // Always enforce deterministic state lifecycle on preset/full-state recall even when STFT config is unchanged (M1.4)
      if (!reconfigured && statePolicy !== STATE_POLICIES.PRESERVE) {
        this.resetAllModuleStates(statePolicy);
      }
      this.snapSmoothers();
      return true;
    }

    // --- 11 Spectral Modules (all zero-allocation in-place) ---

    applyFilter(mag, numBins) {
      const gains = this._inStftLoop && this.paramSmoothingEnabled
        ? this.binFilterGainCurrent
        : this.binFilterGain;
      for (let k = 0; k < numBins; k++) {
        mag[k] *= gains[k];
      }
    }

    applyQuantizer(mag, numBins) {
      const gains = this.binQuantizerGain;
      for (let k = 0; k < numBins; k++) {
        mag[k] *= gains[k];
      }
    }

    applyBlurFreeze(mag, phase, numBins, chState) {
      const p = this.params.blur;
      const env = chState.envMag;
      const prevPhase = chState.prevBlurPhase;
      const fMag = chState.frozenMag;
      const fPhase = chState.frozenPhase;
      const fDelta = chState.frozenPhaseDelta;
      const omega = this.omega;
      const atk = this.blurAttackCoeff;
      const rel = this.blurReleaseCoeff;
      const oneMinusAtk = 1 - atk;
      const oneMinusRel = 1 - rel;
      const crossfadeStep = 1 / 3;

      if (p.freeze) {
        if (!chState.wasFrozen) {
          const hasPrev = chState.hasPrevBlurPhase;
          for (let k = 0; k < numBins; k++) {
            const m = mag[k];
            const prevE = env[k];
            const liveE = m > prevE
              ? atk * prevE + oneMinusAtk * m
              : rel * prevE + oneMinusRel * m;
            env[k] = liveE;
            fMag[k] = liveE > 0 ? liveE : m;
            fPhase[k] = phase[k];
            fDelta[k] = hasPrev ? wrapPhase(phase[k] - prevPhase[k]) : omega[k];
          }
          chState.wasFrozen = true;
        } else {
          for (let k = 0; k < numBins; k++) {
            const m = mag[k];
            const prevE = env[k];
            env[k] = m > prevE
              ? atk * prevE + oneMinusAtk * m
              : rel * prevE + oneMinusRel * m;
          }
        }
        chState.freezeMix = chState.freezeMix + crossfadeStep >= 1
          ? 1
          : chState.freezeMix + crossfadeStep;
      } else {
        chState.wasFrozen = false;
        for (let k = 0; k < numBins; k++) {
          const m = mag[k];
          const prevE = env[k];
          env[k] = m > prevE
            ? atk * prevE + oneMinusAtk * m
            : rel * prevE + oneMinusRel * m;
        }
        if (chState.freezeMix > 0) {
          chState.freezeMix = chState.freezeMix - crossfadeStep <= 0
            ? 0
            : chState.freezeMix - crossfadeStep;
        }
      }

      const fMix = chState.freezeMix;
      const isRandom = p.phaseMode === 'random';

      if (fMix <= 0) {
        for (let k = 0; k < numBins; k++) {
          prevPhase[k] = phase[k];
          mag[k] = env[k];
        }
      } else if (fMix >= 1) {
        for (let k = 0; k < numBins; k++) {
          prevPhase[k] = phase[k];
          mag[k] = fMag[k];
          if (isRandom) {
            phase[k] = (this.nextRandomBlur() * 2 - 1) * Math.PI;
          } else {
            const nextP = wrapPhase(fPhase[k] + fDelta[k]);
            fPhase[k] = nextP;
            phase[k] = nextP;
          }
        }
      } else {
        const liveGain = 1 - fMix;
        for (let k = 0; k < numBins; k++) {
          const inP = phase[k];
          prevPhase[k] = inP;

          let frzP;
          if (isRandom) {
            frzP = (this.nextRandomBlur() * 2 - 1) * Math.PI;
          } else {
            frzP = wrapPhase(fPhase[k] + fDelta[k]);
            fPhase[k] = frzP;
          }

          const liveM = env[k];
          const frzM = fMag[k];
          const outRe = liveGain * liveM * Math.cos(inP) + fMix * frzM * Math.cos(frzP);
          const outIm = liveGain * liveM * Math.sin(inP) + fMix * frzM * Math.sin(frzP);
          mag[k] = Math.hypot(outRe, outIm);
          phase[k] = Math.atan2(outIm, outRe);
        }
      }

      chState.hasPrevBlurPhase = true;
    }

    applySpectralDelay(mag, phase, numBins, chState) {
      const p = this.params.delay;
      const fbRaw = this._inStftLoop && this.paramSmoothingEnabled
        ? this.smoothedDelayFeedback
        : p.feedback;
      const mixRaw = this._inStftLoop && this.paramSmoothingEnabled
        ? this.smoothedDelayMix
        : p.mix;
      const fb = clamp(fbRaw, 0, 0.92);
      const mix = clamp(mixRaw, 0, 1);
      const dryGain = 1 - mix;
      const maxFrames = this.maxDelayFrames;
      const writeFrame = chState.delayWriteFrame;
      const reBuf = chState.delayReBuf;
      const imBuf = chState.delayImBuf;
      const slotEpoch = chState.delaySlotEpoch;
      const curEpoch = chState.delayEpoch;
      const delayFrames = this.binDelayFrames;
      const writeOffset = writeFrame * numBins;

      // C1-continuous radial spectral soft-limiter (M1.5): linear up to 1.4*N, smooth ceiling at 2.0*N
      const magKnee = this.fftSize * 1.4;
      const magCeiling = this.fftSize * 2.0;

      for (let k = 0; k < numBins; k++) {
        const dFrames = delayFrames[k];
        const inM = mag[k];
        const inP = phase[k];
        const inRe = inM * Math.cos(inP);
        const inIm = inM * Math.sin(inP);

        let readFrame = writeFrame - dFrames;
        if (readFrame < 0) readFrame += maxFrames;

        let delRe;
        let delIm;
        if (dFrames === 0) {
          delRe = inRe;
          delIm = inIm;
        } else if (slotEpoch[readFrame] === curEpoch) {
          const readIdx = readFrame * numBins + k;
          delRe = reBuf[readIdx];
          delIm = imBuf[readIdx];
        } else {
          delRe = 0;
          delIm = 0;
        }

        let storeRe = inRe + fb * delRe;
        let storeIm = inIm + fb * delIm;
        const storeMag = Math.hypot(storeRe, storeIm);
        if (storeMag > magKnee) {
          const limited = softLimitMagnitude(storeMag, magKnee, magCeiling);
          const scale = limited / storeMag;
          storeRe *= scale;
          storeIm *= scale;
          this.diagnostics.spectralLimitingEvents++;
        }
        reBuf[writeOffset + k] = storeRe;
        imBuf[writeOffset + k] = storeIm;

        if (dFrames > 0 && mix > 0.0001) {
          const outRe = dryGain * inRe + mix * delRe;
          const outIm = dryGain * inIm + mix * delIm;
          mag[k] = Math.hypot(outRe, outIm);
          phase[k] = Math.atan2(outIm, outRe);
        }
      }

      slotEpoch[writeFrame] = curEpoch;
      chState.delayWriteFrame = (writeFrame + 1) % maxFrames;
    }

    applyPitchFreqShift(mag, phase, numBins, chState) {
      const p = this.params.pitch;
      const semi = this._inStftLoop && this.paramSmoothingEnabled
        ? this.smoothedPitchSemitones
        : p.pitchSemitones;
      const fShiftHz = this._inStftLoop && this.paramSmoothingEnabled
        ? this.smoothedFreqShiftHz
        : p.freqShiftHz;
      const prevInPhase = chState.prevInPhase;
      const synthPhase = chState.synthPhase;

      // Explicit mode transition handling when phaseLock toggles (M1.6)
      if (chState.lastPitchPhaseLock !== p.phaseLock) {
        for (let k = 0; k < numBins; k++) {
          synthPhase[k] = phase[k];
        }
        chState.lastPitchPhaseLock = p.phaseLock;
      }

      if (Math.abs(semi) < 0.001 && Math.abs(fShiftHz) < 0.1) {
        for (let k = 0; k < numBins; k++) {
          prevInPhase[k] = phase[k];
          synthPhase[k] = phase[k];
        }
        chState.hasPrevPitchPhase = true;
        return;
      }

      const pitchRatio = Math.pow(2, semi / 12);
      const binShift = fShiftHz / (this.sampleRate / this.fftSize);
      const omega = this.omega;
      const hopSize = this.hopSize;
      const invTwoPiHop = this.fftSize / (TWO_PI * hopSize);
      const twoPiHopOverN = (TWO_PI * hopSize) / this.fftSize;

      const trueFreq = this.pvTrueFreq;
      const inPhaseCopy = this.pvInPhaseCopy;
      const hasPrev = chState.hasPrevPitchPhase;

      if (!hasPrev) {
        // Cold-start safe initialization: avoid invalid phase diff against zero buffer (M1.6)
        for (let k = 0; k < numBins; k++) {
          const ph = phase[k];
          inPhaseCopy[k] = ph;
          prevInPhase[k] = ph;
          synthPhase[k] = ph;
          trueFreq[k] = k;
        }
        chState.hasPrevPitchPhase = true;
      } else {
        for (let k = 0; k < numBins; k++) {
          const ph = phase[k];
          inPhaseCopy[k] = ph;
          let dp = ph - prevInPhase[k];
          prevInPhase[k] = ph;
          dp -= omega[k];
          dp = wrapPhase(dp);
          trueFreq[k] = k + dp * invTwoPiHop;
        }
      }

      const maxBin = numBins - 2;

      if (p.phaseLock) {
        // Mode A: Laroche & Dolson Rigid Region-of-Influence Shifting
        const outRe = this.pvOutRe;
        const outIm = this.pvOutIm;
        const peakList = this.pvPeakList;
        const peakAdvanced = this.pvPeakAdvanced;

        outRe.fill(0);
        outIm.fill(0);
        peakAdvanced.fill(0);

        let peakCount = 0;
        for (let k = 1; k <= maxBin; k++) {
          const m = mag[k];
          if (m > mag[k - 1] && m >= mag[k + 1] && m > 1e-7) {
            peakList[peakCount++] = k;
          }
        }

        for (let pIdx = 0; pIdx < peakCount; pIdx++) {
          const srcPeak = peakList[pIdx];
          const rStart = pIdx === 0 ? 1 : ((peakList[pIdx - 1] + srcPeak) >> 1) + 1;
          const rEnd = pIdx === peakCount - 1 ? maxBin : ((srcPeak + peakList[pIdx + 1]) >> 1);
          const destPeak = Math.round(srcPeak * pitchRatio + binShift);

          if (destPeak < 1 || destPeak > maxBin) continue;

          if (peakAdvanced[destPeak] === 0) {
            if (!hasPrev) {
              // On cold-start frame 0, anchor synthesis phase directly without adding an extra 1-hop circular shift
              synthPhase[destPeak] = inPhaseCopy[srcPeak];
            } else {
              const shiftedPeakFreq = trueFreq[srcPeak] * pitchRatio + binShift;
              synthPhase[destPeak] = wrapPhase(
                synthPhase[destPeak] + shiftedPeakFreq * twoPiHopOverN
              );
            }
            peakAdvanced[destPeak] = 1;
          }

          const theta = synthPhase[destPeak] - inPhaseCopy[srcPeak];
          const shiftOffset = destPeak - srcPeak;

          for (let k = rStart; k <= rEnd; k++) {
            const dest = k + shiftOffset;
            if (dest >= 1 && dest <= maxBin) {
              const m = mag[k];
              if (m > 0) {
                const rotPh = inPhaseCopy[k] + theta;
                outRe[dest] += m * Math.cos(rotPh);
                outIm[dest] += m * Math.sin(rotPh);
              }
            }
          }
        }

        mag[0] = 0;
        phase[0] = 0;
        mag[numBins - 1] = 0;
        phase[numBins - 1] = 0;

        for (let k = 1; k <= maxBin; k++) {
          const r = outRe[k];
          const im = outIm[k];
          const m = Math.hypot(r, im);
          mag[k] = m;
          if (m > 1e-12) {
            const outP = Math.atan2(im, r);
            phase[k] = outP;
            if (peakAdvanced[k] === 0) {
              synthPhase[k] = outP;
            }
          } else {
            phase[k] = 0;
          }
        }
      } else {
        // Mode B: Standard Phase Vocoder with Pull Mapping
        const inMagCopy = this.pvInMagCopy;
        inMagCopy.set(mag);

        mag[0] = 0;
        phase[0] = 0;
        mag[numBins - 1] = 0;
        phase[numBins - 1] = 0;

        const invPitchRatio = 1 / pitchRatio;

        for (let dest = 1; dest <= maxBin; dest++) {
          const srcPos = (dest - binShift) * invPitchRatio;
          if (srcPos >= 1 && srcPos <= maxBin) {
            const lo = Math.floor(srcPos);
            const hi = lo < maxBin ? lo + 1 : lo;
            const frac = srcPos - lo;
            const oneMinusFrac = 1 - frac;

            const interpMag = inMagCopy[lo] * oneMinusFrac + inMagCopy[hi] * frac;
            if (!hasPrev) {
              // On cold-start frame 0, anchor synthesis phase without an extra 1-hop circular shift
              synthPhase[dest] = inPhaseCopy[lo];
            } else {
              const interpTrueFreq = trueFreq[lo] * oneMinusFrac + trueFreq[hi] * frac;
              const targetFreq = interpTrueFreq * pitchRatio + binShift;
              synthPhase[dest] = wrapPhase(synthPhase[dest] + targetFreq * twoPiHopOverN);
            }
            mag[dest] = interpMag;
            phase[dest] = synthPhase[dest];
          } else {
            mag[dest] = 0;
            phase[dest] = 0;
          }
        }
      }
    }

    applySpectralTracer(mag, numBins) {
      const p = this.params.tracer;
      const topN = clamp(Math.round(p.topN), 1, 128);
      const invert = !!p.invert;
      const contrast = clamp(p.contrast, -1, 1);

      const heapMag = this.heapMag;
      const heapIdx = this.heapIdx;
      const keepMask = this.keepMask;
      keepMask.fill(0);

      let heapSize = 0;
      let maxMag = 0;

      for (let k = 0; k < numBins; k++) {
        const m = mag[k];
        if (m > maxMag) maxMag = m;

        if (heapSize < topN) {
          let i = heapSize++;
          heapMag[i] = m;
          heapIdx[i] = k;
          while (i > 0) {
            const parent = (i - 1) >> 1;
            if (heapMag[parent] <= heapMag[i]) break;
            const tm = heapMag[parent];
            const ti = heapIdx[parent];
            heapMag[parent] = heapMag[i];
            heapIdx[parent] = heapIdx[i];
            heapMag[i] = tm;
            heapIdx[i] = ti;
            i = parent;
          }
        } else if (m > heapMag[0]) {
          heapMag[0] = m;
          heapIdx[0] = k;
          let i = 0;
          while (true) {
            const left = (i << 1) + 1;
            const right = left + 1;
            let smallest = i;
            if (left < heapSize && heapMag[left] < heapMag[smallest]) smallest = left;
            if (right < heapSize && heapMag[right] < heapMag[smallest]) smallest = right;
            if (smallest === i) break;
            const tm = heapMag[i];
            const ti = heapIdx[i];
            heapMag[i] = heapMag[smallest];
            heapIdx[i] = heapIdx[smallest];
            heapMag[smallest] = tm;
            heapIdx[smallest] = ti;
            i = smallest;
          }
        }
      }

      for (let i = 0; i < heapSize; i++) {
        keepMask[heapIdx[i]] = 1;
      }

      const gamma = contrast >= 0 ? 1.0 + contrast * 1.8 : 1.0 / (1.0 - contrast * 1.85);
      const applyGamma = Math.abs(contrast) > 0.005 && maxMag > 1e-9;
      const invMax = maxMag > 1e-9 ? 1.0 / maxMag : 0;

      for (let k = 0; k < numBins; k++) {
        const keep = invert ? keepMask[k] === 0 : keepMask[k] === 1;
        if (!keep) {
          mag[k] = 0;
        } else if (applyGamma && mag[k] > 0) {
          mag[k] = Math.pow(mag[k] * invMax, gamma) * maxMag;
        }
      }
    }

    applyDecimator(mag, numBins, chState) {
      const p = this.params.decimator;
      const hold = clamp(Math.round(p.frameHold), 1, 32);
      const group = clamp(Math.round(p.binGroup), 1, 16);
      const threshNorm = clamp(Number(p.gateThresh) || 0, 0, 1);
      const smooth = clamp(Number(p.gateSmooth) || 0, 0, 1);

      const holdMag = chState.decimatorHoldMag;
      const gateEnv = chState.decimatorGateEnv;

      // 1. Frame Sample & Hold
      if (hold > 1) {
        if (chState.decimatorCounter === 0) {
          for (let k = 0; k < numBins; k++) {
            holdMag[k] = mag[k];
          }
        } else {
          for (let k = 0; k < numBins; k++) {
            mag[k] = holdMag[k];
          }
        }
        chState.decimatorCounter++;
        if (chState.decimatorCounter >= hold) {
          chState.decimatorCounter = 0;
        }
      } else {
        chState.decimatorCounter = 0;
      }

      // 2. Spectral Bin Grouping (Pixelization)
      if (group > 1) {
        for (let k = 1; k < numBins; k += group) {
          const end = k + group < numBins ? k + group : numBins;
          let sum = 0;
          for (let j = k; j < end; j++) {
            sum += mag[j];
          }
          const avg = sum / (end - k);
          for (let j = k; j < end; j++) {
            mag[j] = avg;
          }
        }
      }

      // 3. Dynamic Spectral Gate with temporal smoothing
      if (threshNorm > 0.001) {
        let framePeak = 0;
        for (let k = 1; k < numBins; k++) {
          if (mag[k] > framePeak) framePeak = mag[k];
        }
        const threshMag = framePeak * Math.pow(threshNorm, 1.8) * 0.65;
        const gateFloor = 0.015;
        const coeff = smooth * 0.88;
        const oneMinusCoeff = 1 - coeff;

        for (let k = 0; k < numBins; k++) {
          const open = framePeak > 1e-7 && mag[k] >= threshMag;
          const target = open ? 1.0 : gateFloor;
          const g = gateEnv[k] * coeff + target * oneMinusCoeff;
          gateEnv[k] = g;
          mag[k] *= g;
        }
      } else {
        for (let k = 0; k < numBins; k++) {
          gateEnv[k] = 1.0;
        }
      }
    }

    applyPhaseMangler(phase, numBins) {
      const p = this.params.phase;
      if (p.zeroPhase) {
        for (let k = 0; k < numBins; k++) {
          phase[k] = 0;
        }
        return;
      }

      const jitter = clamp(p.jitter, 0, 1);
      const crush = Math.round(clamp(p.crush, 0, 16));
      const hasJitter = jitter > 0.0001;
      const hasCrush = crush >= 1;
      if (!hasJitter && !hasCrush) return;

      const step = hasCrush ? Math.PI / crush : 1;
      const invStep = 1 / step;

      for (let k = 0; k < numBins; k++) {
        let ph = phase[k];
        if (hasJitter) {
          ph = wrapPhase(ph + (this.nextRandomPhase() * 2 - 1) * Math.PI * jitter);
        }
        if (hasCrush) {
          ph = wrapPhase(Math.round(ph * invStep) * step);
        }
        phase[k] = ph;
      }
    }

    applySpectralPan(mag, numBins, chState, chIndex, advanceDrift = true) {
      const p = this.params.pan;
      const width = clamp(Number(p.width) || 0, 0, 1);
      const smoothed = chState.panSmoothedAngle;
      // Time-constant based smoothing (25 ms) independent of FFT size / overlap (M1.6)
      const smoothPrev = this.paramSmoothingEnabled ? this.panSmoothAlpha : 0;
      const smoothCurr = 1 - smoothPrev;
      const isLeft = chIndex === 0;

      if (p.mode === 'drift') {
        if (isLeft && advanceDrift) {
          const rateHz = clamp(Number(p.rate) || 0.25, 0.05, 2.0);
          this.panDriftPhase += TWO_PI * rateHz * (this.hopSize / this.sampleRate);
          if (this.panDriftPhase >= TWO_PI) {
            this.panDriftPhase -= TWO_PI * Math.floor(this.panDriftPhase / TWO_PI);
          }

          const basePhase = this.panDriftPhase;
          const offsets = this.binDriftOffset;
          const angles = this.binPanAngle;
          angles[0] = QUARTER_PI;
          for (let k = 1; k < numBins; k++) {
            const pan = Math.sin(basePhase + offsets[k]) * width;
            angles[k] = (pan + 1.0) * QUARTER_PI;
          }
        }

        const angles = this.binPanAngle;
        for (let k = 0; k < numBins; k++) {
          const ang = clamp(smoothed[k] * smoothPrev + angles[k] * smoothCurr, 0, HALF_PI);
          smoothed[k] = ang;
          const gain = isLeft ? SQRT2 * Math.cos(ang) : SQRT2 * Math.sin(ang);
          mag[k] *= gain;
        }
        return;
      }

      const angles = this.binPanAngle;
      for (let k = 0; k < numBins; k++) {
        const ang = clamp(smoothed[k] * smoothPrev + angles[k] * smoothCurr, 0, HALF_PI);
        smoothed[k] = ang;
        const gain = isLeft ? SQRT2 * Math.cos(ang) : SQRT2 * Math.sin(ang);
        mag[k] *= gain;
      }
    }

    applySpectralWarp(mag, phase, numBins, chState, advanceLfo = true) {
      const p = this.params.warp;
      const mode = p.mode === 'wave' || p.mode === 'mirror' ? p.mode : 'stretch';
      const rawAmount = this._inStftLoop && this.paramSmoothingEnabled
        ? this.smoothedWarpAmount
        : p.amount;
      const amount = clamp(Number(rawAmount) || 0, -1.0, 1.0);
      const pivotHz = clamp(Number(p.pivotHz) || 440, 80, 4000);
      const lfoRate = clamp(Number(p.lfoRate) || 0, 0.0, 2.0);
      const rawMix = Number(p.mix);
      const mix = Number.isFinite(rawMix) ? clamp(rawMix, 0.0, 1.0) : 1.0;
      const isVocoder = p.phaseMode !== 'raw';

      const prevInPhase = chState.warpPrevInPhase;
      const synthPhase = chState.warpSynthPhase;

      // 1. Continuous phase tracking when neutral (no phase jump when later engaged)
      if (Math.abs(amount) < 0.002 || mix < 0.001) {
        for (let k = 0; k < numBins; k++) {
          const ph = phase[k];
          prevInPhase[k] = ph;
          synthPhase[k] = ph;
        }
        chState.hasPrevWarpPhase = true;
        return;
      }

      const inMagCopy = this.warpInMagCopy;
      const inPhaseCopy = this.warpInPhaseCopy;
      const trueFreq = this.warpTrueFreq;
      const outMag = this.warpOutMag;
      const outPhase = this.warpOutPhase;
      const omega = this.omega;

      const hopSize = this.hopSize;
      const invTwoPiHop = this.fftSize / (TWO_PI * hopSize);
      const twoPiHopOverN = (TWO_PI * hopSize) / this.fftSize;

      // 2. Copy input polar frame & analyze true instantaneous frequency per bin (with cold-start guard M1.6)
      const hasPrevWarp = chState.hasPrevWarpPhase;
      if (!hasPrevWarp) {
        for (let k = 0; k < numBins; k++) {
          const m = mag[k];
          const ph = phase[k];
          inMagCopy[k] = m;
          inPhaseCopy[k] = ph;
          prevInPhase[k] = ph;
          synthPhase[k] = ph;
          trueFreq[k] = k;
        }
        chState.hasPrevWarpPhase = true;
      } else {
        for (let k = 0; k < numBins; k++) {
          const m = mag[k];
          const ph = phase[k];
          inMagCopy[k] = m;
          inPhaseCopy[k] = ph;
          const dp = wrapPhase(ph - prevInPhase[k] - omega[k]);
          prevInPhase[k] = ph;
          trueFreq[k] = k + dp * invTwoPiHop;
        }
      }

      // 3. Advance shared LFO phase once per stereo frame and mirror to channel state
      if (advanceLfo && lfoRate > 0.001) {
        this.warpLfoPhase =
          (this.warpLfoPhase + TWO_PI * lfoRate * (hopSize / this.sampleRate)) % TWO_PI;
      }
      chState.warpLfoPhase = this.warpLfoPhase;

      const binHz = this.sampleRate / this.fftSize;
      const maxPivot = numBins - 3;
      const basePivotBin = clamp(pivotHz / binHz, 1.5, maxPivot);
      let pivotBin = basePivotBin;
      if ((mode === 'stretch' || mode === 'mirror') && lfoRate > 0.001) {
        pivotBin = clamp(
          basePivotBin * Math.pow(2, 0.25 * Math.sin(this.warpLfoPhase)),
          1.5,
          maxPivot
        );
      }

      // 4. Inverse Pull Mapping across active frequency bins (zero spectral holes)
      const maxBin = numBins - 2;
      outMag[0] = 0;
      outPhase[0] = 0;
      outMag[numBins - 1] = 0;
      outPhase[numBins - 1] = 0;

      const invPivotBin = 1.0 / pivotBin;
      const invAlpha = mode === 'stretch' ? 1.0 / Math.pow(2, amount) : 1.0;
      const waveCoeff = 0.45 * amount;
      const waveFreq = TWO_PI * 1.5;
      const wavePhase = this.warpLfoPhase;
      const mirrorT = Math.abs(amount);
      const mirrorOneMinusT = 1.0 - mirrorT;
      const isLogMirror = amount >= 0;
      const pivotSq = pivotBin * pivotBin;
      const twoPivot = 2.0 * pivotBin;

      for (let dest = 1; dest <= maxBin; dest++) {
        let srcPos;
        if (mode === 'stretch') {
          srcPos = pivotBin * Math.pow(dest * invPivotBin, invAlpha);
        } else if (mode === 'wave') {
          const logPos = Math.log2(dest * invPivotBin);
          const modOctaves = waveCoeff * Math.sin(waveFreq * logPos + wavePhase);
          srcPos = dest * Math.pow(2, -modOctaves);
        } else {
          if (isLogMirror) {
            const mirrorPos = pivotSq / dest;
            srcPos = Math.pow(dest, mirrorOneMinusT) * Math.pow(mirrorPos, mirrorT);
          } else {
            const mirrorPos = twoPivot - dest;
            srcPos = dest * mirrorOneMinusT + mirrorPos * mirrorT;
          }
        }

        if (!Number.isFinite(srcPos) || srcPos < 1 || srcPos > maxBin) {
          outMag[dest] = 0;
          outPhase[dest] = 0;
          continue;
        }

        const lo = Math.floor(srcPos);
        const hi = lo + 1 < numBins ? lo + 1 : numBins - 1;
        const frac = srcPos - lo;
        const oneMinusFrac = 1.0 - frac;

        const wMag = inMagCopy[lo] * oneMinusFrac + inMagCopy[hi] * frac;
        let wPhase;

        if (isVocoder) {
          if (!hasPrevWarp) {
            wPhase = inPhaseCopy[lo];
            synthPhase[dest] = wPhase;
          } else {
            const interpTrueFreq = trueFreq[lo] * oneMinusFrac + trueFreq[hi] * frac;
            let targetFreq;
            if (mode === 'mirror') {
              targetFreq = Math.max(0.5, dest - (interpTrueFreq - srcPos));
            } else {
              targetFreq = interpTrueFreq * (dest / srcPos);
            }
            wPhase = wrapPhase(synthPhase[dest] + targetFreq * twoPiHopOverN);
            synthPhase[dest] = wPhase;
          }
        } else {
          const pLo = inPhaseCopy[lo];
          const pHi = inPhaseCopy[hi];
          const reP = oneMinusFrac * Math.cos(pLo) + frac * Math.cos(pHi);
          const imP = oneMinusFrac * Math.sin(pLo) + frac * Math.sin(pHi);
          wPhase = Math.atan2(imP, reP);
          synthPhase[dest] = wPhase;
        }

        outMag[dest] = wMag;
        outPhase[dest] = wPhase;
      }

      // 5. Complex Dry/Wet Blend (Cartesian domain)
      if (mix >= 0.999) {
        mag[0] = 0;
        phase[0] = 0;
        mag[numBins - 1] = 0;
        phase[numBins - 1] = 0;
        for (let k = 1; k <= maxBin; k++) {
          const m = outMag[k];
          const ph = outPhase[k];
          mag[k] = Number.isFinite(m) ? m : 0;
          phase[k] = Number.isFinite(ph) ? ph : 0;
        }
      } else {
        const dryGain = 1.0 - mix;
        for (let k = 0; k < numBins; k++) {
          const dM = inMagCopy[k];
          const dP = inPhaseCopy[k];
          const wM = outMag[k];
          const wP = outPhase[k];
          const reOut = dryGain * dM * Math.cos(dP) + mix * wM * Math.cos(wP);
          const imOut = dryGain * dM * Math.sin(dP) + mix * wM * Math.sin(wP);
          const resM = Math.hypot(reOut, imOut);
          mag[k] = Number.isFinite(resM) ? resM : 0;
          phase[k] = resM > 1e-12 && Number.isFinite(reOut) && Number.isFinite(imOut)
            ? Math.atan2(imOut, reOut)
            : 0;
        }
        if (!Number.isFinite(mag[0])) mag[0] = 0;
        if (!Number.isFinite(phase[0])) phase[0] = 0;
        if (!Number.isFinite(mag[numBins - 1])) mag[numBins - 1] = 0;
        if (!Number.isFinite(phase[numBins - 1])) phase[numBins - 1] = 0;
      }
    }

    /**
     * Extracts Vocoder Classic band envelopes & sibilance gain.
     * Supports Stereo-Linked modulator energy when both modMagL and modMagR are provided (M1.3):
     *   e_k = 0.5 * ((modMagL[k] * normScale)^2 + (modMagR[k] * normScale)^2)
     * Avoids phase cancellation on out-of-phase stereo modulators and captures R-only modulators cleanly.
     */
    _extractVocoderEnvelope(modMagL, modMagR, numBins, sibilance) {
      const bands = this.vocActiveBands || 24;
      const bandRaw = this.vocBandRaw;
      const bandEnv = this.vocBandEnv;
      const bandCounts = this.vocBandBinCount;
      const binToBand = this.vocBinToBand;
      const hfStart = this.vocHfStartBin;
      const maxBin = numBins - 2;
      const normScale = 1.0 / (this.fftSize * this.coherentGain * 0.5);

      for (let b = 0; b < bands; b++) {
        bandRaw[b] = 0;
      }

      let totalEnergy = 0;
      let hfEnergy = 0;

      if (modMagR) {
        for (let k = 1; k <= maxBin; k++) {
          const mL = modMagL[k] * normScale;
          const mR = modMagR[k] * normScale;
          const e = 0.5 * (mL * mL + mR * mR);
          totalEnergy += e;
          if (k >= hfStart) hfEnergy += e;
          bandRaw[binToBand[k]] += e;
        }
      } else {
        for (let k = 1; k <= maxBin; k++) {
          const mNorm = modMagL[k] * normScale;
          const e = mNorm * mNorm;
          totalEnergy += e;
          if (k >= hfStart) hfEnergy += e;
          bandRaw[binToBand[k]] += e;
        }
      }

      for (let b = 0; b < bands; b++) {
        const cnt = bandCounts[b];
        if (cnt > 0) {
          bandRaw[b] = Math.sqrt(bandRaw[b] / cnt);
        }
      }

      // Fill sparse/empty low-frequency bands via nearest populated neighbor
      let lastVal = 0;
      for (let b = 0; b < bands; b++) {
        if (bandCounts[b] > 0) {
          lastVal = bandRaw[b];
        } else {
          bandRaw[b] = lastVal;
        }
      }
      let nextVal = lastVal;
      for (let b = bands - 1; b >= 0; b--) {
        if (bandCounts[b] > 0) {
          nextVal = bandRaw[b];
        } else if (bandRaw[b] === 0) {
          bandRaw[b] = nextVal;
        }
      }

      const atk = 0.25;
      const oneMinusAtk = 1.0 - atk;
      const rel = this.vocReleaseCoeff;
      const oneMinusRel = 1.0 - rel;

      for (let b = 0; b < bands; b++) {
        const raw = bandRaw[b];
        const prev = bandEnv[b];
        bandEnv[b] = raw > prev
          ? atk * prev + oneMinusAtk * raw
          : rel * prev + oneMinusRel * raw;
      }

      const hfRatio = totalEnergy > 1e-12 ? hfEnergy / totalEnergy : 0;
      this.vocSibGain =
        sibilance > 0.001 && hfRatio > 0.32
          ? clamp((hfRatio - 0.32) * 2.5, 0, 1) * sibilance
          : 0;
    }

    _synthesizeVocoderChannel(
      mag,
      phase,
      origMag,
      origPhase,
      modMag,
      modPhase,
      carMag,
      carPhase,
      sibSrcMagL,
      sibSrcMagR,
      numBins,
      mode,
      formantShift,
      mix
    ) {
      const bands = this.vocActiveBands || 24;
      const normScale = 1.0 / (this.fftSize * this.coherentGain * 0.5);
      const magKnee = this.fftSize * 1.05;
      const magCeiling = this.fftSize * 1.5;
      const maxBin = numBins - 2;
      const outMag = this.vocOutMag;
      const outPhase = this.vocOutPhase;

      outMag[0] = 0;
      outPhase[0] = 0;
      outMag[numBins - 1] = 0;
      outPhase[numBins - 1] = 0;

      if (mode === 'classic') {
        const bandEnv = this.vocBandEnv;
        const binPos = this.vocBinPos;
        const tilt = this.vocCarrierTilt;
        const sibStart = this.vocSibStartBin;
        const sibGain = this.vocSibGain;
        const maxBand = bands - 1;
        const bandShift = (formantShift / 89.4) * maxBand;

        for (let k = 1; k <= maxBin; k++) {
          const srcBand = clamp(binPos[k] - bandShift, 0, maxBand);
          const loB = Math.floor(srcBand);
          const hiB = loB + 1 < bands ? loB + 1 : maxBand;
          const frac = srcBand - loB;
          const envGain = bandEnv[loB] * (1.0 - frac) + bandEnv[hiB] * frac;

          const cMag = carMag[k] * tilt[k] * envGain * 2.4;
          const cPhase = carPhase[k];
          let resM = cMag;
          let resP = cPhase;

          if (k >= sibStart && sibGain > 0.001) {
            const sBase = sibSrcMagR
              ? Math.sqrt(0.5 * (sibSrcMagL[k] * sibSrcMagL[k] + sibSrcMagR[k] * sibSrcMagR[k]))
              : sibSrcMagL[k];
            const sibMag = sBase * sibGain * 0.9;
            if (sibMag > 1e-9) {
              const sibPhase = (this.nextRandomVocoder() * 2 - 1) * Math.PI;
              const sumRe = cMag * Math.cos(cPhase) + sibMag * Math.cos(sibPhase);
              const sumIm = cMag * Math.sin(cPhase) + sibMag * Math.sin(sibPhase);
              resM = Math.hypot(sumRe, sumIm);
              resP = resM > 1e-12 ? Math.atan2(sumIm, sumRe) : cPhase;
            }
          }

          if (resM > magKnee) {
            resM = softLimitMagnitude(resM, magKnee, magCeiling);
            this.diagnostics.spectralLimitingEvents++;
          }

          outMag[k] = Number.isFinite(resM) ? resM : 0;
          outPhase[k] = Number.isFinite(resP) ? resP : 0;
        }
      } else if (mode === 'raw') {
        for (let k = 1; k <= maxBin; k++) {
          let m = carMag[k] * (modMag[k] * normScale) * 4.0;
          if (m > magKnee) {
            m = softLimitMagnitude(m, magKnee, magCeiling);
            this.diagnostics.spectralLimitingEvents++;
          }
          outMag[k] = Number.isFinite(m) ? m : 0;
          outPhase[k] = Number.isFinite(carPhase[k]) ? carPhase[k] : 0;
        }
      } else {
        // 'phaseSwap'
        for (let k = 1; k <= maxBin; k++) {
          const modNorm = modMag[k] * normScale;
          const gate = modNorm >= 1e-4 ? 1.0 : modNorm * 10000.0;
          let m = carMag[k] * gate;
          if (m > magKnee) {
            m = softLimitMagnitude(m, magKnee, magCeiling);
            this.diagnostics.spectralLimitingEvents++;
          }
          outMag[k] = Number.isFinite(m) ? m : 0;
          outPhase[k] = Number.isFinite(modPhase[k]) ? modPhase[k] : 0;
        }
      }

      // Complex Dry/Wet Blend with original main track spectrum
      if (mix >= 0.999) {
        mag[0] = 0;
        phase[0] = 0;
        mag[numBins - 1] = 0;
        phase[numBins - 1] = 0;
        for (let k = 1; k <= maxBin; k++) {
          mag[k] = outMag[k];
          phase[k] = outPhase[k];
        }
      } else {
        const dryGain = 1.0 - mix;
        for (let k = 0; k < numBins; k++) {
          const dM = origMag[k];
          const dP = origPhase[k];
          const wM = outMag[k];
          const wP = outPhase[k];
          const reOut = dryGain * dM * Math.cos(dP) + mix * wM * Math.cos(wP);
          const imOut = dryGain * dM * Math.sin(dP) + mix * wM * Math.sin(wP);
          const resM = Math.hypot(reOut, imOut);
          mag[k] = Number.isFinite(resM) ? resM : 0;
          phase[k] = resM > 1e-12 && Number.isFinite(reOut) && Number.isFinite(imOut)
            ? Math.atan2(imOut, reOut)
            : 0;
        }
        if (!Number.isFinite(mag[0])) mag[0] = 0;
        if (!Number.isFinite(phase[0])) phase[0] = 0;
        if (!Number.isFinite(mag[numBins - 1])) mag[numBins - 1] = 0;
        if (!Number.isFinite(phase[numBins - 1])) phase[numBins - 1] = 0;
      }
    }

    /**
     * Synchronized Stereo Vocoder execution (M1.3):
     * Evaluates Stereo-Linked modulator energy across L and R at Vocoder's exact chain position.
     */
    applyVocoderStereo(magL, phaseL, magR, phaseR, numBins) {
      const p = this.params.vocoder;
      const mode = p.mode === 'raw' || p.mode === 'phaseSwap' ? p.mode : 'classic';
      const routing = p.routing === 'sidechainMod' ? 'sidechainMod' : 'mainMod';
      const formantShift = clamp(Number(p.formantShift) || 0, -12.0, 12.0);
      const sibilance = clamp(Number(p.sibilance) || 0, 0.0, 1.0);
      const rawMix = this._inStftLoop && this.paramSmoothingEnabled
        ? this.smoothedVocoderMix
        : p.mix;
      const mix = Number.isFinite(Number(rawMix)) ? clamp(Number(rawMix), 0.0, 1.0) : 1.0;

      if (mix < 0.001) return;

      const origMagL = this.vocInMagCopy;
      const origPhaseL = this.vocInPhaseCopy;
      const origMagR = this.vocInMagCopyR;
      const origPhaseR = this.vocInPhaseCopyR;

      for (let k = 0; k < numBins; k++) {
        origMagL[k] = magL[k];
        origPhaseL[k] = phaseL[k];
        origMagR[k] = magR[k];
        origPhaseR[k] = phaseR[k];
      }

      if (mode === 'classic') {
        if (routing === 'mainMod') {
          // Stereo-Linked RMS band envelope across L and R (energy-consistent, no phase cancellation)
          this._extractVocoderEnvelope(origMagL, origMagR, numBins, sibilance);
        } else {
          this._extractVocoderEnvelope(this.scMag, null, numBins, sibilance);
        }
      }

      // Synthesize L & R with synchronized per-module frame RNG so mono inputs stay mono on sibilance bursts
      const savedRng = this.rngVocoder;
      const modMagL = routing === 'mainMod' ? origMagL : this.scMag;
      const modPhaseL = routing === 'mainMod' ? origPhaseL : this.scPhase;
      const carMagL = routing === 'mainMod' ? this.scMag : origMagL;
      const carPhaseL = routing === 'mainMod' ? this.scPhase : origPhaseL;

      this._synthesizeVocoderChannel(
        magL,
        phaseL,
        origMagL,
        origPhaseL,
        modMagL,
        modPhaseL,
        carMagL,
        carPhaseL,
        routing === 'mainMod' ? origMagL : this.scMag,
        routing === 'mainMod' ? origMagR : null,
        numBins,
        mode,
        formantShift,
        mix
      );

      this.rngVocoder = savedRng;
      const modMagR = routing === 'mainMod' ? origMagR : this.scMag;
      const modPhaseR = routing === 'mainMod' ? origPhaseR : this.scPhase;
      const carMagR = routing === 'mainMod' ? this.scMag : origMagR;
      const carPhaseR = routing === 'mainMod' ? this.scPhase : origPhaseR;

      this._synthesizeVocoderChannel(
        magR,
        phaseR,
        origMagR,
        origPhaseR,
        modMagR,
        modPhaseR,
        carMagR,
        carPhaseR,
        routing === 'mainMod' ? origMagL : this.scMag,
        routing === 'mainMod' ? origMagR : null,
        numBins,
        mode,
        formantShift,
        mix
      );
    }

    /**
     * Backwards-compatible single-channel Vocoder entrypoint (used by direct unit tests).
     */
    applyVocoder(mag, phase, numBins, chIndex = 0) {
      const p = this.params.vocoder;
      const mode = p.mode === 'raw' || p.mode === 'phaseSwap' ? p.mode : 'classic';
      const routing = p.routing === 'sidechainMod' ? 'sidechainMod' : 'mainMod';
      const formantShift = clamp(Number(p.formantShift) || 0, -12.0, 12.0);
      const sibilance = clamp(Number(p.sibilance) || 0, 0.0, 1.0);
      const rawMix = Number(p.mix);
      const mix = Number.isFinite(rawMix) ? clamp(rawMix, 0.0, 1.0) : 1.0;

      if (mix < 0.001) return;

      const origMag = this.vocInMagCopy;
      const origPhase = this.vocInPhaseCopy;
      for (let k = 0; k < numBins; k++) {
        origMag[k] = mag[k];
        origPhase[k] = phase[k];
      }

      const modMag = routing === 'mainMod' ? origMag : this.scMag;
      const modPhase = routing === 'mainMod' ? origPhase : this.scPhase;
      const carMag = routing === 'mainMod' ? this.scMag : origMag;
      const carPhase = routing === 'mainMod' ? this.scPhase : origPhase;

      if (mode === 'classic' && chIndex === 0) {
        this._extractVocoderEnvelope(modMag, null, numBins, sibilance);
      }

      this._synthesizeVocoderChannel(
        mag,
        phase,
        origMag,
        origPhase,
        modMag,
        modPhase,
        carMag,
        carPhase,
        modMag,
        null,
        numBins,
        mode,
        formantShift,
        mix
      );
    }

    _analyzeRingToPolar(inputRing, frameStart, dstMag, dstPhase) {
      const N = this.fftSize;
      const numBins = this.numBins;
      const mask = this.ringMask;
      const winA = this.winA;
      const re = this.fftRe;
      const im = this.fftIm;

      for (let n = 0; n < N; n++) {
        re[n] = inputRing[(frameStart + n) & mask] * winA[n];
        im[n] = 0;
      }

      this.fft.forward(re, im);

      for (let k = 0; k < numBins; k++) {
        const r = re[k];
        const i = im[k];
        dstMag[k] = Math.hypot(r, i);
        dstPhase[k] = Math.atan2(i, r);
      }
    }

    _synthesizePolarToRing(srcMag, srcPhase, outputRing, frameStart) {
      const N = this.fftSize;
      const half = N >> 1;
      const mask = this.ringMask;
      const winS = this.winS;
      const re = this.fftRe;
      const im = this.fftIm;

      // Sanitize spectral bins before IFFT and track diagnostics (M1.5)
      let m0 = srcMag[0];
      let p0 = srcPhase[0];
      if (!Number.isFinite(m0) || !Number.isFinite(p0)) {
        this.diagnostics.nonFiniteSpectral++;
        m0 = 0;
        p0 = 0;
      }
      re[0] = m0 * Math.cos(p0);
      im[0] = 0;

      let mH = srcMag[half];
      let pH = srcPhase[half];
      if (!Number.isFinite(mH) || !Number.isFinite(pH)) {
        this.diagnostics.nonFiniteSpectral++;
        mH = 0;
        pH = 0;
      }
      re[half] = mH * Math.cos(pH);
      im[half] = 0;

      for (let k = 1; k < half; k++) {
        let m = srcMag[k];
        let p = srcPhase[k];
        if (!Number.isFinite(m) || !Number.isFinite(p)) {
          this.diagnostics.nonFiniteSpectral++;
          m = 0;
          p = 0;
        }
        const r = m * Math.cos(p);
        const i = m * Math.sin(p);
        re[k] = r;
        im[k] = i;
        re[N - k] = r;
        im[N - k] = -i;
      }

      this.fft.inverse(re, im);

      for (let n = 0; n < N; n++) {
        const idx = (frameStart + n) & mask;
        outputRing[idx] += re[n] * winS[n];
      }
    }

    /**
     * Synchronized Stereo STFT Frame Execution (M1.2 + M1.3 + M1.4 + M1.6):
     * Runs once per STFT hop on the single shared sample clock:
     *   1) Analysis FFT for A-L, A-R, and on-demand mono Sidechain B (at most once per frame)
     *   2) Frame-level parameter smoothing step
     *   3) Reorderable 11-module chain executed in lockstep for L and R at every chain position
     *   4) Synthesis IFFT + COLA Overlap-Add for A-L and A-R
     */
    processStereoStftFrame(frameStart) {
      const N = this.fftSize;
      const numBins = this.numBins;
      const mask = this.ringMask;
      const ch0 = this.channels[0];
      const ch1 = this.channels[1];
      const magL = ch0.mag;
      const phaseL = ch0.phase;
      const magR = ch1.mag;
      const phaseR = ch1.phase;

      this.frameIndex++;
      this._inStftLoop = true;

      // 1. Synchronized Analysis FFTs for L and R
      this._analyzeRingToPolar(ch0.inputRing, frameStart, magL, phaseL);
      this._analyzeRingToPolar(ch1.inputRing, frameStart, magR, phaseR);

      // 1b. On-demand mono Sidechain B forward FFT synchronized to exact same frameIndex (M1.3)
      if (!this.params.vocoder.bypass) {
        const scRing = this.scInputRing;
        const scRe = this.scFftRe;
        const scIm = this.scFftIm;
        const scMag = this.scMag;
        const scPhase = this.scPhase;
        const winA = this.winA;

        for (let n = 0; n < N; n++) {
          scRe[n] = scRing[(frameStart + n) & mask] * winA[n];
          scIm[n] = 0;
        }
        this.fft.forward(scRe, scIm);
        for (let k = 0; k < numBins; k++) {
          const sr = scRe[k];
          const si = scIm[k];
          scMag[k] = Math.hypot(sr, si);
          scPhase[k] = Math.atan2(si, sr);
        }
        this.scFrameIndex = this.frameIndex;
      }

      // 2. Capture Pre-FX spectrum for visualizer (stereo power-consistent mean)
      const preAccum = this.visPreAccum;
      for (let k = 0; k < numBins; k++) {
        preAccum[k] += 0.5 * (magL[k] + magR[k]);
      }

      // 3. Advance frame-level time-constant parameter smoothers once per frame
      this.stepFrameSmoothers();

      // 4. Reorderable 11-Module Spectral Chain (L & R lockstep per module)
      const order = this.chainOrder;
      for (let i = 0; i < order.length; i++) {
        const id = order[i];
        const mod = this.params[id];
        if (!mod) continue;

        if (id === 'blur') {
          if (mod.bypass) {
            for (let c = 0; c < 2; c++) {
              const ch = this.channels[c];
              const mArr = ch.mag;
              const pArr = ch.phase;
              const prevBlurPhase = ch.prevBlurPhase;
              const envMag = ch.envMag;
              for (let k = 0; k < numBins; k++) {
                prevBlurPhase[k] = pArr[k];
                envMag[k] = mArr[k];
              }
              ch.hasPrevBlurPhase = true;
              ch.wasFrozen = false;
              ch.freezeMix = 0;
            }
          } else {
            const savedRng = this.rngBlur;
            this.applyBlurFreeze(magL, phaseL, numBins, ch0);
            this.rngBlur = savedRng;
            this.applyBlurFreeze(magR, phaseR, numBins, ch1);
          }
          continue;
        }

        if (id === 'delay') {
          if (mod.bypass) {
            // Advance ring & invalidate current slot in O(1) so bypassing ages out stale echoes (M1.4)
            const maxFrames = this.maxDelayFrames;
            for (let c = 0; c < 2; c++) {
              const ch = this.channels[c];
              ch.delaySlotEpoch[ch.delayWriteFrame] = 0;
              ch.delayWriteFrame = (ch.delayWriteFrame + 1) % maxFrames;
            }
          } else {
            this.applySpectralDelay(magL, phaseL, numBins, ch0);
            this.applySpectralDelay(magR, phaseR, numBins, ch1);
          }
          continue;
        }

        if (id === 'pitch') {
          if (mod.bypass) {
            // Keep phase history synchronized during bypass for click-free reactivation (M1.6)
            for (let c = 0; c < 2; c++) {
              const ch = this.channels[c];
              const pArr = ch.phase;
              const prevIn = ch.prevInPhase;
              const synth = ch.synthPhase;
              for (let k = 0; k < numBins; k++) {
                const ph = pArr[k];
                prevIn[k] = ph;
                synth[k] = ph;
              }
              ch.hasPrevPitchPhase = true;
              ch.lastPitchPhaseLock = mod.phaseLock;
            }
          } else {
            this.applyPitchFreqShift(magL, phaseL, numBins, ch0);
            this.applyPitchFreqShift(magR, phaseR, numBins, ch1);
          }
          continue;
        }

        if (id === 'warp') {
          if (mod.bypass) {
            for (let c = 0; c < 2; c++) {
              const ch = this.channels[c];
              const pArr = ch.phase;
              const prevIn = ch.warpPrevInPhase;
              const synth = ch.warpSynthPhase;
              for (let k = 0; k < numBins; k++) {
                const ph = pArr[k];
                prevIn[k] = ph;
                synth[k] = ph;
              }
              ch.hasPrevWarpPhase = true;
            }
          } else {
            this.applySpectralWarp(magL, phaseL, numBins, ch0, true);
            this.applySpectralWarp(magR, phaseR, numBins, ch1, false);
          }
          continue;
        }

        if (id === 'decimator') {
          if (mod.bypass) {
            ch0.decimatorCounter = 0;
            ch1.decimatorCounter = 0;
            ch0.decimatorGateEnv.fill(1.0);
            ch1.decimatorGateEnv.fill(1.0);
          } else {
            this.applyDecimator(magL, numBins, ch0);
            this.applyDecimator(magR, numBins, ch1);
          }
          continue;
        }

        if (id === 'pan') {
          if (mod.bypass) {
            // Keep pan angle smoothers centered during bypass so re-enabling glides smoothly
            ch0.panSmoothedAngle.fill(QUARTER_PI);
            ch1.panSmoothedAngle.fill(QUARTER_PI);
          } else {
            this.applySpectralPan(magL, numBins, ch0, 0, true);
            this.applySpectralPan(magR, numBins, ch1, 1, false);
          }
          continue;
        }

        if (id === 'vocoder') {
          if (mod.bypass) {
            this.vocSibGain = 0;
          } else {
            this.applyVocoderStereo(magL, phaseL, magR, phaseR, numBins);
          }
          continue;
        }

        if (mod.bypass) continue;

        if (id === 'filter') {
          this.applyFilter(magL, numBins);
          this.applyFilter(magR, numBins);
        } else if (id === 'quantizer') {
          this.applyQuantizer(magL, numBins);
          this.applyQuantizer(magR, numBins);
        } else if (id === 'tracer') {
          this.applySpectralTracer(magL, numBins);
          this.applySpectralTracer(magR, numBins);
        } else if (id === 'phase') {
          const savedRng = this.rngPhase;
          this.applyPhaseMangler(phaseL, numBins);
          this.rngPhase = savedRng;
          this.applyPhaseMangler(phaseR, numBins);
        }
      }

      this._inStftLoop = false;

      // 5. Capture Post-FX spectrum for visualizer
      const postAccum = this.visPostAccum;
      for (let k = 0; k < numBins; k++) {
        postAccum[k] += 0.5 * (magL[k] + magR[k]);
      }
      this.visAccumCount++;

      // 6. Synchronized Synthesis IFFT + Overlap-Add for L and R
      this._synthesizePolarToRing(magL, phaseL, ch0.outputRing, frameStart);
      this._synthesizePolarToRing(magR, phaseR, ch1.outputRing, frameStart);
    }

    /**
     * Backwards-compatible single-channel STFT frame helper (delegates if called directly).
     */
    processStftFrame(chState, recordVis, chIndex = 0) {
      const N = this.fftSize;
      const mask = this.ringMask;
      const frameStart = (chState.writePos + 1 - N) & mask;
      this.processStereoStftFrame(frameStart);
    }

    /**
     * Processes one Web Audio render quantum of ANY size (32, 64, 128, 256, irregular, multi-hop)
     * using a single synchronized sample clock for A-L, A-R, and Sidechain B. Zero heap allocations.
     *
     * @param {ArrayLike<Float32Array>} inputChannels
     * @param {ArrayLike<Float32Array>} outputChannels
     * @param {ArrayLike<Float32Array> | null} [sidechainChannels]
     */
    processBlock(inputChannels, outputChannels, sidechainChannels = null, startOffset = 0, segLen = -1) {
      if (!outputChannels || outputChannels.length === 0) return false;
      const totalLen = outputChannels[0].length;
      if (totalLen === 0) return false;
      const start = startOffset > 0 ? startOffset : 0;
      const blockSize = segLen >= 0 ? Math.min(segLen, totalLen - start) : totalLen - start;
      if (blockSize <= 0) return false;
      const end = start + blockSize;

      const inCount = inputChannels ? inputChannels.length : 0;
      const outCount = outputChannels.length;

      const inBufL = inCount > 0 ? inputChannels[0] : null;
      const inBufR = inCount > 1 ? inputChannels[1] : inBufL;
      const outBufL = outputChannels[0];
      const outBufR = outCount > 1 ? outputChannels[1] : null;

      const scCount = sidechainChannels ? sidechainChannels.length : 0;
      const scBufL = scCount > 0 ? sidechainChannels[0] : null;
      const scBufR = scCount > 1 ? sidechainChannels[1] : null;
      this.scConnected = Boolean(scBufL);

      const ch0 = this.channels[0];
      const ch1 = this.channels[1];
      const inRingL = ch0.inputRing;
      const inRingR = ch1.inputRing;
      const outRingL = ch0.outputRing;
      const outRingR = ch1.outputRing;
      const dryRingL = ch0.dryDelayRing;
      const dryRingR = ch1.dryDelayRing;
      const scRing = this.scInputRing;

      const N = this.fftSize;
      const hopSize = this.hopSize;
      const mask = this.ringMask;

      const dryWetTarget = this._dryWetTarget;
      let wetMix = this.dryWetCurrent;
      const smoothDryWet = this.paramSmoothingEnabled && Math.abs(dryWetTarget - wetMix) > 1e-6;
      const dwAlpha = this.dryWetSampleAlpha;
      const dwOneMinusAlpha = 1 - dwAlpha;
      const limiterOn = this.masterLimiterEnabled;

      let writePos = this.writePos;
      let hopCounter = this.hopCounter;
      let localPeakIn = 0;
      let localPeakOut = 0;
      let localPeakSc = 0;

      for (let i = start; i < end; i++) {
        // 1. Read & sanitize Main A (L & R)
        let xL = inBufL ? inBufL[i] : 0;
        let xR = inBufR ? inBufR[i] : 0;
        if (!Number.isFinite(xL)) {
          this.diagnostics.nonFiniteInputs++;
          xL = 0;
        }
        if (!Number.isFinite(xR)) {
          this.diagnostics.nonFiniteInputs++;
          xR = 0;
        }

        const absXL = xL < 0 ? -xL : xL;
        const absXR = xR < 0 ? -xR : xR;
        if (absXL > localPeakIn) localPeakIn = absXL;
        if (absXR > localPeakIn) localPeakIn = absXR;

        // 2. Continuously read & sanitize Sidechain B (even when Vocoder is bypassed, M1.3)
        let sc = 0;
        if (scBufL) {
          let sL = scBufL[i];
          if (!Number.isFinite(sL)) {
            this.diagnostics.nonFiniteInputs++;
            sL = 0;
          }
          if (scBufR) {
            let sR = scBufR[i];
            if (!Number.isFinite(sR)) {
              this.diagnostics.nonFiniteInputs++;
              sR = 0;
            }
            sc = (sL + sR) * 0.5;
          } else {
            sc = sL;
          }
          const absSc = sc < 0 ? -sc : sc;
          if (absSc > localPeakSc) localPeakSc = absSc;
        }

        // 3. Synchronized write to all three rings at the exact same writePos
        inRingL[writePos] = xL;
        inRingR[writePos] = xR;
        dryRingL[writePos] = xL;
        dryRingR[writePos] = xR;
        scRing[writePos] = sc;

        hopCounter++;

        // 4. Shared hop boundary -> execute synchronized stereo STFT frame
        if (hopCounter === hopSize) {
          hopCounter = 0;
          this.writePos = writePos;
          ch0.writePos = writePos;
          ch1.writePos = writePos;
          const frameStart = (writePos + 1 - N) & mask;
          this.processStereoStftFrame(frameStart);
        }

        // 5. Latency-compensated Dry/Wet mix & output protection stage (M1.10)
        if (smoothDryWet) {
          wetMix = wetMix * dwAlpha + dryWetTarget * dwOneMinusAlpha;
        } else {
          wetMix = dryWetTarget;
        }
        const dryMix = 1 - wetMix;

        const readPos = (writePos + 1 - N) & mask;
        const wetL = outRingL[readPos];
        const wetR = outRingR[readPos];
        outRingL[readPos] = 0;
        outRingR[readPos] = 0;

        const dryL = dryRingL[readPos];
        const dryR = dryRingR[readPos];

        let yL = dryL * dryMix + wetL * wetMix;
        let yR = dryR * dryMix + wetR * wetMix;

        if (!Number.isFinite(yL)) {
          this.diagnostics.nonFiniteOutputs++;
          yL = 0;
        } else if (limiterOn) {
          if (yL > 0.85 || yL < -0.85) this.diagnostics.outputClippingEvents++;
          yL = softClip(yL);
        }

        if (!Number.isFinite(yR)) {
          this.diagnostics.nonFiniteOutputs++;
          yR = 0;
        } else if (limiterOn) {
          if (yR > 0.85 || yR < -0.85) this.diagnostics.outputClippingEvents++;
          yR = softClip(yR);
        }

        outBufL[i] = yL;
        if (outBufR) outBufR[i] = yR;

        const absYL = yL < 0 ? -yL : yL;
        const absYR = yR < 0 ? -yR : yR;
        if (absYL > localPeakOut) localPeakOut = absYL;
        if (outBufR && absYR > localPeakOut) localPeakOut = absYR;

        writePos = (writePos + 1) & mask;
      }

      this.writePos = writePos;
      this.hopCounter = hopCounter;
      ch0.writePos = writePos;
      ch1.writePos = writePos;
      ch0.hopCounter = hopCounter;
      ch1.hopCounter = hopCounter;
      this.dryWetCurrent = Math.abs(dryWetTarget - wetMix) <= 1e-6 ? dryWetTarget : wetMix;

      // Mirror extra output channels (> 2) safely if present (zero allocation)
      if (outCount > 2) {
        for (let ch = 2; ch < outCount; ch++) {
          const dst = outputChannels[ch];
          for (let i = start; i < end; i++) {
            dst[i] = outBufL[i];
          }
        }
      }

      if (localPeakIn > this.peakIn) this.peakIn = localPeakIn;
      if (localPeakOut > this.peakOut) this.peakOut = localPeakOut;
      if (localPeakSc > this.peakSc) this.peakSc = localPeakSc;

      this.visSampleCounter += blockSize;
      if (this.visSampleCounter >= this.visIntervalSamples) {
        this.visSampleCounter = 0;
        const count = this.visAccumCount;
        const numBins = this.numBins;
        const scale = count > 0 ? 1 / (count * this.fftSize * this.coherentGain * 0.5) : 0;

        if (count > 0) {
          for (let k = 0; k < numBins; k++) {
            this.visPre[k] = this.visPreAccum[k] * scale;
            this.visPost[k] = this.visPostAccum[k] * scale;
            this.visPreAccum[k] = 0;
            this.visPostAccum[k] = 0;
          }
          this.visAccumCount = 0;
        }
        this.visPending = true;
        return true;
      }

      return false;
    }

    consumeVisualFrame() {
      this.visPending = false;
      const peakIn = this.peakIn;
      const peakOut = this.peakOut;
      const peakSc = this.peakSc;
      this.peakIn = 0;
      this.peakOut = 0;
      this.peakSc = 0;
      return {
        pre: this.visPre,
        post: this.visPost,
        fftSize: this.fftSize,
        sampleRate: this.sampleRate,
        peakIn,
        peakOut,
        peakSc,
      };
    }
  }

  return {
    NUM_BANDS,
    MIN_FREQ,
    MAX_FREQ,
    VALID_MODULE_IDS,
    STATEFUL_MODULE_IDS,
    STATE_POLICIES,
    IMPLEMENTED_STATE_POLICIES,
    RESERVED_STATE_POLICIES,
    DEFAULT_RNG_SEEDS,
    PARAM_SPECS,
    QUANTIZER_SCALES,
    wrapPhase,
    softLimitMagnitude,
    softClip,
    Radix2FFT,
    createWindowPair,
    buildLogBandMap,
    SpectralProcessor,
  };
}

export const dspCore = createDspBundle();
