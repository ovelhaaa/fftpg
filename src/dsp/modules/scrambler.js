/**
 * Spectral Scrambler Module (id: 'scrambler') — M7 Part F
 *
 * Deterministic discrete permutation & structural reorganization of spectral bins:
 * - Sparse O(K) pull-index maps (`prevMap[dest] = src`, `currMap[dest] = src`)
 * - Strictly bijective permutations for binShuffle, bandShuffle (with logBands or
 *   linearBins grouping), blockReverse, pairSwap, rotate, and harmonicShuffle
 * - Energy-normalized non-bijective kaleidoscope mode (counts source fanout)
 * - Explicit DC (0) and Nyquist (K-1) identity exclusion
 * - Independent deterministic PRNG per instance (untouched during bypass)
 * - Evolution modes: static, free (Hz), sync (GlobalTransport), trigger (Reseed)
 * - Smooth transition crossfade (`transitionMs`) avoiding click bursts on map changes
 *
 * Pure ES module, zero DOM/Web Audio/Node dependencies, zero hot-path allocations.
 */

import { TWO_PI, clamp, wrapPhase, finiteOr } from '../core/math.js';
import { DEFAULT_RNG_SEEDS, stepXorshift32 } from '../core/prng.js';
import { SPECTRAL_REPRESENTATIONS } from '../core/spectral-frame.js';
import { STATE_POLICIES } from '../runtime/state-lifecycle.js';
import { clampSafeMagnitude } from '../core/spectral-normalization.js';
import { MUSICAL_DIVISIONS, divisionToBeats } from '../modulation/transport.js';

const F32 = Float32Array.BYTES_PER_ELEMENT;
const I32 = Int32Array.BYTES_PER_ELEMENT;
export const SCRAMBLER_MAX_GROUPS = 256;

export const SCRAMBLER_MODES = Object.freeze([
  'binShuffle',
  'bandShuffle',
  'blockReverse',
  'pairSwap',
  'rotate',
  'harmonicShuffle',
  'kaleidoscope',
]);

export const SCRAMBLER_GROUPING_MODES = Object.freeze(['logBands', 'linearBins']);
export const SCRAMBLER_EVOLUTIONS = Object.freeze(['static', 'free', 'sync', 'trigger']);
export const SCRAMBLER_PHASE_MODES = Object.freeze([
  'destination',
  'transported',
  'propagate',
  'diffuse',
]);

export const SCRAMBLER_PARAM_SPECS = Object.freeze({
  bypass: Object.freeze({
    type: 'boolean',
    default: true,
    unit: null,
    mutability: 'topological',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: true,
  }),
  mode: Object.freeze({
    type: 'enum',
    values: SCRAMBLER_MODES,
    default: 'bandShuffle',
    unit: null,
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  amount: Object.freeze({
    type: 'number',
    min: 0,
    max: 1,
    default: 0.75,
    unit: 'ratio',
    mutability: 'realtime',
    smoothing: { kind: 'frame-exponential', tauMs: 18 },
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  groupSize: Object.freeze({
    type: 'int',
    min: 1,
    max: 64,
    default: 4,
    unit: 'bins',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  groupingMode: Object.freeze({
    type: 'enum',
    values: SCRAMBLER_GROUPING_MODES,
    default: 'logBands',
    unit: null,
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  freqMin: Object.freeze({
    type: 'number',
    min: 20,
    max: 20000,
    default: 80,
    unit: 'Hz',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  freqMax: Object.freeze({
    type: 'number',
    min: 20,
    max: 20000,
    default: 12000,
    unit: 'Hz',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  seed: Object.freeze({
    type: 'int',
    min: 1,
    max: 65535,
    default: 2025,
    unit: null,
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  evolution: Object.freeze({
    type: 'enum',
    values: SCRAMBLER_EVOLUTIONS,
    default: 'static',
    unit: null,
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  rate: Object.freeze({
    type: 'number',
    min: 0.1,
    max: 16,
    default: 2.0,
    unit: 'Hz',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  syncDivision: Object.freeze({
    type: 'enum',
    values: MUSICAL_DIVISIONS,
    default: '1/4',
    unit: null,
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  transitionMs: Object.freeze({
    type: 'number',
    min: 0,
    max: 500,
    default: 40,
    unit: 'ms',
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  phaseMode: Object.freeze({
    type: 'enum',
    values: SCRAMBLER_PHASE_MODES,
    default: 'transported',
    unit: null,
    mutability: 'realtime',
    smoothing: null,
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
  mix: Object.freeze({
    type: 'number',
    min: 0,
    max: 1,
    default: 1.0,
    unit: 'ratio',
    mutability: 'realtime',
    smoothing: { kind: 'frame-exponential', tauMs: 18 },
    affectsResources: false,
    requiresReset: false,
    isTopological: false,
  }),
});

export const scramblerDescriptor = Object.freeze({
  id: 'scrambler',
  name: 'Spectral Scrambler',
  shortName: 'Scrambler',
  category: 'pitch-frequency',
  accentColor: '#ec4899',
  version: '1.0.0',
  inputs: Object.freeze(['mainStereo']),
  outputs: Object.freeze(['mainStereo']),
  domain: SPECTRAL_REPRESENTATIONS.POLAR,
  preferredRepresentation: SPECTRAL_REPRESENTATIONS.POLAR,
  stereoMode: 'linked-map-stereo-signals',
  stateful: true,
  stochastic: true,
  usesSidechain: false,
  latencyFrames: 0,
  resetOnBypass: false,
  resetOnReorder: false,
  supportedBackends: Object.freeze(['js-audioworklet', 'js-offline']),
  compilerSuitability: 'direct',
  embeddedClassification: 'embeddedFriendly',
  parameters: SCRAMBLER_PARAM_SPECS,
});

function makeMappingSeedState(seedVal) {
  const s = (Math.round(finiteOr(seedVal, 2025)) | 0) || 2025;
  return ((s * 0x9e3779b1) ^ DEFAULT_RNG_SEEDS.scrambler) | 0 || DEFAULT_RNG_SEEDS.scrambler;
}

function makePhaseSeedState(seedVal) {
  const s = (Math.round(finiteOr(seedVal, 2025)) | 0) || 2025;
  return ((s * 0x85ebca6b) ^ 0x517cc1b7) | 0 || 0x517cc1b7;
}

function nextMapRand(state) {
  state.persistent.mappingRng = stepXorshift32(state.persistent.mappingRng);
  return (state.persistent.mappingRng >>> 0) / 4294967296;
}

function nextPhaseRand(state) {
  state.persistent.phaseRng = stepXorshift32(state.persistent.phaseRng);
  return (state.persistent.phaseRng >>> 0) / 4294967296;
}

function buildGroups(startBin, endBin, groupSize, groupingMode, binHz, groupStarts, groupEnds) {
  const activeCount = Math.max(0, endBin - startBin + 1);
  if (activeCount <= 0) return 0;

  if (groupingMode === 'linearBins') {
    const minGSize = Math.max(1, Math.ceil(activeCount / SCRAMBLER_MAX_GROUPS));
    const gSize = Math.max(clamp(Math.round(groupSize), 1, 64), minGSize);
    let gCount = 0;
    for (let b = startBin; b <= endBin && gCount < SCRAMBLER_MAX_GROUPS; b += gSize) {
      groupStarts[gCount] = b;
      groupEnds[gCount] = Math.min(endBin, b + gSize - 1);
      gCount++;
    }
    if (gCount > 0 && groupEnds[gCount - 1] < endBin) {
      groupEnds[gCount - 1] = endBin;
    }
    return gCount;
  }

  // 'logBands': divide [startBin * binHz, endBin * binHz] into perceptually log-spaced groups
  const targetGroups = clamp(Math.round(activeCount / Math.max(1, groupSize)), 2, Math.min(SCRAMBLER_MAX_GROUPS, activeCount));
  const fMin = Math.max(20, startBin * binHz);
  const fMax = Math.max(fMin * 1.1, endBin * binHz);
  const logMin = Math.log2(fMin);
  const logSpan = Math.log2(fMax) - logMin;

  let gCount = 0;
  let curStart = startBin;
  for (let g = 0; g < targetGroups && curStart <= endBin && gCount < SCRAMBLER_MAX_GROUPS; g++) {
    const t = (g + 1) / targetGroups;
    const edgeFreq = Math.pow(2, logMin + logSpan * t);
    let curEnd = g === targetGroups - 1 ? endBin : clamp(Math.round(edgeFreq / binHz), curStart, endBin);
    if (curEnd < curStart) curEnd = curStart;
    groupStarts[gCount] = curStart;
    groupEnds[gCount] = curEnd;
    gCount++;
    curStart = curEnd + 1;
  }
  if (gCount > 0 && groupEnds[gCount - 1] < endBin) {
    groupEnds[gCount - 1] = endBin;
  }
  return gCount;
}

function rebuildCurrMap(state, parameters) {
  const numBins = state.meta.numBins;
  const maxBin = numBins - 2;
  const binHz = state.meta.sampleRate / state.meta.fftSize;
  const map = state.persistent.currMap;
  const srcGain = state.persistent.currSrcGain;

  // Identity baseline (also ensures DC=0 and Nyquist=numBins-1 stay identity)
  for (let k = 0; k < numBins; k++) {
    map[k] = k;
    srcGain[k] = 1.0;
  }
  if (maxBin < 1) return;

  const fLo = Math.min(parameters.freqMin, parameters.freqMax);
  const fHi = Math.max(parameters.freqMin, parameters.freqMax);
  const startBin = clamp(Math.floor(fLo / binHz), 1, maxBin);
  const endBin = clamp(Math.ceil(fHi / binHz), startBin, maxBin);
  const span = endBin - startBin + 1;
  if (span <= 1) return;

  const mode = parameters.mode || 'bandShuffle';
  const sc = state.scratch;
  const gStarts = sc.groupStarts;
  const gEnds = sc.groupEnds;
  const gOrder = sc.groupOrder;

  if (mode === 'binShuffle') {
    for (let i = 0; i < span; i++) {
      sc.binScratch[i] = startBin + i;
    }
    for (let i = span - 1; i > 0; i--) {
      const j = Math.floor(nextMapRand(state) * (i + 1));
      const tmp = sc.binScratch[i];
      sc.binScratch[i] = sc.binScratch[j];
      sc.binScratch[j] = tmp;
    }
    for (let i = 0; i < span; i++) {
      map[startBin + i] = sc.binScratch[i];
    }
  } else {
    const gCount = buildGroups(
      startBin,
      endBin,
      parameters.groupSize,
      parameters.groupingMode || 'logBands',
      binHz,
      gStarts,
      gEnds
    );

    for (let g = 0; g < gCount; g++) gOrder[g] = g;

    if (mode === 'bandShuffle') {
      for (let g = gCount - 1; g > 0; g--) {
        const j = Math.floor(nextMapRand(state) * (g + 1));
        const tmp = gOrder[g];
        gOrder[g] = gOrder[j];
        gOrder[j] = tmp;
      }
      let writeIdx = startBin;
      for (let g = 0; g < gCount; g++) {
        const srcG = gOrder[g];
        for (let b = gStarts[srcG]; b <= gEnds[srcG]; b++) {
          map[writeIdx++] = b;
        }
      }
    } else if (mode === 'blockReverse') {
      for (let g = 0; g < gCount; g++) {
        const s = gStarts[g];
        const e = gEnds[g];
        for (let b = s; b <= e; b++) {
          map[b] = e - (b - s);
        }
      }
    } else if (mode === 'pairSwap') {
      for (let g = 0; g + 1 < gCount; g += 2) {
        gOrder[g] = g + 1;
        gOrder[g + 1] = g;
      }
      let writeIdx = startBin;
      for (let g = 0; g < gCount; g++) {
        const srcG = gOrder[g];
        for (let b = gStarts[srcG]; b <= gEnds[srcG]; b++) {
          map[writeIdx++] = b;
        }
      }
    } else if (mode === 'rotate') {
      const shift = gCount > 1 ? 1 + Math.floor(nextMapRand(state) * (gCount - 1)) : 0;
      let writeIdx = startBin;
      for (let g = 0; g < gCount; g++) {
        const srcG = (g + shift) % gCount;
        for (let b = gStarts[srcG]; b <= gEnds[srcG]; b++) {
          map[writeIdx++] = b;
        }
      }
    } else if (mode === 'harmonicShuffle') {
      // Permute octave/harmonic strata across bins [startBin..endBin] bijectively
      const numStrata = clamp(Math.round(parameters.groupSize), 2, 16);
      for (let i = 0; i < numStrata; i++) gOrder[i] = i;
      for (let i = numStrata - 1; i > 0; i--) {
        const j = Math.floor(nextMapRand(state) * (i + 1));
        const tmp = gOrder[i];
        gOrder[i] = gOrder[j];
        gOrder[j] = tmp;
      }
      let writeIdx = startBin;
      for (let s = 0; s < numStrata; s++) {
        const stratum = gOrder[s];
        for (let b = startBin + stratum; b <= endBin; b += numStrata) {
          map[writeIdx++] = b;
        }
      }
    } else if (mode === 'kaleidoscope') {
      // Non-bijective folded reflection with explicit collision count energy normalization
      const tileSize = Math.max(4, Math.floor(span / Math.max(2, Math.min(8, gCount))));
      const offset = Math.floor(nextMapRand(state) * Math.max(1, span - tileSize));
      const useCount = sc.srcUseCount;
      useCount.fill(0);
      for (let i = 0; i < span; i++) {
        const dest = startBin + i;
        const tileIdx = Math.floor(i / tileSize);
        const posInTile = i % tileSize;
        const mirrored = tileIdx % 2 === 1 ? tileSize - 1 - posInTile : posInTile;
        const src = startBin + ((offset + mirrored) % span);
        map[dest] = src;
        useCount[src]++;
      }
      for (let k = startBin; k <= endBin; k++) {
        const c = useCount[map[k]];
        srcGain[k] = c > 1 ? 1.0 / Math.sqrt(c) : 1.0;
      }
    }
  }

  // Update compact 16-bin preview for UI visualization
  const prevArr = state.persistent.mapPreview;
  for (let i = 0; i < 16; i++) {
    const sampleDest = startBin + Math.floor(((i + 0.5) / 16) * span);
    const s = map[clamp(sampleDest, startBin, endBin)];
    prevArr[i] = (s - startBin) / Math.max(1, span - 1);
  }
  state.persistent.mapGeneration++;
}

function triggerNewMap(state, parameters, snap = false) {
  const p = state.persistent;
  if (snap || parameters.transitionMs <= 0 || p.transitionAlpha >= 0.5) {
    p.prevMap.set(p.currMap);
    p.prevSrcGain.set(p.currSrcGain);
  }
  // When interrupted early (transitionAlpha < 0.5), retain prevMap so the crossfade
  // does not jump abruptly to an unreached intermediate destination.
  rebuildCurrMap(state, parameters);
  p.transitionAlpha = snap || parameters.transitionMs <= 0 ? 1.0 : 0.0;
}

export function prepareScrambler(config, _shared, parameters) {
  const numBins = (config.fftSize >> 1) + 1;
  const seed = parameters ? parameters.seed : SCRAMBLER_PARAM_SPECS.seed.default;
  const persistent = {
    mappingRng: makeMappingSeedState(seed),
    phaseRng: makePhaseSeedState(seed),
    get rngState() {
      return this.mappingRng;
    },
    set rngState(v) {
      this.mappingRng = v;
    },
    prevMap: new Int32Array(numBins),
    currMap: new Int32Array(numBins),
    prevSrcGain: new Float32Array(numBins),
    currSrcGain: new Float32Array(numBins),
    channels: [
      { synthPhase: new Float32Array(numBins) },
      { synthPhase: new Float32Array(numBins) },
    ],
    transitionAlpha: 1.0,
    evolPhase: 0,
    lastSyncTick: -1,
    coalescedSyncTicks: 0,
    pendingEvolutionMap: false,
    pendingReseed: false,
    smoothedAmount: parameters ? parameters.amount : SCRAMBLER_PARAM_SPECS.amount.default,
    smoothedMix: parameters ? parameters.mix : SCRAMBLER_PARAM_SPECS.mix.default,
    mapPreview: new Float32Array(16),
    mapGeneration: 0,
    lastStructuralSig: '',
  };
  const state = {
    persistent,
    scratch: {
      inMag: new Float32Array(numBins),
      inPhase: new Float32Array(numBins),
      binScratch: new Int32Array(numBins),
      srcUseCount: new Int32Array(numBins),
      groupStarts: new Int32Array(SCRAMBLER_MAX_GROUPS),
      groupEnds: new Int32Array(SCRAMBLER_MAX_GROUPS),
      groupOrder: new Int32Array(SCRAMBLER_MAX_GROUPS),
    },
    coefficients: {},
    meta: {
      numBins,
      fftSize: config.fftSize,
      hopSize: config.fftSize / config.overlap,
      sampleRate: config.sampleRate,
    },
  };

  const p = parameters || {
    mode: 'bandShuffle',
    groupSize: 4,
    groupingMode: 'logBands',
    freqMin: 80,
    freqMax: 12000,
    transitionMs: 40,
  };
  rebuildCurrMap(state, p);
  state.persistent.prevMap.set(state.persistent.currMap);
  state.persistent.prevSrcGain.set(state.persistent.currSrcGain);
  state.persistent.lastStructuralSig = `${p.mode}:${p.groupSize}:${p.groupingMode}:${Math.round(p.freqMin)}:${Math.round(p.freqMax)}`;
  return state;
}

export function resetScrambler(state, policy = STATE_POLICIES.RESET, parameters = null) {
  if (policy === STATE_POLICIES.PRESERVE) return;
  const seed = parameters ? parameters.seed : 2025;
  state.persistent.mappingRng = makeMappingSeedState(seed);
  state.persistent.phaseRng = makePhaseSeedState(seed);
  state.persistent.evolPhase = 0;
  state.persistent.lastSyncTick = -1;
  state.persistent.coalescedSyncTicks = 0;
  state.persistent.pendingEvolutionMap = false;
  state.persistent.pendingReseed = false;
  state.persistent.transitionAlpha = 1.0;
  for (let c = 0; c < state.persistent.channels.length; c++) {
    state.persistent.channels[c].synthPhase.fill(0);
  }
  if (parameters) {
    state.persistent.smoothedAmount = parameters.amount;
    state.persistent.smoothedMix = parameters.mix;
    rebuildCurrMap(state, parameters);
    state.persistent.prevMap.set(state.persistent.currMap);
    state.persistent.prevSrcGain.set(state.persistent.currSrcGain);
  }
}

export function reseedScrambler(state, parameters = null) {
  if (!state || !state.persistent) return false;
  state.persistent.pendingReseed = true;
  if (parameters) {
    // Allow immediate deterministic reseed when called directly offline
    state.persistent.pendingReseed = false;
    state.persistent.pendingEvolutionMap = false;
    triggerNewMap(state, parameters, false);
  }
  return true;
}

export function onScramblerParamChange(state, parameters, key, prevVal, newVal) {
  if (key === 'seed' && prevVal !== newVal) {
    state.persistent.mappingRng = makeMappingSeedState(newVal);
    state.persistent.phaseRng = makePhaseSeedState(newVal);
    triggerNewMap(state, parameters, false);
  } else if (
    prevVal !== newVal &&
    (key === 'mode' || key === 'groupSize' || key === 'groupingMode' || key === 'freqMin' || key === 'freqMax')
  ) {
    triggerNewMap(state, parameters, false);
    state.persistent.lastStructuralSig = `${parameters.mode}:${parameters.groupSize}:${parameters.groupingMode}:${Math.round(parameters.freqMin)}:${Math.round(parameters.freqMax)}`;
  }
}

export function updateScramblerParameters() {
  // Handled via onScramblerParamChange and per-frame evolution
}

export function stepScramblerFrameSmoother(state, parameters, alpha, snap) {
  if (snap) {
    state.persistent.smoothedAmount = parameters.amount;
    state.persistent.smoothedMix = parameters.mix;
    return;
  }
  const b = 1.0 - alpha;
  state.persistent.smoothedAmount = state.persistent.smoothedAmount * alpha + parameters.amount * b;
  state.persistent.smoothedMix = state.persistent.smoothedMix * alpha + parameters.mix * b;
}

function scrambleChannel(mag, phase, numBins, chState, state, parameters, effAmount, omega) {
  const sc = state.scratch;
  const inMag = sc.inMag;
  const inPhase = sc.inPhase;
  inMag.set(mag);
  inPhase.set(phase);

  const prevMap = state.persistent.prevMap;
  const currMap = state.persistent.currMap;
  const prevG = state.persistent.prevSrcGain;
  const currG = state.persistent.currSrcGain;
  const tAlpha = state.persistent.transitionAlpha;
  const oneMinusT = 1.0 - tAlpha;
  const oneMinusAmt = 1.0 - effAmount;
  const phaseMode = parameters.phaseMode || 'transported';
  const synthPh = chState.synthPhase;

  const maxBin = numBins - 2;
  for (let k = 1; k <= maxBin; k++) {
    const srcPrev = prevMap[k];
    const srcCurr = currMap[k];
    const mPrev = inMag[srcPrev] * prevG[k];
    const mCurr = inMag[srcCurr] * currG[k];
    const targetM = tAlpha >= 0.9999 ? mCurr : mPrev * oneMinusT + mCurr * tAlpha;
    const outM = clampSafeMagnitude(inMag[k] * oneMinusAmt + targetM * effAmount);

    let targetPh;
    if (phaseMode === 'destination') {
      targetPh = inPhase[k];
    } else if (phaseMode === 'propagate') {
      synthPh[k] = wrapPhase(synthPh[k] + (omega ? omega[k] : 0));
      targetPh = synthPh[k];
    } else if (phaseMode === 'diffuse') {
      targetPh = nextPhaseRand(state) * TWO_PI - Math.PI;
    } else {
      // 'transported'
      const phP = inPhase[srcPrev];
      const phC = inPhase[srcCurr];
      targetPh = tAlpha >= 0.9999 ? phC : wrapPhase(phP + wrapPhase(phC - phP) * tAlpha);
    }

    mag[k] = outM;
    phase[k] = outM > 1e-12 ? wrapPhase(inPhase[k] + wrapPhase(targetPh - inPhase[k]) * effAmount) : 0;
  }
}

export function processScrambler(frame, state, parameters, context) {
  const p = state.persistent;
  const hopSec = state.meta.hopSize / state.meta.sampleRate;

  // Rebuild map if structural parameters changed via preset/modulation outside onParamChange
  const sig = `${parameters.mode}:${parameters.groupSize}:${parameters.groupingMode}:${Math.round(parameters.freqMin)}:${Math.round(parameters.freqMax)}`;
  if (sig !== p.lastStructuralSig) {
    p.lastStructuralSig = sig;
    p.pendingEvolutionMap = false;
    triggerNewMap(state, parameters, false);
  }

  // Handle evolution / reseed with transition coalescing
  if (p.pendingReseed) {
    p.pendingReseed = false;
    p.pendingEvolutionMap = false;
    triggerNewMap(state, parameters, false);
  } else if (parameters.evolution === 'free') {
    p.evolPhase += clamp(parameters.rate, 0.1, 16) * hopSec;
    if (p.evolPhase >= 1.0) {
      p.evolPhase -= Math.floor(p.evolPhase);
      if (p.transitionAlpha < 1.0 && parameters.transitionMs > 0) {
        p.pendingEvolutionMap = true;
      } else {
        triggerNewMap(state, parameters, false);
      }
    }
  } else if (parameters.evolution === 'sync' && context && context.transport) {
    const tr = context.transport;
    if (tr.playing) {
      const divBeats = divisionToBeats(
        parameters.syncDivision || '1/4',
        tr.timeSignatureNumerator,
        tr.timeSignatureDenominator
      );
      const tick = divBeats > 0 ? Math.floor(Math.max(0, tr.beatPosition) / divBeats) : 0;
      if (p.lastSyncTick >= 0 && tick > p.lastSyncTick) {
        if (tick - p.lastSyncTick > 1) {
          p.coalescedSyncTicks += tick - p.lastSyncTick - 1;
        }
        if (p.transitionAlpha < 1.0 && parameters.transitionMs > 0) {
          p.pendingEvolutionMap = true;
        } else {
          triggerNewMap(state, parameters, false);
        }
      }
      p.lastSyncTick = tick;
    }
  }

  // Advance map crossfade & flush queued evolution once fade completes
  if (p.transitionAlpha < 1.0) {
    const transSec = Math.max(0.002, parameters.transitionMs * 0.001);
    p.transitionAlpha = clamp(p.transitionAlpha + hopSec / transSec, 0, 1);
    if (p.transitionAlpha >= 1.0 && p.pendingEvolutionMap) {
      p.pendingEvolutionMap = false;
      triggerNewMap(state, parameters, false);
    }
  }

  const useSmoothed = Boolean(context && context.inStftLoop && context.paramSmoothingEnabled);
  const amt = clamp(useSmoothed ? p.smoothedAmount : parameters.amount, 0, 1);
  const mix = clamp(useSmoothed ? p.smoothedMix : parameters.mix, 0, 1);
  const effAmt = amt * mix;
  if (effAmt <= 1e-6) return;

  const omega = frame.shared ? frame.shared.omega : null;
  scrambleChannel(frame.magL, frame.phaseL, frame.numBins, p.channels[0], state, parameters, effAmt, omega);
  scrambleChannel(frame.magR, frame.phaseR, frame.numBins, p.channels[1], state, parameters, effAmt, omega);
}

export function processScramblerBypass() {
  // Strictly O(1), never advances PRNG or maps during bypass
}

export function estimateScramblerResources(config) {
  const numBins = (config.fftSize >> 1) + 1;
  // prevMap, currMap (I32) + prevSrcGain, currSrcGain (F32) + synthPhase[2] (F32) + mapPreview[16]
  const persistentBytes = 2 * numBins * I32 + 4 * numBins * F32 + 16 * F32;
  const scratchBytes = 2 * numBins * F32 + 2 * numBins * I32 + 3 * SCRAMBLER_MAX_GROUPS * I32;
  return {
    moduleId: 'scrambler',
    persistentBytes,
    scratchBytes,
    coefficientBytes: 0,
    totalBytes: persistentBytes + scratchBytes,
    complexityClass: 'O(K)',
    opsPerFrameEstimate: null,
  };
}

export const scramblerModule = Object.freeze({
  descriptor: scramblerDescriptor,
  prepare: prepareScrambler,
  reset: resetScrambler,
  updateParameters: updateScramblerParameters,
  onParamChange: onScramblerParamChange,
  stepFrameSmoother: stepScramblerFrameSmoother,
  process: processScrambler,
  processBypass: processScramblerBypass,
  estimateResources: estimateScramblerResources,
  reseed: reseedScrambler,
});
