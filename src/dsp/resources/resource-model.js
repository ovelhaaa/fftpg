/**
 * Analytical Resource Model for Spectral Lab (M2 Sec 24–27)
 *
 * Computes deterministic, architecture-independent analytical estimates of:
 * - STFT latency, hop rate, frequency bin resolution, and frame cadence
 * - Typed-array memory footprint across STFT rings, windows, FFT tables,
 *   SpectralFrameContext, visualization buffers, and all 11 modules
 * - Clean separation between:
 *   1. runtimeAllocatedBytes   — full 11-module JS playground allocation
 *   2. activeAlgorithmBytes    — shared STFT/frame + only active (non-bypassed) modules
 *   3. estimatedSpecializedBytes — hypothetical specialized serial chain (omits inactive
 *      modules, visualization accumulators, unused sidechain buffers, and reuses scratch
 *      memory across sequential modules)
 *
 * Strict integrity rule (M2 Sec 4 & Sec 26):
 * - NEVER fabricates ARM Cortex cycles, MCU SRAM/Flash budgets, or real-time CPU %.
 * - Unmodeled operation counts are explicitly reported as `null`.
 */

import { NUM_BANDS } from '../core/math.js';
import { DEFAULT_MEMORY_SLOT_COUNT } from '../core/spectral-memory-bank.js';
import { MAX_ENV_BANDS } from '../core/spectral-envelope.js';
import {
  VALID_MODULE_IDS,
  createDefaultState,
  validateStftConfig,
} from '../registry/parameter-schema.js';
import { MODULE_REGISTRY } from '../registry/module-registry.js';
import { SpectralModulationSources } from '../modulation/spectral-sources.js';
import { SpectralMemorySequencer } from '../modulation/memory-sequencer.js';
import { ModulationMatrix } from '../modulation/modulation-matrix.js';
import { SpectralTimeline, TIMELINE_CAPACITY_PROFILES } from '../core/spectral-timeline.js';
import { GRANULATOR_PROFILES } from '../modules/granulator.js';
import { LOOPER_PROFILES } from '../modules/looper.js';

const F32 = Float32Array.BYTES_PER_ELEMENT; // 4
const I32 = Int32Array.BYTES_PER_ELEMENT; // 4
const U32 = Uint32Array.BYTES_PER_ELEMENT; // 4

function normalizeStftInput(config) {
  const sampleRate =
    config && typeof config.sampleRate === 'number' && Number.isFinite(config.sampleRate) && config.sampleRate > 0
      ? config.sampleRate
      : 48000;
  const fftSize = config && config.fftSize !== undefined ? config.fftSize : 2048;
  const overlap = config && config.overlap !== undefined ? config.overlap : 4;
  const windowType = config && config.windowType !== undefined ? config.windowType : 'hann';

  const check = validateStftConfig(fftSize, overlap, windowType);
  if (!check.valid) {
    throw new Error(`Invalid STFT config for resource analysis: ${check.reason}`);
  }
  return { sampleRate, fftSize, overlap, windowType };
}

/**
 * Computes exact analytical STFT metrics and shared buffer inventory.
 */
export function analyzeStftResources(config) {
  const { sampleRate, fftSize, overlap, windowType } = normalizeStftInput(config);

  const hopSize = fftSize / overlap;
  const numBins = (fftSize >> 1) + 1;
  const ringSize = fftSize * 2;
  const latencySamples = fftSize - 1;
  const latencyMs = (latencySamples / sampleRate) * 1000;
  const binResolutionHz = sampleRate / fftSize;
  const framesPerSecond = sampleRate / hopSize;
  const hopDurationMs = (hopSize / sampleRate) * 1000;

  // Exact shared typed-array inventory matching src/dsp/core/{stft,fft,spectral-frame}.js
  const stereoRingsBytes = 2 * 3 * ringSize * F32; // inputRing, outputRing, dryDelayRing (L+R)
  const windowsBytes = 2 * fftSize * F32; // winA, winS
  const fftTablesBytes = fftSize * U32 + 2 * (fftSize >> 1) * F32; // bitRev, cosTable, sinTable
  const mainFftScratchBytes = 2 * fftSize * F32; // fftRe, fftIm

  const scRingBytes = ringSize * F32; // scInputRing
  const scFftScratchBytes = 2 * fftSize * F32; // scFftRe, scFftIm

  const mainFrameBytes = 4 * numBins * F32; // magL, phaseL, magR, phaseR
  const scFrameBytes = 2 * numBins * F32; // scMag, scPhase

  const omegaTableBytes = numBins * F32; // shared.omega
  const bandMapBytes = numBins * (I32 + I32 + F32); // binBandLow, binBandHigh, binBandFrac
  const visBytes = 7 * numBins * F32; // visPre, visPost, visSc, visMem, visPreAccum, visPostAccum, visScAccum

  // Shared Spectral Memory Bank analytical inventory (8 default slots + capture scratch + env table)
  const memBankPerSlotBytes = 6 * numBins * F32 + 2 * MAX_ENV_BANDS * F32;
  const memBankSlotsBytes = DEFAULT_MEMORY_SLOT_COUNT * memBankPerSlotBytes;
  const memBankCaptureScratchBytes = 11 * numBins * F32 + 2 * MAX_ENV_BANDS * F32;
  const memBankEnvTableBytes = numBins * (F32 + I32) + MAX_ENV_BANDS * I32;
  const memBankTotalBytes = memBankSlotsBytes + memBankCaptureScratchBytes + memBankEnvTableBytes;

  const stftMainBytes = stereoRingsBytes + windowsBytes + fftTablesBytes + mainFftScratchBytes;
  const stftSidechainBytes = scRingBytes + scFftScratchBytes;
  const stftCoreBytes = stftMainBytes + stftSidechainBytes;

  const frameContextBytes = mainFrameBytes + scFrameBytes;
  const sharedTablesBytes = omegaTableBytes + bandMapBytes;

  // M6 Modulation runtime buffers (spectralSources prevMag + bandBounds, memSeq crossfade scratch, matrix source table + midiCC)
  const specSrcRes = SpectralModulationSources.estimateResources({ fftSize });
  const memSeqRes = SpectralMemorySequencer.estimateResources({ fftSize });
  const matrixRes = ModulationMatrix.estimateResources();
  const midiCCBytes = 4 * F32;
  const modulationRuntimeBytes =
    specSrcRes.totalBytes + memSeqRes.totalBytes + matrixRes.sourceValuesBytes + midiCCBytes;

  // M7 Runtime temporal bus buffers (inputA snapshot L/R mag+phase + causal 1-frame loopOut delay L/R mag+phase)
  const temporalBusBuffersBytes = 8 * numBins * F32;

  const totalSharedRuntimeBytes =
    stftCoreBytes +
    frameContextBytes +
    sharedTablesBytes +
    visBytes +
    memBankTotalBytes +
    modulationRuntimeBytes +
    temporalBusBuffersBytes;

  const sharedBuffers = [
    { name: 'stft.stereoRings (in/out/dry L+R)', category: 'persistent', scope: 'main', bytes: stereoRingsBytes },
    { name: 'stft.windows (winA, winS)', category: 'coefficients', scope: 'main', bytes: windowsBytes },
    { name: 'fft.tables (bitRev, cos, sin)', category: 'coefficients', scope: 'main', bytes: fftTablesBytes },
    { name: 'stft.fftScratch (fftRe, fftIm)', category: 'scratch', scope: 'main', bytes: mainFftScratchBytes },
    { name: 'frame.mainPolar (mag/phase L+R)', category: 'scratch', scope: 'main', bytes: mainFrameBytes },
    { name: 'shared.omega (expected phase advance)', category: 'coefficients', scope: 'main', bytes: omegaTableBytes },
    { name: 'shared.logBandMap (64-band LUT)', category: 'coefficients', scope: 'main', bytes: bandMapBytes },
    { name: 'stft.scInputRing (sidechain B)', category: 'persistent', scope: 'sidechain', bytes: scRingBytes },
    { name: 'stft.scFftScratch (scFftRe/Im)', category: 'scratch', scope: 'sidechain', bytes: scFftScratchBytes },
    { name: 'frame.sidechainPolar (scMag/scPhase)', category: 'scratch', scope: 'sidechain', bytes: scFrameBytes },
    { name: 'memoryBank.slots (8x mag/magR/phase/omega/env)', category: 'persistent', scope: 'memory-bank', bytes: memBankSlotsBytes },
    { name: 'memoryBank.captureScratch', category: 'scratch', scope: 'memory-bank', bytes: memBankCaptureScratchBytes },
    { name: 'memoryBank.envTable', category: 'coefficients', scope: 'memory-bank', bytes: memBankEnvTableBytes },
    { name: 'runtime.visualizer (visPre/Post/Sc/Mem/Accum)', category: 'runtime-only', scope: 'visualizer', bytes: visBytes },
    { name: 'runtime.temporalBus (inputA/loopOut causal)', category: 'runtime-only', scope: 'temporal-bus', bytes: temporalBusBuffersBytes },
  ];

  return {
    sampleRate,
    fftSize,
    overlap,
    windowType,
    hopSize,
    numBins,
    ringSize,
    latencySamples,
    latencyMs,
    binResolutionHz,
    framesPerSecond,
    hopDurationMs,
    breakdown: {
      stftMainBytes,
      stftSidechainBytes,
      stftCoreBytes,
      mainFrameBytes,
      scFrameBytes,
      frameContextBytes,
      sharedTablesBytes,
      visBytes,
      memBankPerSlotBytes,
      memBankSlotsBytes,
      memBankCaptureScratchBytes,
      memBankEnvTableBytes,
      memBankTotalBytes,
      modulationSpectralSourcesBytes: specSrcRes.totalBytes,
      modulationMemSeqScratchBytes: memSeqRes.totalBytes,
      modulationMatrixBytes: matrixRes.sourceValuesBytes + midiCCBytes,
      modulationRuntimeBytes,
      temporalBusBuffersBytes,
      totalSharedRuntimeBytes,
    },
    sharedBuffers,
  };
}

function extractNormalizedChainInput(configArg, stateOrIR) {
  const defaults = createDefaultState({ typedArrays: false });

  // Support Spectral IR directly
  if (stateOrIR && typeof stateOrIR === 'object' && stateOrIR.kind === 'fftpg.spectral-ir') {
    const cfg = normalizeStftInput({
      sampleRate: configArg && configArg.sampleRate ? configArg.sampleRate : 48000,
      fftSize: stateOrIR.stft.fftSize,
      overlap: stateOrIR.stft.overlap,
      windowType: stateOrIR.stft.windowType,
    });
    const modulesParams = {};
    for (let i = 0; i < VALID_MODULE_IDS.length; i++) {
      const id = VALID_MODULE_IDS[i];
      modulesParams[id] = { ...defaults.modules[id], bypass: true };
    }
    const chainOrder = [];
    for (let i = 0; i < stateOrIR.chain.length; i++) {
      const node = stateOrIR.chain[i];
      chainOrder.push(node.id);
      modulesParams[node.id] = {
        ...modulesParams[node.id],
        ...node.parameters,
        bypass: !node.enabled,
      };
    }
    for (let i = 0; i < VALID_MODULE_IDS.length; i++) {
      const id = VALID_MODULE_IDS[i];
      if (!chainOrder.includes(id)) chainOrder.push(id);
    }
    return { config: cfg, chainOrder, modulesParams };
  }

  // Runtime or preset state
  const st = stateOrIR && typeof stateOrIR === 'object' ? stateOrIR : defaults;
  const g = st.global && typeof st.global === 'object' ? st.global : defaults.global;
  const cfg = normalizeStftInput({
    sampleRate: (configArg && configArg.sampleRate) || (st.sampleRate) || 48000,
    fftSize: (configArg && configArg.fftSize) !== undefined ? configArg.fftSize : g.fftSize,
    overlap: (configArg && configArg.overlap) !== undefined ? configArg.overlap : g.overlap,
    windowType: (configArg && configArg.windowType) !== undefined ? configArg.windowType : g.windowType,
  });

  const chainOrder = Array.isArray(st.chainOrder) ? st.chainOrder.slice() : VALID_MODULE_IDS.slice();
  const modulesParams = {};
  for (let i = 0; i < VALID_MODULE_IDS.length; i++) {
    const id = VALID_MODULE_IDS[i];
    modulesParams[id] = {
      ...defaults.modules[id],
      ...(st.modules && st.modules[id] ? st.modules[id] : {}),
    };
  }
  return { config: cfg, chainOrder, modulesParams };
}

/**
 * Analyzes full-chain analytical resources with explicit shared-buffer deduplication
 * and separation of runtime vs active vs hypothetical specialized footprints.
 */
export function analyzeChainResources(configOrSampleRate, stateOrIR, options = {}) {
  const { config, chainOrder, modulesParams } = extractNormalizedChainInput(
    configOrSampleRate,
    stateOrIR
  );

  const stft = analyzeStftResources(config);
  const deps = MODULE_REGISTRY.inspectChainDependencies(chainOrder, modulesParams);
  const liveMemoryBank =
    (options && options.memoryBank) ||
    (configOrSampleRate && typeof configOrSampleRate === 'object' && configOrSampleRate.memoryBank) ||
    null;
  const moduleStates =
    (options && options.moduleStates) ||
    (options && options.processor && options.processor.moduleStates) ||
    (configOrSampleRate && typeof configOrSampleRate === 'object' && configOrSampleRate.moduleStates) ||
    null;
  const liveBankUsage =
    liveMemoryBank && typeof liveMemoryBank.estimateMemoryUsage === 'function'
      ? liveMemoryBank.estimateMemoryUsage()
      : null;

  /** @type {Record<string, any>} */
  const perModule = {};
  const orderedModuleReports = [];

  let allModulesPersistentBytes = 0;
  let allModulesScratchBytes = 0;
  let allModulesCoeffBytes = 0;

  let activeModulesPersistentBytes = 0;
  let activeModulesScratchBytes = 0;
  let activeModulesCoeffBytes = 0;
  let maxActiveModuleScratchBytes = 0;

  // Parameter curve storage in JS runtime (filter.curveDb, delay.curve, pan.curvePan = 3 * 64 * 4 B)
  const paramCurvesRuntimeBytes = 3 * NUM_BANDS * F32;

  for (let i = 0; i < VALID_MODULE_IDS.length; i++) {
    const id = VALID_MODULE_IDS[i];
    const modDef = MODULE_REGISTRY.get(id);
    const params = modulesParams[id];
    const active = !params.bypass;
    const runtimeState = moduleStates ? moduleStates[id] : null;
    const est = modDef.estimateResources(config, params, runtimeState);

    const persistentBytes = est.persistentBytes || 0;
    const scratchBytes = est.scratchBytes || 0;
    const coefficientBytes = est.coefficientBytes || 0;
    const totalBytes = persistentBytes + scratchBytes + coefficientBytes;

    allModulesPersistentBytes += persistentBytes;
    allModulesScratchBytes += scratchBytes;
    allModulesCoeffBytes += coefficientBytes;

    if (active) {
      activeModulesPersistentBytes += persistentBytes;
      activeModulesScratchBytes += scratchBytes;
      activeModulesCoeffBytes += coefficientBytes;
      if (scratchBytes > maxActiveModuleScratchBytes) {
        maxActiveModuleScratchBytes = scratchBytes;
      }
    }

    const details = { ...(est.details || {}) };
    if (est.maxDelayFrames !== undefined) details.maxDelayFrames = est.maxDelayFrames;
    if (est.buffers !== undefined) details.buffers = est.buffers;
    if (est.complexityClass !== undefined) details.complexityClass = est.complexityClass;

    const report = {
      id,
      name: modDef.descriptor.name,
      active,
      stateful: modDef.descriptor.stateful,
      stochastic: modDef.descriptor.stochastic,
      usesSidechain: modDef.descriptor.usesSidechain,
      usesTimeline: Boolean(modDef.descriptor.usesTimeline),
      embeddedClassification: modDef.descriptor.embeddedClassification || 'embeddedFriendly',
      persistentBytes,
      scratchBytes,
      coefficientBytes,
      totalBytes,
      // Explicitly null: no fabricated ARM cycle or CPU % estimates
      opsPerFrameEstimate: null,
      details,
    };
    perModule[id] = report;
    orderedModuleReports.push(report);
  }

  const allModulesTotalBytes =
    allModulesPersistentBytes + allModulesScratchBytes + allModulesCoeffBytes;
  const activeModulesTotalBytes =
    activeModulesPersistentBytes + activeModulesScratchBytes + activeModulesCoeffBytes;

  // 1. Full JS playground runtime allocation (all 19 modules + STFT + sidechain + vis + param curves + live origin assets)
  const originAssetsBytes = liveBankUsage ? liveBankUsage.originAssetsBytes : 0;
  const runtimeAllocatedBytes =
    stft.breakdown.totalSharedRuntimeBytes +
    originAssetsBytes +
    allModulesTotalBytes +
    paramCurvesRuntimeBytes;

  // 2. Active algorithm footprint (shared STFT/frame/tables + sidechain only if used + used memory slots + active modules)
  const usedSlotCount = deps.memorySlotsUsed ? deps.memorySlotsUsed.length : 0;
  const activeMemoryBankBytes =
    usedSlotCount > 0 ? usedSlotCount * stft.breakdown.memBankPerSlotBytes : 0;
  // Specialized hypothetical export: only magnitude F32 per used slot (or Flash const asset)
  const specializedMemoryBankBytes = usedSlotCount * stft.numBins * F32;

  const sharedActiveBytes =
    stft.breakdown.stftMainBytes +
    stft.breakdown.mainFrameBytes +
    stft.breakdown.sharedTablesBytes +
    (deps.usesSidechain ? stft.breakdown.stftSidechainBytes + stft.breakdown.scFrameBytes : 0) +
    activeMemoryBankBytes;

  // M6.1 active modulation accounting (separating active DSP buffers from UI-only metadata)
  const modCfg = stateOrIR && stateOrIR.modulation ? stateOrIR.modulation : null;
  const activeRoutes = modCfg && Array.isArray(modCfg.routes)
    ? modCfg.routes.filter((r) => r && r.enabled !== false)
    : [];
  const activeTriggers = modCfg && Array.isArray(modCfg.triggers)
    ? modCfg.triggers.filter((t) => t && t.enabled !== false)
    : [];
  const activeMacroAssignmentsCount = modCfg && Array.isArray(modCfg.macros)
    ? modCfg.macros.reduce((acc, m) => acc + (Array.isArray(m?.assignments) ? m.assignments.length : 0), 0)
    : 0;
  const activeDests = new Set();
  for (const r of activeRoutes) if (r.destinationId) activeDests.add(r.destinationId);
  if (modCfg && Array.isArray(modCfg.macros)) {
    for (const m of modCfg.macros) {
      if (Array.isArray(m?.assignments)) {
        for (const a of m.assignments) if (a?.destinationId) activeDests.add(a.destinationId);
      }
    }
  }
  const memorySequencerActive = Boolean(modCfg && modCfg.memorySequencer && modCfg.memorySequencer.enabled);
  const usesSpectralMods = Boolean(
    activeRoutes.some((r) =>
      ['bandLow', 'bandMid', 'bandHigh', 'spectralCentroid', 'spectralFlux', 'spectralFlatness'].includes(r.sourceId)
    ) || activeTriggers.some((t) => t.source === 'spectralFluxThreshold')
  );
  const modulationActiveBytes =
    (usesSpectralMods ? stft.breakdown.modulationSpectralSourcesBytes : 0) +
    (memorySequencerActive ? stft.breakdown.modulationMemSeqScratchBytes : 0) +
    (activeRoutes.length > 0 || activeMacroAssignmentsCount > 0 ? stft.breakdown.modulationMatrixBytes + 4 * F32 : 0);

  const activeAlgorithmBytes = sharedActiveBytes + modulationActiveBytes + activeModulesTotalBytes;

  // 3. Hypothetical specialized serial chain:
  //    Omits inactive modules, visualization buffers, unused sidechain buffers,
  //    unused memory slots, live capture scratch, origin remap snapshots, and reuses a single scratch pool.
  const specializedSharedBytes =
    stft.breakdown.stftMainBytes +
    stft.breakdown.mainFrameBytes +
    stft.breakdown.sharedTablesBytes +
    (deps.usesSidechain ? stft.breakdown.stftSidechainBytes + stft.breakdown.scFrameBytes : 0) +
    specializedMemoryBankBytes;

  const estimatedSpecializedBytes =
    specializedSharedBytes +
    modulationActiveBytes +
    activeModulesPersistentBytes +
    activeModulesCoeffBytes +
    maxActiveModuleScratchBytes;

  const matrix = estimateTimelineMemoryMatrix(config);
  const granRep = perModule.granulator;
  const loopRep = perModule.looper;
  const granAllocatedTimelineBytes =
    granRep && granRep.details && granRep.details.allocated ? granRep.details.timelineBytes || 0 : 0;
  const loopAllocatedTimelineBytes =
    loopRep && loopRep.details && loopRep.details.allocated ? loopRep.details.timelineBytes || 0 : 0;
  const granActiveTimelineBytes =
    granRep && granRep.active && granRep.details && granRep.details.allocated ? granRep.details.timelineBytes || 0 : 0;
  const loopActiveTimelineBytes =
    loopRep && loopRep.active && loopRep.details && loopRep.details.allocated ? loopRep.details.timelineBytes || 0 : 0;
  const granRetainedBytes = (granRep && granRep.details && granRep.details.retainedBytes) || 0;
  const loopRetainedBytes = (loopRep && loopRep.details && loopRep.details.retainedBytes) || 0;
  const granOccupiedBytes = (granRep && granRep.details && granRep.details.occupiedBytes) || 0;
  const loopOccupiedBytes = (loopRep && loopRep.details && loopRep.details.occupiedBytes) || 0;
  const granProjectedTimelineBytes =
    granRep && granRep.details ? granRep.details.projectedTimelineBytes || 0 : 0;
  const loopProjectedTimelineBytes =
    loopRep && loopRep.details ? loopRep.details.projectedTimelineBytes || 0 : 0;
  const voicePoolsBytes =
    granRep && granRep.details && granRep.details.allocated ? granRep.details.voicePoolBytes || 0 : 0;
  const activeTimelinesCount = (granRep?.active ? 1 : 0) + (loopRep?.active ? 1 : 0);
  const allocatedTimelinesCount =
    (granRep?.details?.allocated ? 1 : 0) + (loopRep?.details?.allocated ? 1 : 0);

  return {
    config,
    stft,
    dependencies: deps,
    memory: {
      runtimeAllocatedBytes,
      activeAlgorithmBytes,
      estimatedSpecializedBytes,
      sharedRuntimeBytes: stft.breakdown.totalSharedRuntimeBytes + originAssetsBytes,
      sharedActiveBytes,
      paramCurvesRuntimeBytes,
      timelines: {
        allocatedBytes: granAllocatedTimelineBytes + loopAllocatedTimelineBytes,
        activeBytes: granActiveTimelineBytes + loopActiveTimelineBytes,
        retainedBytes: granRetainedBytes + loopRetainedBytes,
        occupiedBytes: granOccupiedBytes + loopOccupiedBytes,
        projectedBytes: granProjectedTimelineBytes + loopProjectedTimelineBytes,
        specializedBytes: granActiveTimelineBytes + loopActiveTimelineBytes,
        voicePoolsBytes,
        allocatedCount: allocatedTimelinesCount,
        activeConsumersCount: activeTimelinesCount,
        independentHistoriesCount: Math.max(allocatedTimelinesCount, activeTimelinesCount),
        sharedHistoriesCount: 0,
        granulator: granRep ? granRep.details : null,
        looper: loopRep ? loopRep.details : null,
        matrix,
      },
      memoryBank: {
        slotCount: liveBankUsage ? liveBankUsage.slotCount : DEFAULT_MEMORY_SLOT_COUNT,
        usedSlotCount,
        occupiedSlotCount: liveBankUsage ? liveBankUsage.occupiedSlots : 0,
        originSlotCount: liveBankUsage ? liveBankUsage.originSlotCount : 0,
        allocatedBytes: stft.breakdown.memBankTotalBytes + originAssetsBytes,
        adaptedSlotsAllocatedBytes: stft.breakdown.memBankSlotsBytes,
        originAssetsBytes,
        occupiedDataBytes: liveBankUsage ? liveBankUsage.occupiedDataBytes : 0,
        perSlotAllocatedBytes: stft.breakdown.memBankPerSlotBytes,
        activeAllocatedBytes: activeMemoryBankBytes,
        specializedMagnitudeBytes: specializedMemoryBankBytes,
        specializedEstimateBytes: liveBankUsage
          ? liveBankUsage.specializedEstimateBytes
          : specializedMemoryBankBytes,
        captureScratchBytes: stft.breakdown.memBankCaptureScratchBytes,
      },
      modulation: {
        allocatedBytes: stft.breakdown.modulationRuntimeBytes,
        activeAllocatedBytes: modulationActiveBytes,
        uiMetadataDspBytes: 0,
        midiCcDspBytes: 4 * F32,
        spectralSourcesBytes: stft.breakdown.modulationSpectralSourcesBytes,
        memorySequencerScratchBytes: stft.breakdown.modulationMemSeqScratchBytes,
        matrixBytes: stft.breakdown.modulationMatrixBytes,
        activeRoutesCount: activeRoutes.length,
        activeMacroAssignmentsCount,
        activeModulatedDestsCount: activeDests.size,
        totalCompiledRoutesEstimate: Math.min(64, activeRoutes.length + activeMacroAssignmentsCount),
        activeTriggersCount: activeTriggers.length,
        memorySequencerActive,
        usesSpectralMods,
        modulationSidechainNeeded: Boolean(deps.modulationUsesSidechain),
        capacities: {
          maxExplicitRoutes: 32,
          maxMacroAssignmentsPerMacro: 8,
          maxTotalMacroAssignments: 32,
          maxModOfModRoutes: 16,
          maxCompiledRoutes: 64,
          maxTriggerRoutes: 16,
        },
        spectralSourceInput:
          (modCfg && modCfg.spectralSources && modCfg.spectralSources.source) || 'inputA',
      },
      allModules: {
        persistentBytes: allModulesPersistentBytes,
        scratchBytes: allModulesScratchBytes,
        coefficientBytes: allModulesCoeffBytes,
        totalBytes: allModulesTotalBytes,
      },
      activeModules: {
        persistentBytes: activeModulesPersistentBytes,
        scratchBytes: activeModulesScratchBytes,
        coefficientBytes: activeModulesCoeffBytes,
        maxScratchBytes: maxActiveModuleScratchBytes,
        totalBytes: activeModulesTotalBytes,
      },
      sharedBuffersDeduplicated: true,
    },
    modules: perModule,
    orderedModules: orderedModuleReports,
    // Strictly null per M2 Sec 4 & Sec 26 (never fabricate cycles or CPU %)
    opsPerFrameEstimate: null,
    notes: [
      'Analytical typed-array memory estimate; excludes JS engine object headers and GC overhead.',
      'Shared STFT, FFT, SpectralFrameContext, omega, and logBandMap buffers are deduplicated and never double-counted per module.',
      'opsPerFrameEstimate is intentionally null; no ARM cycle counts or CPU percentages are fabricated.',
    ],
  };
}

/**
 * Computes analytical Spectral Timeline RAM cost across capacity profiles and FFT sizes.
 */
export function estimateTimelineMemoryMatrix(config = {}) {
  const sampleRate = config.sampleRate || 48000;
  const overlap = config.overlap || 4;
  const fftSizes = [512, 1024, 2048, 4096];
  const rows = [];

  for (let i = 0; i < TIMELINE_CAPACITY_PROFILES.length; i++) {
    const profile = TIMELINE_CAPACITY_PROFILES[i];
    const granProf = GRANULATOR_PROFILES[profile];
    const loopProf = LOOPER_PROFILES[profile];
    const byFft = {};

    for (let f = 0; f < fftSizes.length; f++) {
      const fftSize = fftSizes[f];
      const gEst = SpectralTimeline.estimateBytes({
        fftSize,
        overlap,
        sampleRate,
        durationSec: granProf.durationSec,
        representation: granProf.representation,
        channels: granProf.channels,
      });
      const lEst = SpectralTimeline.estimateBytes({
        fftSize,
        overlap,
        sampleRate,
        durationSec: loopProf.durationSec,
        representation: loopProf.representation,
        channels: loopProf.channels,
      });
      byFft[fftSize] = {
        granulatorBytes: gEst.totalBytes,
        granulatorFrames: gEst.maxFrames,
        looperBytes: lEst.totalBytes,
        looperFrames: lEst.maxFrames,
      };
    }

    rows.push({
      profile,
      granulatorConfig: granProf,
      looperConfig: loopProf,
      byFft,
    });
  }

  return rows;
}

export function formatResourceBytes(bytes) {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }
  if (bytes >= 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${Math.round(bytes)} B`;
}
