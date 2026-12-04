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
import { applyAuditionSettings } from '../core/audition-settings.js';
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
import { createSpectralSourceDescriptor } from '../core/spectral-source-provider.js';
import {
  VALID_MODULE_IDS,
  STATEFUL_MODULE_IDS,
  PARAM_SPECS,
  createDefaultModuleParams,
  normalizeChainOrder,
  getParameterModulationSpec,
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
import { GlobalTransport, TapTempoEngine } from '../modulation/transport.js';
import { LfoEngine } from '../modulation/lfo-engine.js';
import { EnvelopeFollowerEngine } from '../modulation/envelope-follower.js';
import { SpectralModulationSources } from '../modulation/spectral-sources.js';
import { MacroEngine } from '../modulation/macros.js';
import {
  ModulationMatrix,
  normalizedToValue,
  valueToNormalized,
  resolveDestinationSpec,
} from '../modulation/modulation-matrix.js';
import { StepSequencerEngine } from '../modulation/step-sequencer.js';
import { SpectralMemorySequencer } from '../modulation/memory-sequencer.js';
import { MusicalTriggerEngine } from '../modulation/trigger-engine.js';
import { MidiLearnManager } from '../modulation/midi-learn.js';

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
    this._prevScConnected = false;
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
    // `params` ALWAYS stores Base Values; `effectiveParams` stores modulated Effective Values (M6 Sec 48)
    /** @type {Record<string, any>} */
    this.params = {};
    /** @type {Record<string, any>} */
    this.effectiveParams = {};
    for (let i = 0; i < VALID_MODULE_IDS.length; i++) {
      const id = VALID_MODULE_IDS[i];
      this.params[id] = createDefaultModuleParams(id, { typedArrays: true });
      this.effectiveParams[id] = createDefaultModuleParams(id, { typedArrays: true });
      // Share typed curve arrays between base and effective (curves are structural/non-modulatable)
      const pKeys = Object.keys(this.params[id]);
      for (let k = 0; k < pKeys.length; k++) {
        const pk = pKeys[k];
        if (this.params[id][pk] instanceof Float32Array) {
          this.effectiveParams[id][pk] = this.params[id][pk];
        }
      }
    }
    this._effectiveDryWetTarget = initDryWet;

    // Module state instances & precomputed execution plan
    /** @type {Record<string, any>} */
    this.moduleStates = {};
    this.executionPlan = [];

    // Shared Spectral Memory Bank (M4) & optional visual slot selector
    this.memoryBank = null;
    this.selectedVisMemSlot = null;

    // M6 Modulation, Transport, Sequencing, Trigger & MIDI Learn subsystems
    this.transport = new GlobalTransport(this.sampleRate, initialConfig.transport || {});
    this.tapTempo = new TapTempoEngine();
    this.lfoEngine = new LfoEngine();
    this.envelopeEngine = new EnvelopeFollowerEngine();
    this.spectralSources = new SpectralModulationSources({
      sampleRate: this.sampleRate,
      fftSize: this.fftSize,
    });
    this.macroEngine = new MacroEngine();
    this.modulationMatrix = new ModulationMatrix();
    this.stepSequencer = new StepSequencerEngine();
    this.memorySequencer = new SpectralMemorySequencer({
      sampleRate: this.sampleRate,
      fftSize: this.fftSize,
      overlap: this.overlap,
    });
    this.triggerEngine = new MusicalTriggerEngine();
    this.midiLearn = new MidiLearnManager();
    this.midiCCValues = new Float32Array(4);
    this.midiCCActive = new Uint8Array(4);

    // Notify ModulationMatrix automatically on MacroEngine mutations and pre-stage plan at control rate
    this.macroEngine._onChange = () => {
      this.modulationMatrix.markDirty();
      this.modulationMatrix.stageCompileIfDirty(this.macroEngine);
    };

    // Pre-bound zero-allocation callbacks for STFT hot path
    this._boundDispatchTrigger = (route) => this._dispatchTriggerAction(route);
    this._boundOnModModuleDirty = (moduleId) => this._rebuildModulatedModule(moduleId);

    // Pre-allocated hop-level time-domain envelope metrics (zero hot-path allocations)
    this._hopMetrics = {
      inPeakL: 0,
      inPeakR: 0,
      inRmsL: 0,
      inRmsR: 0,
      scPeak: 0,
      scRms: 0,
      outPeakL: 0,
      outPeakR: 0,
      outRmsL: 0,
      outRmsR: 0,
    };
    this._hopAccInPeakL = 0;
    this._hopAccInPeakR = 0;
    this._hopAccInSqL = 0;
    this._hopAccInSqR = 0;
    this._hopAccScPeak = 0;
    this._hopAccScSq = 0;
    this._hopAccOutPeakL = 0;
    this._hopAccOutPeakR = 0;
    this._hopAccOutSqL = 0;
    this._hopAccOutSqR = 0;
    this._hopAccSamples = 0;

    // Reusable zero-allocation process context passed to each module
    this._processContext = {
      inStftLoop: false,
      paramSmoothingEnabled: this.paramSmoothingEnabled,
      diagnostics: this.diagnostics,
      memoryBank: null,
      transport: this.transport,
      memorySequencer: this.memorySequencer,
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
    this._effectiveDryWetTarget = clamped;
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
      const effectiveParams = this.effectiveParams[id];
      if (modDef && state && params && effectiveParams) {
        plan.push({ id, modDef, state, params, effectiveParams });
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

    // Pre-allocated M7 zero-alloc buffers: Input A polar snapshot & causal 1-frame loopOut delay buffer
    this._inputAMagL = new Float32Array(this.numBins);
    this._inputAPhaseL = new Float32Array(this.numBins);
    this._inputAMagR = new Float32Array(this.numBins);
    this._inputAPhaseR = new Float32Array(this.numBins);
    this._prevLoopOutMagL = new Float32Array(this.numBins);
    this._prevLoopOutPhaseL = new Float32Array(this.numBins);
    this._prevLoopOutMagR = new Float32Array(this.numBins);
    this._prevLoopOutPhaseR = new Float32Array(this.numBins);
    this._prevLoopOutDesc = createSpectralSourceDescriptor();
    this._prevLoopOutDesc.sourceId = 'loopOut';
    this._prevLoopOutDesc.sourceIdentity = 'loopOut:empty';
    this._prevLoopOutDesc.isLiveSidechain = false;
    this._prevLoopOutDesc.channels = 2;
    this._prevLoopOutDesc.representation = 'complex';
    this._prevLoopOutDesc.magnitude = this._prevLoopOutMagL;
    this._prevLoopOutDesc.magnitudeR = this._prevLoopOutMagR;
    this._prevLoopOutDesc.phase = this._prevLoopOutPhaseL;
    this._prevLoopOutDesc.phaseR = this._prevLoopOutPhaseR;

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

    // 3b. Initialize or safely reconfigure shared Spectral Memory Bank (M4) & M6 spectral subsystems
    if (!this.memoryBank) {
      this.memoryBank = new SpectralMemoryBank(frameConfig);
    } else {
      this.memoryBank.reconfigure(frameConfig);
    }
    this._processContext.memoryBank = this.memoryBank;
    if (this.spectralSources) this.spectralSources.configure(frameConfig);
    if (this.memorySequencer) this.memorySequencer.configure(frameConfig);
    if (this.transport) this.transport.setSampleRate(this.sampleRate);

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

    MODULE_REGISTRY.get('filter').stepSmoother(this.moduleStates.filter, this.effectiveParams.filter.bypass, a, snap);
    MODULE_REGISTRY.get('delay').stepSmoothers(this.moduleStates.delay, this.effectiveParams.delay, a, snap);
    MODULE_REGISTRY.get('pitch').stepSmoothers(this.moduleStates.pitch, this.effectiveParams.pitch, a, snap);
    MODULE_REGISTRY.get('warp').stepSmoother(this.moduleStates.warp, this.effectiveParams.warp, a, snap);
    MODULE_REGISTRY.get('vocoder').stepSmoother(this.moduleStates.vocoder, this.effectiveParams.vocoder, a, snap);

    const plan = this.executionPlan;
    for (let i = 0; i < plan.length; i++) {
      const step = plan[i];
      if (typeof step.modDef.stepFrameSmoother === 'function') {
        step.modDef.stepFrameSmoother(step.state, step.effectiveParams, a, snap);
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
    if (moduleId === 'looper') {
      this._invalidatePrevLoopOut();
    }
    this.diagnostics.stateResets++;
    return true;
  }

  _invalidatePrevLoopOut() {
    if (!this._prevLoopOutDesc) return;
    this._prevLoopOutDesc.sourceIdentity = 'loopOut:empty';
    this._prevLoopOutDesc.available = false;
    this._prevLoopOutDesc.valid = false;
    this._prevLoopOutDesc.silent = true;
    this._prevLoopOutDesc.hasPhase = false;
    this._prevLoopOutDesc.hasInstantFreq = false;
  }

  releaseModuleResources(moduleId) {
    const modDef = MODULE_REGISTRY.get(moduleId);
    const st = this.moduleStates && this.moduleStates[moduleId];
    if (!modDef || !st || typeof modDef.releaseResources !== 'function') return false;
    const ok = modDef.releaseResources(st);
    if (moduleId === 'looper') {
      this._invalidatePrevLoopOut();
    }
    return ok;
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
    // Reset temporal modulation states cleanly while preserving persistent configuration
    this.triggerEngine.clearPendingEvents();
    this.triggerEngine.resetRuntimeState();
    this.envelopeEngine.resetAll();
    this.spectralSources.reset();
    this.stepSequencer.resetAll();
    this.memorySequencer.reset();
    this.lfoEngine.resetAll();
    this.transport.stop();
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

  // --- M7 Temporal Resynthesis, Looper & Scrambler Commands ---

  requestGranulatorSpawn() {
    const mod = MODULE_REGISTRY.get('granulator');
    if (!mod || !this.moduleStates.granulator) return false;
    return mod.requestSpawn(this.moduleStates.granulator, this.params.granulator);
  }

  clearGranulatorHistory() {
    const mod = MODULE_REGISTRY.get('granulator');
    if (!mod || !this.moduleStates.granulator) return false;
    return mod.clearHistory(this.moduleStates.granulator);
  }

  sendLooperCommand(action, options = {}) {
    const mod = MODULE_REGISTRY.get('looper');
    const st = this.moduleStates.looper;
    if (!mod || !st) return { ok: false, reason: 'looper-uninitialized' };
    const res = mod.sendCommand(st, action, this.params.looper, this.transport, options);
    if (res && res.ok && (action === 'stop' || action === 'clear')) {
      this._invalidatePrevLoopOut();
    }
    return res;
  }

  captureLooperToMemory(slotId = 'M1') {
    const mod = MODULE_REGISTRY.get('looper');
    const st = this.moduleStates.looper;
    if (!mod || !st || !this.memoryBank) return false;
    return mod.captureToMemory(st, this.memoryBank, slotId);
  }

  exportLooperAsset(options = {}) {
    const mod = MODULE_REGISTRY.get('looper');
    const st = this.moduleStates.looper;
    if (!mod || !st) return null;
    return mod.exportAsset(st, options);
  }

  importLooperAsset(assetOrJson) {
    const mod = MODULE_REGISTRY.get('looper');
    const st = this.moduleStates.looper;
    if (!mod || !st) return { ok: false, error: 'looper-uninitialized' };
    return mod.importAsset(st, this.params.looper, assetOrJson);
  }

  reseedScrambler(seed = undefined) {
    const mod = MODULE_REGISTRY.get('scrambler');
    const st = this.moduleStates.scrambler;
    if (!mod || !st) return false;
    if (typeof seed === 'number' && Number.isFinite(seed)) {
      this.setModuleParam('scrambler', 'seed', seed);
    }
    return mod.reseed(st, this.params.scrambler);
  }

  // --- Derived Coefficient Updaters (delegated to modules) ---

  updateFilterGains(paramSet = this.params.filter) {
    MODULE_REGISTRY.get('filter').updateParameters(this.moduleStates.filter, paramSet, this.frame.shared);
  }

  updateQuantizerGains(paramSet = this.params.quantizer) {
    MODULE_REGISTRY.get('quantizer').updateParameters(this.moduleStates.quantizer, paramSet, this.frame.shared);
  }

  updatePanAngles(paramSet = this.params.pan) {
    MODULE_REGISTRY.get('pan').updateParameters(this.moduleStates.pan, paramSet, this.frame.shared);
  }

  updateDelayBins(paramSet = this.params.delay) {
    MODULE_REGISTRY.get('delay').updateParameters(this.moduleStates.delay, paramSet, this.frame.shared, this.transport);
  }

  updateBlurCoeffs(paramSet = this.params.blur) {
    MODULE_REGISTRY.get('blur').updateParameters(this.moduleStates.blur, paramSet, this.frame.shared);
  }

  updateVocoderBandMap(paramSet = this.params.vocoder) {
    MODULE_REGISTRY.get('vocoder').updateBandMap(this.moduleStates.vocoder, paramSet);
  }

  updateVocoderCoeffs(paramSet = this.params.vocoder) {
    MODULE_REGISTRY.get('vocoder').updateCoeffs(this.moduleStates.vocoder, paramSet);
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

    if (prevOrder.indexOf('looper') !== deduped.indexOf('looper')) {
      this._invalidatePrevLoopOut();
    }

    // Conservative reset for stateful modules whose predecessor sequence changed (M1.4)
    if (!options.skipReset && this.channels && this.frameIndex > 0) {
      const affected = findStatefulModulesAffectedByReorder(prevOrder, deduped, STATEFUL_MODULE_IDS);
      for (let i = 0; i < affected.length; i++) {
        const modId = affected[i];
        const modDef = MODULE_REGISTRY.get(modId);
        if (modDef && modDef.descriptor && modDef.descriptor.resetOnReorder === false) {
          continue;
        }
        this.resetModuleState(modId, STATE_POLICIES.RESET);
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
      if (this.effectiveParams && this.effectiveParams[moduleId]) {
        this.effectiveParams[moduleId][key] = value;
      }

      // Explicit lifecycle transitions on bypass changes (M1.1 Sec 5 & Sec 11 / M3)
      if (key === 'bypass' && prevVal !== value) {
        if (moduleId === 'delay' && value === true) {
          this.resetModuleState('delay', STATE_POLICIES.RESET);
        } else if (moduleId === 'vocoder' && value === true) {
          MODULE_REGISTRY.get('vocoder').clearEnvelopes(this.moduleStates.vocoder);
        } else if (moduleId === 'looper' && value === true) {
          this._invalidatePrevLoopOut();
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
      if (this.effectiveParams && this.effectiveParams[moduleId]) {
        this.effectiveParams[moduleId][key] = value;
      }
      if (moduleId === 'quantizer' && key === 'scale') {
        this.updateQuantizerGains();
      } else if (moduleId === 'delay' && (key === 'syncMode' || key === 'syncDivision')) {
        MODULE_REGISTRY.get('delay').updateParameters(
          this.moduleStates.delay,
          this.params.delay,
          this.frame.shared,
          this.transport
        );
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
      if (this.effectiveParams && this.effectiveParams[moduleId]) {
        this.effectiveParams[moduleId][key] = clamped;
      }

      if (moduleId === 'blur' && (key === 'attack' || key === 'release')) {
        this.updateBlurCoeffs(this.effectiveParams.blur);
      } else if (moduleId === 'delay' && key === 'spread') {
        this.updateDelayBins(this.effectiveParams.delay);
      } else if (
        moduleId === 'quantizer' &&
        (key === 'root' || key === 'depth' || key === 'sharpness')
      ) {
        this.updateQuantizerGains(this.effectiveParams.quantizer);
      } else if (moduleId === 'pan' && key === 'width') {
        this.updatePanAngles(this.effectiveParams.pan);
      } else if (moduleId === 'vocoder' && key === 'release') {
        this.updateVocoderCoeffs(this.effectiveParams.vocoder);
      } else {
        const modDef = MODULE_REGISTRY.get(moduleId);
        if (modDef && typeof modDef.onParamChange === 'function' && this.moduleStates[moduleId]) {
          modDef.onParamChange(
            this.moduleStates[moduleId],
            this.effectiveParams[moduleId] || mod,
            key,
            prevVal,
            clamped,
            this.frame ? this.frame.shared : null
          );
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

    // M6 Modulation & Transport recall (Replace semantics by default; clears old routes when loading static preset)
    if (state.modulation && typeof state.modulation === 'object') {
      this.applyModulationState(state.modulation, {
        snap: true,
        mode: 'replace',
        transportPolicy: (options && options.transportPolicy) || 'preset',
        midiBindingsPolicy: (options && options.midiBindingsPolicy) || 'preserve',
      });
    } else if (!options || options.resetModulation !== false) {
      this.resetModulationConfig({
        resetTransport: false,
        resetMidiBindings: Boolean(options && options.midiBindingsPolicy === 'replace'),
      });
    }

    applyAuditionSettings(this, state.auditionSettings);
    this.snapSmoothers();
    return true;
  }

  // --- M6 Modulation, Transport, Sequencing, Trigger & MIDI Control APIs ---

  resetModulationConfig(options = {}) {
    this.modulationMatrix.clearRoutes();
    this.triggerEngine.clearRoutes();
    this.triggerEngine.clearPendingEvents();
    this.lfoEngine.resetConfigToDefaults();
    this.envelopeEngine.resetConfigToDefaults();
    this.spectralSources.resetConfigToDefaults();
    this.macroEngine.resetConfigToDefaults(true);
    this.stepSequencer.resetConfigToDefaults();
    this.memorySequencer.resetConfigToDefaults();
    if (options && options.resetTransport) {
      this.transport.applyConfig({
        bpm: 120,
        playing: true,
        timeSignatureNumerator: 4,
        timeSignatureDenominator: 4,
      });
    }
    if (options && options.resetMidiBindings) {
      this.midiLearn.clearBindings();
    }
    this._syncAllEffectiveParamsToBase();
    this.modulationMatrix.compile(this.macroEngine);
    this.modulationMatrix.restoreDroppedDestinations(
      this.params,
      this.effectiveParams,
      this._dryWetTarget,
      this._boundOnModModuleDirty
    );
  }

  _syncAllEffectiveParamsToBase() {
    this._effectiveDryWetTarget = this._dryWetTarget;
    for (let i = 0; i < VALID_MODULE_IDS.length; i++) {
      const id = VALID_MODULE_IDS[i];
      const base = this.params[id];
      const eff = this.effectiveParams[id];
      if (!base || !eff) continue;
      let changed = false;
      const keys = Object.keys(base);
      for (let k = 0; k < keys.length; k++) {
        const key = keys[k];
        if (!(base[key] instanceof Float32Array)) {
          if (eff[key] !== base[key]) {
            eff[key] = base[key];
            changed = true;
          }
        }
      }
      if (changed) {
        this._rebuildModulatedModule(id);
      }
    }
  }

  exportModulationState() {
    return {
      transport: {
        bpm: this.transport.bpm,
        playing: this.transport.playing,
        timeSignatureNumerator: this.transport.timeSignatureNumerator,
        timeSignatureDenominator: this.transport.timeSignatureDenominator,
      },
      lfos: this.lfoEngine.exportConfig(),
      envelopes: this.envelopeEngine.exportConfig(),
      spectralSources: this.spectralSources.exportConfig(),
      macros: this.macroEngine.exportConfig(),
      routes: this.modulationMatrix.exportConfig(),
      stepSequencers: this.stepSequencer.exportConfig(),
      memorySequencer: this.memorySequencer.exportConfig(),
      triggers: this.triggerEngine.exportConfig(),
      midiBindings: this.midiLearn.exportConfig(),
    };
  }

  applyModulationState(modState, options = {}) {
    if (!modState || typeof modState !== 'object') return false;
    const snap = options.snap !== false;
    const mode = options.mode === 'patch' ? 'patch' : 'replace';
    const transportPolicy = options.transportPolicy || 'preset';
    const midiBindingsPolicy =
      options.midiBindingsPolicy === 'preserve' ||
      options.midiBindingsPolicy === 'replace' ||
      options.midiBindingsPolicy === 'merge'
        ? options.midiBindingsPolicy
        : mode === 'patch' && Array.isArray(modState.midiBindings)
          ? 'replace'
          : 'preserve';

    if (mode === 'replace') {
      this.resetModulationConfig({
        resetTransport: false,
        resetMidiBindings: midiBindingsPolicy === 'replace',
      });
    }

    if (modState.transport && transportPolicy !== 'preserve') {
      this.transport.applyConfig(modState.transport);
    }
    if (modState.lfos) this.lfoEngine.importConfig(modState.lfos);
    if (modState.envelopes) this.envelopeEngine.importConfig(modState.envelopes);
    if (modState.spectralSources) this.spectralSources.importConfig(modState.spectralSources);
    if (modState.macros) this.macroEngine.importConfig(modState.macros, snap);
    if (modState.routes) this.modulationMatrix.importConfig(modState.routes);
    if (modState.stepSequencers) this.stepSequencer.importConfig(modState.stepSequencers);
    if (modState.memorySequencer) this.memorySequencer.importConfig(modState.memorySequencer);
    if (modState.triggers) this.triggerEngine.importConfig(modState.triggers);

    if (Array.isArray(modState.midiBindings)) {
      if (midiBindingsPolicy === 'replace') {
        this.midiLearn.importConfig(modState.midiBindings);
      } else if (midiBindingsPolicy === 'merge') {
        this.midiLearn.mergeBindings(modState.midiBindings, {
          conflictPolicy: options.midiConflictPolicy || 'incomingWins',
        });
      }
      // 'preserve': keep existing bindings untouched
    }

    this._syncAllEffectiveParamsToBase();
    this.modulationMatrix.stageCompileIfDirty(this.macroEngine);
    this.modulationMatrix.compile(this.macroEngine);
    this.modulationMatrix.restoreDroppedDestinations(
      this.params,
      this.effectiveParams,
      this._dryWetTarget,
      this._boundOnModModuleDirty
    );
    return true;
  }

  getModulationTelemetrySnapshot() {
    const bpb = this.transport.getBeatsPerBar();
    const beatInBar = bpb > 0 ? this.transport.beatPosition % bpb : 0;
    const bar = bpb > 0 ? Math.floor(this.transport.beatPosition / bpb) : 0;
    const memDesc = this.memorySequencer.outputDescriptor;
    const delayCoeff = this.moduleStates.delay && this.moduleStates.delay.coefficients;
    return {
      transport: {
        playing: this.transport.playing,
        bpm: this.transport.bpm,
        beatPosition: this.transport.beatPosition,
        bar,
        beatInBar,
        phaseInBeat: this.transport.beatPosition - Math.floor(this.transport.beatPosition),
        timeSignatureNumerator: this.transport.timeSignatureNumerator,
        timeSignatureDenominator: this.transport.timeSignatureDenominator,
        tapTempoBpm: this.tapTempo.estimatedBpm,
      },
      lfos: this.lfoEngine.lfos.map((l) => ({
        id: l.id,
        enabled: l.config.enabled,
        value: l.currentValue,
        phase: l.phase - Math.floor(l.phase),
        oneShotState: l.oneShotState,
        syncRateLimited: Boolean(l.syncRateLimited),
        effectiveFreqHz: l.effectiveFreqHz || 0,
      })),
      envelopes: this.envelopeEngine.envelopes.map((e) => ({
        id: e.id,
        enabled: e.config.enabled,
        value: e.currentValue,
        gateOpen: Boolean(e.gateOpen),
      })),
      spectralSources: {
        bandLow: this.spectralSources.values.bandLow,
        bandMid: this.spectralSources.values.bandMid,
        bandHigh: this.spectralSources.values.bandHigh,
        spectralCentroid: this.spectralSources.values.spectralCentroid,
        spectralFlux: this.spectralSources.values.spectralFlux,
        spectralFlatness: this.spectralSources.values.spectralFlatness,
      },
      macros: this.macroEngine.macros.map((m) => ({
        id: m.id,
        value: m.config.value,
        smoothedValue: m.smoothedValue,
      })),
      stepSequencers: this.stepSequencer.sequencers.map((s) => ({
        id: s.id,
        enabled: s.config.enabled,
        currentStepIndex: s.currentStepIndex,
        currentValue: s.currentValue,
      })),
      memorySequencer: {
        enabled: this.memorySequencer.config.enabled,
        currentStepIndex: this.memorySequencer.currentStepIndex,
        activeSlotId: this.memorySequencer.activeSlotId,
        prevSlotId: this.memorySequencer.prevSlotId,
        transitionProgress: memDesc ? memDesc.transitionProgress : 1.0,
        transitioning: Boolean(memDesc && memDesc.transitioning),
        sourceIdentity: memDesc ? memDesc.sourceIdentity : 'memSeq:none',
      },
      triggers: {
        firedCount: this.triggerEngine.firedCount,
        coalescedCount: this.triggerEngine.coalescedCount,
        blockedOverwriteCount: this.triggerEngine.blockedOverwriteCount,
        lastFiredRouteId: this.triggerEngine.lastFiredRouteId,
        lastFiredBeat: this.triggerEngine.lastFiredBeat,
      },
      midi: {
        learning: this.midiLearn.learning,
        learnTarget: this.midiLearn.learnTarget,
        bindingsCount: this.midiLearn.bindings.length,
        ccValues: [
          this.midiCCValues[0],
          this.midiCCValues[1],
          this.midiCCValues[2],
          this.midiCCValues[3],
        ],
      },
      delaySync: delayCoeff
        ? {
            isClampedByHistory: Boolean(delayCoeff.isClampedByHistory),
            requestedSyncSec: delayCoeff.requestedSyncSec || 0,
            effectiveSyncSec: delayCoeff.effectiveSyncSec || 0,
          }
        : null,
      granulator: (() => {
        const gp = this.moduleStates.granulator && this.moduleStates.granulator.persistent;
        if (!gp) return null;
        return {
          allocated: Boolean(gp.allocated),
          profile: gp.profile,
          activeVoices: gp.activeVoiceCount || 0,
          maxVoices: gp.voices ? gp.voices.length : 0,
          occupiedFrames: gp.timeline ? gp.timeline.validFrames : 0,
          maxFrames: gp.timeline ? gp.timeline.maxFrames : 0,
          warmingUp: Boolean(gp.warmingUp),
          spawnedCount: gp.spawnedCount || 0,
          stolenCount: gp.stolenCount || 0,
          skippedCount: gp.skippedCount || 0,
          shortenedGrainCount: gp.shortenedGrainCount || 0,
          underrunCount: gp.underrunCount || 0,
          overwrittenDropCount: gp.overwrittenDropCount || 0,
        };
      })(),
      looper: (() => {
        const lp = this.moduleStates.looper && this.moduleStates.looper.persistent;
        if (!lp) return null;
        const total = Math.max(1, lp.exactLoopFramesFloat || lp.recordedFrames || 1);
        return {
          allocated: Boolean(lp.allocated),
          profile: lp.profile,
          state: lp.looperState,
          pendingCommand: lp.pendingCommand,
          recordedFrames: lp.recordedFrames || 0,
          maxFrames: lp.timeline ? lp.timeline.maxFrames : 0,
          playheadNorm: lp.recordedFrames > 0 ? clamp(lp.playHead / total, 0, 1) : 0,
          contentRevision: lp.contentRevision || 0,
          outputRevision: lp.outputRevision || 0,
          capacityWarning: Boolean(lp.capacityWarning),
          capacityWarningReason: lp.capacityWarningReason || null,
          lastRejectedCommand: lp.lastRejectedCommand || null,
          lastQuantizationErrorMs: lp.lastQuantizationErrorMs || 0,
        };
      })(),
      scrambler: (() => {
        const sp = this.moduleStates.scrambler && this.moduleStates.scrambler.persistent;
        if (!sp) return null;
        return {
          mapGeneration: sp.mapGeneration || 0,
          transitionAlpha: sp.transitionAlpha ?? 1,
          evolPhase: sp.evolPhase || 0,
          mapPreview: sp.mapPreview ? Array.from(sp.mapPreview) : [],
        };
      })(),
      effectiveDestinations: this.modulationMatrix.getActiveDestinationSnapshot(
        this.params,
        this.effectiveParams,
        this._dryWetTarget,
        this._effectiveDryWetTarget
      ),
    };
  }

  tapTempoBeat(timestampMs, options = {}) {
    const res = this.tapTempo.tap(timestampMs);
    if (res.accepted && res.bpm !== null) {
      this.transport.setBpm(res.bpm);
      if (options.resyncPhase) {
        this.transport.resyncPhase(0);
      }
    }
    return res;
  }

  _dispatchTriggerAction(route) {
    switch (route.destination) {
      case 'selectiveFreezeCapture':
        this.triggerSelectiveFreezeCapture();
        break;
      case 'selectiveFreezeHold':
        this.setModuleParam(
          'selectiveFreeze',
          'hold',
          route.toggleMode ? !this.params.selectiveFreeze.hold : true
        );
        break;
      case 'memoryCapture': {
        if (!this.memoryBank) break;
        const slot = this.memoryBank.getSlot(route.captureSlotId);
        // Protect personal occupied slots unless explicitly configured with allowOverwritePersonal (M6 Sec 80)
        if (slot && slot.occupied && !slot.isFactory && !route.allowOverwritePersonal) {
          this.triggerEngine.blockedOverwriteCount++;
          break;
        }
        this.requestMemoryCapture(route.captureSlotId, {
          capturePoint: route.capturePoint,
          captureMode: route.captureMode,
          representation: route.captureRepresentation,
        });
        break;
      }
      case 'bloomClear':
        this.clearBloomMemory();
        break;
      case 'bloomHold':
        this.setModuleParam(
          'bloom',
          'hold',
          route.toggleMode ? !this.params.bloom.hold : true
        );
        break;
      case 'resonatorClear':
        this.clearResonatorMemory();
        break;
      case 'reverbFreeze':
        this.setModuleParam(
          'diffusionReverb',
          'freeze',
          route.toggleMode ? !this.params.diffusionReverb.freeze : true
        );
        break;
      case 'reverbClear':
        this.clearDiffusionReverbMemory();
        break;
      case 'feedbackMatrixClear':
        this.clearFeedbackMatrixMemory();
        break;
      case 'lfo1Reset':
        this.lfoEngine.resetLfo(0, false);
        break;
      case 'lfo2Reset':
        this.lfoEngine.resetLfo(1, false);
        break;
      case 'lfo3Reset':
        this.lfoEngine.resetLfo(2, false);
        break;
      case 'lfo4Reset':
        this.lfoEngine.resetLfo(3, false);
        break;
      case 'lfo1Trigger':
        this.lfoEngine.triggerLfo(0);
        break;
      case 'lfo2Trigger':
        this.lfoEngine.triggerLfo(1);
        break;
      case 'lfo3Trigger':
        this.lfoEngine.triggerLfo(2);
        break;
      case 'lfo4Trigger':
        this.lfoEngine.triggerLfo(3);
        break;
      case 'seq1Reset':
        this.stepSequencer.resetSequencer(0);
        break;
      case 'seq2Reset':
        this.stepSequencer.resetSequencer(1);
        break;
      case 'memSeqReset':
        this.memorySequencer.reset();
        break;
      case 'granulatorSpawn':
        this.requestGranulatorSpawn();
        break;
      case 'granulatorHold':
        this.setModuleParam(
          'granulator',
          'holdHistory',
          route.toggleMode ? !this.params.granulator.holdHistory : true
        );
        break;
      case 'granulatorClear':
        this.clearGranulatorHistory();
        break;
      case 'looperRecord':
        this.sendLooperCommand('record');
        break;
      case 'looperPlay':
        this.sendLooperCommand('play');
        break;
      case 'looperStop':
        this.sendLooperCommand('stop');
        break;
      case 'looperOverdub':
        this.sendLooperCommand('overdub');
        break;
      case 'looperClear':
        this.sendLooperCommand('clear');
        break;
      case 'looperReverse': {
        const cur = this.params.looper.direction;
        const nextDir = cur === 'reverse' ? 'forward' : 'reverse';
        this.setModuleParam('looper', 'direction', nextDir);
        break;
      }
      case 'looperRestart':
        this.sendLooperCommand('retrigger');
        break;
      case 'looperCaptureMemory':
        this.captureLooperToMemory(route.captureSlotId || 'M1');
        break;
      case 'scramblerReseed':
        this.reseedScrambler();
        break;
    }
  }

  _rebuildModulatedModule(moduleId) {
    const effMod = this.effectiveParams[moduleId];
    const st = this.moduleStates[moduleId];
    if (!effMod || !st) return;
    const shared = this.frame ? this.frame.shared : null;
    if (moduleId === 'vocoder') {
      MODULE_REGISTRY.get('vocoder').updateCoeffs(st, effMod);
    } else if (moduleId === 'resonator') {
      MODULE_REGISTRY.get('resonator').updateScalarCoefficients(st, effMod);
    } else if (moduleId === 'bloom') {
      MODULE_REGISTRY.get('bloom').updateDecayParameters(st, effMod);
    } else if (moduleId === 'delay') {
      MODULE_REGISTRY.get('delay').updateParameters(st, effMod, shared, this.transport);
    } else {
      const modDef = MODULE_REGISTRY.get(moduleId);
      if (modDef && typeof modDef.updateParameters === 'function') {
        modDef.updateParameters(st, effMod, shared);
      }
    }
  }

  _onModulatedDestChanged(moduleId, _key, _effVal) {
    this._rebuildModulatedModule(moduleId);
  }

  _getNormalizedDestinationValue(dst) {
    if (!dst || typeof dst !== 'string') return 0.5;
    if (dst.startsWith('macro')) {
      const m = this.macroEngine.getMacro(dst);
      return m ? m.config.value : 0.5;
    }
    if (dst.startsWith('midiCC')) {
      const idx = parseInt(dst.slice(6), 10) - 1;
      return idx >= 0 && idx < this.midiCCValues.length ? this.midiCCValues[idx] : 0;
    }
    if (dst.startsWith('lfo')) {
      const spec = resolveDestinationSpec(dst);
      if (spec.valid && spec.isModOfMod) {
        const lfo = this.lfoEngine.lfos[spec.lfoIndex];
        return lfo ? valueToNormalized(lfo.config[spec.key], spec.min, spec.max, spec.isExp) : 0.5;
      }
    }
    const dot = dst.indexOf('.');
    if (dot > 0) {
      const modId = dst.slice(0, dot);
      const key = dst.slice(dot + 1);
      if (modId === 'global' && key === 'dryWet') return this._dryWetTarget;
      const modSpec = getParameterModulationSpec(modId, key);
      const val = this.params[modId] ? this.params[modId][key] : undefined;
      if (modSpec && typeof val === 'number') {
        return valueToNormalized(val, modSpec.min, modSpec.max, modSpec.scale === 'exponential');
      }
    }
    return 0.5;
  }

  /**
   * Consumes a platform-independent Normalized Control Event (M6 Part L, hardened M6.1 Part B).
   */
  handleMidiControlEvent(event) {
    if (!event) return { learnedBinding: null, matchedCount: 0 };
    if (event.type === 'noteOn') {
      this.lfoEngine.onNoteEvent();
      this.triggerEngine.notifyMidiNoteOn();
    } else if (event.type === 'noteOff') {
      this.triggerEngine.notifyMidiNoteOff();
    } else if (event.type === 'cc') {
      this.triggerEngine.notifyMidiCC(event.value, event.channel || 0, event.controller);
    }

    return this.midiLearn.processEvent(
      event,
      (binding, mapped01, ev) => {
        const dst = binding.destination;
        if (dst.startsWith('macro')) {
          this.macroEngine.setValue(dst, mapped01, false);
          return;
        }
        if (dst.startsWith('midiCC')) {
          const idx = parseInt(dst.slice(6), 10) - 1;
          if (idx >= 0 && idx < this.midiCCValues.length) {
            this.midiCCValues[idx] = mapped01;
            this.midiCCActive[idx] = 1;
          }
          return;
        }
        if (dst === 'tapTempo') {
          this.tapTempoBeat(ev.timestampMs || this.transport.getDspTimeSeconds() * 1000);
          return;
        }
        if (dst === 'freeze') {
          this.setModuleParam('selectiveFreeze', 'hold', mapped01 >= 0.5);
          return;
        }
        if (dst === 'capture') {
          if (binding.mode !== 'momentary' || mapped01 >= 0.5) {
            this.triggerSelectiveFreezeCapture();
          }
          return;
        }
        if (dst === 'transportToggle') {
          if (binding.mode === 'toggle') {
            if (mapped01 >= 0.5) this.transport.start();
            else this.transport.pause();
          } else {
            if (this.transport.playing) this.transport.pause();
            else this.transport.start();
          }
          return;
        }
        if (dst === 'transportStart') {
          this.transport.start();
          return;
        }
        if (dst === 'transportStop') {
          this.transport.stop();
          return;
        }
        if (dst === 'transportRestart') {
          this.transport.restart();
          return;
        }
        if (dst === 'seqReset') {
          this.stepSequencer.resetAll();
          this.memorySequencer.reset();
          return;
        }
        if (dst.startsWith('lfo')) {
          const spec = resolveDestinationSpec(dst);
          if (spec.valid && spec.isModOfMod) {
            const phys = normalizedToValue(mapped01, spec.min, spec.max, spec.isExp, false);
            this.lfoEngine.setParam(spec.lfoIndex, spec.key, phys);
            return;
          }
        }
        // Continuous module parameter destination (e.g., 'morph.morph', 'global.dryWet')
        const dot = dst.indexOf('.');
        if (dot > 0) {
          const modId = dst.slice(0, dot);
          const key = dst.slice(dot + 1);
          if (modId === 'global' && key === 'dryWet') {
            this.setDryWet(mapped01);
          } else {
            const modSpec = getParameterModulationSpec(modId, key);
            if (modSpec && modSpec.supported) {
              const phys = normalizedToValue(
                mapped01,
                modSpec.min,
                modSpec.max,
                modSpec.scale === 'exponential',
                modSpec.type === 'int'
              );
              this.setModuleParam(modId, key, phys);
            }
          }
        }
      },
      (dst) => this._getNormalizedDestinationValue(dst)
    );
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

    // 1a. Optional Input A capture point for Spectral Memory Bank & Granulator 'inputA' (zero extra FFT)
    if (this.memoryBank) {
      this.memoryBank.processCapturePoint('inputA', frame);
    }
    if (
      this.params.granulator &&
      !this.params.granulator.bypass &&
      this.effectiveParams.granulator &&
      this.effectiveParams.granulator.source === 'inputA' &&
      this._inputAMagL
    ) {
      this._inputAMagL.set(magL);
      this._inputAPhaseL.set(phaseL);
      this._inputAMagR.set(magR);
      this._inputAPhaseR.set(phaseR);
    }

    // 1b. On-demand generalized mono Sidechain B forward FFT (only when Live B consumer, B capture, or B modulation requires it)
    if (this.modulationMatrix._dirty || this.modulationMatrix._lastMacroVersion !== this.macroEngine.version) {
      this.modulationMatrix.compile(this.macroEngine);
    }
    if (this.modulationMatrix.hasPendingRestores()) {
      const restoredDw = this.modulationMatrix.restoreDroppedDestinations(
        this.params,
        this.effectiveParams,
        this._dryWetTarget,
        this._boundOnModModuleDirty
      );
      if (restoredDw !== null) {
        this._effectiveDryWetTarget = restoredDw;
      }
    }
    let activeSpecMask = this.modulationMatrix.spectralSourceMask;
    if (this.triggerEngine.needsSpectralFlux()) {
      activeSpecMask |= 16; // spectralFlux bit
    }
    const needSc =
      this.sidechainRequired ||
      Boolean(this.memoryBank && this.memoryBank.needsSidechainCapture()) ||
      this.envelopeEngine.needsSidechain() ||
      this.spectralSources.needsSidechain(activeSpecMask);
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

    // 2b. M6 Deterministic Modulation & Sequencing Frame Pipeline (M6 Sec 57)
    const hopSec = this.hopSize / this.sampleRate;
    const invHopN = this._hopAccSamples > 0 ? 1.0 / this._hopAccSamples : 0;
    const hm = this._hopMetrics;
    hm.inPeakL = this._hopAccInPeakL;
    hm.inPeakR = this._hopAccInPeakR;
    hm.inRmsL = Math.sqrt(this._hopAccInSqL * invHopN);
    hm.inRmsR = Math.sqrt(this._hopAccInSqR * invHopN);
    hm.scPeak = this._hopAccScPeak;
    hm.scRms = Math.sqrt(this._hopAccScSq * invHopN);
    hm.outPeakL = this._hopAccOutPeakL;
    hm.outPeakR = this._hopAccOutPeakR;
    hm.outRmsL = Math.sqrt(this._hopAccOutSqL * invHopN);
    hm.outRmsR = Math.sqrt(this._hopAccOutSqR * invHopN);
    this._hopAccInPeakL = 0;
    this._hopAccInPeakR = 0;
    this._hopAccInSqL = 0;
    this._hopAccInSqR = 0;
    this._hopAccScPeak = 0;
    this._hopAccScSq = 0;
    this._hopAccOutPeakL = 0;
    this._hopAccOutPeakR = 0;
    this._hopAccOutSqL = 0;
    this._hopAccOutSqR = 0;
    this._hopAccSamples = 0;

    // Handle transport stop / restart / resync transitions causally before stepping modulators
    const justStopped = this.transport.consumeStopFlag();
    const justRestarted = this.transport.consumeRestartFlag();
    const justStarted = this.transport.consumeStartFlag();
    if (justStopped || justRestarted) {
      this.triggerEngine.clearPendingEvents();
      this.stepSequencer.resetAll();
      this.memorySequencer.reset();
    }
    if (justStarted) {
      this.lfoEngine.onTransportStart();
    }

    // Evaluate temporal & spectral modulators in deterministic order
    this.macroEngine.step(hopSec);
    this.envelopeEngine.step(hopSec, hm, frame);
    if (activeSpecMask !== 0) {
      this.spectralSources.evaluateFrame(frame, hopSec, activeSpecMask);
    }

    // Apply unidirectional mod-of-mod (e.g. ENV/MACRO -> LFO depth/rate) before stepping LFOs
    if (this.modulationMatrix._compiledModOfMod.length > 0) {
      this.modulationMatrix.updateSourceValues(
        this.lfoEngine,
        this.envelopeEngine,
        this.spectralSources,
        this.macroEngine,
        this.stepSequencer,
        this.midiCCValues,
        this.scConnected,
        this.midiCCActive
      );
      this.modulationMatrix.applyModOfModRoutes(this.lfoEngine);
    } else {
      this.lfoEngine.resetEffectiveConfig();
    }

    this.lfoEngine.step(hopSec, this.transport);
    this.stepSequencer.step(this.transport);
    this.memorySequencer.step(this.transport, this.memoryBank, hopSec);
    frame.memorySequencerDescriptor = this.memorySequencer.outputDescriptor;

    // Evaluate discrete musical triggers (always call step() so pending flags drain even with 0 routes)
    const prevFiredCount = this.triggerEngine.firedCount;
    this.triggerEngine.step(
      this.transport,
      this.lfoEngine,
      this.envelopeEngine,
      this.spectralSources,
      this.stepSequencer,
      this.memorySequencer,
      this._boundDispatchTrigger
    );
    // If a trigger reset/triggered a modulator on this frame, ensure descriptor reflects it immediately
    if (this.triggerEngine.firedCount !== prevFiredCount) {
      frame.memorySequencerDescriptor = this.memorySequencer.outputDescriptor;
    }

    // Resolve Modulation Matrix -> writes ONLY to `effectiveParams` (preserves Base Values in `params`)
    if (this.modulationMatrix.usesAnyRoute) {
      this.modulationMatrix.updateSourceValues(
        this.lfoEngine,
        this.envelopeEngine,
        this.spectralSources,
        this.macroEngine,
        this.stepSequencer,
        this.midiCCValues,
        this.scConnected,
        this.midiCCActive
      );
      this._effectiveDryWetTarget = this.modulationMatrix.evaluateToEffectiveParams(
        this.params,
        this.effectiveParams,
        this._dryWetTarget,
        this._boundOnModModuleDirty,
        true
      );
    } else {
      this._effectiveDryWetTarget = this._dryWetTarget;
    }

    // 3. Advance frame-level time-constant parameter smoothers once per frame
    this.stepFrameSmoothers();

    // 4. Execute precomputed modular chain plan in lockstep for L and R (zero allocations)
    const ctx = this._processContext;
    ctx.inStftLoop = true;
    ctx.paramSmoothingEnabled = this.paramSmoothingEnabled;
    ctx.transport = this.transport;
    ctx.memorySequencer = this.memorySequencer;
    ctx.inputAMagL = this._inputAMagL;
    ctx.inputAPhaseL = this._inputAPhaseL;
    ctx.inputAMagR = this._inputAMagR;
    ctx.inputAPhaseR = this._inputAPhaseR;
    // Causal loopOut: modules before looper read previous-frame looper output (1-frame causal delay)
    const causalLoopDesc = this._prevLoopOutDesc && this._prevLoopOutDesc.valid ? this._prevLoopOutDesc : null;
    ctx.looperOutputDescriptor = causalLoopDesc;
    frame.looperOutputDescriptor = causalLoopDesc;

    let liveLoopDesc = null;
    let looperActiveThisFrame = false;

    const plan = this.executionPlan;
    const planLen = plan.length;
    for (let i = 0; i < planLen; i++) {
      const step = plan[i];
      if (step.params.bypass) {
        step.modDef.processBypass(frame, step.state, step.effectiveParams, ctx);
        if (step.id === 'looper') {
          looperActiveThisFrame = false;
          ctx.looperOutputDescriptor = null;
          frame.looperOutputDescriptor = null;
        }
      } else {
        step.modDef.process(frame, step.state, step.effectiveParams, ctx);
        if (step.id === 'looper') {
          looperActiveThisFrame = true;
          liveLoopDesc = step.state && step.state.persistent ? step.state.persistent.outputDescriptor : null;
          const validLive = Boolean(liveLoopDesc && liveLoopDesc.valid && liveLoopDesc.magnitude);
          ctx.looperOutputDescriptor = validLive ? liveLoopDesc : null;
          frame.looperOutputDescriptor = validLive ? liveLoopDesc : null;
        }
      }
    }

    // Persist causal snapshot of loopOut for upstream consumers on next frame (zero allocation)
    if (this._prevLoopOutDesc) {
      if (looperActiveThisFrame && liveLoopDesc && liveLoopDesc.valid && liveLoopDesc.magnitude) {
        this._prevLoopOutMagL.set(liveLoopDesc.magnitude);
        if (liveLoopDesc.phase) this._prevLoopOutPhaseL.set(liveLoopDesc.phase);
        if (liveLoopDesc.magnitudeR) this._prevLoopOutMagR.set(liveLoopDesc.magnitudeR);
        else this._prevLoopOutMagR.set(liveLoopDesc.magnitude);
        if (liveLoopDesc.phaseR) this._prevLoopOutPhaseR.set(liveLoopDesc.phaseR);
        else if (liveLoopDesc.phase) this._prevLoopOutPhaseR.set(liveLoopDesc.phase);

        this._prevLoopOutDesc.sourceIdentity = liveLoopDesc.sourceIdentity || 'loopOut:live';
        this._prevLoopOutDesc.available = true;
        this._prevLoopOutDesc.valid = true;
        this._prevLoopOutDesc.silent = Boolean(liveLoopDesc.silent);
        this._prevLoopOutDesc.revision = liveLoopDesc.revision || 0;
        this._prevLoopOutDesc.contentRevision = liveLoopDesc.contentRevision || 0;
        this._prevLoopOutDesc.phaseCompatible = Boolean(liveLoopDesc.phaseCompatible);
        this._prevLoopOutDesc.representation = liveLoopDesc.representation || 'complex';
        this._prevLoopOutDesc.channels = liveLoopDesc.channels || 2;
        this._prevLoopOutDesc.hasPhase = Boolean(liveLoopDesc.hasPhase);
        this._prevLoopOutDesc.hasInstantFreq = false;
      } else {
        this._prevLoopOutDesc.available = false;
        this._prevLoopOutDesc.valid = false;
        this._prevLoopOutDesc.silent = true;
      }
    }

    this._inStftLoop = false;
    ctx.inStftLoop = false;

    // 5. Capture Post-FX spectrum for visualizer, Output capture point, and next-frame output modulators
    if (this.memoryBank) {
      this.memoryBank.processCapturePoint('output', frame);
    }
    this.envelopeEngine.captureOutputFrame(frame, hm.outPeakL, hm.outPeakR, hm.outRmsL, hm.outRmsR);
    if (activeSpecMask !== 0) {
      this.spectralSources.captureOutputFrame(frame, hopSec, activeSpecMask);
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
    const nextScConnected = Boolean(scBufL);
    if (nextScConnected !== this._prevScConnected) {
      this._prevScConnected = nextScConnected;
      const gp = this.moduleStates.granulator && this.moduleStates.granulator.persistent;
      if (gp && gp.timeline && this.params.granulator && this.params.granulator.source === 'inputB') {
        gp.timeline.invalidatePhaseContinuity();
      }
    }
    this.scConnected = nextScConnected;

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

    let wetMix = this.dryWetCurrent;
    const dwAlpha = this.dryWetSampleAlpha;
    const dwOneMinusAlpha = 1 - dwAlpha;
    const limiterOn = this.masterLimiterEnabled;

    let writePos = this.writePos;
    let hopCounter = this.hopCounter;
    let samplesSinceTransportAdvance = 0;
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
      if (absXL > this._hopAccInPeakL) this._hopAccInPeakL = absXL;
      if (absXR > this._hopAccInPeakR) this._hopAccInPeakR = absXR;
      this._hopAccInSqL += xL * xL;
      this._hopAccInSqR += xR * xR;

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
        if (absSc > this._hopAccScPeak) this._hopAccScPeak = absSc;
        this._hopAccScSq += sc * sc;
      }

      // 3. Synchronized write to all three rings at the exact same writePos
      inRingL[writePos] = xL;
      inRingR[writePos] = xR;
      dryRingL[writePos] = xL;
      dryRingR[writePos] = xR;
      scRing[writePos] = sc;

      hopCounter++;
      samplesSinceTransportAdvance++;
      this._hopAccSamples++;

      // 4. Shared hop boundary -> advance GlobalTransport sample clock & execute synchronized stereo STFT frame
      if (hopCounter === hopSize) {
        hopCounter = 0;
        this.writePos = writePos;
        ch0.writePos = writePos;
        ch1.writePos = writePos;
        this.transport.advanceSamples(samplesSinceTransportAdvance);
        samplesSinceTransportAdvance = 0;
        this.transport.markStftBoundary();
        const frameStart = (writePos + 1 - N) & mask;
        this.processStereoStftFrame(frameStart);
      }

      // 5. Latency-compensated Dry/Wet mix & output protection stage (M1.10 / M6 effectiveDryWet)
      const effDwTarget = this._effectiveDryWetTarget;
      if (this.paramSmoothingEnabled && Math.abs(effDwTarget - wetMix) > 1e-6) {
        wetMix = wetMix * dwAlpha + effDwTarget * dwOneMinusAlpha;
      } else {
        wetMix = effDwTarget;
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
      if (absYL > this._hopAccOutPeakL) this._hopAccOutPeakL = absYL;
      if (absYR > this._hopAccOutPeakR) this._hopAccOutPeakR = absYR;
      this._hopAccOutSqL += yL * yL;
      this._hopAccOutSqR += yR * yR;

      writePos = (writePos + 1) & mask;
    }

    if (samplesSinceTransportAdvance > 0) {
      this.transport.advanceSamples(samplesSinceTransportAdvance);
    }
    this.writePos = writePos;
    this.hopCounter = hopCounter;
    ch0.writePos = writePos;
    ch1.writePos = writePos;
    ch0.hopCounter = hopCounter;
    ch1.hopCounter = hopCounter;
    const finalDwTarget = this._effectiveDryWetTarget;
    this.dryWetCurrent = Math.abs(finalDwTarget - wetMix) <= 1e-6 ? finalDwTarget : wetMix;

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
