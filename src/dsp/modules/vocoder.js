/**
 * Vocoder & Cross-Synthesis Module (id: 'vocoder')
 * Stereo-linked modulator envelope extraction (M1.3), formant shifting, carrier
 * spectral tilt, stochastic sibilance synthesis with isolated deterministic PRNG,
 * C1 radial spectral soft-limiter (M1.5), and complex dry/wet blend.
 * Pure ES module, zero hot-path allocations.
 */

import { clamp, softLimitMagnitude } from '../core/math.js';
import { DEFAULT_RNG_SEEDS, stepXorshift32 } from '../core/prng.js';
import { MODULE_PARAM_SPECS } from '../registry/parameter-schema.js';
import { SPECTRAL_REPRESENTATIONS } from '../core/spectral-frame.js';
import { STATE_POLICIES } from '../runtime/state-lifecycle.js';

const F32 = Float32Array.BYTES_PER_ELEMENT;
const I32 = Int32Array.BYTES_PER_ELEMENT;
const MAX_VOC_BANDS = 64;

export const vocoderDescriptor = Object.freeze({
  id: 'vocoder',
  name: 'Vocoder & Cross-Synth',
  shortName: 'Vocoder',
  category: 'cross-synthesis',
  accentColor: '#22d3ee',
  version: '2.0.0',
  inputs: Object.freeze(['mainStereo', 'sidechainMono']),
  outputs: Object.freeze(['mainStereo']),
  domain: SPECTRAL_REPRESENTATIONS.POLAR,
  preferredRepresentation: SPECTRAL_REPRESENTATIONS.POLAR,
  stereoMode: 'stereo-linked',
  stateful: true,
  stochastic: true,
  usesSidechain: true,
  latencyFrames: 0,
  resetOnBypass: true,
  resetOnReorder: true,
  supportedBackends: Object.freeze(['js-audioworklet', 'js-offline']),
  compilerSuitability: 'needs-care',
  parameters: MODULE_PARAM_SPECS.vocoder,
});

export function updateVocoderBandMap(state, parameters) {
  const validBands = MODULE_PARAM_SPECS.vocoder.bands.values;
  const rawBands = Math.round(Number(parameters.bands) || 24);
  const bands = validBands.includes(rawBands) ? rawBands : 24;
  state.coefficients.vocActiveBands = bands;

  const counts = state.coefficients.vocBandBinCount;
  const binToBand = state.coefficients.vocBinToBand;
  const binPos = state.coefficients.vocBinPos;
  counts.fill(0);

  const numBins = state.meta.numBins;
  const binHz = state.meta.sampleRate / state.meta.fftSize;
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

export function updateVocoderCoeffs(state, parameters) {
  const hopSec = state.meta.hopSize / state.meta.sampleRate;
  const rel = clamp(Number(parameters.release) || 0.035, 0.005, 0.5);
  state.coefficients.vocReleaseCoeff = Math.exp(-hopSec / rel);
}

export function updateVocoderParameters(state, parameters) {
  updateVocoderBandMap(state, parameters);
  updateVocoderCoeffs(state, parameters);
}

export function prepareVocoder(config, _shared, parameters) {
  const numBins = (config.fftSize >> 1) + 1;
  const hopSize = config.fftSize / config.overlap;
  const binHz = config.sampleRate / config.fftSize;

  const vocCarrierTilt = new Float32Array(numBins);
  vocCarrierTilt[0] = 0.7;
  for (let k = 1; k < numBins; k++) {
    const freq = k * binHz;
    const tilt = Math.pow(Math.max(80, freq) / 300, 0.5);
    vocCarrierTilt[k] = clamp(tilt, 0.55, 4.0);
  }

  const state = {
    persistent: {
      vocBandEnv: new Float32Array(MAX_VOC_BANDS),
      vocSibGain: 0,
      rngState: DEFAULT_RNG_SEEDS.vocoder,
      smoothedMix: parameters ? parameters.mix : MODULE_PARAM_SPECS.vocoder.mix.default,
    },
    scratch: {
      vocBandRaw: new Float32Array(MAX_VOC_BANDS),
      vocOutMag: new Float32Array(numBins),
      vocOutPhase: new Float32Array(numBins),
      vocInMagCopy: new Float32Array(numBins),
      vocInPhaseCopy: new Float32Array(numBins),
      vocInMagCopyR: new Float32Array(numBins),
      vocInPhaseCopyR: new Float32Array(numBins),
    },
    coefficients: {
      vocBandBinCount: new Int32Array(MAX_VOC_BANDS),
      vocBinToBand: new Int32Array(numBins),
      vocBinPos: new Float32Array(numBins),
      vocCarrierTilt,
      vocActiveBands: 24,
      vocReleaseCoeff: 0,
      vocHfStartBin: clamp(Math.round(3200 / binHz), 1, numBins - 2),
      vocSibStartBin: clamp(Math.round(3000 / binHz), 1, numBins - 2),
    },
    meta: {
      numBins,
      fftSize: config.fftSize,
      hopSize,
      sampleRate: config.sampleRate,
      coherentGain: config.coherentGain,
    },
  };

  if (parameters) {
    updateVocoderParameters(state, parameters);
  } else {
    updateVocoderParameters(state, { bands: 24, release: 0.035 });
  }
  return state;
}

export function clearVocoderEnvelopes(state) {
  state.scratch.vocBandRaw.fill(0);
  state.persistent.vocBandEnv.fill(0);
  state.persistent.vocSibGain = 0;
}

export function resetVocoder(state, policy = STATE_POLICIES.RESET, parameters = null) {
  if (policy === STATE_POLICIES.PRESERVE) return;
  state.persistent.rngState = DEFAULT_RNG_SEEDS.vocoder;
  clearVocoderEnvelopes(state);
  if (parameters) {
    state.persistent.smoothedMix = parameters.mix;
  }
}

export function stepVocoderSmoother(state, parameters, alpha, snap) {
  if (snap) {
    state.persistent.smoothedMix = parameters.mix;
    return;
  }
  state.persistent.smoothedMix = state.persistent.smoothedMix * alpha + parameters.mix * (1 - alpha);
}

export function extractVocoderEnvelope(state, modMagL, modMagR, numBins, sibilance) {
  const bands = state.coefficients.vocActiveBands || 24;
  const bandRaw = state.scratch.vocBandRaw;
  const bandEnv = state.persistent.vocBandEnv;
  const bandCounts = state.coefficients.vocBandBinCount;
  const binToBand = state.coefficients.vocBinToBand;
  const hfStart = state.coefficients.vocHfStartBin;
  const maxBin = numBins - 2;
  const normScale = 1.0 / (state.meta.fftSize * state.meta.coherentGain * 0.5);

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
  const rel = state.coefficients.vocReleaseCoeff;
  const oneMinusRel = 1.0 - rel;

  for (let b = 0; b < bands; b++) {
    const raw = bandRaw[b];
    const prev = bandEnv[b];
    bandEnv[b] = raw > prev
      ? atk * prev + oneMinusAtk * raw
      : rel * prev + oneMinusRel * raw;
  }

  const hfRatio = totalEnergy > 1e-12 ? hfEnergy / totalEnergy : 0;
  state.persistent.vocSibGain =
    sibilance > 0.001 && hfRatio > 0.32
      ? clamp((hfRatio - 0.32) * 2.5, 0, 1) * sibilance
      : 0;
}

export function synthesizeVocoderChannel(
  state,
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
  mix,
  diagnostics
) {
  const bands = state.coefficients.vocActiveBands || 24;
  const fftSize = state.meta.fftSize;
  const normScale = 1.0 / (fftSize * state.meta.coherentGain * 0.5);
  const magKnee = fftSize * 1.05;
  const magCeiling = fftSize * 1.5;
  const maxBin = numBins - 2;
  const outMag = state.scratch.vocOutMag;
  const outPhase = state.scratch.vocOutPhase;

  outMag[0] = 0;
  outPhase[0] = 0;
  outMag[numBins - 1] = 0;
  outPhase[numBins - 1] = 0;

  let rng = state.persistent.rngState;

  if (mode === 'classic') {
    const bandEnv = state.persistent.vocBandEnv;
    const binPos = state.coefficients.vocBinPos;
    const tilt = state.coefficients.vocCarrierTilt;
    const sibStart = state.coefficients.vocSibStartBin;
    const sibGain = state.persistent.vocSibGain;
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
          rng = stepXorshift32(rng);
          const sibPhase = (((rng >>> 0) / 4294967296) * 2 - 1) * Math.PI;
          const sumRe = cMag * Math.cos(cPhase) + sibMag * Math.cos(sibPhase);
          const sumIm = cMag * Math.sin(cPhase) + sibMag * Math.sin(sibPhase);
          resM = Math.hypot(sumRe, sumIm);
          resP = resM > 1e-12 ? Math.atan2(sumIm, sumRe) : cPhase;
        }
      }

      if (resM > magKnee) {
        resM = softLimitMagnitude(resM, magKnee, magCeiling);
        if (diagnostics) diagnostics.spectralLimitingEvents++;
      }

      outMag[k] = Number.isFinite(resM) ? resM : 0;
      outPhase[k] = Number.isFinite(resP) ? resP : 0;
    }
  } else if (mode === 'raw') {
    for (let k = 1; k <= maxBin; k++) {
      let m = carMag[k] * (modMag[k] * normScale) * 4.0;
      if (m > magKnee) {
        m = softLimitMagnitude(m, magKnee, magCeiling);
        if (diagnostics) diagnostics.spectralLimitingEvents++;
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
        if (diagnostics) diagnostics.spectralLimitingEvents++;
      }
      outMag[k] = Number.isFinite(m) ? m : 0;
      outPhase[k] = Number.isFinite(modPhase[k]) ? modPhase[k] : 0;
    }
  }

  state.persistent.rngState = rng;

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

export function processVocoder(frame, state, parameters, context) {
  const mode = parameters.mode === 'raw' || parameters.mode === 'phaseSwap' ? parameters.mode : 'classic';
  const routing = parameters.routing === 'sidechainMod' ? 'sidechainMod' : 'mainMod';
  const formantShift = clamp(Number(parameters.formantShift) || 0, -12.0, 12.0);
  const sibilance = clamp(Number(parameters.sibilance) || 0, 0.0, 1.0);
  const useSmoothed = Boolean(context && context.inStftLoop && context.paramSmoothingEnabled);
  const rawMix = useSmoothed ? state.persistent.smoothedMix : parameters.mix;
  const mix = Number.isFinite(Number(rawMix)) ? clamp(Number(rawMix), 0.0, 1.0) : 1.0;

  if (mix < 0.001) return;

  const numBins = frame.numBins;
  const magL = frame.magL;
  const phaseL = frame.phaseL;
  const magR = frame.magR;
  const phaseR = frame.phaseR;
  const scMag = frame.sidechain.mag;
  const scPhase = frame.sidechain.phase;
  const diagnostics = context ? context.diagnostics : null;

  const origMagL = state.scratch.vocInMagCopy;
  const origPhaseL = state.scratch.vocInPhaseCopy;
  const origMagR = state.scratch.vocInMagCopyR;
  const origPhaseR = state.scratch.vocInPhaseCopyR;

  for (let k = 0; k < numBins; k++) {
    origMagL[k] = magL[k];
    origPhaseL[k] = phaseL[k];
    origMagR[k] = magR[k];
    origPhaseR[k] = phaseR[k];
  }

  if (mode === 'classic') {
    if (routing === 'mainMod') {
      extractVocoderEnvelope(state, origMagL, origMagR, numBins, sibilance);
    } else {
      extractVocoderEnvelope(state, scMag, null, numBins, sibilance);
    }
  }

  const savedRng = state.persistent.rngState;
  const modMagL = routing === 'mainMod' ? origMagL : scMag;
  const modPhaseL = routing === 'mainMod' ? origPhaseL : scPhase;
  const carMagL = routing === 'mainMod' ? scMag : origMagL;
  const carPhaseL = routing === 'mainMod' ? scPhase : origPhaseL;

  synthesizeVocoderChannel(
    state,
    magL,
    phaseL,
    origMagL,
    origPhaseL,
    modMagL,
    modPhaseL,
    carMagL,
    carPhaseL,
    routing === 'mainMod' ? origMagL : scMag,
    routing === 'mainMod' ? origMagR : null,
    numBins,
    mode,
    formantShift,
    mix,
    diagnostics
  );

  state.persistent.rngState = savedRng;
  const modMagR = routing === 'mainMod' ? origMagR : scMag;
  const modPhaseR = routing === 'mainMod' ? origPhaseR : scPhase;
  const carMagR = routing === 'mainMod' ? scMag : origMagR;
  const carPhaseR = routing === 'mainMod' ? scPhase : origPhaseR;

  synthesizeVocoderChannel(
    state,
    magR,
    phaseR,
    origMagR,
    origPhaseR,
    modMagR,
    modPhaseR,
    carMagR,
    carPhaseR,
    routing === 'mainMod' ? origMagL : scMag,
    routing === 'mainMod' ? origMagR : null,
    numBins,
    mode,
    formantShift,
    mix,
    diagnostics
  );
}

export function applyVocoderSingleChannel(mag, phase, scMag, scPhase, numBins, chIndex, state, parameters, diagnostics) {
  const mode = parameters.mode === 'raw' || parameters.mode === 'phaseSwap' ? parameters.mode : 'classic';
  const routing = parameters.routing === 'sidechainMod' ? 'sidechainMod' : 'mainMod';
  const formantShift = clamp(Number(parameters.formantShift) || 0, -12.0, 12.0);
  const sibilance = clamp(Number(parameters.sibilance) || 0, 0.0, 1.0);
  const rawMix = Number(parameters.mix);
  const mix = Number.isFinite(rawMix) ? clamp(rawMix, 0.0, 1.0) : 1.0;

  if (mix < 0.001) return;

  const origMag = state.scratch.vocInMagCopy;
  const origPhase = state.scratch.vocInPhaseCopy;
  for (let k = 0; k < numBins; k++) {
    origMag[k] = mag[k];
    origPhase[k] = phase[k];
  }

  const modMag = routing === 'mainMod' ? origMag : scMag;
  const modPhase = routing === 'mainMod' ? origPhase : scPhase;
  const carMag = routing === 'mainMod' ? scMag : origMag;
  const carPhase = routing === 'mainMod' ? scPhase : origPhase;

  if (mode === 'classic' && chIndex === 0) {
    extractVocoderEnvelope(state, modMag, null, numBins, sibilance);
  }

  synthesizeVocoderChannel(
    state,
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
    mix,
    diagnostics
  );
}

export function processVocoderBypass(_frame, state) {
  state.persistent.vocSibGain = 0;
}

export function estimateVocoderResources(config) {
  const numBins = (config.fftSize >> 1) + 1;
  const f32Buf = numBins * F32;
  const i32Buf = numBins * I32;
  const bandF32 = MAX_VOC_BANDS * F32;
  const bandI32 = MAX_VOC_BANDS * I32;

  const persistentBytes = bandF32 + 8; // vocBandEnv + rngState + vocSibGain
  const scratchBytes = bandF32 + 6 * f32Buf; // vocBandRaw + 6 numBins scratch arrays
  const coefficientBytes = bandI32 + i32Buf + 2 * f32Buf; // vocBandBinCount + vocBinToBand + vocBinPos + vocCarrierTilt
  return {
    moduleId: 'vocoder',
    persistentBytes,
    scratchBytes,
    coefficientBytes,
    totalBytes: persistentBytes + scratchBytes + coefficientBytes,
    buffers: [
      { name: 'vocBandEnv', classification: 'persistent', dtype: 'Float32Array', length: MAX_VOC_BANDS, bytes: bandF32 },
      { name: 'vocBandRaw', classification: 'scratch', dtype: 'Float32Array', length: MAX_VOC_BANDS, bytes: bandF32 },
      { name: 'vocOutMag', classification: 'scratch', dtype: 'Float32Array', length: numBins, bytes: f32Buf },
      { name: 'vocOutPhase', classification: 'scratch', dtype: 'Float32Array', length: numBins, bytes: f32Buf },
      { name: 'vocInMagCopy[2]', classification: 'scratch', dtype: 'Float32Array', length: 2 * numBins, bytes: 2 * f32Buf },
      { name: 'vocInPhaseCopy[2]', classification: 'scratch', dtype: 'Float32Array', length: 2 * numBins, bytes: 2 * f32Buf },
      { name: 'vocBandBinCount', classification: 'coefficients', dtype: 'Int32Array', length: MAX_VOC_BANDS, bytes: bandI32 },
      { name: 'vocBinToBand', classification: 'coefficients', dtype: 'Int32Array', length: numBins, bytes: i32Buf },
      { name: 'vocBinPos', classification: 'coefficients', dtype: 'Float32Array', length: numBins, bytes: f32Buf },
      { name: 'vocCarrierTilt', classification: 'coefficients', dtype: 'Float32Array', length: numBins, bytes: f32Buf },
    ],
    complexityClass: 'O(N)',
    opsPerFrameEstimate: null,
  };
}

export const vocoderModule = Object.freeze({
  descriptor: vocoderDescriptor,
  prepare: prepareVocoder,
  reset: resetVocoder,
  updateParameters: updateVocoderParameters,
  process: processVocoder,
  processBypass: processVocoderBypass,
  estimateResources: estimateVocoderResources,
  updateBandMap: updateVocoderBandMap,
  updateCoeffs: updateVocoderCoeffs,
  clearEnvelopes: clearVocoderEnvelopes,
  stepSmoother: stepVocoderSmoother,
  applySingleChannel: applyVocoderSingleChannel,
});
