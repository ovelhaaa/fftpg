/**
 * Shared Spectral Timeline Storage Infrastructure (M7 Part B)
 *
 * Pre-allocated circular STFT-frame ring storage for temporal spectral algorithms
 * (Spectral Granulator, Spectral Looper, and future Timeline consumers).
 *
 * Distinct from SpectralMemoryBank:
 * - Memory Bank stores stationary snapshots, envelopes, and spectral signatures (M1..M8).
 * - Spectral Timeline stores time-indexed sequences of STFT frames with:
 *   - O(K) ring writes without copying history on wrap
 *   - Monotonic 64-bit-safe sequence numbering (`slotSeq`) to detect overwrites & underruns
 *   - Explicit representations: 'magnitude', 'complex', 'magPhaseIf'
 *   - Fractional reading with circular phase interpolation (never naive angle lerp)
 *   - Zero hot-path allocations in write/read methods
 *   - Explicit geometry compatibility & atomic asset import/export
 *
 * Pure ES module, zero DOM/Web Audio/Node dependencies.
 */

import { TWO_PI, clamp, wrapPhase, finiteOr, isFiniteFloat32 } from './math.js';

const F32 = Float32Array.BYTES_PER_ELEMENT;
const F64 = Float64Array.BYTES_PER_ELEMENT;

export const TIMELINE_REPRESENTATIONS = Object.freeze([
  'magnitude',
  'complex',
  'magPhaseIf',
]);

export const TIMELINE_CAPACITY_PROFILES = Object.freeze(['compact', 'standard', 'extended']);

export const TIMELINE_READ_OK = 0;
export const TIMELINE_READ_UNDERRUN = 1;
export const TIMELINE_READ_OVERWRITTEN = 2;
export const TIMELINE_READ_INVALID = 3;

export const TIMELINE_ASSET_SCHEMA = 'fftpg.spectral-timeline';
export const TIMELINE_ASSET_VERSION = 1;
export const MAX_TIMELINE_ASSET_FRAMES = 4096;
export const MAX_TIMELINE_ASSET_BINS = 4097;
export const MAX_TIMELINE_ASSET_BYTES = 32 * 1024 * 1024;

export function normalizeTimelineRepresentation(rep) {
  return TIMELINE_REPRESENTATIONS.includes(rep) ? rep : 'magPhaseIf';
}

export function computeTimelineMaxFrames(sampleRate, hopSize, durationSec, minFrames = 8, maxFramesCap = 8192) {
  const sr = Number.isFinite(sampleRate) && sampleRate >= 8000 ? sampleRate : 48000;
  const hop = Number.isFinite(hopSize) && hopSize >= 1 ? hopSize : 512;
  const dur = clamp(finiteOr(durationSec, 2.0), 0.05, 30.0);
  return clamp(Math.ceil((dur * sr) / hop), minFrames, maxFramesCap);
}

export function getTimelineBytesPerFrame(numBins, representation = 'magPhaseIf', channels = 2) {
  const ch = channels === 2 ? 2 : 1;
  const rep = normalizeTimelineRepresentation(representation);
  const planesPerChannel = rep === 'magnitude' ? 1 : rep === 'complex' ? 2 : 3;
  return ch * planesPerChannel * numBins * F32;
}

export class SpectralTimeline {
  /**
   * @param {object} config
   */
  constructor(config = {}) {
    this.fftSize = Number.isFinite(config.fftSize) && config.fftSize >= 64 ? config.fftSize : 2048;
    this.overlap = Number.isFinite(config.overlap) && config.overlap >= 1 ? config.overlap : 4;
    this.hopSize = this.fftSize / this.overlap;
    this.sampleRate = Number.isFinite(config.sampleRate) && config.sampleRate >= 8000 ? config.sampleRate : 48000;
    this.windowType = typeof config.windowType === 'string' ? config.windowType : 'hann';
    this.numBins = (this.fftSize >> 1) + 1;

    this.representation = normalizeTimelineRepresentation(config.representation);
    this.channels = config.channels === 2 ? 2 : 1;
    this.captureOrigin = typeof config.captureOrigin === 'string' ? config.captureOrigin : 'moduleInput';

    const requestedFrames = Number.isFinite(config.maxFrames) && config.maxFrames >= 2
      ? Math.round(config.maxFrames)
      : computeTimelineMaxFrames(
          this.sampleRate,
          this.hopSize,
          Number.isFinite(config.durationSec) ? config.durationSec : 2.0
        );
    this.maxFrames = clamp(requestedFrames, 2, 16384);

    this.validFrames = 0;
    this.writePos = 0;
    this.frameSeq = 0; // total frames written (next written frame receives seq = frameSeq)
    this.revision = 0;
    this.valid = true;

    // Pre-allocated sequence epoch table (Float64 holds exact integers up to 2^53 - 1)
    this.slotSeq = new Float64Array(this.maxFrames);
    this.slotSeq.fill(-1);

    const totalPlaneBins = this.maxFrames * this.numBins;

    if (this.representation === 'complex') {
      this.magL = null;
      this.magR = null;
      this.phaseL = null;
      this.phaseR = null;
      this.ifL = null;
      this.ifR = null;
      this.reL = new Float32Array(totalPlaneBins);
      this.imL = new Float32Array(totalPlaneBins);
      this.reR = this.channels === 2 ? new Float32Array(totalPlaneBins) : null;
      this.imR = this.channels === 2 ? new Float32Array(totalPlaneBins) : null;
      this.prevPhaseL = null;
      this.prevPhaseR = null;
      this.hasPrevPhase = false;
    } else {
      this.reL = null;
      this.imL = null;
      this.reR = null;
      this.imR = null;
      this.magL = new Float32Array(totalPlaneBins);
      this.magR = this.channels === 2 ? new Float32Array(totalPlaneBins) : null;
      if (this.representation === 'magPhaseIf') {
        this.phaseL = new Float32Array(totalPlaneBins);
        this.ifL = new Float32Array(totalPlaneBins);
        this.phaseR = this.channels === 2 ? new Float32Array(totalPlaneBins) : null;
        this.ifR = this.channels === 2 ? new Float32Array(totalPlaneBins) : null;
        this.prevPhaseL = new Float32Array(this.numBins);
        this.prevPhaseR = this.channels === 2 ? new Float32Array(this.numBins) : null;
        this.hasPrevPhase = false;
      } else {
        this.phaseL = null;
        this.phaseR = null;
        this.ifL = null;
        this.ifR = null;
        this.prevPhaseL = null;
        this.prevPhaseR = null;
        this.hasPrevPhase = false;
      }
    }

    // Pre-allocated read/interpolation scratch (zero hot-path allocation)
    this._tmpMagL0 = new Float32Array(this.numBins);
    this._tmpMagL1 = new Float32Array(this.numBins);
    this._tmpPhaseL0 = new Float32Array(this.numBins);
    this._tmpPhaseL1 = new Float32Array(this.numBins);
    this._tmpIfL0 = new Float32Array(this.numBins);
    this._tmpIfL1 = new Float32Array(this.numBins);
    this._tmpMagR0 = this.channels === 2 ? new Float32Array(this.numBins) : null;
    this._tmpMagR1 = this.channels === 2 ? new Float32Array(this.numBins) : null;
    this._tmpPhaseR0 = this.channels === 2 ? new Float32Array(this.numBins) : null;
    this._tmpPhaseR1 = this.channels === 2 ? new Float32Array(this.numBins) : null;
    this._tmpIfR0 = this.channels === 2 ? new Float32Array(this.numBins) : null;
    this._tmpIfR1 = this.channels === 2 ? new Float32Array(this.numBins) : null;
  }

  get bytesPerFrame() {
    return getTimelineBytesPerFrame(this.numBins, this.representation, this.channels);
  }

  get allocatedBytes() {
    return SpectralTimeline.estimateBytes({
      fftSize: this.fftSize,
      overlap: this.overlap,
      sampleRate: this.sampleRate,
      maxFrames: this.maxFrames,
      representation: this.representation,
      channels: this.channels,
    }).totalBytes;
  }

  get occupiedBytes() {
    return this.validFrames * this.bytesPerFrame;
  }

  get effectiveDurationSec() {
    return (this.maxFrames * this.hopSize) / this.sampleRate;
  }

  get validDurationSec() {
    return (this.validFrames * this.hopSize) / this.sampleRate;
  }

  isGeometryCompatible(config) {
    if (!config || typeof config !== 'object') return false;
    const win = config.windowType !== undefined ? config.windowType : this.windowType;
    const hop = config.hopSize !== undefined
      ? config.hopSize
      : config.overlap
        ? (config.fftSize || this.fftSize) / config.overlap
        : this.hopSize;
    return (
      config.fftSize === this.fftSize &&
      hop === this.hopSize &&
      config.sampleRate === this.sampleRate &&
      win === this.windowType
    );
  }

  clear() {
    this.validFrames = 0;
    this.writePos = this.frameSeq % this.maxFrames;
    this.slotSeq.fill(-1);
    this.hasPrevPhase = false;
    this.valid = true;
    this.revision++;
    if (this.magL) this.magL.fill(0);
    if (this.magR) this.magR.fill(0);
    if (this.phaseL) this.phaseL.fill(0);
    if (this.phaseR) this.phaseR.fill(0);
    if (this.ifL) this.ifL.fill(0);
    if (this.ifR) this.ifR.fill(0);
    if (this.reL) this.reL.fill(0);
    if (this.imL) this.imL.fill(0);
    if (this.reR) this.reR.fill(0);
    if (this.imR) this.imR.fill(0);
    if (this.prevPhaseL) this.prevPhaseL.fill(0);
    if (this.prevPhaseR) this.prevPhaseR.fill(0);
  }

  invalidate() {
    this.valid = false;
    this.validFrames = 0;
    this.writePos = this.frameSeq % this.maxFrames;
    this.slotSeq.fill(-1);
    this.hasPrevPhase = false;
    this.revision++;
  }

  getOldestSeq() {
    if (!this.valid || this.validFrames <= 0) return -1;
    return this.frameSeq - this.validFrames;
  }

  getLatestSeq() {
    if (!this.valid || this.validFrames <= 0) return -1;
    return this.frameSeq - 1;
  }

  isSeqValid(seq) {
    if (!this.valid || this.validFrames <= 0 || !Number.isFinite(seq)) return false;
    const idxSeq = Math.floor(seq);
    if (idxSeq < 0 || idxSeq >= this.frameSeq) return false;
    if (idxSeq < this.frameSeq - this.validFrames) return false;
    const slot = idxSeq % this.maxFrames;
    return this.slotSeq[slot] === idxSeq;
  }

  /**
   * Appends one STFT frame from polar (mag/phase) arrays.
   * Zero heap allocations. Returns the logical sequence number assigned to this frame.
   * @param {Float32Array} magL
   * @param {Float32Array} phaseL
   * @param {Float32Array|null} [magR=null]
   * @param {Float32Array|null} [phaseR=null]
   * @param {Float32Array|null} [expectedOmega=null]
   */
  writeFramePolar(magL, phaseL, magR = null, phaseR = null, expectedOmega = null) {
    const K = this.numBins;
    const slot = this.writePos;
    const base = slot * K;
    const seq = this.frameSeq;
    const isStereo = this.channels === 2;
    const srcMagR = isStereo ? (magR || magL) : null;
    const srcPhaseR = isStereo ? (phaseR || phaseL) : null;

    if (this.representation === 'magnitude') {
      const dstL = this.magL;
      const dstR = this.magR;
      for (let k = 0; k < K; k++) {
        dstL[base + k] = magL[k];
        if (isStereo) dstR[base + k] = srcMagR[k];
      }
    } else if (this.representation === 'complex') {
      const reL = this.reL;
      const imL = this.imL;
      const reR = this.reR;
      const imR = this.imR;
      for (let k = 0; k < K; k++) {
        const mL = magL[k];
        const pL = phaseL ? phaseL[k] : 0;
        reL[base + k] = mL * Math.cos(pL);
        imL[base + k] = mL * Math.sin(pL);
        if (isStereo) {
          const mR = srcMagR[k];
          const pR = srcPhaseR ? srcPhaseR[k] : 0;
          reR[base + k] = mR * Math.cos(pR);
          imR[base + k] = mR * Math.sin(pR);
        }
      }
    } else {
      // 'magPhaseIf'
      const dstMagL = this.magL;
      const dstPhL = this.phaseL;
      const dstIfL = this.ifL;
      const prevL = this.prevPhaseL;
      const dstMagR = this.magR;
      const dstPhR = this.phaseR;
      const dstIfR = this.ifR;
      const prevR = this.prevPhaseR;
      const hasPrev = this.hasPrevPhase;
      const twoPiHopOverN = (TWO_PI * this.hopSize) / this.fftSize;

      for (let k = 0; k < K; k++) {
        const idx = base + k;
        dstMagL[idx] = magL[k];
        const pL = phaseL ? phaseL[k] : 0;
        dstPhL[idx] = pL;
        const nom = expectedOmega ? expectedOmega[k] : k * twoPiHopOverN;
        if (!hasPrev) {
          dstIfL[idx] = nom;
        } else {
          dstIfL[idx] = nom + wrapPhase(pL - prevL[k] - nom);
        }
        prevL[k] = pL;

        if (isStereo) {
          dstMagR[idx] = srcMagR[k];
          const pR = srcPhaseR ? srcPhaseR[k] : 0;
          dstPhR[idx] = pR;
          if (!hasPrev) {
            dstIfR[idx] = nom;
          } else {
            dstIfR[idx] = nom + wrapPhase(pR - prevR[k] - nom);
          }
          prevR[k] = pR;
        }
      }
      this.hasPrevPhase = true;
    }

    this.slotSeq[slot] = seq;
    this.writePos = (slot + 1) % this.maxFrames;
    this.frameSeq = seq + 1;
    if (this.validFrames < this.maxFrames) {
      this.validFrames++;
    }
    this.valid = true;
    this.revision++;
    return seq;
  }

  /**
   * Appends one STFT frame from Cartesian (re/im) arrays.
   * Zero heap allocations. Returns the logical sequence number assigned to this frame.
   */
  writeFrameComplex(reL, imL, reR = null, imR = null, expectedOmega = null) {
    const K = this.numBins;
    const slot = this.writePos;
    const base = slot * K;
    const seq = this.frameSeq;
    const isStereo = this.channels === 2;
    const srcReR = isStereo ? (reR || reL) : null;
    const srcImR = isStereo ? (imR || imL) : null;

    if (this.representation === 'complex') {
      const dstReL = this.reL;
      const dstImL = this.imL;
      const dstReR = this.reR;
      const dstImR = this.imR;
      for (let k = 0; k < K; k++) {
        dstReL[base + k] = reL[k];
        dstImL[base + k] = imL[k];
        if (isStereo) {
          dstReR[base + k] = srcReR[k];
          dstImR[base + k] = srcImR[k];
        }
      }
    } else if (this.representation === 'magnitude') {
      const dstMagL = this.magL;
      const dstMagR = this.magR;
      for (let k = 0; k < K; k++) {
        dstMagL[base + k] = Math.hypot(reL[k], imL[k]);
        if (isStereo) dstMagR[base + k] = Math.hypot(srcReR[k], srcImR[k]);
      }
    } else {
      const dstMagL = this.magL;
      const dstPhL = this.phaseL;
      const dstIfL = this.ifL;
      const prevL = this.prevPhaseL;
      const dstMagR = this.magR;
      const dstPhR = this.phaseR;
      const dstIfR = this.ifR;
      const prevR = this.prevPhaseR;
      const hasPrev = this.hasPrevPhase;
      const twoPiHopOverN = (TWO_PI * this.hopSize) / this.fftSize;

      for (let k = 0; k < K; k++) {
        const idx = base + k;
        const mL = Math.hypot(reL[k], imL[k]);
        const pL = mL > 1e-12 ? Math.atan2(imL[k], reL[k]) : 0;
        dstMagL[idx] = mL;
        dstPhL[idx] = pL;
        const nom = expectedOmega ? expectedOmega[k] : k * twoPiHopOverN;
        dstIfL[idx] = hasPrev ? nom + wrapPhase(pL - prevL[k] - nom) : nom;
        prevL[k] = pL;

        if (isStereo) {
          const mR = Math.hypot(srcReR[k], srcImR[k]);
          const pR = mR > 1e-12 ? Math.atan2(srcImR[k], srcReR[k]) : 0;
          dstMagR[idx] = mR;
          dstPhR[idx] = pR;
          dstIfR[idx] = hasPrev ? nom + wrapPhase(pR - prevR[k] - nom) : nom;
          prevR[k] = pR;
        }
      }
      this.hasPrevPhase = true;
    }

    this.slotSeq[slot] = seq;
    this.writePos = (slot + 1) % this.maxFrames;
    this.frameSeq = seq + 1;
    if (this.validFrames < this.maxFrames) {
      this.validFrames++;
    }
    this.valid = true;
    this.revision++;
    return seq;
  }

  /**
   * Reads a single integer logical sequence frame into caller polar/IF buffers.
   * Strictly zero allocations. Returns TIMELINE_READ_*.
   * @param {number} seq
   * @param {Float32Array} outMagL
   * @param {Float32Array|null} [outPhaseL=null]
   * @param {Float32Array|null} [outMagR=null]
   * @param {Float32Array|null} [outPhaseR=null]
   * @param {Float32Array|null} [outIfL=null]
   * @param {Float32Array|null} [outIfR=null]
   */
  readFrameBySeq(seq, outMagL, outPhaseL = null, outMagR = null, outPhaseR = null, outIfL = null, outIfR = null) {
    if (!this.valid || !Number.isFinite(seq)) return TIMELINE_READ_INVALID;
    if (this.validFrames <= 0) return TIMELINE_READ_UNDERRUN;
    const idxSeq = Math.round(seq);
    if (idxSeq < this.frameSeq - this.validFrames) return TIMELINE_READ_OVERWRITTEN;
    if (idxSeq < 0 || idxSeq >= this.frameSeq) return TIMELINE_READ_UNDERRUN;

    const slot = idxSeq % this.maxFrames;
    if (this.slotSeq[slot] !== idxSeq) return TIMELINE_READ_OVERWRITTEN;

    const K = this.numBins;
    const base = slot * K;
    const isStereo = this.channels === 2;
    const wantR = Boolean(outMagR);

    if (this.representation === 'magnitude') {
      const mL = this.magL;
      const mR = this.magR;
      for (let k = 0; k < K; k++) {
        outMagL[k] = mL[base + k];
        if (outPhaseL) outPhaseL[k] = 0;
        if (outIfL) outIfL[k] = 0;
        if (wantR) {
          outMagR[k] = isStereo ? mR[base + k] : mL[base + k];
          if (outPhaseR) outPhaseR[k] = 0;
          if (outIfR) outIfR[k] = 0;
        }
      }
    } else if (this.representation === 'complex') {
      const reL = this.reL;
      const imL = this.imL;
      const reR = this.reR;
      const imR = this.imR;
      for (let k = 0; k < K; k++) {
        const idx = base + k;
        const rL = reL[idx];
        const iL = imL[idx];
        const mag = Math.hypot(rL, iL);
        outMagL[k] = mag;
        if (outPhaseL) outPhaseL[k] = mag > 1e-12 ? Math.atan2(iL, rL) : 0;
        if (outIfL) outIfL[k] = 0;
        if (wantR) {
          if (isStereo) {
            const rR = reR[idx];
            const iR = imR[idx];
            const magR = Math.hypot(rR, iR);
            outMagR[k] = magR;
            if (outPhaseR) outPhaseR[k] = magR > 1e-12 ? Math.atan2(iR, rR) : 0;
          } else {
            outMagR[k] = mag;
            if (outPhaseR && outPhaseL) outPhaseR[k] = outPhaseL[k];
          }
          if (outIfR) outIfR[k] = 0;
        }
      }
    } else {
      // 'magPhaseIf'
      const mL = this.magL;
      const pL = this.phaseL;
      const wL = this.ifL;
      const mR = this.magR;
      const pR = this.phaseR;
      const wR = this.ifR;
      for (let k = 0; k < K; k++) {
        const idx = base + k;
        outMagL[k] = mL[idx];
        if (outPhaseL) outPhaseL[k] = pL[idx];
        if (outIfL) outIfL[k] = wL[idx];
        if (wantR) {
          outMagR[k] = isStereo ? mR[idx] : mL[idx];
          if (outPhaseR) outPhaseR[k] = isStereo ? pR[idx] : pL[idx];
          if (outIfR) outIfR[k] = isStereo ? wR[idx] : wL[idx];
        }
      }
    }
    return TIMELINE_READ_OK;
  }

  /**
   * Reads an interpolated frame at fractional sequence index `seqFloat` (`frameIndex + fraction`).
   * - Magnitudes & instantaneous frequencies: linear interpolation
   * - Phase: circular shortest-arc interpolation (`wrapPhase(p0 + wrapPhase(p1 - p0) * frac)`)
   * - Complex: circular polar interpolation (avoids anti-phase cancellation)
   * Strictly zero heap allocations.
   * @param {number} seqFloat
   * @param {Float32Array} outMagL
   * @param {Float32Array|null} [outPhaseL=null]
   * @param {Float32Array|null} [outMagR=null]
   * @param {Float32Array|null} [outPhaseR=null]
   * @param {Float32Array|null} [outIfL=null]
   * @param {Float32Array|null} [outIfR=null]
   */
  readFractionalBySeq(
    seqFloat,
    outMagL,
    outPhaseL = null,
    outMagR = null,
    outPhaseR = null,
    outIfL = null,
    outIfR = null
  ) {
    if (!this.valid || !Number.isFinite(seqFloat)) return TIMELINE_READ_INVALID;
    if (this.validFrames <= 0) return TIMELINE_READ_UNDERRUN;

    const oldest = this.getOldestSeq();
    const latest = this.getLatestSeq();
    if (seqFloat < oldest - 1e-6) return TIMELINE_READ_OVERWRITTEN;
    if (seqFloat > latest + 1e-6) return TIMELINE_READ_UNDERRUN;

    const clampedSeq = clamp(seqFloat, oldest, latest);
    const s0 = Math.floor(clampedSeq);
    const s1 = Math.min(latest, s0 + 1);
    const frac = clampedSeq - s0;

    if (frac <= 1e-6 || s0 === s1) {
      return this.readFrameBySeq(s0, outMagL, outPhaseL, outMagR, outPhaseR, outIfL, outIfR);
    }

    const st0 = this.readFrameBySeq(
      s0,
      this._tmpMagL0,
      outPhaseL ? this._tmpPhaseL0 : null,
      outMagR ? this._tmpMagR0 : null,
      outPhaseR ? this._tmpPhaseR0 : null,
      outIfL ? this._tmpIfL0 : null,
      outIfR ? this._tmpIfR0 : null
    );
    if (st0 !== TIMELINE_READ_OK) return st0;

    const st1 = this.readFrameBySeq(
      s1,
      this._tmpMagL1,
      outPhaseL ? this._tmpPhaseL1 : null,
      outMagR ? this._tmpMagR1 : null,
      outPhaseR ? this._tmpPhaseR1 : null,
      outIfL ? this._tmpIfL1 : null,
      outIfR ? this._tmpIfR1 : null
    );
    if (st1 !== TIMELINE_READ_OK) return st1;

    const K = this.numBins;
    const oneMinusFrac = 1.0 - frac;
    const mL0 = this._tmpMagL0;
    const mL1 = this._tmpMagL1;
    const pL0 = this._tmpPhaseL0;
    const pL1 = this._tmpPhaseL1;
    const wL0 = this._tmpIfL0;
    const wL1 = this._tmpIfL1;

    const wantR = Boolean(outMagR);
    const hasStereoR = this.channels === 2;
    const mR0 = this._tmpMagR0;
    const mR1 = this._tmpMagR1;
    const pR0 = this._tmpPhaseR0;
    const pR1 = this._tmpPhaseR1;
    const wR0 = this._tmpIfR0;
    const wR1 = this._tmpIfR1;

    for (let k = 0; k < K; k++) {
      const mL = mL0[k] * oneMinusFrac + mL1[k] * frac;
      outMagL[k] = mL;
      let phL = 0;
      if (outPhaseL) {
        phL = wrapPhase(pL0[k] + wrapPhase(pL1[k] - pL0[k]) * frac);
        outPhaseL[k] = phL;
      }
      let ifL = 0;
      if (outIfL) {
        ifL = wL0[k] * oneMinusFrac + wL1[k] * frac;
        outIfL[k] = ifL;
      }
      if (wantR) {
        if (hasStereoR && mR0 && mR1) {
          outMagR[k] = mR0[k] * oneMinusFrac + mR1[k] * frac;
          if (outPhaseR && pR0 && pR1) {
            outPhaseR[k] = wrapPhase(pR0[k] + wrapPhase(pR1[k] - pR0[k]) * frac);
          }
          if (outIfR && wR0 && wR1) {
            outIfR[k] = wR0[k] * oneMinusFrac + wR1[k] * frac;
          }
        } else {
          outMagR[k] = mL;
          if (outPhaseR && outPhaseL) outPhaseR[k] = phL;
          if (outIfR && outIfL) outIfR[k] = ifL;
        }
      }
    }

    return TIMELINE_READ_OK;
  }

  /**
   * Reads `framesBackFloat` frames before the latest valid frame (`0` = latest frame).
   */
  readRelative(framesBackFloat, outMagL, outPhaseL = null, outMagR = null, outPhaseR = null, outIfL = null, outIfR = null) {
    if (!this.valid || this.validFrames <= 0) return TIMELINE_READ_UNDERRUN;
    const targetSeq = this.getLatestSeq() - Math.max(0, framesBackFloat);
    return this.readFractionalBySeq(targetSeq, outMagL, outPhaseL, outMagR, outPhaseR, outIfL, outIfR);
  }

  /**
   * Reads at logical position `logicalPos` relative to the oldest valid frame (or loop start).
   */
  readIndexed(logicalPosFloat, outMagL, outPhaseL = null, outMagR = null, outPhaseR = null, outIfL = null, outIfR = null) {
    if (!this.valid || this.validFrames <= 0) return TIMELINE_READ_UNDERRUN;
    const targetSeq = this.getOldestSeq() + logicalPosFloat;
    return this.readFractionalBySeq(targetSeq, outMagL, outPhaseL, outMagR, outPhaseR, outIfL, outIfR);
  }

  getMetadataSummary() {
    return {
      fftSize: this.fftSize,
      hopSize: this.hopSize,
      overlap: this.overlap,
      sampleRate: this.sampleRate,
      windowType: this.windowType,
      numBins: this.numBins,
      representation: this.representation,
      channels: this.channels,
      maxFrames: this.maxFrames,
      validFrames: this.validFrames,
      writePos: this.writePos,
      frameSeq: this.frameSeq,
      oldestSeq: this.getOldestSeq(),
      latestSeq: this.getLatestSeq(),
      captureOrigin: this.captureOrigin,
      revision: this.revision,
      valid: this.valid,
      bytesPerFrame: this.bytesPerFrame,
      allocatedBytes: this.allocatedBytes,
      occupiedBytes: this.occupiedBytes,
      effectiveDurationSec: this.effectiveDurationSec,
      validDurationSec: this.validDurationSec,
    };
  }

  /**
   * Exports valid frames in chronological order as a versioned JSON-serializable asset.
   */
  exportAsset(options = {}) {
    if (!this.valid || this.validFrames <= 0) return null;
    const count = Math.min(this.validFrames, MAX_TIMELINE_ASSET_FRAMES);
    const oldest = this.getLatestSeq() - count + 1;
    const K = this.numBins;
    const frames = [];
    const tmpMagL = new Float32Array(K);
    const tmpPhaseL = new Float32Array(K);
    const tmpIfL = new Float32Array(K);
    const tmpMagR = this.channels === 2 ? new Float32Array(K) : null;
    const tmpPhaseR = this.channels === 2 ? new Float32Array(K) : null;
    const tmpIfR = this.channels === 2 ? new Float32Array(K) : null;

    for (let i = 0; i < count; i++) {
      const st = this.readFrameBySeq(oldest + i, tmpMagL, tmpPhaseL, tmpMagR, tmpPhaseR, tmpIfL, tmpIfR);
      if (st !== TIMELINE_READ_OK) continue;
      const entry = {
        magL: Array.from(tmpMagL),
      };
      if (this.representation !== 'magnitude') {
        entry.phaseL = Array.from(tmpPhaseL);
      }
      if (this.representation === 'magPhaseIf') {
        entry.ifL = Array.from(tmpIfL);
      }
      if (this.channels === 2) {
        entry.magR = Array.from(tmpMagR);
        if (this.representation !== 'magnitude') entry.phaseR = Array.from(tmpPhaseR);
        if (this.representation === 'magPhaseIf') entry.ifR = Array.from(tmpIfR);
      }
      frames.push(entry);
    }

    return {
      schema: TIMELINE_ASSET_SCHEMA,
      version: TIMELINE_ASSET_VERSION,
      name: typeof options.name === 'string' && options.name.trim() ? options.name.trim() : 'Timeline Asset',
      fftSize: this.fftSize,
      hopSize: this.hopSize,
      overlap: this.overlap,
      sampleRate: this.sampleRate,
      windowType: this.windowType,
      numBins: K,
      representation: this.representation,
      channels: this.channels,
      frameCount: frames.length,
      frames,
    };
  }

  /**
   * Atomically validates and imports a versioned Timeline Asset.
   * On any invalid check, existing timeline contents are preserved untouched.
   */
  importAsset(assetOrJson) {
    let asset = assetOrJson;
    if (typeof assetOrJson === 'string') {
      try {
        asset = JSON.parse(assetOrJson);
      } catch {
        return { ok: false, error: 'Invalid JSON syntax for Timeline asset' };
      }
    }
    if (!asset || typeof asset !== 'object' || Array.isArray(asset)) {
      return { ok: false, error: 'Timeline asset must be an object' };
    }
    if (asset.schema !== TIMELINE_ASSET_SCHEMA) {
      return { ok: false, error: `Invalid schema "${String(asset.schema)}"` };
    }
    if (asset.version !== TIMELINE_ASSET_VERSION) {
      return { ok: false, error: `Unsupported Timeline asset version ${String(asset.version)}` };
    }
    if (!TIMELINE_REPRESENTATIONS.includes(asset.representation)) {
      return { ok: false, error: `Invalid representation "${String(asset.representation)}"` };
    }
    if (asset.channels !== 1 && asset.channels !== 2) {
      return { ok: false, error: `Invalid channel count ${String(asset.channels)}` };
    }
    if (!this.isGeometryCompatible(asset)) {
      return { ok: false, error: 'Incompatible STFT geometry for current Timeline' };
    }
    if (asset.numBins !== this.numBins || asset.numBins > MAX_TIMELINE_ASSET_BINS) {
      return { ok: false, error: `Invalid numBins ${String(asset.numBins)}` };
    }
    if (!Array.isArray(asset.frames) || asset.frames.length === 0 || asset.frames.length > this.maxFrames || asset.frames.length > MAX_TIMELINE_ASSET_FRAMES) {
      return { ok: false, error: `Frame count (${Array.isArray(asset.frames) ? asset.frames.length : 0}) invalid or exceeds capacity (${this.maxFrames})` };
    }
    const estBytes = asset.frames.length * getTimelineBytesPerFrame(this.numBins, asset.representation, asset.channels);
    if (estBytes > MAX_TIMELINE_ASSET_BYTES) {
      return { ok: false, error: `Asset byte size (${estBytes}) exceeds safety limit` };
    }

    const K = this.numBins;
    const isStereo = asset.channels === 2;
    const needPhase = asset.representation !== 'magnitude';
    const needIf = asset.representation === 'magPhaseIf';

    // Stage into temporary typed arrays first so invalid entries NEVER corrupt existing timeline
    const stagedMagL = [];
    const stagedPhaseL = [];
    const stagedIfL = [];
    const stagedMagR = [];
    const stagedPhaseR = [];
    const stagedIfR = [];

    const validateArr = (arr, nonNeg = false) => {
      if (!Array.isArray(arr) || arr.length !== K) return null;
      const out = new Float32Array(K);
      for (let k = 0; k < K; k++) {
        const v = arr[k];
        if (typeof v !== 'number' || !Number.isFinite(v) || (nonNeg && v < 0)) return null;
        out[k] = v;
        if (!isFiniteFloat32(out[k])) return null;
      }
      return out;
    };

    for (let f = 0; f < asset.frames.length; f++) {
      const fr = asset.frames[f];
      if (!fr || typeof fr !== 'object') {
        return { ok: false, error: `Malformed frame ${f}` };
      }
      const mL = validateArr(fr.magL, true);
      if (!mL) return { ok: false, error: `Invalid magL at frame ${f}` };
      stagedMagL.push(mL);

      if (needPhase) {
        const pL = validateArr(fr.phaseL, false);
        if (!pL) return { ok: false, error: `Invalid phaseL at frame ${f}` };
        stagedPhaseL.push(pL);
      }
      if (needIf) {
        const wL = validateArr(fr.ifL, false);
        if (!wL) return { ok: false, error: `Invalid ifL at frame ${f}` };
        stagedIfL.push(wL);
      }
      if (isStereo) {
        const mR = validateArr(fr.magR, true);
        if (!mR) return { ok: false, error: `Invalid magR at frame ${f}` };
        stagedMagR.push(mR);
        if (needPhase) {
          const pR = validateArr(fr.phaseR, false);
          if (!pR) return { ok: false, error: `Invalid phaseR at frame ${f}` };
          stagedPhaseR.push(pR);
        }
        if (needIf) {
          const wR = validateArr(fr.ifR, false);
          if (!wR) return { ok: false, error: `Invalid ifR at frame ${f}` };
          stagedIfR.push(wR);
        }
      }
    }

    // Atomic commit
    this.clear();
    for (let f = 0; f < stagedMagL.length; f++) {
      this.writeFramePolar(
        stagedMagL[f],
        needPhase ? stagedPhaseL[f] : null,
        isStereo ? stagedMagR[f] : null,
        isStereo && needPhase ? stagedPhaseR[f] : null,
        needIf ? stagedIfL[f] : null
      );
      if (needIf && this.ifL) {
        const slot = (this.writePos - 1 + this.maxFrames) % this.maxFrames;
        this.ifL.set(stagedIfL[f], slot * K);
        if (isStereo && this.ifR) {
          this.ifR.set(stagedIfR[f], slot * K);
        }
      }
    }
    this.captureOrigin = 'imported';
    return { ok: true, error: null, framesImported: stagedMagL.length };
  }

  /**
   * Exact analytical TypedArray byte calculation matching runtime allocation.
   */
  static estimateBytes(config = {}) {
    const fftSize = Number.isFinite(config.fftSize) && config.fftSize >= 64 ? config.fftSize : 2048;
    const overlap = Number.isFinite(config.overlap) && config.overlap >= 1 ? config.overlap : 4;
    const sampleRate = Number.isFinite(config.sampleRate) && config.sampleRate >= 8000 ? config.sampleRate : 48000;
    const hopSize = fftSize / overlap;
    const numBins = (fftSize >> 1) + 1;
    const rep = normalizeTimelineRepresentation(config.representation);
    const ch = config.channels === 2 ? 2 : 1;
    const maxFrames = Number.isFinite(config.maxFrames) && config.maxFrames >= 2
      ? clamp(Math.round(config.maxFrames), 2, 16384)
      : computeTimelineMaxFrames(
          sampleRate,
          hopSize,
          Number.isFinite(config.durationSec) ? config.durationSec : 2.0
        );

    const bytesPerFrame = getTimelineBytesPerFrame(numBins, rep, ch);
    const frameDataBytes = maxFrames * bytesPerFrame;
    const slotSeqBytes = maxFrames * F64;
    const prevPhaseBytes = rep === 'magPhaseIf' ? ch * numBins * F32 : 0;
    const readScratchPlanes = ch === 2 ? 12 : 6;
    const scratchBytes = readScratchPlanes * numBins * F32;

    return {
      fftSize,
      overlap,
      hopSize,
      sampleRate,
      numBins,
      representation: rep,
      channels: ch,
      maxFrames,
      effectiveDurationSec: (maxFrames * hopSize) / sampleRate,
      bytesPerFrame,
      frameDataBytes,
      slotSeqBytes,
      prevPhaseBytes,
      scratchBytes,
      totalBytes: frameDataBytes + slotSeqBytes + prevPhaseBytes + scratchBytes,
    };
  }
}
