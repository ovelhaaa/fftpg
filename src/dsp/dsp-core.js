/**
 * Spectral Lab — Pure Vanilla JS Real-Time DSP Core
 * Self-contained bundle factory so both unit tests and Blob AudioWorklet
 * execute the exact same minified-safe DSP code with zero external dependencies.
 */

export function createDspBundle() {
  const TWO_PI = Math.PI * 2;
  const NUM_BANDS = 64;
  const MIN_FREQ = 20;
  const MAX_FREQ = 20000;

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

    // Also compute scalar average window gain for display/normalization reference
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
   * Core STFT + 6-Module Reorderable Spectral Processor.
   * Zero allocations inside processBlock().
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

      // Module execution order
      this.chainOrder = initialConfig.chainOrder
        ? initialConfig.chainOrder.slice()
        : ['filter', 'blur', 'delay', 'pitch', 'tracer', 'phase'];

      // Module parameters
      this.params = {
        filter: {
          bypass: false,
          curveDb: new Float32Array(NUM_BANDS), // 0 dB flat by default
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
        phase: {
          bypass: true,
          jitter: 0.0, // 0..1
          crush: 0, // 0 (off) or 1..16 (pi/n)
          zeroPhase: false,
        },
      };

      // Default delay curve = 0.25 (500ms)
      for (let b = 0; b < NUM_BANDS; b++) {
        this.params.delay.curve[b] = 0.25;
      }

      // Fast deterministic xorshift32 PRNG (no allocations)
      this.rngState = 0x13579bdf;

      // Telemetry / visualizer throttle
      this.visIntervalSamples = Math.max(128, Math.floor(this.sampleRate / 30));
      this.visSampleCounter = 0;
      this.visPending = false;
      this.peakIn = 0;
      this.peakOut = 0;

      this.configure(this.fftSize, this.overlap, this.windowType);
    }

    nextRandom() {
      let x = this.rngState | 0;
      x ^= x << 13;
      x ^= x >>> 17;
      x ^= x << 5;
      this.rngState = x;
      return ((x >>> 0) / 4294967296);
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
          wasFrozen: false,

          // Spectral Delay circular frame buffer (flattened [frame * numBins + k])
          delayMagBuf: new Float32Array(this.maxDelayFrames * this.numBins),
          delayPhaseBuf: new Float32Array(this.maxDelayFrames * this.numBins),
          delayWriteFrame: 0,

          // Phase Vocoder state
          prevInPhase: new Float32Array(this.numBins),
          synthPhase: new Float32Array(this.numBins),
        });
      }

      // Shared scratch buffers (zero alloc per frame)
      this.fftRe = new Float32Array(validFft);
      this.fftIm = new Float32Array(validFft);
      this.mag = new Float32Array(this.numBins);
      this.phase = new Float32Array(this.numBins);

      // Phase vocoder scratch buffers
      this.pvTrueFreq = new Float32Array(this.numBins);
      this.pvOutMag = new Float32Array(this.numBins);
      this.pvOutFreq = new Float32Array(this.numBins);
      this.pvOutSrcBin = new Int32Array(this.numBins);
      this.pvOutMaxContrib = new Float32Array(this.numBins);
      this.pvInPhaseCopy = new Float32Array(this.numBins);
      this.pvNearestPeak = new Int32Array(this.numBins);
      this.pvIsPeak = new Uint8Array(this.numBins);
      this.pvPeakMapped = new Int32Array(this.numBins);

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

    setChainOrder(order) {
      if (!Array.isArray(order)) return;
      const valid = ['filter', 'blur', 'delay', 'pitch', 'tracer', 'phase'];
      const filtered = order.filter((id) => valid.includes(id));
      for (const id of valid) {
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

      mod[key] = value;

      if (moduleId === 'blur' && (key === 'attack' || key === 'release')) {
        this.updateBlurCoeffs();
      } else if (moduleId === 'delay' && key === 'spread') {
        this.updateDelayBins();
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

    // --- 6 Spectral Modules (all zero-allocation in-place) ---

    applyFilter(mag, numBins) {
      const gains = this.binFilterGain;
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

      if (p.freeze) {
        if (!chState.wasFrozen) {
          for (let k = 0; k < numBins; k++) {
            fMag[k] = env[k] > 0 ? env[k] : mag[k];
            fPhase[k] = phase[k];
            fDelta[k] = wrapPhase(phase[k] - prevPhase[k]);
          }
          chState.wasFrozen = true;
        }
        const isRandom = p.phaseMode === 'random';
        for (let k = 0; k < numBins; k++) {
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
        chState.wasFrozen = false;
        const atk = this.blurAttackCoeff;
        const rel = this.blurReleaseCoeff;
        const oneMinusAtk = 1 - atk;
        const oneMinusRel = 1 - rel;

        for (let k = 0; k < numBins; k++) {
          const m = mag[k];
          const prevE = env[k];
          const nextE = m > prevE
            ? atk * prevE + oneMinusAtk * m
            : rel * prevE + oneMinusRel * m;
          env[k] = nextE;
          mag[k] = nextE;
          prevPhase[k] = phase[k];
        }
      }
    }

    applySpectralDelay(mag, phase, numBins, chState) {
      const p = this.params.delay;
      const fb = clamp(p.feedback, 0, 0.94);
      const mix = clamp(p.mix, 0, 1);
      const dryGain = 1 - mix;
      const maxFrames = this.maxDelayFrames;
      const writeFrame = chState.delayWriteFrame;
      const magBuf = chState.delayMagBuf;
      const phaseBuf = chState.delayPhaseBuf;
      const delayFrames = this.binDelayFrames;
      const writeOffset = writeFrame * numBins;
      // Soft magnitude cap per bin to prevent runaway feedback explosions
      const magCap = this.fftSize * 2.0;

      for (let k = 0; k < numBins; k++) {
        const dFrames = delayFrames[k];
        const inM = mag[k];
        const inP = phase[k];

        let readFrame = writeFrame - dFrames;
        if (readFrame < 0) readFrame += maxFrames;
        const readIdx = readFrame * numBins + k;

        const delM = dFrames === 0 ? inM : magBuf[readIdx];
        const delP = dFrames === 0 ? inP : phaseBuf[readIdx];

        // Write input + feedback into circular buffer
        let nextStoreM = inM + fb * delM;
        if (nextStoreM > magCap) {
          nextStoreM = magCap * Math.tanh(nextStoreM / magCap);
        }
        // Keep phase of dominant component in feedback loop
        const nextStoreP = inM >= fb * delM ? inP : delP;
        magBuf[writeOffset + k] = nextStoreM;
        phaseBuf[writeOffset + k] = nextStoreP;

        // Complex dry/wet blend for smooth echo superposition
        if (dFrames === 0 || mix <= 0.0001) {
          // pass through
        } else if (mix >= 0.9999) {
          mag[k] = delM;
          phase[k] = delP;
        } else {
          const re = dryGain * inM * Math.cos(inP) + mix * delM * Math.cos(delP);
          const im = dryGain * inM * Math.sin(inP) + mix * delM * Math.sin(delP);
          mag[k] = Math.hypot(re, im);
          phase[k] = Math.atan2(im, re);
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

      // Always track input phase so engaging pitch shift later has no phase jump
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
      const outMag = this.pvOutMag;
      const outFreq = this.pvOutFreq;
      const outSrcBin = this.pvOutSrcBin;
      const outMaxContrib = this.pvOutMaxContrib;
      const inPhaseCopy = this.pvInPhaseCopy;
      const nearestPeak = this.pvNearestPeak;
      const isPeak = this.pvIsPeak;
      const peakMapped = this.pvPeakMapped;

      // 1. Phase Vocoder Analysis: unwrap phase difference to get true bin frequency
      for (let k = 0; k < numBins; k++) {
        const ph = phase[k];
        inPhaseCopy[k] = ph;
        let dp = ph - prevInPhase[k];
        prevInPhase[k] = ph;
        dp -= omega[k];
        dp = wrapPhase(dp);
        trueFreq[k] = k + dp * invTwoPiHop;

        outMag[k] = 0;
        outFreq[k] = k;
        outSrcBin[k] = -1;
        outMaxContrib[k] = -1;
        isPeak[k] = 0;
        peakMapped[k] = -1;
      }

      // 2. Peak detection for Laroche & Dolson Identity Phase Locking
      const phaseLock = !!p.phaseLock;
      if (phaseLock) {
        let lastPeak = 1;
        for (let k = 1; k < numBins - 1; k++) {
          if (mag[k] > mag[k - 1] && mag[k] >= mag[k + 1] && mag[k] > 1e-7) {
            isPeak[k] = 1;
            lastPeak = k;
          }
          nearestPeak[k] = lastPeak;
        }
        // Backward pass to find strictly nearest peak
        let nextPeak = lastPeak;
        for (let k = numBins - 2; k >= 1; k--) {
          if (isPeak[k]) {
            nextPeak = k;
          } else {
            const distPrev = Math.abs(k - nearestPeak[k]);
            const distNext = Math.abs(nextPeak - k);
            if (distNext < distPrev) {
              nearestPeak[k] = nextPeak;
            }
          }
        }
        nearestPeak[0] = 0;
        nearestPeak[numBins - 1] = numBins - 1;
      }

      // 3. Spectral bin remapping (multiplicative pitch + additive linear frequency shift)
      for (let k = 1; k < numBins - 1; k++) {
        const m = mag[k];
        if (m < 1e-9) continue;
        const dest = Math.round(k * pitchRatio + binShift);
        if (dest >= 1 && dest < numBins - 1) {
          outMag[dest] += m;
          if (m > outMaxContrib[dest]) {
            outMaxContrib[dest] = m;
            outFreq[dest] = trueFreq[k] * pitchRatio + binShift;
            outSrcBin[dest] = k;
          }
          if (phaseLock && isPeak[k]) {
            peakMapped[k] = dest;
          }
        }
      }

      // 4. Phase Synthesis (with or without Phase Lock)
      if (!phaseLock) {
        for (let k = 0; k < numBins; k++) {
          if (outMag[k] > 0) {
            synthPhase[k] = wrapPhase(synthPhase[k] + outFreq[k] * twoPiHopOverN);
            mag[k] = outMag[k];
            phase[k] = synthPhase[k];
          } else {
            mag[k] = 0;
            phase[k] = 0;
          }
        }
      } else {
        // First advance all mapped peak bins accurately
        for (let k = 1; k < numBins - 1; k++) {
          if (isPeak[k]) {
            const destPeak = peakMapped[k];
            if (destPeak >= 1 && destPeak < numBins - 1 && outMag[destPeak] > 0) {
              synthPhase[destPeak] = wrapPhase(
                synthPhase[destPeak] + outFreq[destPeak] * twoPiHopOverN
              );
            }
          }
        }
        // Then lock non-peak bins rigidly to their nearest peak's phase offset
        for (let k = 0; k < numBins; k++) {
          const m = outMag[k];
          if (m <= 0) {
            mag[k] = 0;
            phase[k] = 0;
            continue;
          }
          const src = outSrcBin[k];
          if (src >= 1 && !isPeak[src]) {
            const srcPeak = nearestPeak[src];
            const destPeak = peakMapped[srcPeak];
            if (destPeak >= 1 && destPeak < numBins - 1 && outMag[destPeak] > 0) {
              synthPhase[k] = wrapPhase(
                synthPhase[destPeak] + (inPhaseCopy[src] - inPhaseCopy[srcPeak])
              );
            } else {
              synthPhase[k] = wrapPhase(synthPhase[k] + outFreq[k] * twoPiHopOverN);
            }
          }
          mag[k] = m;
          phase[k] = synthPhase[k];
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

      // Min-heap top-N selection in O(numBins * log(topN)) with zero allocations
      for (let k = 0; k < numBins; k++) {
        const m = mag[k];
        if (m > maxMag) maxMag = m;

        if (heapSize < topN) {
          let i = heapSize++;
          heapMag[i] = m;
          heapIdx[i] = k;
          // Sift up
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
          // Sift down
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

      // Contrast exponent: contrast=0 -> 1.0, +1 -> 2.8 (exaggerate peaks), -1 -> 0.35 (flatten)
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

    /**
     * Runs one complete STFT frame for a single channel:
     * Input Ring -> Analysis Window -> FFT -> Polar -> [Modular Chain] -> Cartesian -> IFFT -> Synthesis Window -> Overlap-Add
     */
    processStftFrame(chState, recordVis) {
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

      // Capture Pre-FX spectrum for visualizer
      if (recordVis) {
        const preAccum = this.visPreAccum;
        for (let k = 0; k < numBins; k++) {
          preAccum[k] += mag[k];
        }
      }

      // 4. Reorderable Modular Spectral Chain
      const order = this.chainOrder;
      for (let i = 0; i < order.length; i++) {
        const id = order[i];
        const mod = this.params[id];
        if (!mod || mod.bypass) continue;

        if (id === 'filter') {
          this.applyFilter(mag, numBins);
        } else if (id === 'blur') {
          this.applyBlurFreeze(mag, phase, numBins, chState);
        } else if (id === 'delay') {
          this.applySpectralDelay(mag, phase, numBins, chState);
        } else if (id === 'pitch') {
          this.applyPitchFreqShift(mag, phase, numBins, chState);
        } else if (id === 'tracer') {
          this.applySpectralTracer(mag, numBins);
        } else if (id === 'phase') {
          this.applyPhaseMangler(phase, numBins);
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
     * Supports mono or stereo inputs and outputs.
     */
    processBlock(inputChannels, outputChannels) {
      if (!outputChannels || outputChannels.length === 0) return false;
      const blockSize = outputChannels[0].length;
      const inCount = inputChannels ? inputChannels.length : 0;
      const outCount = outputChannels.length;

      // Determine active processing channels (1 if mono input, 2 if stereo input)
      const activeCh = inCount >= 2 && outCount >= 2 ? 2 : 1;

      const N = this.fftSize;
      const hopSize = this.hopSize;
      const mask = this.ringMask;
      const wetMix = this.dryWet;
      const dryMix = 1 - wetMix;

      let localPeakIn = 0;
      let localPeakOut = 0;

      for (let ch = 0; ch < activeCh; ch++) {
        const chState = this.channels[ch];
        const inBuf = inCount > ch ? inputChannels[ch] : null;
        const outBuf = outputChannels[ch];
        const inputRing = chState.inputRing;
        const outputRing = chState.outputRing;
        const dryDelayRing = chState.dryDelayRing;

        let writePos = chState.writePos;
        let hopCounter = chState.hopCounter;

        for (let i = 0; i < blockSize; i++) {
          const x = inBuf ? inBuf[i] : 0;
          const absX = x < 0 ? -x : x;
          if (absX > localPeakIn) localPeakIn = absX;

          inputRing[writePos] = x;
          dryDelayRing[writePos] = x;
          hopCounter++;

          if (hopCounter === hopSize) {
            hopCounter = 0;
            chState.writePos = writePos;
            this.processStftFrame(chState, ch === 0);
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

      // If mono input -> duplicate processed channel 0 to remaining output channels
      if (activeCh === 1 && outCount > 1) {
        const src = outputChannels[0];
        for (let ch = 1; ch < outCount; ch++) {
          outputChannels[ch].set(src);
        }
      }

      if (localPeakIn > this.peakIn) this.peakIn = localPeakIn;
      if (localPeakOut > this.peakOut) this.peakOut = localPeakOut;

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
      this.peakIn = 0;
      this.peakOut = 0;
      return {
        pre: this.visPre,
        post: this.visPost,
        fftSize: this.fftSize,
        sampleRate: this.sampleRate,
        peakIn,
        peakOut,
      };
    }
  }

  return {
    NUM_BANDS,
    MIN_FREQ,
    MAX_FREQ,
    wrapPhase,
    softClip,
    Radix2FFT,
    createWindowPair,
    buildLogBandMap,
    SpectralProcessor,
  };
}

export const dspCore = createDspBundle();
