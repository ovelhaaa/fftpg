/**
 * Modular Synchronized Stereo STFT + 11-Module Spectral Processor (M2)
 *
 * Orchestrates:
 * - Synchronized stereo WOLA STFT core (src/dsp/core/stft.js)
 * - Reusable pre-allocated SpectralFrameContext (src/dsp/core/spectral-frame.js)
 * - 11 independent spectral DSP modules via MODULE_REGISTRY (src/dsp/registry/module-registry.js)
 * - Consolidated parameter validation (src/dsp/registry/parameter-schema.js)
 * - Explicit state lifecycle & reorder predecessor analysis (src/dsp/runtime/state-lifecycle.js)
 * - Low-cost runtime diagnostics (src/dsp/runtime/diagnostics.js)
 *
 * Strict zero heap allocations inside processBlock() and processStereoStftFrame().
 */

import { clamp, softClip } from '../core/math.js';
import { DEFAULT_RNG_SEEDS, stepXorshift32 } from '../core/prng.js';
import {
  createStftCore,
  resetStftRings,
  analyzeRingToPolar,
  analyzeSidechainToPolar,
  synthesizePolarToRing,
} from '../core/stft.js';
import {
  createSpectralFrameContext,
  resetSpectralFrameBuffers,
} from '../core/spectral-frame.js';
import { SpectralMemoryBank } from '../core/spectral-memory-bank.js';
import {
  VALID_MODULE_IDS,
  STATEFUL_MODULE_IDS,
  PARAM_SPECS,
  createDefaultModuleParams,
  normalizeChainOrder,
} from '../registry/parameter-schema.js';
import { MODULE_REGISTRY } from '../registry/module-registry.js';
import {
  createDiagnostics,
  resetDiagnosticsCounters,
  snapshotDiagnostics,
} from './diagnostics.js';
import {
  STATE_POLICIES,
  resolveStatePolicy,
  findStatefulModulesAffectedByReorder,
} from './state-lifecycle.js';

export class SpectralProcessor {
  /**
   * @param {number} [sampleRate=48000]
   * @param {Record<string, any>} [initialConfig={}]
   */
  constructor(sampleRate = 48000, initialConfig = {}) {
    this.sampleRate = Number.isFinite(sampleRate) && sampleRate >= 8000 ? sampleRate : 48000;
    this.maxChannels = 2;

    // Low-cost runtime reliability diagnostic counters (M1.5)
    this.diagnostics = createDiagnostics();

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

    // Output protection toggle (M1.10)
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

    // Shared synchronized stereo STFT sample/frame clock (M1.2 / M1.3 / M3)
    this.writePos = 0;
    this.hopCounter = 0;
    this.frameIndex = 0;
    this.scFrameIndex = -1;
    this.scConnected = false;
    this.sidechainRequired = false;
    this.visScValid = false;

    // Legacy shared PRNG stream (kept for compatibility; each stochastic module owns its own stream)
    this.rngState = DEFAULT_RNG_SEEDS.shared;

    // Module execution order (11 modules, deduplicated)
    this.chainOrder = VALID_MODULE_IDS.slice();
    if (Array.isArray(initialConfig.chainOrder)) {
      this.setChainOrder(initialConfig.chainOrder, { skipReset: true });
    }

    // Module parameters initialized from single source of truth (typed arrays for curves)
    /** @type {Record<string, any>} */
    this.params = {};
    for (let i = 0; i < VALID_MODULE_IDS.length; i++) {
      const id = VALID_MODULE_IDS[i];
      this.params[id] = createDefaultModuleParams(id, { typedArrays: true });
    }

    // Module state instances & precomputed execution plan
    /** @type {Record<string, any>} */
    this.moduleStates = {};
    this.executionPlan = [];

    // Shared Spectral Memory Bank (M4) & optional visual slot selector
    this.memoryBank = null;
    this.selectedVisMemSlot = null;

    // Reusable zero-allocation process context passed to each module
    this._processContext = {
      inStftLoop: false,
      paramSmoothingEnabled: this.paramSmoothingEnabled,
      diagnostics: this.diagnostics,
      memoryBank: null,
    };

    // Telemetry / visualizer throttle
    this.visIntervalSamples = Math.max(128, Math.floor(this.sampleRate / 30));
    this.visSampleCounter = 0;
    this.visPending = false;
    this.peakIn = 0;
    this.peakOut = 0;
    this.peakSc = 0;

    this.configure(this.fftSize, this.overlap, this.windowType);
  }

  // --- Backwards-compatible property accessors backed directly by modular states ---

  get dryWet() {
    return this._dryWetTarget;
  }

  set dryWet(value) {
    this.setDryWet(value);
  }

  get rngBlur() {
    return this.moduleStates.blur ? this.moduleStates.blur.persistent.rngState : DEFAULT_RNG_SEEDS.blur;
  }

  set rngBlur(v) {
    if (this.moduleStates.blur) this.moduleStates.blur.persistent.rngState = v;
  }

  get rngPhase() {
    return this.moduleStates.phase ? this.moduleStates.phase.persistent.rngState : DEFAULT_RNG_SEEDS.phase;
  }

  set rngPhase(v) {
    if (this.moduleStates.phase) this.moduleStates.phase.persistent.rngState = v;
  }

  get rngVocoder() {
    return this.moduleStates.vocoder ? this.moduleStates.vocoder.persistent.rngState : DEFAULT_RNG_SEEDS.vocoder;
  }

  set rngVocoder(v) {
    if (this.moduleStates.vocoder) this.moduleStates.vocoder.persistent.rngState = v;
  }

  get vocBandEnv() {
    return this.moduleStates.vocoder ? this.moduleStates.vocoder.persistent.vocBandEnv : null;
  }

  get vocBandRaw() {
    return this.moduleStates.vocoder ? this.moduleStates.vocoder.scratch.vocBandRaw : null;
  }

  get vocSibGain() {
    return this.moduleStates.vocoder ? this.moduleStates.vocoder.persistent.vocSibGain : 0;
  }

  set vocSibGain(v) {
    if (this.moduleStates.vocoder) this.moduleStates.vocoder.persistent.vocSibGain = v;
  }

  get binFilterGain() {
    return this.moduleStates.filter ? this.moduleStates.filter.coefficients.binFilterGain : null;
  }

  get binFilterGainCurrent() {
    return this.moduleStates.filter ? this.moduleStates.filter.persistent.binFilterGainCurrent : null;
  }

  get binQuantizerGain() {
    return this.moduleStates.quantizer ? this.moduleStates.quantizer.coefficients.binQuantizerGain : null;
  }

  get binPanAngle() {
    return this.moduleStates.pan ? this.moduleStates.pan.coefficients.binPanAngle : null;
  }

  get binDelayFrames() {
    return this.moduleStates.delay ? this.moduleStates.delay.coefficients.binDelayFrames : null;
  }

  get maxDelayFrames() {
    return this.moduleStates.delay ? this.moduleStates.delay.meta.maxDelayFrames : 0;
  }

  get smoothedDelayFeedback() {
    return this.moduleStates.delay ? this.moduleStates.delay.persistent.smoothedFeedback : this.params.delay.feedback;
  }

  get smoothedDelayMix() {
    return this.moduleStates.delay ? this.moduleStates.delay.persistent.smoothedMix : this.params.delay.mix;
  }

  get smoothedPitchSemitones() {
    return this.moduleStates.pitch ? this.moduleStates.pitch.persistent.smoothedPitchSemitones : this.params.pitch.pitchSemitones;
  }

  get smoothedFreqShiftHz() {
    return this.moduleStates.pitch ? this.moduleStates.pitch.persistent.smoothedFreqShiftHz : this.params.pitch.freqShiftHz;
  }

  get smoothedWarpAmount() {
    return this.moduleStates.warp ? this.moduleStates.warp.persistent.smoothedAmount : this.params.warp.amount;
  }

  get smoothedVocoderMix() {
    return this.moduleStates.vocoder ? this.moduleStates.vocoder.persistent.smoothedMix : this.params.vocoder.mix;
  }

  get panDriftPhase() {
    return this.moduleStates.pan ? this.moduleStates.pan.persistent.panDriftPhase : 0;
  }

  set panDriftPhase(v) {
    if (this.moduleStates.pan) this.moduleStates.pan.persistent.panDriftPhase = v;
  }

  get warpLfoPhase() {
    return this.moduleStates.warp ? this.moduleStates.warp.persistent.warpLfoPhase : 0;
  }

  set warpLfoPhase(v) {
    if (this.moduleStates.warp) this.moduleStates.warp.persistent.warpLfoPhase = v;
  }

  // --- Controls & Diagnostics ---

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
    return snapshotDiagnostics(this.diagnostics, {
      frameIndex: this.frameIndex,
      scFrameIndex: this.scFrameIndex,
      scConnected: this.scConnected,
      scRequired: this.sidechainRequired,
      scValid: Boolean(this.frame && this.frame.sidechain && this.frame.sidechain.valid),
    });
  }

  resetDiagnostics() {
    resetDiagnosticsCounters(this.diagnostics);
  }

  nextRandom() {
    const x = stepXorshift32(this.rngState);
    this.rngState = x;
    return (x >>> 0) / 4294967296;
  }

  resetPrngStates() {
    this.rngState = DEFAULT_RNG_SEEDS.shared;
    if (this.moduleStates.blur) this.moduleStates.blur.persistent.rngState = DEFAULT_RNG_SEEDS.blur;
    if (this.moduleStates.phase) this.moduleStates.phase.persistent.rngState = DEFAULT_RNG_SEEDS.phase;
    if (this.moduleStates.vocoder) this.moduleStates.vocoder.persistent.rngState = DEFAULT_RNG_SEEDS.vocoder;
  }

  _updateExecutionDependencies() {
    let needSc = false;
    const plan = this.executionPlan;
    for (let i = 0; i < plan.length; i++) {
      const step = plan[i];
      if (step.params.bypass) continue;
      const modDef = step.modDef;
      if (typeof modDef.requiresSidechain === 'function') {
        if (modDef.requiresSidechain(step.params)) {
          needSc = true;
          break;
        }
      } else if (modDef.descriptor && modDef.descriptor.usesSidechain) {
        needSc = true;
        break;
      }
    }
    this.sidechainRequired = needSc;
  }

  _rebuildExecutionPlan() {
    const plan = [];
    for (let i = 0; i < this.chainOrder.length; i++) {
      const id = this.chainOrder[i];
      const modDef = MODULE_REGISTRY.get(id);
      const state = this.moduleStates[id];
      const params = this.params[id];
      if (modDef && state && params) {
        plan.push({ id, modDef, state, params });
      }
    }
    this.executionPlan = plan;
    this._updateExecutionDependencies();
  }

  _buildChannelProxies() {
    const channels = [];
    const stft = this.stft;
    const frame = this.frame;
    const blurState = this.moduleStates.blur;
    const delayState = this.moduleStates.delay;
    const pitchState = this.moduleStates.pitch;
    const decState = this.moduleStates.decimator;
    const panState = this.moduleStates.pan;
    const warpState = this.moduleStates.warp;

    for (let ch = 0; ch < this.maxChannels; ch++) {
      const rings = stft.rings[ch];
      const fCh = frame.channels[ch];
      const bCh = blurState.persistent.channels[ch];
      const dCh = delayState.persistent.channels[ch];
      const pCh = pitchState.persistent.channels[ch];
      const decCh = decState.persistent.channels[ch];
      const panCh = panState.persistent.channels[ch];
      const wCh = warpState.persistent.channels[ch];

      channels.push({
        channelIndex: ch,
        inputRing: rings.inputRing,
        outputRing: rings.outputRing,
        dryDelayRing: rings.dryDelayRing,
        writePos: 0,
        hopCounter: 0,
        mag: fCh.mag,
        phase: fCh.phase,

        // Direct references to modular channel states (for legacy unit test inspection)
        envMag: bCh.envMag,
        frozenMag: bCh.frozenMag,
        frozenPhase: bCh.frozenPhase,
        frozenPhaseDelta: bCh.frozenPhaseDelta,
        prevBlurPhase: bCh.prevBlurPhase,
        get hasPrevBlurPhase() { return bCh.hasPrevBlurPhase; },
        set hasPrevBlurPhase(v) { bCh.hasPrevBlurPhase = v; },
        get wasFrozen() { return bCh.wasFrozen; },
        set wasFrozen(v) { bCh.wasFrozen = v; },
        get freezeMix() { return bCh.freezeMix; },
        set freezeMix(v) { bCh.freezeMix = v; },

        delayReBuf: dCh.delayReBuf,
        delayImBuf: dCh.delayImBuf,
        delaySlotEpoch: dCh.delaySlotEpoch,
        get delayEpoch() { return dCh.delayEpoch; },
        set delayEpoch(v) { dCh.delayEpoch = v; },
        get delayWriteFrame() { return dCh.delayWriteFrame; },
        set delayWriteFrame(v) { dCh.delayWriteFrame = v; },

        prevInPhase: pCh.prevInPhase,
        synthPhase: pCh.synthPhase,
        get hasPrevPitchPhase() { return pCh.hasPrevPitchPhase; },
        set hasPrevPitchPhase(v) { pCh.hasPrevPitchPhase = v; },
        get lastPitchPhaseLock() { return pCh.lastPitchPhaseLock; },
        set lastPitchPhaseLock(v) { pCh.lastPitchPhaseLock = v; },

        decimatorHoldMag: decCh.decimatorHoldMag,
        decimatorGateEnv: decCh.decimatorGateEnv,
        get decimatorCounter() { return decCh.decimatorCounter; },
        set decimatorCounter(v) { decCh.decimatorCounter = v; },

        panSmoothedAngle: panCh.panSmoothedAngle,

        warpPrevInPhase: wCh.warpPrevInPhase,
        warpSynthPhase: wCh.warpSynthPhase,
        get hasPrevWarpPhase() { return wCh.hasPrevWarpPhase; },
        set hasPrevWarpPhase(v) { wCh.hasPrevWarpPhase = v; },
        get warpLfoPhase() { return wCh.warpLfoPhase; },
        set warpLfoPhase(v) { wCh.warpLfoPhase = v; },
      });
    }
    this.channels = channels;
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

    // 1. Build STFT core & reusable SpectralFrameContext
    this.stft = createStftCore(this.sampleRate, validFft, validOverlap, validWindow);
    this.hopSize = this.stft.hopSize;
    this.numBins = this.stft.numBins;
    this.latencySamples = this.stft.latencySamples;
    this.ringSize = this.stft.ringSize;
    this.ringMask = this.stft.ringMask;
    this.fft = this.stft.fft;
    this.winA = this.stft.winA;
    this.winS = this.stft.winS;
    this.coherentGain = this.stft.coherentGain;

    this.fftRe = this.stft.fftRe;
    this.fftIm = this.stft.fftIm;
    this.scInputRing = this.stft.scInputRing;
    this.scFftRe = this.stft.scFftRe;
    this.scFftIm = this.stft.scFftIm;

    const frameConfig = {
      sampleRate: this.sampleRate,
      fftSize: validFft,
      overlap: validOverlap,
      windowType: validWindow,
      coherentGain: this.stft.coherentGain,
    };
    this.frame = createSpectralFrameContext(frameConfig);
    this.omega = this.frame.shared.omega;
    this.binBandLow = this.frame.shared.binBandLow;
    this.binBandHigh = this.frame.shared.binBandHigh;
    this.binBandFrac = this.frame.shared.binBandFrac;
    this.mag = this.frame.magL;
    this.phase = this.frame.phaseL;
    this.scMag = this.frame.sidechain.mag;
    this.scPhase = this.frame.sidechain.phase;

    // 2. Time-constant smoothing coefficients based on hop duration in seconds (M1.6)
    const hopSec = this.hopSize / this.sampleRate;
    this.frameSmoothAlpha = Math.exp(-hopSec / 0.018); // 18 ms for scalar params & filter
    this.panSmoothAlpha = Math.exp(-hopSec / 0.025); // 25 ms for Spectral Pan angles

    // 3. Reset synchronized STFT clock & PRNG
    this.writePos = 0;
    this.hopCounter = 0;
    this.frameIndex = 0;
    this.scFrameIndex = -1;
    this.rngState = DEFAULT_RNG_SEEDS.shared;

    // 3b. Initialize or safely reconfigure shared Spectral Memory Bank (M4)
    if (!this.memoryBank) {
      this.memoryBank = new SpectralMemoryBank(frameConfig);
    } else {
      this.memoryBank.reconfigure(frameConfig);
    }
    this._processContext.memoryBank = this.memoryBank;

    // 4. Prepare all modular spectral DSP instances via MODULE_REGISTRY
    this.moduleStates = {};
    const allModules = MODULE_REGISTRY.list();
    for (let i = 0; i < allModules.length; i++) {
      const modDef = allModules[i];
      const id = modDef.descriptor.id;
      this.moduleStates[id] = modDef.prepare(frameConfig, this.frame.shared, this.params[id]);
    }

    this._rebuildExecutionPlan();
    this._buildChannelProxies();

    // 5. Visualization buffers (latest frame Pre-FX, Post-FX, Sidechain B, and selected Memory Slot)
    this.visPre = new Float32Array(this.numBins);
    this.visPost = new Float32Array(this.numBins);
    this.visSc = new Float32Array(this.numBins);
    this.visMem = new Float32Array(this.numBins);
    this.visPreAccum = new Float32Array(this.numBins);
    this.visPostAccum = new Float32Array(this.numBins);
    this.visScAccum = new Float32Array(this.numBins);
    this.visAccumCount = 0;
    this.visScAccumCount = 0;
    this.visScValid = false;
    this.visSampleCounter = 0;
    this.visPending = false;
    this.peakIn = 0;
    this.peakOut = 0;
    this.peakSc = 0;

    this.snapSmoothers();
  }

  snapSmoothers() {
    this.dryWetCurrent = this._dryWetTarget;
    const filterMod = MODULE_REGISTRY.get('filter');
    const delayMod = MODULE_REGISTRY.get('delay');
    const pitchMod = MODULE_REGISTRY.get('pitch');
    const panMod = MODULE_REGISTRY.get('pan');
    const warpMod = MODULE_REGISTRY.get('warp');
    const vocMod = MODULE_REGISTRY.get('vocoder');

    if (this.moduleStates.filter) filterMod.stepSmoother(this.moduleStates.filter, false, 0, true);
    if (this.moduleStates.delay) delayMod.stepSmoothers(this.moduleStates.delay, this.params.delay, 0, true);
    if (this.moduleStates.pitch) pitchMod.stepSmoothers(this.moduleStates.pitch, this.params.pitch, 0, true);
    if (this.moduleStates.pan) panMod.snapSmoothers(this.moduleStates.pan);
    if (this.moduleStates.warp) warpMod.stepSmoother(this.moduleStates.warp, this.params.warp, 0, true);
    if (this.moduleStates.vocoder) vocMod.stepSmoother(this.moduleStates.vocoder, this.params.vocoder, 0, true);

    const plan = this.executionPlan;
    for (let i = 0; i < plan.length; i++) {
      const step = plan[i];
      if (typeof step.modDef.stepFrameSmoother === 'function') {
        step.modDef.stepFrameSmoother(step.state, step.params, 0, true);
      }
    }
  }

  stepFrameSmoothers() {
    const snap = !this.paramSmoothingEnabled || this.frameIndex <= 1;
    const a = this.frameSmoothAlpha;

    MODULE_REGISTRY.get('filter').stepSmoother(this.moduleStates.filter, this.params.filter.bypass, a, snap);
    MODULE_REGISTRY.get('delay').stepSmoothers(this.moduleStates.delay, this.params.delay, a, snap);
    MODULE_REGISTRY.get('pitch').stepSmoothers(this.moduleStates.pitch, this.params.pitch, a, snap);
    MODULE_REGISTRY.get('warp').stepSmoother(this.moduleStates.warp, this.params.warp, a, snap);
    MODULE_REGISTRY.get('vocoder').stepSmoother(this.moduleStates.vocoder, this.params.vocoder, a, snap);

    const plan = this.executionPlan;
    for (let i = 0; i < plan.length; i++) {
      const step = plan[i];
      if (typeof step.modDef.stepFrameSmoother === 'function') {
        step.modDef.stepFrameSmoother(step.state, step.params, a, snap);
      }
    }
  }

  // --- Explicit DSP State Lifecycle (M1.4 / M1.1 Sec 5 / M2) ---

  resetModuleState(moduleId, policy = STATE_POLICIES.RESET) {
    const resolved = resolveStatePolicy(policy, this.diagnostics);
    if (!resolved.valid) return false;
    if (resolved.effectivePolicy === STATE_POLICIES.PRESERVE) return true;
    if (!this.moduleStates || !this.moduleStates[moduleId]) return false;

    const modDef = MODULE_REGISTRY.get(moduleId);
    if (!modDef) return false;

    // Only modules with resettable temporal or PRNG state increment stateResets
    if (!modDef.descriptor.stateful && !modDef.descriptor.stochastic) {
      return false;
    }

    modDef.reset(this.moduleStates[moduleId], resolved.effectivePolicy, this.params[moduleId]);
    this.diagnostics.stateResets++;
    return true;
  }

  resetAllModuleStates(policy = STATE_POLICIES.RESET) {
    const resolved = resolveStatePolicy(policy, this.diagnostics);
    if (!resolved.valid) return false;
    if (resolved.effectivePolicy === STATE_POLICIES.PRESERVE) return true;

    this.resetPrngStates();
    for (let i = 0; i < STATEFUL_MODULE_IDS.length; i++) {
      this.resetModuleState(STATEFUL_MODULE_IDS[i], resolved.effectivePolicy);
    }
    return true;
  }

  resetTransportState() {
    this.writePos = 0;
    this.hopCounter = 0;
    this.frameIndex = 0;
    this.scFrameIndex = -1;
    this.scConnected = false;
    this.resetPrngStates();

    if (this.stft) resetStftRings(this.stft);
    if (this.frame) resetSpectralFrameBuffers(this.frame);
    if (this.channels) {
      for (let c = 0; c < this.channels.length; c++) {
        this.channels[c].writePos = 0;
        this.channels[c].hopCounter = 0;
      }
    }
    if (this.visPreAccum) this.visPreAccum.fill(0);
    if (this.visPostAccum) this.visPostAccum.fill(0);
    if (this.visScAccum) this.visScAccum.fill(0);
    if (this.visPre) this.visPre.fill(0);
    if (this.visPost) this.visPost.fill(0);
    if (this.visSc) this.visSc.fill(0);
    this.visAccumCount = 0;
    this.visScAccumCount = 0;
    this.visScValid = false;
    this.visSampleCounter = 0;
    this.visPending = false;
    this.peakIn = 0;
    this.peakOut = 0;
    this.peakSc = 0;

    this.resetAllModuleStates(STATE_POLICIES.RESET);
    this.snapSmoothers();
  }

  // --- Spectral Memory Bank & Module Command APIs (M4) ---

  requestMemoryCapture(slotId, options = {}) {
    return this.memoryBank ? this.memoryBank.requestCapture(slotId, options) : false;
  }

  clearMemorySlot(slotId) {
    return this.memoryBank ? this.memoryBank.clearSlot(slotId) : false;
  }

  renameMemorySlot(slotId, name) {
    return this.memoryBank ? this.memoryBank.renameSlot(slotId, name) : false;
  }

  copyMemorySlot(fromId, toId) {
    return this.memoryBank ? this.memoryBank.copySlot(fromId, toId) : false;
  }

  importMemoryAsset(slotId, assetOrJson, options = {}) {
    return this.memoryBank
      ? this.memoryBank.importAssetToSlot(slotId, assetOrJson, options)
      : { ok: false, error: 'Memory bank not initialized' };
  }

  exportMemoryAsset(slotId) {
    return this.memoryBank ? this.memoryBank.exportSlotToAsset(slotId) : null;
  }

  getMemoryBankSummary() {
    return this.memoryBank ? this.memoryBank.getBankSummary() : null;
  }

  setSelectedMemoryVisSlot(slotId) {
    this.selectedVisMemSlot = typeof slotId === 'string' && slotId.startsWith('M') ? slotId : null;
  }

  triggerSelectiveFreezeCapture() {
    const mod = MODULE_REGISTRY.get('selectiveFreeze');
    if (!mod || !this.moduleStates.selectiveFreeze) return false;
    return mod.triggerCapture(this.moduleStates.selectiveFreeze);
  }

  clearBloomMemory(options = {}) {
    const mod = MODULE_REGISTRY.get('bloom');
    if (!mod || !this.moduleStates.bloom) return false;
    return mod.clearMemory(this.moduleStates.bloom, options);
  }

  clearResonatorMemory(options = {}) {
    const mod = MODULE_REGISTRY.get('resonator');
    if (!mod || !this.moduleStates.resonator) return false;
    return mod.clearMemory(this.moduleStates.resonator, options);
  }

  clearDiffusionReverbMemory(options = {}) {
    const mod = MODULE_REGISTRY.get('diffusionReverb');
    if (!mod || !this.moduleStates.diffusionReverb) return false;
    return mod.clearMemory(this.moduleStates.diffusionReverb, options);
  }

  clearFeedbackMatrixMemory(options = {}) {
    const mod = MODULE_REGISTRY.get('feedbackMatrix');
    if (!mod || !this.moduleStates.feedbackMatrix) return false;
    return mod.clearMemory(this.moduleStates.feedbackMatrix, options);
  }

  // --- Derived Coefficient Updaters (delegated to modules) ---

  updateFilterGains() {
    MODULE_REGISTRY.get('filter').updateParameters(this.moduleStates.filter, this.params.filter, this.frame.shared);
  }

  updateQuantizerGains() {
    MODULE_REGISTRY.get('quantizer').updateParameters(this.moduleStates.quantizer, this.params.quantizer, this.frame.shared);
  }

  updatePanAngles() {
    MODULE_REGISTRY.get('pan').updateParameters(this.moduleStates.pan, this.params.pan, this.frame.shared);
  }

  updateDelayBins() {
    MODULE_REGISTRY.get('delay').updateParameters(this.moduleStates.delay, this.params.delay, this.frame.shared);
  }

  updateBlurCoeffs() {
    MODULE_REGISTRY.get('blur').updateParameters(this.moduleStates.blur, this.params.blur, this.frame.shared);
  }

  updateVocoderBandMap() {
    MODULE_REGISTRY.get('vocoder').updateBandMap(this.moduleStates.vocoder, this.params.vocoder);
  }

  updateVocoderCoeffs() {
    MODULE_REGISTRY.get('vocoder').updateCoeffs(this.moduleStates.vocoder, this.params.vocoder);
  }

  // --- Strict Boundary Validation (M1.7 / M2) ---

  setChainOrder(order, options = {}) {
    if (!Array.isArray(order)) {
      this.diagnostics.invalidParamEvents++;
      return false;
    }

    const prevOrder = this.chainOrder ? this.chainOrder.slice() : VALID_MODULE_IDS.slice();
    const { chainOrder: deduped, invalidCount } = normalizeChainOrder(order);
    this.diagnostics.invalidParamEvents += invalidCount;
    this.chainOrder = deduped;
    this._rebuildExecutionPlan();

    // Conservative reset for stateful modules whose predecessor sequence changed (M1.4)
    if (!options.skipReset && this.channels && this.frameIndex > 0) {
      const affected = findStatefulModulesAffectedByReorder(prevOrder, deduped, STATEFUL_MODULE_IDS);
      for (let i = 0; i < affected.length; i++) {
        this.resetModuleState(affected[i], STATE_POLICIES.RESET);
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

      // Explicit lifecycle transitions on bypass changes (M1.1 Sec 5 & Sec 11 / M3)
      if (key === 'bypass' && prevVal !== value) {
        if (moduleId === 'delay' && value === true) {
          this.resetModuleState('delay', STATE_POLICIES.RESET);
        } else if (moduleId === 'vocoder' && value === true) {
          MODULE_REGISTRY.get('vocoder').clearEnvelopes(this.moduleStates.vocoder);
        }
        const modDef = MODULE_REGISTRY.get(moduleId);
        if (modDef && typeof modDef.onParamChange === 'function' && this.moduleStates[moduleId]) {
          modDef.onParamChange(this.moduleStates[moduleId], mod, key, prevVal, value, this.frame ? this.frame.shared : null);
        }
        this._updateExecutionDependencies();
      } else if (prevVal !== value) {
        const modDef = MODULE_REGISTRY.get(moduleId);
        if (modDef && typeof modDef.onParamChange === 'function' && this.moduleStates[moduleId]) {
          modDef.onParamChange(this.moduleStates[moduleId], mod, key, prevVal, value, this.frame ? this.frame.shared : null);
        }
        if (spec.isTopological) this._updateExecutionDependencies();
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
          MODULE_REGISTRY.get('vocoder').clearEnvelopes(this.moduleStates.vocoder);
        }
      } else {
        const modDef = MODULE_REGISTRY.get(moduleId);
        if (modDef && typeof modDef.onParamChange === 'function' && this.moduleStates[moduleId]) {
          modDef.onParamChange(this.moduleStates[moduleId], mod, key, prevVal, value, this.frame ? this.frame.shared : null);
        }
      }
      if (spec.isTopological && prevVal !== value) {
        this._updateExecutionDependencies();
      }
      return true;
    }

    if (spec.type === 'number' || spec.type === 'int') {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        this.diagnostics.invalidParamEvents++;
        return false;
      }
      const validated = spec.type === 'int' ? Math.round(value) : value;
      const clamped = clamp(validated, spec.min, spec.max);
      if (clamped !== validated) {
        this.diagnostics.invalidParamEvents++;
      }
      const prevVal = mod[key];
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
      } else {
        const modDef = MODULE_REGISTRY.get(moduleId);
        if (modDef && typeof modDef.onParamChange === 'function' && this.moduleStates[moduleId]) {
          modDef.onParamChange(this.moduleStates[moduleId], mod, key, prevVal, clamped, this.frame ? this.frame.shared : null);
        }
      }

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

    if (!reconfigured && statePolicy !== STATE_POLICIES.PRESERVE) {
      this.resetAllModuleStates(statePolicy);
    }

    // Explicit Memory Bank recall policy (M4 Sec 43): PRESERVE by default, REPLACE only when requested
    if (
      options &&
      options.memoryPolicy === 'REPLACE' &&
      state.memoryAssets &&
      typeof state.memoryAssets === 'object' &&
      this.memoryBank
    ) {
      const slotIds = Object.keys(state.memoryAssets);
      for (let i = 0; i < slotIds.length; i++) {
        const slotId = slotIds[i];
        const asset = state.memoryAssets[slotId];
        if (asset) {
          this.memoryBank.importAssetToSlot(slotId, asset);
        }
      }
    }

    this.snapSmoothers();
    return true;
  }

  // --- Backwards-compatible direct single-channel helpers (zero duplicated DSP math) ---

  applyFilter(mag, numBins) {
    MODULE_REGISTRY.get('filter').applyChannel(
      mag,
      numBins,
      this.moduleStates.filter,
      this._inStftLoop && this.paramSmoothingEnabled
    );
  }

  applyQuantizer(mag, numBins) {
    MODULE_REGISTRY.get('quantizer').applyChannel(mag, numBins, this.moduleStates.quantizer);
  }

  applyBlurFreeze(mag, phase, numBins, chState) {
    const idx = chState && typeof chState.channelIndex === 'number' ? chState.channelIndex : 0;
    const modCh = this.moduleStates.blur.persistent.channels[idx];
    MODULE_REGISTRY.get('blur').applyChannel(
      mag,
      phase,
      numBins,
      modCh,
      this.moduleStates.blur,
      this.params.blur,
      this.frame.shared.omega
    );
  }

  applySpectralDelay(mag, phase, numBins, chState) {
    const idx = chState && typeof chState.channelIndex === 'number' ? chState.channelIndex : 0;
    const modCh = this.moduleStates.delay.persistent.channels[idx];
    this._processContext.inStftLoop = this._inStftLoop;
    this._processContext.paramSmoothingEnabled = this.paramSmoothingEnabled;
    MODULE_REGISTRY.get('delay').applyChannel(
      mag,
      phase,
      numBins,
      modCh,
      this.moduleStates.delay,
      this.params.delay,
      this._processContext
    );
  }

  applyPitchFreqShift(mag, phase, numBins, chState) {
    const idx = chState && typeof chState.channelIndex === 'number' ? chState.channelIndex : 0;
    const modCh = this.moduleStates.pitch.persistent.channels[idx];
    this._processContext.inStftLoop = this._inStftLoop;
    this._processContext.paramSmoothingEnabled = this.paramSmoothingEnabled;
    MODULE_REGISTRY.get('pitch').applyChannel(
      mag,
      phase,
      numBins,
      modCh,
      this.moduleStates.pitch,
      this.params.pitch,
      this.frame.shared.omega,
      this._processContext
    );
  }

  applySpectralTracer(mag, numBins) {
    MODULE_REGISTRY.get('tracer').applyChannel(mag, numBins, this.moduleStates.tracer, this.params.tracer);
  }

  applyDecimator(mag, numBins, chState) {
    const idx = chState && typeof chState.channelIndex === 'number' ? chState.channelIndex : 0;
    const modCh = this.moduleStates.decimator.persistent.channels[idx];
    MODULE_REGISTRY.get('decimator').applyChannel(mag, numBins, modCh, this.params.decimator);
  }

  applyPhaseMangler(phase, numBins) {
    MODULE_REGISTRY.get('phase').applyChannel(phase, numBins, this.moduleStates.phase, this.params.phase);
  }

  applySpectralPan(mag, numBins, chState, chIndex, advanceDrift = true) {
    const idx = typeof chIndex === 'number' ? chIndex : (chState && chState.channelIndex) || 0;
    const modCh = this.moduleStates.pan.persistent.channels[idx];
    this._processContext.inStftLoop = this._inStftLoop;
    this._processContext.paramSmoothingEnabled = this.paramSmoothingEnabled;
    MODULE_REGISTRY.get('pan').applyChannel(
      mag,
      numBins,
      modCh,
      idx,
      this.moduleStates.pan,
      this.params.pan,
      advanceDrift,
      this._processContext
    );
  }

  applySpectralWarp(mag, phase, numBins, chState, advanceLfo = true) {
    const idx = chState && typeof chState.channelIndex === 'number' ? chState.channelIndex : 0;
    const modCh = this.moduleStates.warp.persistent.channels[idx];
    this._processContext.inStftLoop = this._inStftLoop;
    this._processContext.paramSmoothingEnabled = this.paramSmoothingEnabled;
    MODULE_REGISTRY.get('warp').applyChannel(
      mag,
      phase,
      numBins,
      modCh,
      this.moduleStates.warp,
      this.params.warp,
      this.frame.shared.omega,
      advanceLfo,
      this._processContext
    );
  }

  applyVocoderStereo(magL, phaseL, magR, phaseR, numBins) {
    const prevMagL = this.frame.magL;
    const prevPhaseL = this.frame.phaseL;
    const prevMagR = this.frame.magR;
    const prevPhaseR = this.frame.phaseR;
    const prevBins = this.frame.numBins;
    this.frame.magL = magL;
    this.frame.phaseL = phaseL;
    this.frame.magR = magR;
    this.frame.phaseR = phaseR;
    this.frame.numBins = numBins;
    this._processContext.inStftLoop = this._inStftLoop;
    this._processContext.paramSmoothingEnabled = this.paramSmoothingEnabled;
    MODULE_REGISTRY.get('vocoder').process(
      this.frame,
      this.moduleStates.vocoder,
      this.params.vocoder,
      this._processContext
    );
    this.frame.magL = prevMagL;
    this.frame.phaseL = prevPhaseL;
    this.frame.magR = prevMagR;
    this.frame.phaseR = prevPhaseR;
    this.frame.numBins = prevBins;
  }

  applyVocoder(mag, phase, numBins, chIndex = 0) {
    MODULE_REGISTRY.get('vocoder').applySingleChannel(
      mag,
      phase,
      this.frame.sidechain.mag,
      this.frame.sidechain.phase,
      numBins,
      chIndex,
      this.moduleStates.vocoder,
      this.params.vocoder,
      this.diagnostics
    );
  }

  // --- Synchronized Stereo STFT Frame Execution (zero heap allocations) ---

  processStereoStftFrame(frameStart) {
    const stft = this.stft;
    const frame = this.frame;
    const numBins = frame.numBins;
    const magL = frame.magL;
    const phaseL = frame.phaseL;
    const magR = frame.magR;
    const phaseR = frame.phaseR;

    this.frameIndex++;
    frame.frameIndex = this.frameIndex;
    this._inStftLoop = true;

    // 1. Synchronized Analysis FFTs for L and R
    analyzeRingToPolar(stft, stft.rings[0].inputRing, frameStart, magL, phaseL);
    analyzeRingToPolar(stft, stft.rings[1].inputRing, frameStart, magR, phaseR);

    // 1a. Optional Input A capture point for Spectral Memory Bank (zero extra FFT)
    if (this.memoryBank) {
      this.memoryBank.processCapturePoint('inputA', frame);
    }

    // 1b. On-demand generalized mono Sidechain B forward FFT (only when Live B consumer or B capture requires it)
    const needSc = this.sidechainRequired || Boolean(this.memoryBank && this.memoryBank.needsSidechainCapture());
    frame.sidechain.required = needSc;
    frame.sidechain.connected = this.scConnected;
    if (needSc) {
      analyzeSidechainToPolar(stft, frameStart, frame.sidechain.mag, frame.sidechain.phase);
      this.diagnostics.sidechainFftExecutions++;
      this.scFrameIndex = this.frameIndex;
      frame.sidechain.frameIndex = this.frameIndex;
      frame.sidechain.valid = true;

      let scPeak = 0;
      const scM = frame.sidechain.mag;
      const scAccum = this.visScAccum;
      for (let k = 0; k < numBins; k++) {
        const m = scM[k];
        if (m > scPeak) scPeak = m;
        scAccum[k] += m;
      }
      this.visScAccumCount++;
      frame.sidechain.silent = scPeak <= 1e-9;

      if (this.memoryBank) {
        this.memoryBank.processCapturePoint('inputB', frame);
      }
    } else {
      frame.sidechain.valid = false;
      frame.sidechain.silent = true;
    }

    // 2. Capture Pre-FX spectrum for visualizer (stereo mean)
    const preAccum = this.visPreAccum;
    for (let k = 0; k < numBins; k++) {
      preAccum[k] += 0.5 * (magL[k] + magR[k]);
    }

    // 3. Advance frame-level time-constant parameter smoothers once per frame
    this.stepFrameSmoothers();

    // 4. Execute precomputed modular chain plan in lockstep for L and R (zero allocations)
    const ctx = this._processContext;
    ctx.inStftLoop = true;
    ctx.paramSmoothingEnabled = this.paramSmoothingEnabled;

    const plan = this.executionPlan;
    const planLen = plan.length;
    for (let i = 0; i < planLen; i++) {
      const step = plan[i];
      if (step.params.bypass) {
        step.modDef.processBypass(frame, step.state, step.params, ctx);
      } else {
        step.modDef.process(frame, step.state, step.params, ctx);
      }
    }

    this._inStftLoop = false;
    ctx.inStftLoop = false;

    // 5. Capture Post-FX spectrum for visualizer & Output capture point (available on next frame)
    if (this.memoryBank) {
      this.memoryBank.processCapturePoint('output', frame);
    }
    const postAccum = this.visPostAccum;
    for (let k = 0; k < numBins; k++) {
      postAccum[k] += 0.5 * (magL[k] + magR[k]);
    }
    this.visAccumCount++;

    // 6. Synchronized Synthesis IFFT + Overlap-Add for L and R
    synthesizePolarToRing(stft, magL, phaseL, stft.rings[0].outputRing, frameStart, this.diagnostics);
    synthesizePolarToRing(stft, magR, phaseR, stft.rings[1].outputRing, frameStart, this.diagnostics);
  }

  processStftFrame(chState) {
    const frameStart = (chState.writePos + 1 - this.fftSize) & this.ringMask;
    this.processStereoStftFrame(frameStart);
  }

  /**
   * @param {ArrayLike<Float32Array>|null} inputChannels
   * @param {ArrayLike<Float32Array>} outputChannels
   * @param {ArrayLike<Float32Array>|null} [sidechainChannels=null]
   * @param {number} [startOffset=0]
   * @param {number} [segLen=-1]
   * @returns {boolean}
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

    const stft = this.stft;
    const ch0 = this.channels[0];
    const ch1 = this.channels[1];
    const inRingL = stft.rings[0].inputRing;
    const inRingR = stft.rings[1].inputRing;
    const outRingL = stft.rings[0].outputRing;
    const outRingR = stft.rings[1].outputRing;
    const dryRingL = stft.rings[0].dryDelayRing;
    const dryRingR = stft.rings[1].dryDelayRing;
    const scRing = stft.scInputRing;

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
      const scCountVis = this.visScAccumCount;
      const numBins = this.numBins;
      const baseScale = 1 / (this.fftSize * this.coherentGain * 0.5);
      const scale = count > 0 ? baseScale / count : 0;

      if (count > 0) {
        for (let k = 0; k < numBins; k++) {
          this.visPre[k] = this.visPreAccum[k] * scale;
          this.visPost[k] = this.visPostAccum[k] * scale;
          this.visPreAccum[k] = 0;
          this.visPostAccum[k] = 0;
        }
        this.visAccumCount = 0;
      }
      if (scCountVis > 0) {
        const scScale = baseScale / scCountVis;
        for (let k = 0; k < numBins; k++) {
          this.visSc[k] = this.visScAccum[k] * scScale;
          this.visScAccum[k] = 0;
        }
        this.visScAccumCount = 0;
        this.visScValid = true;
      } else {
        this.visScValid = false;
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

    let memOut = null;
    if (this.selectedVisMemSlot && this.memoryBank) {
      const slot = this.memoryBank.getSlot(this.selectedVisMemSlot);
      if (slot && slot.occupied && slot.valid) {
        const baseScale = 1 / (this.fftSize * this.coherentGain * 0.5);
        for (let k = 0; k < this.numBins; k++) {
          this.visMem[k] = slot.mag[k] * baseScale;
        }
        memOut = this.visMem;
      }
    }

    return {
      pre: this.visPre,
      post: this.visPost,
      sc: this.visScValid ? this.visSc : null,
      mem: memOut,
      memSlotId: memOut ? this.selectedVisMemSlot : null,
      scValid: this.visScValid,
      scConnected: this.scConnected,
      scRequired: this.sidechainRequired,
      fftSize: this.fftSize,
      sampleRate: this.sampleRate,
      peakIn,
      peakOut,
      peakSc,
    };
  }
}
