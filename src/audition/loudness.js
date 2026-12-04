/**
 * Active-Region Audio Metrics & Honest RMS Loudness Matching for M8.1 Audition Lab.
 *
 * Strictly labeled as "RMS Matching" (never LUFS / BS.1770, and truePeakComputed: false
 * unless oversampled true-peak is explicitly computed). Never alters source audio buffers
 * or applies per-candidate limiting/compression; applies common headroom attenuation if needed.
 */

import { Radix2FFT } from '../dsp/core/fft.js';

const FFT_SIZE = 1024;
let cachedFft = null;
let cachedHann = null;

function getFftHelper() {
  if (!cachedFft) {
    cachedFft = new Radix2FFT(FFT_SIZE);
    cachedHann = new Float32Array(FFT_SIZE);
    for (let i = 0; i < FFT_SIZE; i++) {
      cachedHann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (FFT_SIZE - 1)));
    }
  }
  return { fft: cachedFft, hann: cachedHann };
}

export function linearToDb(val, floorDb = -120) {
  if (!Number.isFinite(val) || val <= 1e-12) return floorDb;
  return 20 * Math.log10(val);
}

export function dbToLinear(db) {
  return Math.pow(10, db / 20);
}

// One common PCM export gain preserves relative levels without hard clipping.
export function commonExportGain(peaks, ceilingDb = -0.5) {
  let peak = 0;
  for (const p of peaks) {
    if (!Number.isFinite(p) || p < 0) throw new Error('Invalid audio peak');
    peak = Math.max(peak, p);
  }
  return peak > 0 ? Math.min(1, dbToLinear(ceilingDb) / peak) : 1;
}

/**
 * Computes real measured audio metrics over active signal regions (excluding silence/tails).
 */
export function computeActiveAudioMetrics(left, right, sampleRate = 48000) {
  const n = left ? left.length : 0;
  if (n === 0) {
    return {
      method: 'RMS Matching',
      truePeakComputed: false,
      sampleCount: 0,
      durationSec: 0,
      rmsLinear: 0,
      rmsDb: -120,
      activeRmsLinear: 0,
      activeRmsDb: -120,
      peakLinear: 0,
      peakDb: -120,
      crestFactorDb: 0,
      clippingCount: 0,
      stereoCorrelation: 1,
      spectralCentroidHz: 0,
      spectralFluxMean: 0,
    };
  }

  const rBuf = right && right.length === n ? right : left;
  const frameSize = Math.max(128, Math.round(sampleRate * 0.05)); // 50 ms frames
  const frameRms = [];
  let maxFrameRms = 0;

  let totalSq = 0;
  let peakLinear = 0;
  let clippingCount = 0;
  let sumL2 = 0;
  let sumR2 = 0;
  let sumLR = 0;

  for (let start = 0; start < n; start += frameSize) {
    const end = Math.min(n, start + frameSize);
    let fSq = 0;
    for (let i = start; i < end; i++) {
      const l = left[i];
      const r = rBuf[i];
      const absL = l < 0 ? -l : l;
      const absR = r < 0 ? -r : r;
      if (absL > peakLinear) peakLinear = absL;
      if (absR > peakLinear) peakLinear = absR;
      if (absL >= 0.9999) clippingCount++;
      if (rBuf !== left && absR >= 0.9999) clippingCount++;
      const e = 0.5 * (l * l + r * r);
      fSq += e;
      totalSq += e;
      sumL2 += l * l;
      sumR2 += r * r;
      sumLR += l * r;
    }
    const fRms = Math.sqrt(fSq / Math.max(1, end - start));
    frameRms.push({ rms: fRms, len: end - start });
    if (fRms > maxFrameRms) maxFrameRms = fRms;
  }

  // Gate silence & quiet reverb tails (< -60 dBFS or < -30 dB below loudest frame)
  const gateThresh = Math.max(1e-3, maxFrameRms * 0.0316);
  let activeSqSum = 0;
  let activeSamples = 0;
  for (let f = 0; f < frameRms.length; f++) {
    if (frameRms[f].rms >= gateThresh) {
      activeSqSum += frameRms[f].rms * frameRms[f].rms * frameRms[f].len;
      activeSamples += frameRms[f].len;
    }
  }

  const rmsLinear = Math.sqrt(totalSq / n);
  const activeRmsLinear = activeSamples > 0 ? Math.sqrt(activeSqSum / activeSamples) : rmsLinear;
  const rmsDb = linearToDb(rmsLinear);
  const activeRmsDb = linearToDb(activeRmsLinear);
  const peakDb = linearToDb(peakLinear);
  const crestFactorDb = peakLinear > 1e-9 && rmsLinear > 1e-9 ? peakDb - rmsDb : 0;
  const stereoCorrelation =
    sumL2 > 1e-12 && sumR2 > 1e-12 ? Math.max(-1, Math.min(1, sumLR / Math.sqrt(sumL2 * sumR2))) : 1;

  // Spectral centroid & spectral flux via 1024-pt FFT (step = 1024 for fast deterministic measurement)
  const { fft, hann } = getFftHelper();
  const re = new Float32Array(FFT_SIZE);
  const im = new Float32Array(FFT_SIZE);
  const numBins = (FFT_SIZE >> 1) + 1;
  const prevMag = new Float32Array(numBins);
  let hasPrev = false;
  let centroidWeightedSum = 0;
  let centroidMagSum = 0;
  let fluxSum = 0;
  let fluxFrames = 0;

  for (let pos = 0; pos + FFT_SIZE <= n; pos += FFT_SIZE) {
    for (let i = 0; i < FFT_SIZE; i++) {
      re[i] = 0.5 * (left[pos + i] + rBuf[pos + i]) * hann[i];
      im[i] = 0;
    }
    fft.forward(re, im);
    let frameMagSum = 0;
    let frameFreqMag = 0;
    let frameFlux = 0;
    for (let k = 1; k < numBins; k++) {
      const m = Math.hypot(re[k], im[k]);
      const hz = (k * sampleRate) / FFT_SIZE;
      frameMagSum += m;
      frameFreqMag += hz * m;
      if (hasPrev) {
        const diff = m - prevMag[k];
        if (diff > 0) frameFlux += diff;
      }
      prevMag[k] = m;
    }
    if (frameMagSum > 1e-9) {
      centroidWeightedSum += frameFreqMag;
      centroidMagSum += frameMagSum;
    }
    if (hasPrev) {
      fluxSum += frameFlux / numBins;
      fluxFrames++;
    }
    hasPrev = true;
  }

  const spectralCentroidHz = centroidMagSum > 1e-9 ? centroidWeightedSum / centroidMagSum : 0;
  const spectralFluxMean = fluxFrames > 0 ? fluxSum / fluxFrames : 0;

  return {
    method: 'RMS Matching',
    truePeakComputed: false,
    sampleCount: n,
    durationSec: n / sampleRate,
    rmsLinear,
    rmsDb,
    activeRmsLinear,
    activeRmsDb,
    peakLinear,
    peakDb,
    crestFactorDb,
    clippingCount,
    stereoCorrelation,
    spectralCentroidHz,
    spectralFluxMean,
  };
}

/**
 * Computes playback-only RMS Matching gains across Dry + candidates.
 * Uses common headroom attenuation across all tracks if any track would exceed maxPeakDb.
 */
export function computeRmsMatchingGains(tracks, options = {}) {
  const maxBoostDb = options.maxBoostDb ?? 12;
  const maxCutDb = options.maxCutDb ?? -12;
  const maxPeakLinear = dbToLinear(options.maxPeakDb ?? -0.5);

  const entries = tracks.map((t) => {
    const metrics = t.metrics || computeActiveAudioMetrics(t.left, t.right, t.sampleRate || 48000);
    return { id: t.id, metrics };
  });

  const dryEntry = entries.find((e) => e.id === 'dry');
  const activeEntries = entries.filter((e) => e.metrics.activeRmsLinear > 1e-6);

  let targetRms = 0;
  if (dryEntry && dryEntry.metrics.activeRmsLinear > 1e-6) {
    targetRms = dryEntry.metrics.activeRmsLinear;
  } else if (activeEntries.length > 0) {
    const sorted = activeEntries.map((e) => e.metrics.activeRmsLinear).sort((a, b) => a - b);
    targetRms = sorted[Math.floor(sorted.length / 2)];
  }

  let maxProjectedPeak = 0;
  const perTrack = {};

  for (const e of entries) {
    let rawGain = 1.0;
    let rawDb = 0;
    if (targetRms > 1e-6 && e.metrics.activeRmsLinear > 1e-6) {
      rawDb = Math.max(maxCutDb, Math.min(maxBoostDb, linearToDb(targetRms / e.metrics.activeRmsLinear)));
      rawGain = dbToLinear(rawDb);
    }
    const projectedPeak = e.metrics.peakLinear * rawGain;
    if (projectedPeak > maxProjectedPeak) maxProjectedPeak = projectedPeak;

    perTrack[e.id] = {
      id: e.id,
      originalRmsDb: e.metrics.activeRmsDb,
      originalPeakDb: e.metrics.peakDb,
      rawCompensationDb: rawDb,
      gainLinear: rawGain,
      appliedGainDb: rawDb,
      projectedPeakDb: linearToDb(projectedPeak),
    };
  }

  let commonAttenuationDb = 0;
  let headroomWarning = false;
  if (maxProjectedPeak > maxPeakLinear && maxProjectedPeak > 1e-9) {
    const attenLinear = maxPeakLinear / maxProjectedPeak;
    commonAttenuationDb = linearToDb(attenLinear);
    headroomWarning = true;
    for (const item of Object.values(perTrack)) {
      item.gainLinear *= attenLinear;
      item.appliedGainDb += commonAttenuationDb;
      item.projectedPeakDb += commonAttenuationDb;
    }
  }

  return {
    method: 'RMS Matching',
    targetRmsDb: linearToDb(targetRms),
    commonAttenuationDb,
    headroomWarning,
    tracks: perTrack,
  };
}
