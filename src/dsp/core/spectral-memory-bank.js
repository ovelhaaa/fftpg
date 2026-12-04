/**
 * Shared Spectral Memory Bank Infrastructure (M4 Part B & C, hardened in M5 Part A)
 *
 * Pre-allocated, zero-hot-path-allocation shared spectral memory service holding
 * configurable slots (default 8: M1..M8) with:
 * - Representations: 'magnitude', 'envelope', 'complex', 'coherentFreeze'
 * - Capture points: 'inputA', 'inputB', 'output' (atomic commit on frame boundary)
 * - Channel modes: 'left', 'right', 'stereoMagMean', 'stereoEnergyMean', 'stereoIndependent'
 * - Capture modes: 'instant', 'avgMag', 'avgPower', 'peak' (100 ms .. 5 s)
 * - True independent stereo support for magR, phaseR, omegaInstantR, envBandsR
 * - Strict atomic asset import (Parse -> Validate -> Prepare -> Validate F32 -> Atomic Commit)
 * - Explicit capture combination validation (never assigns arbitrary phase to temporal averages)
 * - Safe STFT reconfiguration preserving identical configs and remapping from origin
 *   without cumulative degradation
 * - Factory vs user slot ownership tracking (`isFactory`)
 *
 * Pure ES module, zero DOM/Web Audio/Node dependencies.
 * Prepared for future C/C++ embedded export (Flash const assets or RAM mutable slots).
 */

import { TWO_PI, clamp, wrapPhase, finiteOr, isFiniteFloat32 } from './math.js';
import {
  MAX_ENV_BANDS,
  createEnvelopeBandTable,
  updateEnvelopeBandTable,
  extractLogBandEnvelope,
} from './spectral-envelope.js';

export const DEFAULT_MEMORY_SLOT_COUNT = 8;
export const MEMORY_SLOT_IDS = Object.freeze(['M1', 'M2', 'M3', 'M4', 'M5', 'M6', 'M7', 'M8']);
export const MEMORY_ASSET_SCHEMA = 'fftpg.spectral-memory';
export const MEMORY_ASSET_VERSION = 1;
export const MAX_IMPORT_BINS = 8193; // Up to FFT 16384 safety guard
export const MAX_IMPORT_MAG_FACTOR = 64.0; // Upper bound relative to fftSize
export const MAX_IMPORT_OMEGA = TWO_PI; // rad/sample physical upper bound

export const MEMORY_REPRESENTATIONS = Object.freeze([
  'magnitude',
  'envelope',
  'complex',
  'coherentFreeze',
]);

export const MEMORY_CAPTURE_POINTS = Object.freeze(['inputA', 'inputB', 'output']);

export const MEMORY_CHANNEL_MODES = Object.freeze([
  'left',
  'right',
  'stereoMagMean',
  'stereoEnergyMean',
  'stereoIndependent',
]);

export const MEMORY_CAPTURE_MODES = Object.freeze(['instant', 'avgMag', 'avgPower', 'peak']);

const F32 = Float32Array.BYTES_PER_ELEMENT;
const I32 = Int32Array.BYTES_PER_ELEMENT;

function makeSlotId(index) {
  return `M${index + 1}`;
}

/**
 * Validates whether a (representation, channelMode, captureMode, capturePoint) combination
 * is physically and semantically coherent.
 * - Temporal averages/peaks (avgMag, avgPower, peak) have no single coherent complex phase.
 * - Magnitude-combined stereo modes (stereoMagMean, stereoEnergyMean) have no single coherent phase.
 * - Sidechain B (inputB) is mono-only.
 */
export function validateCaptureCombination(representation, channelMode, captureMode, capturePoint = 'inputA') {
  const isPhaseRep = representation === 'complex' || representation === 'coherentFreeze';
  if (isPhaseRep && captureMode !== 'instant') {
    return {
      valid: false,
      reason: `Temporal capture mode "${captureMode}" cannot produce a physically coherent "${representation}" representation`,
      effectiveRepresentation: 'magnitude',
      effectiveChannelMode: capturePoint === 'inputB' ? 'left' : channelMode,
    };
  }
  if (isPhaseRep && (channelMode === 'stereoMagMean' || channelMode === 'stereoEnergyMean')) {
    return {
      valid: false,
      reason: `Magnitude-combined channel mode "${channelMode}" cannot produce a physically coherent "${representation}" phase`,
      effectiveRepresentation: 'magnitude',
      effectiveChannelMode: capturePoint === 'inputB' ? 'left' : channelMode,
    };
  }
  if (capturePoint === 'inputB' && (channelMode === 'stereoIndependent' || channelMode === 'right')) {
    return {
      valid: false,
      reason: `Sidechain inputB is mono and does not support channelMode "${channelMode}"`,
      effectiveRepresentation: representation,
      effectiveChannelMode: 'left',
    };
  }
  return {
    valid: true,
    reason: null,
    effectiveRepresentation: representation,
    effectiveChannelMode: channelMode,
  };
}

function createEmptySlot(index, numBins) {
  const id = makeSlotId(index);
  return {
    id,
    index,
    name: `Memory ${index + 1}`,
    occupied: false,
    valid: false,
    silent: true,
    isFactory: false,
    revision: 0,
    representation: 'magnitude',
    channels: 1,
    hasPhase: false,
    hasInstantFreq: false,
    phaseInvalidatedByReconfig: false,
    capturePoint: 'inputA',
    captureMode: 'instant',
    channelMode: 'stereoEnergyMean',
    meta: {
      fftSize: 0,
      sampleRate: 0,
      overlap: 0,
      windowType: 'hann',
      coherentGain: 0.5,
      normalization: 'stft-raw',
      capturedFrames: 0,
    },
    // Preserved original grid snapshot populated lazily on first STFT reconfigure
    // to prevent cumulative blurring across repeated STFT reconfigurations.
    origin: null,
    // Pre-allocated typed arrays (zero hot-path heap allocation)
    mag: new Float32Array(numBins),
    magR: new Float32Array(numBins),
    phase: new Float32Array(numBins),
    phaseR: new Float32Array(numBins),
    omegaInstant: new Float32Array(numBins),
    omegaInstantR: new Float32Array(numBins),
    envBands: new Float32Array(MAX_ENV_BANDS),
    envBandsR: new Float32Array(MAX_ENV_BANDS),
  };
}

/**
 * Remaps a 1D spectral magnitude array from old STFT config to new STFT config
 * by physical frequency (Hz), preserving coherent amplitude scaling and clamping at Nyquist.
 */
function remapMagnitudeByFrequency(srcMag, srcFft, srcSr, srcCg, dstMag, dstFft, dstSr, dstCg) {
  const srcBins = (srcFft >> 1) + 1;
  const dstBins = (dstFft >> 1) + 1;
  const srcBinHz = srcSr / srcFft;
  const dstBinHz = dstSr / dstFft;
  const srcNorm = srcFft * (srcCg > 0 ? srcCg : 0.5);
  const dstNorm = dstFft * (dstCg > 0 ? dstCg : 0.5);
  const scale = srcNorm > 1e-9 ? dstNorm / srcNorm : 1.0;

  dstMag.fill(0);
  const srcMaxFreq = srcSr * 0.5;
  for (let k = 0; k < dstBins; k++) {
    const freq = k * dstBinHz;
    if (freq > srcMaxFreq) {
      dstMag[k] = 0;
      continue;
    }
    const srcPos = freq / srcBinHz;
    const lo = Math.floor(srcPos);
    if (lo >= srcBins - 1) {
      dstMag[k] = srcMag[srcBins - 1] * scale;
    } else {
      const frac = srcPos - lo;
      dstMag[k] = (srcMag[lo] * (1.0 - frac) + srcMag[lo + 1] * frac) * scale;
    }
  }
}

export class SpectralMemoryBank {
  /**
   * @param {{ sampleRate: number, fftSize: number, overlap: number, windowType: string, coherentGain: number }} config
   * @param {{ slotCount?: number }} [options={}]
   */
  constructor(config, options = {}) {
    this.slotCount = clamp(Math.round(finiteOr(options.slotCount, DEFAULT_MEMORY_SLOT_COUNT)), 1, 16);
    this.config = {
      sampleRate: finiteOr(config.sampleRate, 48000),
      fftSize: finiteOr(config.fftSize, 2048),
      overlap: finiteOr(config.overlap, 4),
      windowType: config.windowType || 'hann',
      coherentGain: finiteOr(config.coherentGain, 0.5),
    };
    this.numBins = (this.config.fftSize >> 1) + 1;
    this.hopSize = this.config.fftSize / this.config.overlap;

    this.slots = [];
    this.slotMap = new Map();
    for (let i = 0; i < this.slotCount; i++) {
      const slot = createEmptySlot(i, this.numBins);
      this.slots.push(slot);
      this.slotMap.set(slot.id, slot);
    }

    // Pre-allocated capture accumulators & envelope scratch (zero hot-path allocation)
    this.envTable = createEnvelopeBandTable(this.numBins);
    updateEnvelopeBandTable(this.envTable, this.numBins, this.config.fftSize, this.config.sampleRate, 32);

    this.captureScratch = {
      accumMag: new Float32Array(this.numBins),
      accumMagR: new Float32Array(this.numBins),
      accumPhase: new Float32Array(this.numBins),
      accumPhaseR: new Float32Array(this.numBins),
      prevPhase: new Float32Array(this.numBins),
      prevPhaseR: new Float32Array(this.numBins),
      prevMag: new Float32Array(this.numBins),
      prevMagR: new Float32Array(this.numBins),
      accumOmega: new Float32Array(this.numBins),
      accumOmegaR: new Float32Array(this.numBins),
      envRaw: new Float32Array(this.numBins),
      bandScratchA: new Float32Array(MAX_ENV_BANDS),
      bandScratchB: new Float32Array(MAX_ENV_BANDS),
    };

    // Active capture job state (mutated in-place, zero allocation)
    this.captureJob = {
      active: false,
      slotIndex: -1,
      capturePoint: 'inputA',
      captureMode: 'instant',
      representation: 'magnitude',
      channelMode: 'stereoEnergyMean',
      targetFrames: 1,
      collectedFrames: 0,
      hasPrevPhase: false,
      progress: 0,
      completedCounter: 0,
      lastCompletedSlotId: null,
    };
  }

  getSlot(slotId) {
    if (typeof slotId !== 'string') return null;
    return this.slotMap.get(slotId) || null;
  }

  hasPendingCapture() {
    return this.captureJob.active;
  }

  needsSidechainCapture() {
    return this.captureJob.active && this.captureJob.capturePoint === 'inputB';
  }

  /**
   * Schedules a non-blocking capture into `slotId`.
   * Completes atomically on a future STFT frame boundary.
   * Enforces valid (representation, channelMode, captureMode, capturePoint) combinations.
   */
  requestCapture(slotId, options = {}) {
    const slot = this.getSlot(slotId);
    if (!slot) return false;

    const capturePoint = MEMORY_CAPTURE_POINTS.includes(options.capturePoint)
      ? options.capturePoint
      : 'inputA';
    const captureMode = MEMORY_CAPTURE_MODES.includes(options.captureMode)
      ? options.captureMode
      : 'instant';
    let representation = MEMORY_REPRESENTATIONS.includes(options.representation)
      ? options.representation
      : 'magnitude';

    const isPhaseRep = representation === 'complex' || representation === 'coherentFreeze';
    let channelMode;
    if (options.channelMode !== undefined && MEMORY_CHANNEL_MODES.includes(options.channelMode)) {
      channelMode = options.channelMode;
    } else if (capturePoint === 'inputB') {
      channelMode = 'left';
    } else if (isPhaseRep) {
      // Phase-bearing captures default to true stereoIndependent when channelMode is omitted
      channelMode = 'stereoIndependent';
    } else {
      channelMode = 'stereoEnergyMean';
    }

    const combo = validateCaptureCombination(representation, channelMode, captureMode, capturePoint);
    if (!combo.valid) {
      if (options.strict) return false;
      representation = combo.effectiveRepresentation;
      channelMode = combo.effectiveChannelMode;
    }

    const durationSec = clamp(finiteOr(options.durationSec, 0.5), 0.1, 5.0);

    const hopSec = this.hopSize / this.config.sampleRate;
    let targetFrames = 1;
    if (captureMode === 'instant') {
      targetFrames = representation === 'coherentFreeze' ? 2 : 1;
    } else {
      targetFrames = Math.max(2, Math.round(durationSec / hopSec));
    }

    const sc = this.captureScratch;
    sc.accumMag.fill(0);
    sc.accumMagR.fill(0);
    sc.accumPhase.fill(0);
    sc.accumPhaseR.fill(0);
    sc.prevPhase.fill(0);
    sc.prevPhaseR.fill(0);
    sc.prevMag.fill(0);
    sc.prevMagR.fill(0);
    sc.accumOmega.fill(0);
    sc.accumOmegaR.fill(0);

    const job = this.captureJob;
    job.active = true;
    job.slotIndex = slot.index;
    job.capturePoint = capturePoint;
    job.captureMode = captureMode;
    job.representation = representation;
    job.channelMode = channelMode;
    job.targetFrames = targetFrames;
    job.collectedFrames = 0;
    job.hasPrevPhase = false;
    job.progress = 0;

    return true;
  }

  cancelCapture() {
    this.captureJob.active = false;
    this.captureJob.progress = 0;
  }

  /**
   * Called inside SpectralProcessor.processStereoStftFrame at 'inputA', 'inputB', or 'output'.
   * Strictly zero heap allocations.
   */
  processCapturePoint(point, frame) {
    const job = this.captureJob;
    if (!job.active || job.capturePoint !== point) return false;

    let srcMagL;
    let srcMagR;
    let srcPhaseL;
    let srcPhaseR;
    if (point === 'inputB') {
      if (!frame.sidechain || !frame.sidechain.valid) return false;
      srcMagL = frame.sidechain.mag;
      srcMagR = frame.sidechain.mag;
      srcPhaseL = frame.sidechain.phase;
      srcPhaseR = frame.sidechain.phase;
    } else {
      srcMagL = frame.magL;
      srcMagR = frame.magR;
      srcPhaseL = frame.phaseL;
      srcPhaseR = frame.phaseR;
    }

    const numBins = this.numBins;
    const sc = this.captureScratch;
    const mode = job.captureMode;
    const chMode = job.channelMode;
    const isStereoIndep = chMode === 'stereoIndependent' && point !== 'inputB';
    const isFirst = job.collectedFrames === 0;
    const isPhaseRep = job.representation === 'complex' || job.representation === 'coherentFreeze';
    const isCoherent = job.representation === 'coherentFreeze';
    const reliableFloor = Math.max(1e-7, this.config.fftSize * this.config.coherentGain * 1e-6);

    for (let k = 0; k < numBins; k++) {
      let mL;
      let mR = 0;
      let pL = 0;
      let pR = 0;
      if (chMode === 'left' || point === 'inputB') {
        mL = srcMagL[k];
        pL = srcPhaseL[k];
      } else if (chMode === 'right') {
        mL = srcMagR[k];
        pL = srcPhaseR[k];
      } else if (chMode === 'stereoMagMean') {
        mL = 0.5 * (srcMagL[k] + srcMagR[k]);
      } else if (isStereoIndep) {
        mL = srcMagL[k];
        mR = srcMagR[k];
        pL = srcPhaseL[k];
        pR = srcPhaseR[k];
      } else {
        // 'stereoEnergyMean' — anti-phase safe RMS magnitude
        const l = srcMagL[k];
        const r = srcMagR[k];
        mL = Math.sqrt(0.5 * (l * l + r * r));
      }

      if (mode === 'instant') {
        sc.accumMag[k] = mL;
        if (isStereoIndep) sc.accumMagR[k] = mR;
      } else if (mode === 'avgMag') {
        sc.accumMag[k] += mL;
        if (isStereoIndep) sc.accumMagR[k] += mR;
      } else if (mode === 'avgPower') {
        sc.accumMag[k] += mL * mL;
        if (isStereoIndep) sc.accumMagR[k] += mR * mR;
      } else if (mode === 'peak') {
        if (isFirst || mL > sc.accumMag[k]) sc.accumMag[k] = mL;
        if (isStereoIndep && (isFirst || mR > sc.accumMagR[k])) sc.accumMagR[k] = mR;
      }

      if (isPhaseRep) {
        sc.accumPhase[k] = pL;
        if (isStereoIndep) sc.accumPhaseR[k] = pR;

        if (isCoherent) {
          const expectedAdvance = (TWO_PI * k * this.hopSize) / this.config.fftSize;
          if (job.hasPrevPhase) {
            if (mL > reliableFloor && sc.prevMag[k] > reliableFloor) {
              const deltaL = wrapPhase(pL - sc.prevPhase[k] - expectedAdvance);
              sc.accumOmega[k] = (expectedAdvance + deltaL) / this.hopSize;
            } else {
              sc.accumOmega[k] = expectedAdvance / this.hopSize;
            }
            if (isStereoIndep) {
              if (mR > reliableFloor && sc.prevMagR[k] > reliableFloor) {
                const deltaR = wrapPhase(pR - sc.prevPhaseR[k] - expectedAdvance);
                sc.accumOmegaR[k] = (expectedAdvance + deltaR) / this.hopSize;
              } else {
                sc.accumOmegaR[k] = expectedAdvance / this.hopSize;
              }
            }
          }
          sc.prevPhase[k] = pL;
          sc.prevMag[k] = mL;
          if (isStereoIndep) {
            sc.prevPhaseR[k] = pR;
            sc.prevMagR[k] = mR;
          }
        }
      }
    }

    job.hasPrevPhase = true;
    job.collectedFrames++;
    job.progress = clamp(job.collectedFrames / job.targetFrames, 0, 1);

    if (job.collectedFrames >= job.targetFrames) {
      this._commitCaptureJob();
      return true;
    }
    return false;
  }

  _commitCaptureJob() {
    const job = this.captureJob;
    const slot = this.slots[job.slotIndex];
    const sc = this.captureScratch;
    const numBins = this.numBins;
    const count = Math.max(1, job.collectedFrames);
    const invCount = 1.0 / count;
    const isStereoIndep = job.channelMode === 'stereoIndependent' && job.capturePoint !== 'inputB';

    let peak = 0;
    for (let k = 0; k < numBins; k++) {
      let valL = sc.accumMag[k];
      let valR = isStereoIndep ? sc.accumMagR[k] : valL;

      if (job.captureMode === 'avgMag') {
        valL *= invCount;
        if (isStereoIndep) valR *= invCount;
      } else if (job.captureMode === 'avgPower') {
        valL = Math.sqrt(Math.max(0, valL * invCount));
        if (isStereoIndep) valR = Math.sqrt(Math.max(0, valR * invCount));
      }

      valL = Number.isFinite(valL) && valL >= 0 ? valL : 0;
      valR = Number.isFinite(valR) && valR >= 0 ? valR : 0;
      slot.mag[k] = valL;
      slot.magR[k] = isStereoIndep ? valR : valL;
      if (valL > peak) peak = valL;
      if (valR > peak) peak = valR;
    }

    if (job.representation === 'envelope') {
      extractLogBandEnvelope(
        slot.mag,
        numBins,
        this.envTable,
        sc.bandScratchA,
        sc.bandScratchB,
        sc.envRaw,
        2
      );
      slot.mag.set(sc.envRaw);
      slot.envBands.set(sc.bandScratchA);

      if (isStereoIndep) {
        extractLogBandEnvelope(
          slot.magR,
          numBins,
          this.envTable,
          sc.bandScratchA,
          sc.bandScratchB,
          sc.envRaw,
          2
        );
        slot.magR.set(sc.envRaw);
        slot.envBandsR.set(sc.bandScratchA);
      } else {
        slot.magR.set(slot.mag);
        slot.envBandsR.set(slot.envBands);
      }
      slot.phase.fill(0);
      slot.phaseR.fill(0);
      slot.omegaInstant.fill(0);
      slot.omegaInstantR.fill(0);
      slot.hasPhase = false;
      slot.hasInstantFreq = false;
    } else if (job.representation === 'complex') {
      slot.phase.set(sc.accumPhase);
      slot.phase[0] = Math.cos(slot.phase[0]) < 0 ? Math.PI : 0;
      slot.phase[numBins - 1] = Math.cos(slot.phase[numBins - 1]) < 0 ? Math.PI : 0;
      if (isStereoIndep) {
        slot.phaseR.set(sc.accumPhaseR);
        slot.phaseR[0] = Math.cos(slot.phaseR[0]) < 0 ? Math.PI : 0;
        slot.phaseR[numBins - 1] = Math.cos(slot.phaseR[numBins - 1]) < 0 ? Math.PI : 0;
      } else {
        slot.phaseR.set(slot.phase);
      }
      slot.omegaInstant.fill(0);
      slot.omegaInstantR.fill(0);
      slot.hasPhase = true;
      slot.hasInstantFreq = false;
    } else if (job.representation === 'coherentFreeze') {
      slot.phase.set(sc.accumPhase);
      slot.omegaInstant.set(sc.accumOmega);
      slot.phase[0] = Math.cos(slot.phase[0]) < 0 ? Math.PI : 0;
      slot.phase[numBins - 1] = Math.cos(slot.phase[numBins - 1]) < 0 ? Math.PI : 0;
      slot.omegaInstant[0] = 0;
      slot.omegaInstant[numBins - 1] = 0;
      if (isStereoIndep) {
        slot.phaseR.set(sc.accumPhaseR);
        slot.omegaInstantR.set(sc.accumOmegaR);
        slot.phaseR[0] = Math.cos(slot.phaseR[0]) < 0 ? Math.PI : 0;
        slot.phaseR[numBins - 1] = Math.cos(slot.phaseR[numBins - 1]) < 0 ? Math.PI : 0;
        slot.omegaInstantR[0] = 0;
        slot.omegaInstantR[numBins - 1] = 0;
      } else {
        slot.phaseR.set(slot.phase);
        slot.omegaInstantR.set(slot.omegaInstant);
      }
      slot.hasPhase = true;
      slot.hasInstantFreq = true;
    } else {
      slot.phase.fill(0);
      slot.phaseR.fill(0);
      slot.omegaInstant.fill(0);
      slot.omegaInstantR.fill(0);
      slot.hasPhase = false;
      slot.hasInstantFreq = false;
    }

    // Atomic metadata commit
    slot.representation = job.representation;
    slot.channels = isStereoIndep ? 2 : 1;
    slot.capturePoint = job.capturePoint;
    slot.captureMode = job.captureMode;
    slot.channelMode = job.channelMode;
    slot.phaseInvalidatedByReconfig = false;
    slot.isFactory = false;
    slot.origin = null;
    slot.meta.fftSize = this.config.fftSize;
    slot.meta.sampleRate = this.config.sampleRate;
    slot.meta.overlap = this.config.overlap;
    slot.meta.windowType = this.config.windowType;
    slot.meta.coherentGain = this.config.coherentGain;
    slot.meta.normalization = 'stft-raw';
    slot.meta.capturedFrames = count;
    slot.silent = peak <= 1e-9;
    slot.occupied = true;
    slot.valid = true;
    slot.revision++;

    job.active = false;
    job.progress = 1;
    job.completedCounter++;
    job.lastCompletedSlotId = slot.id;
  }

  clearSlot(slotId) {
    const slot = this.getSlot(slotId);
    if (!slot) return false;
    slot.occupied = false;
    slot.valid = false;
    slot.silent = true;
    slot.isFactory = false;
    slot.origin = null;
    slot.hasPhase = false;
    slot.hasInstantFreq = false;
    slot.phaseInvalidatedByReconfig = false;
    slot.mag.fill(0);
    slot.magR.fill(0);
    slot.phase.fill(0);
    slot.phaseR.fill(0);
    slot.omegaInstant.fill(0);
    slot.omegaInstantR.fill(0);
    slot.envBands.fill(0);
    slot.envBandsR.fill(0);
    slot.revision++;
    return true;
  }

  clearAll() {
    for (let i = 0; i < this.slots.length; i++) {
      this.clearSlot(this.slots[i].id);
    }
  }

  renameSlot(slotId, name) {
    const slot = this.getSlot(slotId);
    if (!slot || typeof name !== 'string') return false;
    const trimmed = name.trim().slice(0, 32);
    if (!trimmed) return false;
    slot.name = trimmed;
    return true;
  }

  copySlot(fromId, toId) {
    const src = this.getSlot(fromId);
    const dst = this.getSlot(toId);
    if (!src || !dst || src === dst) return false;
    if (!src.occupied) {
      this.clearSlot(toId);
      return true;
    }
    dst.mag.set(src.mag);
    dst.magR.set(src.magR);
    dst.phase.set(src.phase);
    dst.phaseR.set(src.phaseR);
    dst.omegaInstant.set(src.omegaInstant);
    dst.omegaInstantR.set(src.omegaInstantR);
    dst.envBands.set(src.envBands);
    dst.envBandsR.set(src.envBandsR);
    dst.representation = src.representation;
    dst.channels = src.channels;
    dst.hasPhase = src.hasPhase;
    dst.hasInstantFreq = src.hasInstantFreq;
    dst.phaseInvalidatedByReconfig = src.phaseInvalidatedByReconfig;
    dst.capturePoint = src.capturePoint;
    dst.captureMode = src.captureMode;
    dst.channelMode = src.channelMode;
    dst.isFactory = src.isFactory;
    dst.origin = src.origin
      ? {
          ...src.origin,
          mag: new Float32Array(src.origin.mag),
          magR: src.origin.magR ? new Float32Array(src.origin.magR) : null,
        }
      : null;
    dst.meta = { ...src.meta };
    dst.silent = src.silent;
    dst.occupied = src.occupied;
    dst.valid = src.valid;
    dst.revision++;
    return true;
  }

  /**
   * Reconfigures buffers when STFT fftSize / sampleRate / overlap / windowType changes (M5 Part A Sec 7).
   * - Identical configuration: early no-op preserving all buffers, phases, and revisions intact.
   * - Changed configuration:
   *   - Preserves original snapshot lazily in `slot.origin` so repeated reconfigurations
   *     remap from the original grid without cumulative blurring.
   *   - Remaps magnitude & envelope by physical frequency + coherentGain scaling.
   *   - Invalidates incompatible complex/coherentFreeze phases (never leaves zeroed arrays marked valid).
   */
  reconfigure(newConfig) {
    const prevFft = this.config.fftSize;
    const prevSr = this.config.sampleRate;
    const prevOverlap = this.config.overlap;
    const prevWin = this.config.windowType;
    const prevCg = this.config.coherentGain;

    const nextFft = finiteOr(newConfig.fftSize, prevFft);
    const nextSr = finiteOr(newConfig.sampleRate, prevSr);
    const nextOverlap = finiteOr(newConfig.overlap, prevOverlap);
    const nextWin = newConfig.windowType || prevWin;
    const nextCg = finiteOr(newConfig.coherentGain, prevCg);
    const nextBins = (nextFft >> 1) + 1;

    const stftChanged =
      nextFft !== prevFft ||
      nextSr !== prevSr ||
      nextWin !== prevWin ||
      nextOverlap !== prevOverlap ||
      Math.abs(nextCg - prevCg) > 1e-9;

    // Identical STFT geometry -> preserve all memories, phases, omegaInstant, and revisions untouched!
    if (!stftChanged) {
      return false;
    }

    this.config = {
      sampleRate: nextSr,
      fftSize: nextFft,
      overlap: nextOverlap,
      windowType: nextWin,
      coherentGain: nextCg,
    };
    this.numBins = nextBins;
    this.hopSize = nextFft / nextOverlap;

    this.cancelCapture();

    this.envTable = createEnvelopeBandTable(nextBins);
    updateEnvelopeBandTable(this.envTable, nextBins, nextFft, nextSr, 32);

    this.captureScratch = {
      accumMag: new Float32Array(nextBins),
      accumMagR: new Float32Array(nextBins),
      accumPhase: new Float32Array(nextBins),
      accumPhaseR: new Float32Array(nextBins),
      prevPhase: new Float32Array(nextBins),
      prevPhaseR: new Float32Array(nextBins),
      prevMag: new Float32Array(nextBins),
      prevMagR: new Float32Array(nextBins),
      accumOmega: new Float32Array(nextBins),
      accumOmegaR: new Float32Array(nextBins),
      envRaw: new Float32Array(nextBins),
      bandScratchA: new Float32Array(MAX_ENV_BANDS),
      bandScratchB: new Float32Array(MAX_ENV_BANDS),
    };

    for (let i = 0; i < this.slots.length; i++) {
      const slot = this.slots[i];
      const oldMag = slot.mag;
      const oldMagR = slot.magR;

      const newMag = new Float32Array(nextBins);
      const newMagR = new Float32Array(nextBins);
      const newPhase = new Float32Array(nextBins);
      const newPhaseR = new Float32Array(nextBins);
      const newOmega = new Float32Array(nextBins);
      const newOmegaR = new Float32Array(nextBins);

      if (slot.occupied && slot.valid) {
        // Lazily snapshot original representation before first remapping to prevent cumulative blur
        if (!slot.origin) {
          slot.origin = {
            fftSize: slot.meta.fftSize || prevFft,
            sampleRate: slot.meta.sampleRate || prevSr,
            coherentGain: slot.meta.coherentGain || prevCg,
            channels: slot.channels,
            mag: oldMag,
            magR: slot.channels === 2 ? oldMagR : null,
          };
        }

        const src = slot.origin;
        if (
          src.fftSize === nextFft &&
          src.sampleRate === nextSr &&
          Math.abs(src.coherentGain - nextCg) < 1e-9
        ) {
          newMag.set(src.mag);
          if (slot.channels === 2 && src.magR) {
            newMagR.set(src.magR);
          } else {
            newMagR.set(newMag);
          }
        } else {
          remapMagnitudeByFrequency(
            src.mag,
            src.fftSize,
            src.sampleRate,
            src.coherentGain,
            newMag,
            nextFft,
            nextSr,
            nextCg
          );
          if (slot.channels === 2 && src.magR) {
            remapMagnitudeByFrequency(
              src.magR,
              src.fftSize,
              src.sampleRate,
              src.coherentGain,
              newMagR,
              nextFft,
              nextSr,
              nextCg
            );
          } else {
            newMagR.set(newMag);
          }
        }

        if (slot.hasPhase || slot.hasInstantFreq) {
          // Safe policy: never interpolate phase angles across incompatible STFT grids
          // and never leave zeroed phase arrays marked as valid.
          slot.hasPhase = false;
          slot.hasInstantFreq = false;
          slot.representation = 'magnitude';
          slot.phaseInvalidatedByReconfig = true;
        }
        slot.meta.fftSize = nextFft;
        slot.meta.sampleRate = nextSr;
        slot.meta.overlap = nextOverlap;
        slot.meta.windowType = nextWin;
        slot.meta.coherentGain = nextCg;
        slot.revision++;
      }

      slot.mag = newMag;
      slot.magR = newMagR;
      slot.phase = newPhase;
      slot.phaseR = newPhaseR;
      slot.omegaInstant = newOmega;
      slot.omegaInstantR = newOmegaR;
    }

    return true;
  }

  /**
   * Exports a slot as a validated versioned JSON-serializable Memory Asset (M4/M5).
   * Preserves full stereo data (magR, phaseR, omegaInstantR) when channels === 2.
   */
  exportSlotToAsset(slotId) {
    const slot = this.getSlot(slotId);
    if (!slot || !slot.occupied || !slot.valid) return null;

    const data = {
      mag: Array.from(slot.mag, (v) => Number(v.toFixed(6))),
    };
    if (slot.channels === 2) {
      data.magR = Array.from(slot.magR, (v) => Number(v.toFixed(6)));
    }
    if (slot.hasPhase) {
      data.phase = Array.from(slot.phase, (v) => Number(v.toFixed(6)));
      if (slot.channels === 2) {
        data.phaseR = Array.from(slot.phaseR, (v) => Number(v.toFixed(6)));
      }
    }
    if (slot.hasInstantFreq) {
      data.omegaInstant = Array.from(slot.omegaInstant, (v) => Number(v.toFixed(6)));
      if (slot.channels === 2) {
        data.omegaInstantR = Array.from(slot.omegaInstantR, (v) => Number(v.toFixed(6)));
      }
    }

    return {
      schema: MEMORY_ASSET_SCHEMA,
      version: MEMORY_ASSET_VERSION,
      name: slot.name,
      representation: slot.representation,
      fftSize: slot.meta.fftSize || this.config.fftSize,
      sampleRate: slot.meta.sampleRate || this.config.sampleRate,
      overlap: slot.meta.overlap || this.config.overlap,
      window: slot.meta.windowType || this.config.windowType,
      coherentGain: slot.meta.coherentGain || this.config.coherentGain,
      channels: slot.channels,
      normalization: slot.meta.normalization || 'stft-raw',
      data,
    };
  }

  /**
   * Strictly atomic validation & import of a versioned Memory Asset into `slotId` (M5 Part A Sec 5 & 6).
   * Pipeline:
   *   Parse -> Validate complete asset -> Prepare temporary representation
   *   -> Validate converted Float32 representation -> Atomic commit -> Increment revision.
   * A rejected import leaves the target slot 100% unmodified.
   */
  importAssetToSlot(slotId, assetOrJson, options = {}) {
    const slot = this.getSlot(slotId);
    if (!slot) return { ok: false, error: `Unknown slot: ${String(slotId)}` };
    // Enforce ownership at the authoritative bank, not just the UI's
    // potentially stale summary (including deferred factory preset imports).
    if (options.isFactory && slot.occupied && !slot.isFactory) {
      return { ok: false, error: 'Personal memory slot preserved' };
    }

    // 1. Parse
    let asset = assetOrJson;
    if (typeof assetOrJson === 'string') {
      try {
        asset = JSON.parse(assetOrJson);
      } catch {
        return { ok: false, error: 'Invalid JSON syntax in spectral memory asset' };
      }
    }

    // 2. Validate complete asset header
    if (!asset || typeof asset !== 'object' || Array.isArray(asset)) {
      return { ok: false, error: 'Memory asset must be a plain object' };
    }
    if (asset.schema !== MEMORY_ASSET_SCHEMA) {
      return { ok: false, error: `Invalid schema: expected "${MEMORY_ASSET_SCHEMA}"` };
    }
    if (asset.version !== MEMORY_ASSET_VERSION) {
      return { ok: false, error: `Unsupported memory asset version: ${String(asset.version)}` };
    }
    if (!MEMORY_REPRESENTATIONS.includes(asset.representation)) {
      return { ok: false, error: `Unknown representation: ${String(asset.representation)}` };
    }

    const srcFft = Number(asset.fftSize);
    const srcSr = Number(asset.sampleRate);
    if (!Number.isInteger(srcFft) || srcFft < 64 || srcFft > 16384 || (srcFft & (srcFft - 1)) !== 0) {
      return { ok: false, error: `Invalid fftSize: ${String(asset.fftSize)}` };
    }
    if (!Number.isFinite(srcSr) || srcSr < 8000 || srcSr > 384000) {
      return { ok: false, error: `Invalid sampleRate: ${String(asset.sampleRate)}` };
    }

    const channels = asset.channels === undefined ? 1 : Number(asset.channels);
    if (channels !== 1 && channels !== 2) {
      return { ok: false, error: `Invalid channels: ${String(asset.channels)} (must be 1 or 2)` };
    }

    const expectedBins = (srcFft >> 1) + 1;
    if (expectedBins > MAX_IMPORT_BINS) {
      return { ok: false, error: `Memory asset exceeds maximum allowed bins (${MAX_IMPORT_BINS})` };
    }

    const srcCg = finiteOr(asset.coherentGain, 0.5);
    if (srcCg <= 0 || srcCg > 2.0) {
      return { ok: false, error: `Invalid coherentGain: ${String(asset.coherentGain)}` };
    }

    const maxAllowedMag = srcFft * MAX_IMPORT_MAG_FACTOR;
    const dataObj = asset.data && typeof asset.data === 'object' && !Array.isArray(asset.data) ? asset.data : null;
    const magArr = Array.isArray(asset.data) ? asset.data : dataObj ? dataObj.mag : null;
    if (!Array.isArray(magArr) || magArr.length !== expectedBins) {
      return { ok: false, error: `Expected magnitude array of length ${expectedBins}` };
    }

    const tmpSrcMag = new Float32Array(expectedBins);
    for (let k = 0; k < expectedBins; k++) {
      const v = magArr[k];
      if (!isFiniteFloat32(v) || v < 0 || v > maxAllowedMag) {
        return { ok: false, error: `Invalid magnitude at bin ${k}: ${String(v)}` };
      }
      tmpSrcMag[k] = v;
    }

    let tmpSrcMagR = null;
    if (channels === 2) {
      const magRArr = dataObj ? dataObj.magR : null;
      if (!Array.isArray(magRArr) || magRArr.length !== expectedBins) {
        return { ok: false, error: `Stereo asset requires magR array of length ${expectedBins}` };
      }
      tmpSrcMagR = new Float32Array(expectedBins);
      for (let k = 0; k < expectedBins; k++) {
        const v = magRArr[k];
        if (!isFiniteFloat32(v) || v < 0 || v > maxAllowedMag) {
          return { ok: false, error: `Invalid magR at bin ${k}: ${String(v)}` };
        }
        tmpSrcMagR[k] = v;
      }
    }

    // Validate phase & omegaInstant BEFORE any slot mutation
    const hasPhaseArr = Boolean(dataObj && dataObj.phase !== undefined);
    const hasPhaseRArr = Boolean(dataObj && dataObj.phaseR !== undefined);
    const hasOmegaArr = Boolean(dataObj && dataObj.omegaInstant !== undefined);
    const hasOmegaRArr = Boolean(dataObj && dataObj.omegaInstantR !== undefined);

    let tmpSrcPhase = null;
    let tmpSrcPhaseR = null;
    if (hasPhaseArr) {
      if (!Array.isArray(dataObj.phase) || dataObj.phase.length !== expectedBins) {
        return { ok: false, error: 'Invalid phase array length' };
      }
      tmpSrcPhase = new Float32Array(expectedBins);
      for (let k = 0; k < expectedBins; k++) {
        const v = dataObj.phase[k];
        if (!isFiniteFloat32(v)) {
          return { ok: false, error: `Non-finite phase at bin ${k}` };
        }
        tmpSrcPhase[k] = v;
      }
      if (channels === 2) {
        if (!hasPhaseRArr || !Array.isArray(dataObj.phaseR) || dataObj.phaseR.length !== expectedBins) {
          return { ok: false, error: 'Stereo phase-bearing asset requires phaseR array of matching length' };
        }
        tmpSrcPhaseR = new Float32Array(expectedBins);
        for (let k = 0; k < expectedBins; k++) {
          const v = dataObj.phaseR[k];
          if (!isFiniteFloat32(v)) {
            return { ok: false, error: `Non-finite phaseR at bin ${k}` };
          }
          tmpSrcPhaseR[k] = v;
        }
      }
    } else if (asset.representation === 'complex' || asset.representation === 'coherentFreeze') {
      return { ok: false, error: `Representation "${asset.representation}" requires a valid phase array` };
    }

    let tmpSrcOmega = null;
    let tmpSrcOmegaR = null;
    if (hasOmegaArr) {
      if (!Array.isArray(dataObj.omegaInstant) || dataObj.omegaInstant.length !== expectedBins) {
        return { ok: false, error: 'Invalid omegaInstant array length' };
      }
      tmpSrcOmega = new Float32Array(expectedBins);
      for (let k = 0; k < expectedBins; k++) {
        const v = dataObj.omegaInstant[k];
        if (!isFiniteFloat32(v) || Math.abs(v) > MAX_IMPORT_OMEGA) {
          return { ok: false, error: `Invalid omegaInstant at bin ${k}: ${String(v)}` };
        }
        tmpSrcOmega[k] = v;
      }
      if (channels === 2) {
        if (!hasOmegaRArr || !Array.isArray(dataObj.omegaInstantR) || dataObj.omegaInstantR.length !== expectedBins) {
          return { ok: false, error: 'Stereo coherentFreeze asset requires omegaInstantR array of matching length' };
        }
        tmpSrcOmegaR = new Float32Array(expectedBins);
        for (let k = 0; k < expectedBins; k++) {
          const v = dataObj.omegaInstantR[k];
          if (!isFiniteFloat32(v) || Math.abs(v) > MAX_IMPORT_OMEGA) {
            return { ok: false, error: `Invalid omegaInstantR at bin ${k}: ${String(v)}` };
          }
          tmpSrcOmegaR[k] = v;
        }
      }
    } else if (asset.representation === 'coherentFreeze') {
      return { ok: false, error: 'Representation "coherentFreeze" requires a valid omegaInstant array' };
    }

    // 3. Prepare temporary converted representation for current STFT grid
    const overlapCompat = asset.overlap === undefined || Number(asset.overlap) === this.config.overlap;
    const windowCompat = asset.window === undefined || asset.window === this.config.windowType;
    const sameGrid =
      srcFft === this.config.fftSize &&
      srcSr === this.config.sampleRate &&
      overlapCompat &&
      windowCompat &&
      Math.abs(srcCg - this.config.coherentGain) < 1e-6;

    const dstBins = this.numBins;
    const outMag = new Float32Array(dstBins);
    const outMagR = new Float32Array(dstBins);
    const outPhase = new Float32Array(dstBins);
    const outPhaseR = new Float32Array(dstBins);
    const outOmega = new Float32Array(dstBins);
    const outOmegaR = new Float32Array(dstBins);

    if (sameGrid) {
      outMag.set(tmpSrcMag);
      outMagR.set(channels === 2 ? tmpSrcMagR : tmpSrcMag);
    } else {
      remapMagnitudeByFrequency(
        tmpSrcMag,
        srcFft,
        srcSr,
        srcCg,
        outMag,
        this.config.fftSize,
        this.config.sampleRate,
        this.config.coherentGain
      );
      if (channels === 2) {
        remapMagnitudeByFrequency(
          tmpSrcMagR,
          srcFft,
          srcSr,
          srcCg,
          outMagR,
          this.config.fftSize,
          this.config.sampleRate,
          this.config.coherentGain
        );
      } else {
        outMagR.set(outMag);
      }
    }

    let hasPhase = false;
    let hasOmega = false;
    let phaseInvalidated = false;

    if (tmpSrcPhase) {
      if (sameGrid) {
        outPhase.set(tmpSrcPhase);
        outPhaseR.set(channels === 2 ? tmpSrcPhaseR : tmpSrcPhase);
        hasPhase = true;
      } else {
        phaseInvalidated = true;
      }
    }

    if (tmpSrcOmega) {
      if (sameGrid && hasPhase) {
        outOmega.set(tmpSrcOmega);
        outOmegaR.set(channels === 2 ? tmpSrcOmegaR : tmpSrcOmega);
        hasOmega = true;
      } else {
        phaseInvalidated = true;
      }
    }

    // 4. Validate converted representation (strict F32 finiteness & spectral bounds)
    const dstMaxMag = this.config.fftSize * MAX_IMPORT_MAG_FACTOR;
    let peak = 0;
    for (let k = 0; k < dstBins; k++) {
      const mL = outMag[k];
      const mR = outMagR[k];
      if (!Number.isFinite(mL) || mL < 0 || mL > dstMaxMag || !Number.isFinite(mR) || mR < 0 || mR > dstMaxMag) {
        return { ok: false, error: `Converted magnitude out of Float32 bounds at bin ${k}` };
      }
      if (mL > peak) peak = mL;
      if (mR > peak) peak = mR;
      if (hasPhase && (!Number.isFinite(outPhase[k]) || !Number.isFinite(outPhaseR[k]))) {
        return { ok: false, error: `Converted phase non-finite at bin ${k}` };
      }
      if (hasOmega && (!Number.isFinite(outOmega[k]) || !Number.isFinite(outOmegaR[k]))) {
        return { ok: false, error: `Converted omegaInstant non-finite at bin ${k}` };
      }
    }

    // 5. Atomic commit (cannot fail from here onward)
    slot.mag.set(outMag);
    slot.magR.set(outMagR);
    slot.phase.set(outPhase);
    slot.phaseR.set(outPhaseR);
    slot.omegaInstant.set(outOmega);
    slot.omegaInstantR.set(outOmegaR);

    if (typeof asset.name === 'string' && asset.name.trim()) {
      slot.name = asset.name.trim().slice(0, 32);
    }
    slot.representation = phaseInvalidated ? 'magnitude' : asset.representation;
    slot.channels = channels;
    slot.hasPhase = hasPhase;
    slot.hasInstantFreq = hasOmega;
    slot.phaseInvalidatedByReconfig = phaseInvalidated;
    slot.isFactory = Boolean(options.isFactory);
    slot.origin = sameGrid
      ? null
      : {
          fftSize: srcFft,
          sampleRate: srcSr,
          coherentGain: srcCg,
          channels,
          mag: tmpSrcMag,
          magR: tmpSrcMagR,
        };
    slot.meta.fftSize = this.config.fftSize;
    slot.meta.sampleRate = this.config.sampleRate;
    slot.meta.overlap = this.config.overlap;
    slot.meta.windowType = this.config.windowType;
    slot.meta.coherentGain = this.config.coherentGain;
    slot.meta.normalization = asset.normalization || 'stft-raw';
    slot.silent = peak <= 1e-9;
    slot.occupied = true;
    slot.valid = true;
    slot.revision++;

    return { ok: true, error: null, slotId: slot.id, revision: slot.revision };
  }

  /**
   * Computes exact analytical memory accounting for the Memory Bank (M4/M5/M6.0 Sec 11).
   * Explicitly accounts for `slot.origin` preserved grid snapshots alongside adapted buffers,
   * capture scratch, occupied data, and specialized export estimate.
   */
  estimateMemoryUsage() {
    const K = this.numBins;
    // Per slot adapted buffers: mag, magR, phase, phaseR, omegaInstant, omegaInstantR + envBands, envBandsR
    const perSlotAllocatedBytes = 6 * K * F32 + 2 * MAX_ENV_BANDS * F32;
    const allSlotsAllocatedBytes = this.slotCount * perSlotAllocatedBytes;
    const adaptedSlotsAllocatedBytes = allSlotsAllocatedBytes;
    // Capture scratch: 11 * K F32 + 2 * MAX_ENV_BANDS F32
    const captureScratchBytes = 11 * K * F32 + 2 * MAX_ENV_BANDS * F32;
    const envTableBytes = K * (F32 + I32) + MAX_ENV_BANDS * I32;

    let occupiedSlots = 0;
    let occupiedDataBytes = 0;
    let originSlotCount = 0;
    let originAssetsBytes = 0;

    for (let i = 0; i < this.slots.length; i++) {
      const s = this.slots[i];
      if (s.origin) {
        originSlotCount++;
        if (s.origin.mag && ArrayBuffer.isView(s.origin.mag)) {
          originAssetsBytes += s.origin.mag.byteLength;
        }
        if (s.origin.magR && ArrayBuffer.isView(s.origin.magR)) {
          originAssetsBytes += s.origin.magR.byteLength;
        }
        if (s.origin.envBands && ArrayBuffer.isView(s.origin.envBands)) {
          originAssetsBytes += s.origin.envBands.byteLength;
        }
        if (s.origin.envBandsR && ArrayBuffer.isView(s.origin.envBandsR)) {
          originAssetsBytes += s.origin.envBandsR.byteLength;
        }
      }
      if (!s.occupied) continue;
      occupiedSlots++;
      const chMul = s.channels === 2 ? 2 : 1;
      if (s.representation === 'envelope') {
        occupiedDataBytes += chMul * MAX_ENV_BANDS * F32;
      } else if (s.representation === 'magnitude') {
        occupiedDataBytes += chMul * K * F32;
      } else if (s.representation === 'complex') {
        occupiedDataBytes += 2 * chMul * K * F32;
      } else if (s.representation === 'coherentFreeze') {
        occupiedDataBytes += 3 * chMul * K * F32;
      }
    }

    const totalAllocatedBytes =
      adaptedSlotsAllocatedBytes + originAssetsBytes + captureScratchBytes + envTableBytes;
    const specializedEstimateBytes = occupiedDataBytes;

    return {
      slotCount: this.slotCount,
      occupiedSlots,
      originSlotCount,
      numBins: K,
      perSlotAllocatedBytes,
      allSlotsAllocatedBytes,
      adaptedSlotsAllocatedBytes,
      originAssetsBytes,
      captureScratchBytes,
      envTableBytes,
      totalAllocatedBytes,
      occupiedDataBytes,
      specializedEstimateBytes,
    };
  }

  getSlotSummary(slotId) {
    const s = this.getSlot(slotId);
    if (!s) return null;
    return {
      id: s.id,
      name: s.name,
      occupied: s.occupied,
      valid: s.valid,
      silent: s.silent,
      isFactory: s.isFactory,
      revision: s.revision,
      representation: s.representation,
      channels: s.channels,
      hasPhase: s.hasPhase,
      hasInstantFreq: s.hasInstantFreq,
      phaseInvalidatedByReconfig: s.phaseInvalidatedByReconfig,
      capturePoint: s.capturePoint,
      captureMode: s.captureMode,
      channelMode: s.channelMode,
      fftSize: s.meta.fftSize,
      sampleRate: s.meta.sampleRate,
    };
  }

  getBankSummary() {
    return {
      slotCount: this.slotCount,
      captureActive: this.captureJob.active,
      captureProgress: this.captureJob.progress,
      captureSlotId: this.captureJob.slotIndex >= 0 ? this.slots[this.captureJob.slotIndex].id : null,
      slots: this.slots.map((s) => this.getSlotSummary(s.id)),
      memory: this.estimateMemoryUsage(),
    };
  }
}
