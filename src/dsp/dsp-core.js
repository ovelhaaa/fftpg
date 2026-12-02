/**
 * Spectral Lab — Pure Vanilla JS Real-Time DSP Core (v2)
 * Self-contained bundle factory so both unit tests and Blob AudioWorklet
 * execute the exact same minified-safe DSP code with zero external dependencies.
 * Strict zero heap allocations inside processBlock() / processStftFrame().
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

  function wrapPhase(p) {
    let x = p;
    if (x > Math.PI || x <= -Math.PI) {
      x = x - TWO_PI * Math.round(x / TWO_PI);
    }
    return x;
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
        // rectangular
        w = 1.0;
      }
      winA[n] = w;
      winS[n] = w;
    }

    // Exact sample-wise COLA normalization per hop phase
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
   * Core STFT + 11-Module Reorderable Spectral Processor (with Dual-Input Sidechain).
   * Zero heap allocations inside processBlock() / processStftFrame().
   */
  class SpectralProcessor {
    constructor(sampleRate = 48000, initialConfig = {}) {
      this.sampleRate = sampleRate;
      this.maxChannels = 2;

      // Global STFT settings
      this.fftSize = initialConfig.fftSize || 2048;
      this.overlap = initialConfig.overlap || 4;
      this.windowType = initialConfig.windowType || 'hann';
      this.dryWet = initialConfig.dryWet !== undefined ? initialConfig.dryWet : 1.0;

      // Module execution order (11 modules)
      this.chainOrder = initialConfig.chainOrder
        ? initialConfig.chainOrder.slice()
        : VALID_MODULE_IDS.slice();

      // Module parameters
      this.params = {
        filter: {
          bypass: false,
          curveDb: new Float32Array(NUM_BANDS), // 0 dB flat by default
        },
        quantizer: {
          bypass: true,
          root: 0, // 0..11 (C..B)
          scale: 'minor9',
          depth: 0.85, // 0..1
          sharpness: 0.65, // 0.1..1.0
        },
        blur: {
          bypass: true,
          attack: 0.05, // seconds (0..3)
          release: 0.35, // seconds (0..3)
          freeze: false,
          phaseMode: 'random', // 'random' | 'propagate'
        },
        delay: {
          bypass: true,
          curve: new Float32Array(NUM_BANDS), // 0..1 (0..2000ms)
          feedback: 0.45,
          spread: 0.0, // -1..+1
          mix: 0.6,
        },
        pitch: {
          bypass: true,
          pitchSemitones: 0, // -12..+12
          freqShiftHz: 0, // -500..+500
          phaseLock: true,
        },
        tracer: {
          bypass: true,
          topN: 24, // 1..128
          invert: false,
          contrast: 0.0, // -1..+1
        },
        decimator: {
          bypass: true,
          gateThresh: 0.0, // 0..1
          gateSmooth: 0.5, // 0..1
          binGroup: 1, // 1..16
          frameHold: 1, // 1..32
        },
        phase: {
          bypass: true,
          jitter: 0.0, // 0..1
          crush: 0, // 0 (off) or 1..16 (pi/n)
          zeroPhase: false,
        },
        pan: {
          bypass: true,
          mode: 'curve', // 'curve' | 'alternate' | 'drift'
          width: 0.85, // 0..1
          rate: 0.25, // 0.05..2.0 Hz
          curvePan: new Float32Array(NUM_BANDS), // -1 (L) .. 0 (C) .. +1 (R)
        },
        warp: {
          bypass: true,
          mode: 'stretch', // 'stretch' | 'wave' | 'mirror'
          amount: 0.0, // -1.0 .. +1.0
          pivotHz: 440, // 80 .. 4000 Hz
          lfoRate: 0.0, // 0.0 .. 2.0 Hz
          mix: 1.0, // 0.0 .. 1.0
          phaseMode: 'vocoder', // 'vocoder' | 'raw'
        },
        vocoder: {
          bypass: true,
          mode: 'classic', // 'classic' | 'raw' | 'phaseSwap'
          routing: 'mainMod', // 'mainMod' | 'sidechainMod'
          bands: 24, // 8 | 16 | 24 | 32 | 48
          formantShift: 0.0, // -12.0 .. +12.0 st
          release: 0.035, // 0.005 .. 0.5 s
          sibilance: 0.40, // 0.0 .. 1.0
          mix: 1.0, // 0.0 .. 1.0
        },
      };

      // Default delay curve = 0.25 (500ms)
      for (let b = 0; b < NUM_BANDS; b++) {
        this.params.delay.curve[b] = 0.25;
      }

      // Fast deterministic xorshift32 PRNG (no allocations)
      this.rngState = 0x13579bdf;

      // Spectral Pan drift LFO phase (shared across L/R for each frame)
      this.panDriftPhase = 0;

      // Telemetry / visualizer throttle
      this.visIntervalSamples = Math.max(128, Math.floor(this.sampleRate / 30));
      this.visSampleCounter = 0;
      this.visPending = false;
      this.peakIn = 0;
      this.peakOut = 0;
      this.peakSc = 0;

      this.configure(this.fftSize, this.overlap, this.windowType);
    }

    nextRandom() {
      let x = this.rngState | 0;
      x ^= x << 13;
      x ^= x >>> 17;
      x ^= x << 5;
      this.rngState = x;
      return (x >>> 0) / 4294967296;
    }

    configure(fftSize, overlap, windowType) {
      const validFft = [512, 1024, 2048, 4096].includes(fftSize) ? fftSize : 2048;
      const validOverlap = [2, 4, 8].includes(overlap) ? overlap : 4;
      const validWindow = ['hann', 'blackman', 'rectangular'].includes(windowType)
        ? windowType
        : 'hann';

      this.fftSize = validFft;
      this.overlap = validOverlap;
      this.windowType = validWindow;
      this.hopSize = validFft / validOverlap;
      this.numBins = (validFft >> 1) + 1;
      this.latencySamples = validFft - 1;

      this.fft = new Radix2FFT(validFft);
      const { winA, winS, coherentGain } = createWindowPair(validFft, validOverlap, validWindow);
      this.winA = winA;
      this.winS = winS;
      this.coherentGain = coherentGain;

      // Ring buffers: size = 2 * N (always power of 2)
      this.ringSize = validFft * 2;
      this.ringMask = this.ringSize - 1;

      // Band mapping
      const map = buildLogBandMap(validFft, this.sampleRate, NUM_BANDS);
      this.binBandLow = map.binBandLow;
      this.binBandHigh = map.binBandHigh;
      this.binBandFrac = map.binBandFrac;

      // Filter linear gain per bin
      this.binFilterGain = new Float32Array(this.numBins);
      this.updateFilterGains();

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

      // Per-channel state (strictly pre-allocated)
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

          // Blur & Freeze state
          envMag: new Float32Array(this.numBins),
          frozenMag: new Float32Array(this.numBins),
          frozenPhase: new Float32Array(this.numBins),
          frozenPhaseDelta: new Float32Array(this.numBins),
          prevBlurPhase: new Float32Array(this.numBins),
          hasPrevBlurPhase: false,
          wasFrozen: false,
          freezeMix: 0,

          // Spectral Delay circular frame buffer (complex Cartesian, flattened [frame * numBins + k])
          delayReBuf: new Float32Array(this.maxDelayFrames * this.numBins),
          delayImBuf: new Float32Array(this.maxDelayFrames * this.numBins),
          delayWriteFrame: 0,

          // Phase Vocoder state
          prevInPhase: new Float32Array(this.numBins),
          synthPhase: new Float32Array(this.numBins),

          // Gate & Decimator state
          decimatorHoldMag: new Float32Array(this.numBins),
          decimatorGateEnv,
          decimatorCounter: 0,

          // Spectral Pan temporal angle smoothing
          panSmoothedAngle,

          // Spectral Stretch & Warp per-channel state
          warpPrevInPhase: new Float32Array(this.numBins),
          warpSynthPhase: new Float32Array(this.numBins),
          warpLfoPhase: 0,
        });
      }

      // Shared scratch buffers (zero alloc per frame)
      this.fftRe = new Float32Array(validFft);
      this.fftIm = new Float32Array(validFft);
      this.mag = new Float32Array(this.numBins);
      this.phase = new Float32Array(this.numBins);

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

      this.updateBlurCoeffs();
      this.updateVocoderBandMap();
      this.updateVocoderCoeffs();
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
      // Map sharpness [0.1..1.0] -> Gaussian sigma [0.45..0.06] semitones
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

      out[0] = QUARTER_PI; // Keep DC centered

      if (mode === 'alternate') {
        for (let k = 1; k < numBins; k++) {
          const pan = (k & 1) === 0 ? -1.0 : 1.0;
          out[k] = (pan * width + 1.0) * QUARTER_PI;
        }
      } else {
        // 'curve' (and base fallback)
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
        const bandPos = (lo + frac) / (NUM_BANDS - 1); // 0..1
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
      const validBands = [8, 16, 24, 32, 48];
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

    setChainOrder(order) {
      if (!Array.isArray(order)) return;
      const filtered = order.filter((id) => VALID_MODULE_IDS.includes(id));
      for (let i = 0; i < VALID_MODULE_IDS.length; i++) {
        const id = VALID_MODULE_IDS[i];
        if (!filtered.includes(id)) filtered.push(id);
      }
      this.chainOrder = filtered;
    }

    setModuleParam(moduleId, key, value) {
      const mod = this.params[moduleId];
      if (!mod) return;

      if (moduleId === 'filter' && key === 'curveDb') {
        for (let i = 0; i < NUM_BANDS && i < value.length; i++) {
          mod.curveDb[i] = clamp(Number(value[i]) || 0, -60, 6);
        }
        this.updateFilterGains();
        return;
      }

      if (moduleId === 'delay' && key === 'curve') {
        for (let i = 0; i < NUM_BANDS && i < value.length; i++) {
          mod.curve[i] = clamp(Number(value[i]) || 0, 0, 1);
        }
        this.updateDelayBins();
        return;
      }

      if (moduleId === 'pan' && key === 'curvePan') {
        for (let i = 0; i < NUM_BANDS && i < value.length; i++) {
          mod.curvePan[i] = clamp(Number(value[i]) || 0, -1, 1);
        }
        this.updatePanAngles();
        return;
      }

      mod[key] = value;

      if (moduleId === 'blur' && (key === 'attack' || key === 'release')) {
        this.updateBlurCoeffs();
      } else if (moduleId === 'delay' && key === 'spread') {
        this.updateDelayBins();
      } else if (
        moduleId === 'quantizer' &&
        (key === 'root' || key === 'scale' || key === 'depth' || key === 'sharpness')
      ) {
        this.updateQuantizerGains();
      } else if (moduleId === 'pan' && (key === 'mode' || key === 'width')) {
        this.updatePanAngles();
      } else if (moduleId === 'vocoder' && key === 'bands') {
        this.updateVocoderBandMap();
      } else if (moduleId === 'vocoder' && key === 'release') {
        this.updateVocoderCoeffs();
      }
    }

    applyFullState(state) {
      if (!state) return;
      if (state.global) {
        const g = state.global;
        const needReconfig =
          (g.fftSize && g.fftSize !== this.fftSize) ||
          (g.overlap && g.overlap !== this.overlap) ||
          (g.windowType && g.windowType !== this.windowType);
        if (g.dryWet !== undefined) this.dryWet = clamp(Number(g.dryWet), 0, 1);
        if (needReconfig) {
          this.configure(
            g.fftSize || this.fftSize,
            g.overlap || this.overlap,
            g.windowType || this.windowType
          );
        }
      }
      if (state.chainOrder) {
        this.setChainOrder(state.chainOrder);
      }
      if (state.modules) {
        for (const id of Object.keys(state.modules)) {
          const modState = state.modules[id];
          if (!this.params[id] || !modState) continue;
          for (const key of Object.keys(modState)) {
            this.setModuleParam(id, key, modState[key]);
          }
        }
      }
    }

    // --- 11 Spectral Modules (all zero-allocation in-place) ---

    applyFilter(mag, numBins) {
      const gains = this.binFilterGain;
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
            const liveE = hasPrev
              ? (m > prevE
                ? atk * prevE + oneMinusAtk * m
                : rel * prevE + oneMinusRel * m)
              : m;
            env[k] = liveE;
            fMag[k] = liveE > 0 ? liveE : m;
            fPhase[k] = phase[k];
            fDelta[k] = hasPrev ? wrapPhase(phase[k] - prevPhase[k]) : omega[k];
          }
          chState.wasFrozen = true;
        } else {
          // Keep live envelope updated in background for click-free unfreeze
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
            phase[k] = (this.nextRandom() * 2 - 1) * Math.PI;
          } else {
            const nextP = wrapPhase(fPhase[k] + fDelta[k]);
            fPhase[k] = nextP;
            phase[k] = nextP;
          }
        }
      } else {
        // Short ~3-frame complex crossfade between live envelope and frozen frame
        const liveGain = 1 - fMix;
        for (let k = 0; k < numBins; k++) {
          const inP = phase[k];
          prevPhase[k] = inP;

          let frzP;
          if (isRandom) {
            frzP = (this.nextRandom() * 2 - 1) * Math.PI;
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
      const fb = clamp(p.feedback, 0, 0.94);
      const mix = clamp(p.mix, 0, 1);
      const dryGain = 1 - mix;
      const maxFrames = this.maxDelayFrames;
      const writeFrame = chState.delayWriteFrame;
      const reBuf = chState.delayReBuf;
      const imBuf = chState.delayImBuf;
      const delayFrames = this.binDelayFrames;
      const writeOffset = writeFrame * numBins;
      const magCap = this.fftSize * 2.0;

      for (let k = 0; k < numBins; k++) {
        const dFrames = delayFrames[k];
        const inM = mag[k];
        const inP = phase[k];
        const inRe = inM * Math.cos(inP);
        const inIm = inM * Math.sin(inP);

        let readFrame = writeFrame - dFrames;
        if (readFrame < 0) readFrame += maxFrames;
        const readIdx = readFrame * numBins + k;

        const delRe = dFrames === 0 ? inRe : reBuf[readIdx];
        const delIm = dFrames === 0 ? inIm : imBuf[readIdx];

        let storeRe = inRe + fb * delRe;
        let storeIm = inIm + fb * delIm;
        const storeMag = Math.hypot(storeRe, storeIm);
        if (storeMag > magCap) {
          const scale = (magCap * Math.tanh(storeMag / magCap)) / storeMag;
          storeRe *= scale;
          storeIm *= scale;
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

      chState.delayWriteFrame = (writeFrame + 1) % maxFrames;
    }

    applyPitchFreqShift(mag, phase, numBins, chState) {
      const p = this.params.pitch;
      const semi = p.pitchSemitones;
      const fShiftHz = p.freqShiftHz;
      const prevInPhase = chState.prevInPhase;
      const synthPhase = chState.synthPhase;

      if (Math.abs(semi) < 0.001 && Math.abs(fShiftHz) < 0.1) {
        for (let k = 0; k < numBins; k++) {
          prevInPhase[k] = phase[k];
          synthPhase[k] = phase[k];
        }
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

      for (let k = 0; k < numBins; k++) {
        const ph = phase[k];
        inPhaseCopy[k] = ph;
        let dp = ph - prevInPhase[k];
        prevInPhase[k] = ph;
        dp -= omega[k];
        dp = wrapPhase(dp);
        trueFreq[k] = k + dp * invTwoPiHop;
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
            const shiftedPeakFreq = trueFreq[srcPeak] * pitchRatio + binShift;
            synthPhase[destPeak] = wrapPhase(
              synthPhase[destPeak] + shiftedPeakFreq * twoPiHopOverN
            );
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
            const interpTrueFreq = trueFreq[lo] * oneMinusFrac + trueFreq[hi] * frac;
            const targetFreq = interpTrueFreq * pitchRatio + binShift;

            synthPhase[dest] = wrapPhase(synthPhase[dest] + targetFreq * twoPiHopOverN);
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
          ph = wrapPhase(ph + (this.nextRandom() * 2 - 1) * Math.PI * jitter);
        }
        if (hasCrush) {
          ph = wrapPhase(Math.round(ph * invStep) * step);
        }
        phase[k] = ph;
      }
    }

    applySpectralPan(mag, numBins, chState, chIndex) {
      const p = this.params.pan;
      const width = clamp(Number(p.width) || 0, 0, 1);
      const smoothed = chState.panSmoothedAngle;
      const smoothPrev = 0.6;
      const smoothCurr = 0.4;
      const isLeft = chIndex === 0;

      if (p.mode === 'drift') {
        // Advance LFO once per STFT frame on channel 0 so L and R use identical angles
        if (isLeft) {
          const rateHz = clamp(Number(p.rate) || 0.25, 0.05, 2.0);
          this.panDriftPhase += TWO_PI * rateHz * (this.hopSize / this.sampleRate);
          if (this.panDriftPhase >= TWO_PI) {
            this.panDriftPhase -= TWO_PI * Math.floor(this.panDriftPhase / TWO_PI);
          }
        }

        const basePhase = this.panDriftPhase;
        const offsets = this.binDriftOffset;
        const angles = this.binPanAngle;

        if (isLeft) {
          angles[0] = QUARTER_PI;
          for (let k = 1; k < numBins; k++) {
            const pan = Math.sin(basePhase + offsets[k]) * width;
            angles[k] = (pan + 1.0) * QUARTER_PI;
          }
        }

        for (let k = 0; k < numBins; k++) {
          const ang = clamp(smoothed[k] * smoothPrev + angles[k] * smoothCurr, 0, HALF_PI);
          smoothed[k] = ang;
          const gain = isLeft ? SQRT2 * Math.cos(ang) : SQRT2 * Math.sin(ang);
          mag[k] *= gain;
        }
        return;
      }

      // 'curve' or 'alternate' using precomputed binPanAngle table
      const angles = this.binPanAngle;
      for (let k = 0; k < numBins; k++) {
        const ang = clamp(smoothed[k] * smoothPrev + angles[k] * smoothCurr, 0, HALF_PI);
        smoothed[k] = ang;
        const gain = isLeft ? SQRT2 * Math.cos(ang) : SQRT2 * Math.sin(ang);
        mag[k] *= gain;
      }
    }

    applySpectralWarp(mag, phase, numBins, chState) {
      const p = this.params.warp;
      const mode = p.mode === 'wave' || p.mode === 'mirror' ? p.mode : 'stretch';
      const amount = clamp(Number(p.amount) || 0, -1.0, 1.0);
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

      // 2. Copy input polar frame & analyze true instantaneous frequency per bin
      for (let k = 0; k < numBins; k++) {
        const m = mag[k];
        const ph = phase[k];
        inMagCopy[k] = m;
        inPhaseCopy[k] = ph;
        const dp = wrapPhase(ph - prevInPhase[k] - omega[k]);
        prevInPhase[k] = ph;
        trueFreq[k] = k + dp * invTwoPiHop;
      }

      // 3. Advance internal LFO and compute pivot bin
      if (lfoRate > 0.001) {
        chState.warpLfoPhase =
          (chState.warpLfoPhase + TWO_PI * lfoRate * (hopSize / this.sampleRate)) % TWO_PI;
      }

      const binHz = this.sampleRate / this.fftSize;
      const maxPivot = numBins - 3;
      const basePivotBin = clamp(pivotHz / binHz, 1.5, maxPivot);
      let pivotBin = basePivotBin;
      if ((mode === 'stretch' || mode === 'mirror') && lfoRate > 0.001) {
        pivotBin = clamp(
          basePivotBin * Math.pow(2, 0.25 * Math.sin(chState.warpLfoPhase)),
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
      const wavePhase = chState.warpLfoPhase;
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
          // 'mirror'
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
          const interpTrueFreq = trueFreq[lo] * oneMinusFrac + trueFreq[hi] * frac;
          let targetFreq;
          if (mode === 'mirror') {
            targetFreq = Math.max(0.5, dest - (interpTrueFreq - srcPos));
          } else {
            targetFreq = interpTrueFreq * (dest / srcPos);
          }
          wPhase = wrapPhase(synthPhase[dest] + targetFreq * twoPiHopOverN);
          synthPhase[dest] = wPhase;
        } else {
          // Raw phase interpolation via unit phasor (avoids ±pi wrap discontinuities)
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

      // 5. Complex Dry/Wet Blend (Cartesian domain) with direct shortcut at mix >= 0.999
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
        // Keep DC and Nyquist finite and clean
        if (!Number.isFinite(mag[0])) mag[0] = 0;
        if (!Number.isFinite(phase[0])) phase[0] = 0;
        if (!Number.isFinite(mag[numBins - 1])) mag[numBins - 1] = 0;
        if (!Number.isFinite(phase[numBins - 1])) phase[numBins - 1] = 0;
      }
    }

    applyVocoder(mag, phase, numBins, chIndex = 0) {
      const p = this.params.vocoder;
      const mode = p.mode === 'raw' || p.mode === 'phaseSwap' ? p.mode : 'classic';
      const routing = p.routing === 'sidechainMod' ? 'sidechainMod' : 'mainMod';
      const bands = this.vocActiveBands || 24;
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

      const normScale = 1.0 / (this.fftSize * this.coherentGain * 0.5);
      const magCap = this.fftSize * 1.5;
      const maxBin = numBins - 2;
      const outMag = this.vocOutMag;
      const outPhase = this.vocOutPhase;

      outMag[0] = 0;
      outPhase[0] = 0;
      outMag[numBins - 1] = 0;
      outPhase[numBins - 1] = 0;

      if (mode === 'classic') {
        const bandRaw = this.vocBandRaw;
        const bandEnv = this.vocBandEnv;
        const bandCounts = this.vocBandBinCount;
        const binToBand = this.vocBinToBand;
        const binPos = this.vocBinPos;
        const tilt = this.vocCarrierTilt;
        const hfStart = this.vocHfStartBin;
        const sibStart = this.vocSibStartBin;

        // Extract modulator band envelopes & sibilance only on channel 0 to preserve envelope timing in stereo
        if (chIndex === 0) {
          for (let b = 0; b < bands; b++) {
            bandRaw[b] = 0;
          }

          let totalEnergy = 0;
          let hfEnergy = 0;

          for (let k = 1; k <= maxBin; k++) {
            const mNorm = modMag[k] * normScale;
            const e = mNorm * mNorm;
            totalEnergy += e;
            if (k >= hfStart) hfEnergy += e;
            bandRaw[binToBand[k]] += e;
          }

          // RMS energy per populated band
          for (let b = 0; b < bands; b++) {
            const cnt = bandCounts[b];
            if (cnt > 0) {
              bandRaw[b] = Math.sqrt(bandRaw[b] / cnt);
            }
          }

          // Fill any sparse/empty low-frequency bands via nearest populated neighbor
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

          // Fast fixed attack (0.25) and configurable release envelope follower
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

          // Sibilance detector (unvoiced consonant high-frequency ratio > 0.32)
          const hfRatio = totalEnergy > 1e-12 ? hfEnergy / totalEnergy : 0;
          this.vocSibGain =
            sibilance > 0.001 && hfRatio > 0.32
              ? clamp((hfRatio - 0.32) * 2.5, 0, 1) * sibilance
              : 0;
        }

        const sibGain = this.vocSibGain;
        const maxBand = bands - 1;
        // 80 Hz .. 14 kHz spans log2(14000/80) ≈ 7.451 octaves ≈ 89.4 semitones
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
            const sibMag = modMag[k] * sibGain * 0.9;
            if (sibMag > 1e-9) {
              const sibPhase = (this.nextRandom() * 2 - 1) * Math.PI;
              const sumRe = cMag * Math.cos(cPhase) + sibMag * Math.cos(sibPhase);
              const sumIm = cMag * Math.sin(cPhase) + sibMag * Math.sin(sibPhase);
              resM = Math.hypot(sumRe, sumIm);
              resP = resM > 1e-12 ? Math.atan2(sumIm, sumRe) : cPhase;
            }
          }

          if (resM > magCap) {
            resM = magCap * Math.tanh(resM / magCap);
          }

          outMag[k] = Number.isFinite(resM) ? resM : 0;
          outPhase[k] = Number.isFinite(resP) ? resP : 0;
        }
      } else if (mode === 'raw') {
        // Cross-Synthesis bin-by-bin multiplication
        for (let k = 1; k <= maxBin; k++) {
          let m = carMag[k] * (modMag[k] * normScale) * 4.0;
          if (m > magCap) {
            m = magCap * Math.tanh(m / magCap);
          }
          outMag[k] = Number.isFinite(m) ? m : 0;
          outPhase[k] = Number.isFinite(carPhase[k]) ? carPhase[k] : 0;
        }
      } else {
        // 'phaseSwap': Carrier magnitude x Modulator phase with gentle silence gate
        for (let k = 1; k <= maxBin; k++) {
          const modNorm = modMag[k] * normScale;
          const gate = modNorm >= 1e-4 ? 1.0 : modNorm * 10000.0;
          let m = carMag[k] * gate;
          if (m > magCap) {
            m = magCap * Math.tanh(m / magCap);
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
     * Runs one complete STFT frame for a single channel:
     * Input Ring -> Analysis Window -> FFT -> Polar -> [Modular Chain] -> Cartesian -> IFFT -> Synthesis Window -> Overlap-Add
     */
    processStftFrame(chState, recordVis, chIndex = 0) {
      const N = this.fftSize;
      const half = N >> 1;
      const numBins = this.numBins;
      const mask = this.ringMask;
      const frameStart = (chState.writePos + 1 - N) & mask;

      const inputRing = chState.inputRing;
      const outputRing = chState.outputRing;
      const winA = this.winA;
      const winS = this.winS;
      const re = this.fftRe;
      const im = this.fftIm;
      const mag = this.mag;
      const phase = this.phase;

      // 1. Copy windowed frame into FFT buffers
      for (let n = 0; n < N; n++) {
        re[n] = inputRing[(frameStart + n) & mask] * winA[n];
        im[n] = 0;
      }

      // 2. Forward Radix-2 FFT
      this.fft.forward(re, im);

      // 3. Cartesian -> Polar (bins 0 .. N/2)
      for (let k = 0; k < numBins; k++) {
        const r = re[k];
        const i = im[k];
        mag[k] = Math.hypot(r, i);
        phase[k] = Math.atan2(i, r);
      }

      // 3b. On-demand mono Sidechain B forward FFT (only on channel 0 when Vocoder is active)
      if (chIndex === 0 && !this.params.vocoder.bypass) {
        const scRing = this.scInputRing;
        const scRe = this.scFftRe;
        const scIm = this.scFftIm;
        const scMag = this.scMag;
        const scPhase = this.scPhase;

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
      }

      // Capture Pre-FX spectrum for visualizer
      if (recordVis) {
        const preAccum = this.visPreAccum;
        for (let k = 0; k < numBins; k++) {
          preAccum[k] += mag[k];
        }
      }

      // 4. Reorderable 11-Module Spectral Chain
      const order = this.chainOrder;
      for (let i = 0; i < order.length; i++) {
        const id = order[i];
        const mod = this.params[id];
        if (!mod) continue;

        if (id === 'blur') {
          if (mod.bypass) {
            const prevBlurPhase = chState.prevBlurPhase;
            const envMag = chState.envMag;
            for (let k = 0; k < numBins; k++) {
              prevBlurPhase[k] = phase[k];
              envMag[k] = mag[k];
            }
            chState.hasPrevBlurPhase = true;
            chState.wasFrozen = false;
            chState.freezeMix = 0;
          } else {
            this.applyBlurFreeze(mag, phase, numBins, chState);
          }
          continue;
        }

        if (id === 'warp') {
          if (mod.bypass) {
            const prevIn = chState.warpPrevInPhase;
            const synth = chState.warpSynthPhase;
            for (let k = 0; k < numBins; k++) {
              const ph = phase[k];
              prevIn[k] = ph;
              synth[k] = ph;
            }
          } else {
            this.applySpectralWarp(mag, phase, numBins, chState);
          }
          continue;
        }

        if (id === 'decimator' && mod.bypass) {
          chState.decimatorCounter = 0;
          continue;
        }

        if (mod.bypass) continue;

        if (id === 'filter') {
          this.applyFilter(mag, numBins);
        } else if (id === 'quantizer') {
          this.applyQuantizer(mag, numBins);
        } else if (id === 'delay') {
          this.applySpectralDelay(mag, phase, numBins, chState);
        } else if (id === 'pitch') {
          this.applyPitchFreqShift(mag, phase, numBins, chState);
        } else if (id === 'tracer') {
          this.applySpectralTracer(mag, numBins);
        } else if (id === 'decimator') {
          this.applyDecimator(mag, numBins, chState);
        } else if (id === 'phase') {
          this.applyPhaseMangler(phase, numBins);
        } else if (id === 'pan') {
          this.applySpectralPan(mag, numBins, chState, chIndex);
        } else if (id === 'vocoder') {
          this.applyVocoder(mag, phase, numBins, chIndex);
        }
      }

      // Capture Post-FX spectrum for visualizer
      if (recordVis) {
        const postAccum = this.visPostAccum;
        for (let k = 0; k < numBins; k++) {
          postAccum[k] += mag[k];
        }
        this.visAccumCount++;
      }

      // 5. Polar -> Cartesian with Hermitian conjugate symmetry for real IFFT
      re[0] = mag[0] * Math.cos(phase[0]);
      im[0] = 0;
      re[half] = mag[half] * Math.cos(phase[half]);
      im[half] = 0;

      for (let k = 1; k < half; k++) {
        const m = mag[k];
        const p = phase[k];
        const r = m * Math.cos(p);
        const i = m * Math.sin(p);
        re[k] = r;
        im[k] = i;
        re[N - k] = r;
        im[N - k] = -i;
      }

      // 6. Inverse Radix-2 FFT
      this.fft.inverse(re, im);

      // 7. Synthesis Window + Overlap-Add into Output Ring
      for (let n = 0; n < N; n++) {
        const idx = (frameStart + n) & mask;
        outputRing[idx] += re[n] * winS[n];
      }
    }

    /**
     * Processes one Web Audio render quantum (typically 128 samples) with zero allocations.
     * Supports optional 3rd argument sidechainChannels (bus 1) for Vocoder & Cross-Synthesis.
     * Forces stereo STFT when Spectral Pan is active even on mono inputs.
     * @param {ArrayLike<Float32Array>} inputChannels
     * @param {ArrayLike<Float32Array>} outputChannels
     * @param {ArrayLike<Float32Array> | null} [sidechainChannels]
     */
    processBlock(inputChannels, outputChannels, sidechainChannels = null) {
      if (!outputChannels || outputChannels.length === 0) return false;
      const blockSize = outputChannels[0].length;
      const inCount = inputChannels ? inputChannels.length : 0;
      const outCount = outputChannels.length;

      const scCount = sidechainChannels ? sidechainChannels.length : 0;
      const scBufL = scCount > 0 ? sidechainChannels[0] : null;
      const scBufR = scCount > 1 ? sidechainChannels[1] : null;
      const scInputRing = this.scInputRing;

      const panActive = !this.params.pan.bypass;
      // Force dual-channel STFT when output is stereo and either input is stereo OR Spectral Pan is active
      const activeCh = outCount >= 2 && (inCount >= 2 || panActive) ? 2 : 1;

      const N = this.fftSize;
      const hopSize = this.hopSize;
      const mask = this.ringMask;
      const wetMix = this.dryWet;
      const dryMix = 1 - wetMix;

      let localPeakIn = 0;
      let localPeakOut = 0;
      let localPeakSc = 0;

      for (let ch = 0; ch < activeCh; ch++) {
        const chState = this.channels[ch];
        // If mono input with Spectral Pan active, feed inputChannels[0] into both L and R STFT pipelines
        const inBuf = inCount > ch ? inputChannels[ch] : (inCount > 0 ? inputChannels[0] : null);
        const outBuf = outputChannels[ch];
        const inputRing = chState.inputRing;
        const outputRing = chState.outputRing;
        const dryDelayRing = chState.dryDelayRing;
        const recordVis = ch === 0 || panActive;
        const feedSidechain = ch === 0;

        let writePos = chState.writePos;
        let hopCounter = chState.hopCounter;

        for (let i = 0; i < blockSize; i++) {
          const x = inBuf ? inBuf[i] : 0;
          const absX = x < 0 ? -x : x;
          if (absX > localPeakIn) localPeakIn = absX;

          if (feedSidechain) {
            let sc = 0;
            if (scBufL) {
              sc = scBufR ? (scBufL[i] + scBufR[i]) * 0.5 : scBufL[i];
              const absSc = sc < 0 ? -sc : sc;
              if (absSc > localPeakSc) localPeakSc = absSc;
            }
            scInputRing[writePos] = sc;
          }

          inputRing[writePos] = x;
          dryDelayRing[writePos] = x;
          hopCounter++;

          if (hopCounter === hopSize) {
            hopCounter = 0;
            chState.writePos = writePos;
            this.processStftFrame(chState, recordVis, ch);
          }

          const readPos = (writePos + 1 - N) & mask;
          const wet = outputRing[readPos];
          outputRing[readPos] = 0;
          const dry = dryDelayRing[readPos];

          const mixed = softClip(dry * dryMix + wet * wetMix);
          outBuf[i] = mixed;

          const absY = mixed < 0 ? -mixed : mixed;
          if (absY > localPeakOut) localPeakOut = absY;

          writePos = (writePos + 1) & mask;
        }

        chState.writePos = writePos;
        chState.hopCounter = hopCounter;
      }

      // If single active STFT channel -> duplicate processed channel 0 to remaining output channels
      if (activeCh === 1 && outCount > 1) {
        const src = outputChannels[0];
        for (let ch = 1; ch < outCount; ch++) {
          outputChannels[ch].set(src);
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
    QUANTIZER_SCALES,
    wrapPhase,
    softClip,
    Radix2FFT,
    createWindowPair,
    buildLogBandMap,
    SpectralProcessor,
  };
}

export const dspCore = createDspBundle();
