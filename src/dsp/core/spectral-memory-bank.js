/**
 * Shared Spectral Memory Bank Infrastructure (M4 Part B & C)
 *
 * Pre-allocated, zero-hot-path-allocation shared spectral memory service holding
 * configurable slots (default 8: M1..M8) with:
 * - Representations: 'magnitude', 'envelope', 'complex', 'coherentFreeze'
 * - Capture points: 'inputA', 'inputB', 'output' (atomic commit on frame boundary)
 * - Channel modes: 'left', 'right', 'stereoMagMean', 'stereoEnergyMean', 'stereoIndependent'
 * - Capture modes: 'instant', 'avgMag', 'avgPower', 'peak' (100 ms .. 5 s)
 * - Versioned JSON Asset Export/Import ('fftpg.spectral-memory' v1)
 * - Safe STFT reconfiguration handling (physical frequency remapping for mag/envelope;
 *   safe invalidation + magnitude preservation for complex/coherentFreeze)
 *
 * Pure ES module, zero DOM/Web Audio/Node dependencies.
 * Prepared for future C/C++ embedded export (Flash const assets or RAM mutable slots).
 */

import { TWO_PI, clamp, wrapPhase } from './math.js';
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

function createEmptySlot(index, numBins) {
  const id = makeSlotId(index);
  return {
    id,
    index,
    name: `Memory ${index + 1}`,
    occupied: false,
    valid: false,
    silent: true,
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
    // Pre-allocated typed arrays (zero hot-path heap allocation)
    mag: new Float32Array(numBins),
    magR: new Float32Array(numBins),
    phase: new Float32Array(numBins),
    omegaInstant: new Float32Array(numBins),
    envBands: new Float32Array(MAX_ENV_BANDS),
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
  const srcNorm = srcFft * (srcCg || 0.5);
  const dstNorm = dstFft * (dstCg || 0.5);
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
    this.slotCount = clamp(Math.round(options.slotCount || DEFAULT_MEMORY_SLOT_COUNT), 1, 16);
    this.config = {
      sampleRate: config.sampleRate || 48000,
      fftSize: config.fftSize || 2048,
      overlap: config.overlap || 4,
      windowType: config.windowType || 'hann',
      coherentGain: config.coherentGain || 0.5,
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
      prevPhase: new Float32Array(this.numBins),
      accumOmega: new Float32Array(this.numBins),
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
    const representation = MEMORY_REPRESENTATIONS.includes(options.representation)
      ? options.representation
      : 'magnitude';
    const channelMode = MEMORY_CHANNEL_MODES.includes(options.channelMode)
      ? options.channelMode
      : 'stereoEnergyMean';
    const durationSec = clamp(Number(options.durationSec) || 0.5, 0.1, 5.0);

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
    sc.prevPhase.fill(0);
    sc.accumOmega.fill(0);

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
    if (point === 'inputB') {
      if (!frame.sidechain || !frame.sidechain.valid) return false;
      srcMagL = frame.sidechain.mag;
      srcMagR = frame.sidechain.mag;
      srcPhaseL = frame.sidechain.phase;
    } else {
      srcMagL = frame.magL;
      srcMagR = frame.magR;
      srcPhaseL = frame.phaseL;
    }

    const numBins = this.numBins;
    const sc = this.captureScratch;
    const mode = job.captureMode;
    const chMode = job.channelMode;
    const isStereoIndep = chMode === 'stereoIndependent' && point !== 'inputB';
    const isFirst = job.collectedFrames === 0;

    for (let k = 0; k < numBins; k++) {
      let mL;
      let mR = 0;
      if (chMode === 'left' || point === 'inputB') {
        mL = srcMagL[k];
      } else if (chMode === 'right') {
        mL = srcMagR[k];
      } else if (chMode === 'stereoMagMean') {
        mL = 0.5 * (srcMagL[k] + srcMagR[k]);
      } else if (isStereoIndep) {
        mL = srcMagL[k];
        mR = srcMagR[k];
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

      if (job.representation === 'complex' || job.representation === 'coherentFreeze') {
        const pCurr = srcPhaseL[k];
        sc.accumPhase[k] = pCurr;
        if (job.representation === 'coherentFreeze') {
          if (job.hasPrevPhase) {
            const expectedAdvance = (TWO_PI * k * this.hopSize) / this.config.fftSize;
            const delta = wrapPhase(pCurr - sc.prevPhase[k] - expectedAdvance);
            const omegaInst = (expectedAdvance + delta) / this.hopSize;
            sc.accumOmega[k] = omegaInst;
          }
          sc.prevPhase[k] = pCurr;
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
      slot.magR.set(sc.envRaw);
      slot.envBands.set(sc.bandScratchA);
      slot.hasPhase = false;
      slot.hasInstantFreq = false;
    } else if (job.representation === 'complex') {
      slot.phase.set(sc.accumPhase);
      slot.phase[0] = Math.cos(slot.phase[0]) < 0 ? Math.PI : 0;
      slot.phase[numBins - 1] = Math.cos(slot.phase[numBins - 1]) < 0 ? Math.PI : 0;
      slot.hasPhase = true;
      slot.hasInstantFreq = false;
    } else if (job.representation === 'coherentFreeze') {
      slot.phase.set(sc.accumPhase);
      slot.omegaInstant.set(sc.accumOmega);
      slot.phase[0] = Math.cos(slot.phase[0]) < 0 ? Math.PI : 0;
      slot.phase[numBins - 1] = Math.cos(slot.phase[numBins - 1]) < 0 ? Math.PI : 0;
      slot.omegaInstant[0] = 0;
      slot.omegaInstant[numBins - 1] = 0;
      slot.hasPhase = true;
      slot.hasInstantFreq = true;
    } else {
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
    slot.hasPhase = false;
    slot.hasInstantFreq = false;
    slot.phaseInvalidatedByReconfig = false;
    slot.mag.fill(0);
    slot.magR.fill(0);
    slot.phase.fill(0);
    slot.omegaInstant.fill(0);
    slot.envBands.fill(0);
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
    dst.omegaInstant.set(src.omegaInstant);
    dst.envBands.set(src.envBands);
    dst.representation = src.representation;
    dst.channels = src.channels;
    dst.hasPhase = src.hasPhase;
    dst.hasInstantFreq = src.hasInstantFreq;
    dst.phaseInvalidatedByReconfig = src.phaseInvalidatedByReconfig;
    dst.capturePoint = src.capturePoint;
    dst.captureMode = src.captureMode;
    dst.channelMode = src.channelMode;
    dst.meta = { ...src.meta };
    dst.silent = src.silent;
    dst.occupied = src.occupied;
    dst.valid = src.valid;
    dst.revision++;
    return true;
  }

  /**
   * Reconfigures buffers when STFT fftSize / sampleRate / windowType changes (M4 Sec 44).
   * - Magnitude & Envelope: physically frequency-remapped to new bin grid.
   * - Complex & CoherentFreeze: phase/omega safely invalidated, magnitude preserved.
   */
  reconfigure(newConfig) {
    const prevFft = this.config.fftSize;
    const prevSr = this.config.sampleRate;
    const prevCg = this.config.coherentGain;

    const nextFft = newConfig.fftSize || prevFft;
    const nextSr = newConfig.sampleRate || prevSr;
    const nextOverlap = newConfig.overlap || this.config.overlap;
    const nextWin = newConfig.windowType || this.config.windowType;
    const nextCg = newConfig.coherentGain || prevCg;
    const nextBins = (nextFft >> 1) + 1;

    const stftChanged =
      nextFft !== prevFft ||
      nextSr !== prevSr ||
      nextWin !== this.config.windowType ||
      nextOverlap !== this.config.overlap;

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
      prevPhase: new Float32Array(nextBins),
      accumOmega: new Float32Array(nextBins),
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
      const newOmega = new Float32Array(nextBins);

      if (slot.occupied && slot.valid) {
        const srcFft = slot.meta.fftSize || prevFft;
        const srcSr = slot.meta.sampleRate || prevSr;
        const srcCg = slot.meta.coherentGain || prevCg;

        remapMagnitudeByFrequency(oldMag, srcFft, srcSr, srcCg, newMag, nextFft, nextSr, nextCg);
        if (slot.channels === 2) {
          remapMagnitudeByFrequency(oldMagR, srcFft, srcSr, srcCg, newMagR, nextFft, nextSr, nextCg);
        } else {
          newMagR.set(newMag);
        }

        if (stftChanged && (slot.hasPhase || slot.hasInstantFreq)) {
          // Safe policy: never naively interpolate phase angles across incompatible STFT grids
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
      slot.omegaInstant = newOmega;
    }
  }

  /**
   * Exports a slot as a validated versioned JSON-serializable Memory Asset (M4 Sec 45).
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
    }
    if (slot.hasInstantFreq) {
      data.omegaInstant = Array.from(slot.omegaInstant, (v) => Number(v.toFixed(6)));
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
   * Strictly validates and imports a versioned Memory Asset into `slotId` (M4 Sec 45).
   * Rejects malformed, non-finite, negative-magnitude, unknown-version, or oversized payloads.
   */
  importAssetToSlot(slotId, assetOrJson) {
    const slot = this.getSlot(slotId);
    if (!slot) return { ok: false, error: `Unknown slot: ${String(slotId)}` };

    let asset = assetOrJson;
    if (typeof assetOrJson === 'string') {
      try {
        asset = JSON.parse(assetOrJson);
      } catch {
        return { ok: false, error: 'Invalid JSON syntax in spectral memory asset' };
      }
    }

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

    const expectedBins = (srcFft >> 1) + 1;
    if (expectedBins > MAX_IMPORT_BINS) {
      return { ok: false, error: `Memory asset exceeds maximum allowed bins (${MAX_IMPORT_BINS})` };
    }

    const magArr = Array.isArray(asset.data) ? asset.data : asset.data && asset.data.mag;
    if (!Array.isArray(magArr) || magArr.length !== expectedBins) {
      return { ok: false, error: `Expected magnitude array of length ${expectedBins}` };
    }

    const tmpMag = new Float32Array(expectedBins);
    let peak = 0;
    for (let k = 0; k < expectedBins; k++) {
      const v = magArr[k];
      if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
        return { ok: false, error: `Invalid magnitude at bin ${k}: ${String(v)}` };
      }
      tmpMag[k] = v;
      if (v > peak) peak = v;
    }

    const srcCg = Number.isFinite(Number(asset.coherentGain)) && Number(asset.coherentGain) > 0
      ? Number(asset.coherentGain)
      : 0.5;
    const sameGrid = srcFft === this.config.fftSize && srcSr === this.config.sampleRate;

    if (sameGrid) {
      slot.mag.set(tmpMag);
    } else {
      remapMagnitudeByFrequency(
        tmpMag,
        srcFft,
        srcSr,
        srcCg,
        slot.mag,
        this.config.fftSize,
        this.config.sampleRate,
        this.config.coherentGain
      );
    }
    slot.magR.set(slot.mag);

    let hasPhase = false;
    let hasOmega = false;
    let phaseInvalidated = false;

    if (asset.data && Array.isArray(asset.data.phase)) {
      if (asset.data.phase.length !== expectedBins) {
        return { ok: false, error: `Invalid phase array length` };
      }
      for (let k = 0; k < expectedBins; k++) {
        if (typeof asset.data.phase[k] !== 'number' || !Number.isFinite(asset.data.phase[k])) {
          return { ok: false, error: `Non-finite phase at bin ${k}` };
        }
      }
      if (sameGrid) {
        slot.phase.set(asset.data.phase);
        hasPhase = true;
      } else {
        phaseInvalidated = true;
      }
    }

    if (asset.data && Array.isArray(asset.data.omegaInstant) && sameGrid && hasPhase) {
      if (asset.data.omegaInstant.length !== expectedBins) {
        return { ok: false, error: `Invalid omegaInstant array length` };
      }
      for (let k = 0; k < expectedBins; k++) {
        if (typeof asset.data.omegaInstant[k] !== 'number' || !Number.isFinite(asset.data.omegaInstant[k])) {
          return { ok: false, error: `Non-finite omegaInstant at bin ${k}` };
        }
      }
      slot.omegaInstant.set(asset.data.omegaInstant);
      hasOmega = true;
    }

    if (typeof asset.name === 'string' && asset.name.trim()) {
      slot.name = asset.name.trim().slice(0, 32);
    }
    slot.representation = phaseInvalidated ? 'magnitude' : asset.representation;
    slot.channels = asset.channels === 2 ? 2 : 1;
    slot.hasPhase = hasPhase;
    slot.hasInstantFreq = hasOmega;
    slot.phaseInvalidatedByReconfig = phaseInvalidated;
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
   * Computes exact analytical memory accounting for the Memory Bank (M4 Sec 47–49).
   */
  estimateMemoryUsage() {
    const K = this.numBins;
    const perSlotAllocatedBytes = 4 * K * F32 + MAX_ENV_BANDS * F32; // mag, magR, phase, omegaInstant, envBands
    const allSlotsAllocatedBytes = this.slotCount * perSlotAllocatedBytes;
    const captureScratchBytes = 6 * K * F32 + 2 * MAX_ENV_BANDS * F32;
    const envTableBytes = K * (F32 + I32) + MAX_ENV_BANDS * I32;
    const totalAllocatedBytes = allSlotsAllocatedBytes + captureScratchBytes + envTableBytes;

    let occupiedSlots = 0;
    let occupiedDataBytes = 0;
    for (let i = 0; i < this.slots.length; i++) {
      const s = this.slots[i];
      if (!s.occupied) continue;
      occupiedSlots++;
      const chMul = s.channels === 2 ? 2 : 1;
      if (s.representation === 'envelope') {
        occupiedDataBytes += MAX_ENV_BANDS * F32;
      } else if (s.representation === 'magnitude') {
        occupiedDataBytes += chMul * K * F32;
      } else if (s.representation === 'complex') {
        occupiedDataBytes += (chMul + 1) * K * F32;
      } else if (s.representation === 'coherentFreeze') {
        occupiedDataBytes += (chMul + 2) * K * F32;
      }
    }

    return {
      slotCount: this.slotCount,
      occupiedSlots,
      numBins: K,
      perSlotAllocatedBytes,
      allSlotsAllocatedBytes,
      captureScratchBytes,
      envTableBytes,
      totalAllocatedBytes,
      occupiedDataBytes,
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
      revision: s.revision,
      representation: s.representation,
      channels: s.channels,
      hasPhase: s.hasPhase,
      hasInstantFreq: s.hasInstantFreq,
      phaseInvalidatedByReconfig: s.phaseInvalidatedByReconfig,
      capturePoint: s.capturePoint,
      captureMode: s.captureMode,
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
