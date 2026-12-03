/**
 * Interactive Logarithmic Spectrum Analyzer, 2D Waterfall Spectrogram & Curve Editor (20 Hz - 20 kHz)
 * Supports independent view modes ('curves' | 'waterfall') and curve edit modes ('view' | 'filter' | 'delay' | 'pan').
 */

import { NUM_BANDS } from '../dsp/presets.js';

const MIN_FREQ = 20;
const MAX_FREQ = 20000;
const LOG_MIN = Math.log10(MIN_FREQ);
const LOG_MAX = Math.log10(MAX_FREQ);
const LOG_SPAN = LOG_MAX - LOG_MIN;

const FREQ_TICKS = [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000];
const DB_TICKS = [6, 0, -12, -24, -36, -48, -60];
const DB_MIN = -60;
const DB_MAX = 6;
const SPEC_DB_MIN = -84;
const SPEC_DB_MAX = 6;
const WF_SLICE_PX = 2;

/**
 * Builds a 256-entry charcoal-amber-orange scientific colormap LUT:
 * Deep charcoal (#171a21) -> Warm slate (#383e4e) -> Burnt orange (#c2410c) -> Bright orange (#f97316) -> Warm peak gold (#fef3c7)
 */
function buildWaterfallLut() {
  const stops = [
    { pos: 0.0, r: 23, g: 26, b: 33 },
    { pos: 0.24, r: 56, g: 62, b: 78 },
    { pos: 0.56, r: 194, g: 65, b: 12 },
    { pos: 0.84, r: 249, g: 115, b: 22 },
    { pos: 1.0, r: 254, g: 243, b: 199 },
  ];

  const lutR = new Uint8Array(256);
  const lutG = new Uint8Array(256);
  const lutB = new Uint8Array(256);

  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    let s0 = stops[0];
    let s1 = stops[stops.length - 1];
    for (let j = 0; j < stops.length - 1; j++) {
      if (t >= stops[j].pos && t <= stops[j + 1].pos) {
        s0 = stops[j];
        s1 = stops[j + 1];
        break;
      }
    }
    const span = s1.pos - s0.pos || 1;
    const f = (t - s0.pos) / span;
    lutR[i] = Math.round(s0.r + (s1.r - s0.r) * f);
    lutG[i] = Math.round(s0.g + (s1.g - s0.g) * f);
    lutB[i] = Math.round(s0.b + (s1.b - s0.b) * f);
  }

  return { lutR, lutG, lutB };
}

export class SpectrumCanvas {
  constructor(canvas, callbacks = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.callbacks = callbacks;

    this.width = 900;
    this.height = 320;
    this.pad = { top: 20, right: 54, bottom: 32, left: 48 };

    // View mode: 'curves' | 'waterfall'
    this.viewMode = 'curves';
    // Edit mode: 'view' | 'filter' | 'delay' | 'pan'
    this.editMode = 'view';

    // State references updated by App
    this.filterCurveDb = new Array(NUM_BANDS).fill(0);
    this.filterBypassed = false;
    this.delayCurve = new Array(NUM_BANDS).fill(0.25);
    this.delaySpread = 0;
    this.delayBypassed = true;
    this.panCurve = new Array(NUM_BANDS).fill(0);
    this.panMode = 'curve';
    this.panBypassed = true;

    // Live smoothed spectrum data (256 log-spaced points for crisp curves)
    this.visPoints = 256;
    this.preDb = new Float32Array(this.visPoints).fill(SPEC_DB_MIN);
    this.postDb = new Float32Array(this.visPoints).fill(SPEC_DB_MIN);
    this.scDb = new Float32Array(this.visPoints).fill(SPEC_DB_MIN);
    this.memDb = new Float32Array(this.visPoints).fill(SPEC_DB_MIN);
    this.showSidechainB = true;
    this.scValid = false;
    this.scRequired = false;
    this.memValid = false;
    this.memSlotId = null;
    this.isAudioActive = false;

    // Dedicated offscreen Waterfall spectrogram canvas + 256-color LUT
    const { lutR, lutG, lutB } = buildWaterfallLut();
    this.wfLutR = lutR;
    this.wfLutG = lutG;
    this.wfLutB = lutB;
    this.wfCanvas = document.createElement('canvas');
    this.wfCtx = this.wfCanvas.getContext('2d', { alpha: false });
    this.wfWidth = 0;
    this.wfHeight = 0;
    this.wfRowImage = null;

    // Pointer drawing state
    this.isDrawing = false;
    this.lastBand = -1;
    this.hover = null; // { x, y, freq, db, ms, pan, band }

    this.rafId = null;
    this.dirty = true;

    this.canvas.dataset.viewMode = this.viewMode;
    this.canvas.dataset.editMode = this.editMode;

    this.bindEvents();
    this.handleResize();
    this.startLoop();
  }

  bindEvents() {
    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    if (this.canvas.parentElement) {
      this.resizeObserver.observe(this.canvas.parentElement);
    }

    this.canvas.addEventListener('pointerdown', (e) => this.onPointerDown(e));
    this.canvas.addEventListener('pointermove', (e) => this.onPointerMove(e));
    window.addEventListener('pointerup', () => this.onPointerUp());
    this.canvas.addEventListener('pointerleave', () => {
      if (!this.isDrawing) {
        this.hover = null;
        this.dirty = true;
      }
    });
  }

  resizeWaterfallBuffer(plotW, plotH) {
    const w = Math.max(64, Math.floor(plotW));
    const h = Math.max(64, Math.floor(plotH));
    if (w === this.wfWidth && h === this.wfHeight) return;

    // Preserve previous waterfall content smoothly across resizes
    let prevSnapshot = null;
    if (this.wfWidth > 0 && this.wfHeight > 0) {
      prevSnapshot = document.createElement('canvas');
      prevSnapshot.width = this.wfWidth;
      prevSnapshot.height = this.wfHeight;
      const prevCtx = prevSnapshot.getContext('2d');
      if (prevCtx) prevCtx.drawImage(this.wfCanvas, 0, 0);
    }

    this.wfWidth = w;
    this.wfHeight = h;
    this.wfCanvas.width = w;
    this.wfCanvas.height = h;

    if (this.wfCtx) {
      this.wfCtx.fillStyle = '#171a21';
      this.wfCtx.fillRect(0, 0, w, h);
      if (prevSnapshot) {
        this.wfCtx.drawImage(prevSnapshot, 0, 0, prevSnapshot.width, prevSnapshot.height, 0, 0, w, h);
      }
      this.wfRowImage = this.wfCtx.createImageData(w, WF_SLICE_PX);
    }
  }

  handleResize() {
    const parent = this.canvas.parentElement;
    if (!parent) return;
    const rect = parent.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(320, Math.floor(rect.width));
    const h = Math.max(240, Math.floor(rect.height));

    this.width = w;
    this.height = h;
    this.canvas.width = Math.floor(w * dpr);
    this.canvas.height = Math.floor(h * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const box = this.getPlotBox();
    this.resizeWaterfallBuffer(box.w, box.h);
    this.dirty = true;
  }

  setViewMode(mode) {
    this.viewMode = mode === 'waterfall' ? 'waterfall' : 'curves';
    this.canvas.dataset.viewMode = this.viewMode;
    const box = this.getPlotBox();
    this.resizeWaterfallBuffer(box.w, box.h);
    this.dirty = true;
  }

  setEditMode(mode) {
    this.editMode = mode;
    this.canvas.dataset.editMode = mode;
    this.canvas.style.cursor = mode === 'view' ? 'crosshair' : 'cell';
    this.dirty = true;
  }

  setAudioActive(active) {
    this.isAudioActive = active;
    if (!active) {
      this.preDb.fill(SPEC_DB_MIN);
      this.postDb.fill(SPEC_DB_MIN);
      this.scDb.fill(SPEC_DB_MIN);
      this.scValid = false;
    }
    this.dirty = true;
  }

  setShowSidechainB(enabled) {
    this.showSidechainB = Boolean(enabled);
    this.dirty = true;
  }

  syncCurves(state) {
    if (!state || !state.modules) return;
    this.filterCurveDb = state.modules.filter.curveDb.slice();
    this.filterBypassed = Boolean(state.modules.filter.bypass);
    this.delayCurve = state.modules.delay.curve.slice();
    this.delaySpread = Number(state.modules.delay.spread) || 0;
    this.delayBypassed = Boolean(state.modules.delay.bypass);
    if (state.modules.pan) {
      this.panCurve = state.modules.pan.curvePan.slice();
      this.panMode = state.modules.pan.mode || 'curve';
      this.panBypassed = Boolean(state.modules.pan.bypass);
    }
    this.dirty = true;
  }

  /**
   * Shifts the offscreen waterfall down by 2px using GPU-accelerated drawImage
   * and paints only the top 2px horizontal slice from the latest postDb spectrum.
   */
  pushWaterfallSlice() {
    if (!this.wfCtx || !this.wfRowImage || this.wfWidth < 2 || this.wfHeight <= WF_SLICE_PX) return;

    const w = this.wfWidth;
    const h = this.wfHeight;
    const wfCtx = this.wfCtx;

    // Fast vertical scroll (no getImageData!)
    wfCtx.drawImage(this.wfCanvas, 0, 0, w, h - WF_SLICE_PX, 0, WF_SLICE_PX, w, h - WF_SLICE_PX);

    const data = this.wfRowImage.data;
    const post = this.postDb;
    const pts = this.visPoints;
    const lutR = this.wfLutR;
    const lutG = this.wfLutG;
    const lutB = this.wfLutB;
    const dbFloor = SPEC_DB_MIN;
    const dbCeil = -4;
    const invSpan = 1 / (dbCeil - dbFloor);
    const maxPt = pts - 1;
    const invW = w > 1 ? 1 / (w - 1) : 0;

    for (let x = 0; x < w; x++) {
      const fIdx = x * invW * maxPt;
      const lo = Math.floor(fIdx);
      const hi = lo < maxPt ? lo + 1 : lo;
      const frac = fIdx - lo;
      const db = post[lo] * (1 - frac) + post[hi] * frac;

      let norm = (db - dbFloor) * invSpan;
      if (norm < 0) norm = 0;
      else if (norm > 1) norm = 1;
      // Gentle perceptual gamma to reveal midrange spectral detail clearly
      const idx = Math.round(Math.pow(norm, 1.18) * 255);

      const r = lutR[idx];
      const g = lutG[idx];
      const b = lutB[idx];

      // Write both rows of the 2px slice
      const p0 = x * 4;
      data[p0] = r;
      data[p0 + 1] = g;
      data[p0 + 2] = b;
      data[p0 + 3] = 255;

      const p1 = (w + x) * 4;
      data[p1] = r;
      data[p1 + 1] = g;
      data[p1 + 2] = b;
      data[p1 + 3] = 255;
    }

    wfCtx.putImageData(this.wfRowImage, 0, 0);
  }

  /**
   * Maps incoming FFT linear magnitude bins into 256 logarithmic display points.
   */
  pushSpectrumFrame(msg) {
    const { pre, post, sc, mem, memSlotId, scValid, scRequired, fftSize, sampleRate } = msg;
    if (!pre || !post || !fftSize || !sampleRate) return;

    this.scValid = Boolean(sc && scValid);
    this.scRequired = Boolean(scRequired);
    this.memValid = Boolean(mem);
    this.memSlotId = memSlotId || null;

    const numBins = pre.length;
    const binHz = sampleRate / fftSize;
    const pts = this.visPoints;

    for (let i = 0; i < pts; i++) {
      const t0 = i / (pts - 1);
      const t1 = Math.min(1, (i + 1) / (pts - 1));
      const f0 = Math.pow(10, LOG_MIN + t0 * LOG_SPAN);
      const f1 = Math.pow(10, LOG_MIN + t1 * LOG_SPAN);

      const k0 = Math.max(0, Math.min(numBins - 1, Math.floor(f0 / binHz)));
      const k1 = Math.max(k0, Math.min(numBins - 1, Math.ceil(f1 / binHz)));

      let prePeak = 0;
      let postPeak = 0;
      let scPeak = 0;
      let memPeak = 0;
      if (k0 === k1) {
        const exactBin = f0 / binHz;
        const lo = Math.max(0, Math.min(numBins - 1, Math.floor(exactBin)));
        const hi = Math.min(numBins - 1, lo + 1);
        const frac = exactBin - lo;
        prePeak = pre[lo] * (1 - frac) + pre[hi] * frac;
        postPeak = post[lo] * (1 - frac) + post[hi] * frac;
        if (this.scValid) scPeak = sc[lo] * (1 - frac) + sc[hi] * frac;
        if (this.memValid) memPeak = mem[lo] * (1 - frac) + mem[hi] * frac;
      } else {
        for (let k = k0; k <= k1; k++) {
          if (pre[k] > prePeak) prePeak = pre[k];
          if (post[k] > postPeak) postPeak = post[k];
          if (this.scValid && sc[k] > scPeak) scPeak = sc[k];
          if (this.memValid && mem[k] > memPeak) memPeak = mem[k];
        }
      }

      const rawPreDb = prePeak > 1e-6 ? 20 * Math.log10(prePeak) : SPEC_DB_MIN;
      const rawPostDb = postPeak > 1e-6 ? 20 * Math.log10(postPeak) : SPEC_DB_MIN;
      const clampedPre = Math.max(SPEC_DB_MIN, Math.min(SPEC_DB_MAX, rawPreDb));
      const clampedPost = Math.max(SPEC_DB_MIN, Math.min(SPEC_DB_MAX, rawPostDb));

      const prevPre = this.preDb[i];
      const prevPost = this.postDb[i];
      this.preDb[i] = clampedPre > prevPre
        ? prevPre * 0.45 + clampedPre * 0.55
        : prevPre * 0.78 + clampedPre * 0.22;
      this.postDb[i] = clampedPost > prevPost
        ? prevPost * 0.42 + clampedPost * 0.58
        : prevPost * 0.76 + clampedPost * 0.24;

      if (this.scValid) {
        const rawScDb = scPeak > 1e-6 ? 20 * Math.log10(scPeak) : SPEC_DB_MIN;
        const clampedSc = Math.max(SPEC_DB_MIN, Math.min(SPEC_DB_MAX, rawScDb));
        const prevSc = this.scDb[i];
        this.scDb[i] = clampedSc > prevSc
          ? prevSc * 0.45 + clampedSc * 0.55
          : prevSc * 0.78 + clampedSc * 0.22;
      } else {
        this.scDb[i] = this.scDb[i] * 0.75 + SPEC_DB_MIN * 0.25;
      }

      if (this.memValid) {
        const rawMemDb = memPeak > 1e-6 ? 20 * Math.log10(memPeak) : SPEC_DB_MIN;
        this.memDb[i] = Math.max(SPEC_DB_MIN, Math.min(SPEC_DB_MAX, rawMemDb));
      }
    }

    this.pushWaterfallSlice();
    this.dirty = true;
  }

  // --- Coordinate transforms ---

  getPlotBox() {
    return {
      x: this.pad.left,
      y: this.pad.top,
      w: Math.max(40, this.width - this.pad.left - this.pad.right),
      h: Math.max(40, this.height - this.pad.top - this.pad.bottom),
    };
  }

  freqToX(freq, box) {
    const f = Math.max(MIN_FREQ, Math.min(MAX_FREQ, freq));
    const t = (Math.log10(f) - LOG_MIN) / LOG_SPAN;
    return box.x + t * box.w;
  }

  xToFreq(x, box) {
    const t = Math.max(0, Math.min(1, (x - box.x) / box.w));
    return Math.pow(10, LOG_MIN + t * LOG_SPAN);
  }

  bandToX(band, box) {
    const t = (band + 0.5) / NUM_BANDS;
    return box.x + t * box.w;
  }

  xToBand(x, box) {
    const t = Math.max(0, Math.min(0.9999, (x - box.x) / box.w));
    return Math.floor(t * NUM_BANDS);
  }

  specDbToY(db, box) {
    const t = (Math.max(SPEC_DB_MIN, Math.min(SPEC_DB_MAX, db)) - SPEC_DB_MIN) / (SPEC_DB_MAX - SPEC_DB_MIN);
    return box.y + (1 - t) * box.h;
  }

  filterDbToY(db, box) {
    const t = (Math.max(DB_MIN, Math.min(DB_MAX, db)) - DB_MIN) / (DB_MAX - DB_MIN);
    return box.y + (1 - t) * box.h;
  }

  yToFilterDb(y, box) {
    const t = 1 - Math.max(0, Math.min(1, (y - box.y) / box.h));
    const db = DB_MIN + t * (DB_MAX - DB_MIN);
    return db <= -58.5 ? -60 : Number(db.toFixed(2));
  }

  delayNormToY(norm, box) {
    const t = Math.max(0, Math.min(1, norm));
    return box.y + (1 - t) * box.h;
  }

  yToDelayNorm(y, box) {
    const t = 1 - Math.max(0, Math.min(1, (y - box.y) / box.h));
    return Number(t.toFixed(3));
  }

  // Pan: -1.0 (Left) at top (box.y), 0.0 (Center) at middle, +1.0 (Right) at bottom (box.y + box.h)
  panToY(pan, box) {
    const clamped = Math.max(-1, Math.min(1, pan));
    return box.y + ((clamped + 1) * 0.5) * box.h;
  }

  yToPan(y, box) {
    const t = Math.max(0, Math.min(1, (y - box.y) / box.h));
    const pan = t * 2 - 1;
    return Math.abs(pan) < 0.03 ? 0 : Number(pan.toFixed(3));
  }

  formatPanReadout(pan) {
    const pct = Math.round(Math.abs(pan) * 100);
    if (pct < 2) return 'C';
    return pan < 0 ? `L ${pct}%` : `R ${pct}%`;
  }

  // --- Pointer interaction for direct curve drawing ---

  getLocalCoords(event) {
    const rect = this.canvas.getBoundingClientRect();
    return {
      x: event.clientX - rect.left,
      y: event.clientY - rect.top,
    };
  }

  updateHover(x, y) {
    const box = this.getPlotBox();
    if (x < box.x || x > box.x + box.w || y < box.y || y > box.y + box.h) {
      this.hover = null;
      return;
    }
    const freq = this.xToFreq(x, box);
    const band = this.xToBand(x, box);
    const db = this.yToFilterDb(y, box);
    const ms = Math.round(this.yToDelayNorm(y, box) * 2000);
    const pan = this.yToPan(y, box);
    this.hover = { x, y, freq, db, ms, pan, band };
    if (this.callbacks.onHover) {
      this.callbacks.onHover(this.hover);
    }
  }

  applyDrawAt(x, y) {
    const box = this.getPlotBox();
    const band = this.xToBand(x, box);

    if (this.editMode === 'filter') {
      const targetVal = this.yToFilterDb(y, box);
      const prevVal = this.lastBand >= 0 ? this.filterCurveDb[this.lastBand] : targetVal;
      const startB = this.lastBand >= 0 ? this.lastBand : band;

      if (startB === band) {
        this.filterCurveDb[band] = targetVal;
      } else {
        const step = band > startB ? 1 : -1;
        const dist = Math.abs(band - startB);
        for (let i = 0; i <= dist; i++) {
          const b = startB + i * step;
          const frac = dist === 0 ? 1 : i / dist;
          const v = prevVal * (1 - frac) + targetVal * frac;
          this.filterCurveDb[b] = v <= -58.5 ? -60 : Number(v.toFixed(2));
        }
      }
      this.lastBand = band;
      if (this.callbacks.onFilterCurveChange) {
        this.callbacks.onFilterCurveChange(this.filterCurveDb.slice());
      }
      this.dirty = true;
    } else if (this.editMode === 'delay') {
      const targetVal = this.yToDelayNorm(y, box);
      const prevVal = this.lastBand >= 0 ? this.delayCurve[this.lastBand] : targetVal;
      const startB = this.lastBand >= 0 ? this.lastBand : band;

      if (startB === band) {
        this.delayCurve[band] = targetVal;
      } else {
        const step = band > startB ? 1 : -1;
        const dist = Math.abs(band - startB);
        for (let i = 0; i <= dist; i++) {
          const b = startB + i * step;
          const frac = dist === 0 ? 1 : i / dist;
          this.delayCurve[b] = Number((prevVal * (1 - frac) + targetVal * frac).toFixed(3));
        }
      }
      this.lastBand = band;
      if (this.callbacks.onDelayCurveChange) {
        this.callbacks.onDelayCurveChange(this.delayCurve.slice());
      }
      this.dirty = true;
    } else if (this.editMode === 'pan') {
      const targetVal = this.yToPan(y, box);
      const prevVal = this.lastBand >= 0 ? this.panCurve[this.lastBand] : targetVal;
      const startB = this.lastBand >= 0 ? this.lastBand : band;

      if (startB === band) {
        this.panCurve[band] = targetVal;
      } else {
        const step = band > startB ? 1 : -1;
        const dist = Math.abs(band - startB);
        for (let i = 0; i <= dist; i++) {
          const b = startB + i * step;
          const frac = dist === 0 ? 1 : i / dist;
          const v = prevVal * (1 - frac) + targetVal * frac;
          this.panCurve[b] = Math.abs(v) < 0.03 ? 0 : Number(v.toFixed(3));
        }
      }
      this.lastBand = band;
      if (this.callbacks.onPanCurveChange) {
        this.callbacks.onPanCurveChange(this.panCurve.slice());
      }
      this.dirty = true;
    }
  }

  onPointerDown(event) {
    if (event.button !== 0) return;
    const { x, y } = this.getLocalCoords(event);
    this.updateHover(x, y);
    if (this.editMode === 'filter' || this.editMode === 'delay' || this.editMode === 'pan') {
      this.isDrawing = true;
      this.lastBand = -1;
      try {
        this.canvas.setPointerCapture(event.pointerId);
      } catch {
        // ignore synthetic events without pointerId
      }
      this.applyDrawAt(x, y);
    }
  }

  onPointerMove(event) {
    const { x, y } = this.getLocalCoords(event);
    this.updateHover(x, y);
    if (this.isDrawing) {
      this.applyDrawAt(x, y);
    } else {
      this.dirty = true;
    }
  }

  onPointerUp() {
    if (this.isDrawing) {
      this.isDrawing = false;
      this.lastBand = -1;
    }
  }

  // --- Render Loop ---

  startLoop() {
    const tick = () => {
      if (this.dirty) {
        this.render();
        this.dirty = false;
      }
      this.rafId = window.requestAnimationFrame(tick);
    };
    this.rafId = window.requestAnimationFrame(tick);
  }

  destroy() {
    if (this.rafId) window.cancelAnimationFrame(this.rafId);
    if (this.resizeObserver) this.resizeObserver.disconnect();
  }

  formatFreq(f) {
    if (f >= 1000) {
      const k = f / 1000;
      return k >= 10 ? `${k.toFixed(0)}k` : `${k % 1 === 0 ? k.toFixed(0) : k.toFixed(1)}k`;
    }
    return `${Math.round(f)}`;
  }

  render() {
    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;
    const box = this.getPlotBox();
    const isWaterfall = this.viewMode === 'waterfall';

    // Dark charcoal oscilloscope screen background
    ctx.fillStyle = '#171a21';
    ctx.fillRect(0, 0, w, h);

    // Subtle recessed plot region
    ctx.fillStyle = '#1b1f27';
    ctx.fillRect(box.x, box.y, box.w, box.h);

    // In Waterfall mode, paint the scrolling 2D spectrogram underneath the graticule & curves
    if (isWaterfall && this.wfWidth > 0 && this.wfHeight > 0) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(box.x, box.y, box.w, box.h);
      ctx.clip();
      ctx.drawImage(this.wfCanvas, box.x, box.y, box.w, box.h);
      ctx.restore();
    }

    // 1. Graticule Grid (Logarithmic Frequency + Left/Right Axes)
    ctx.save();
    ctx.lineWidth = 1;
    ctx.font = '11px "JetBrains Mono", ui-monospace, monospace';
    ctx.textBaseline = 'middle';

    // Vertical log frequency lines (shared identically between Curves and Waterfall)
    for (const f of FREQ_TICKS) {
      const x = Math.round(this.freqToX(f, box)) + 0.5;
      ctx.strokeStyle = isWaterfall
        ? (f === 100 || f === 1000 || f === 10000
          ? 'rgba(226, 232, 240, 0.22)'
          : 'rgba(226, 232, 240, 0.1)')
        : (f === 100 || f === 1000 || f === 10000
          ? 'rgba(148, 163, 184, 0.16)'
          : 'rgba(148, 163, 184, 0.08)');
      ctx.beginPath();
      ctx.moveTo(x, box.y);
      ctx.lineTo(x, box.y + box.h);
      ctx.stroke();

      ctx.fillStyle = '#64748b';
      ctx.textAlign = 'center';
      ctx.fillText(this.formatFreq(f), x, box.y + box.h + 15);
    }

    // Horizontal scale lines
    for (const db of DB_TICKS) {
      const y = Math.round(this.filterDbToY(db, box)) + 0.5;
      if (!isWaterfall || this.editMode === 'filter') {
        ctx.strokeStyle = db === 0
          ? 'rgba(148, 163, 184, 0.24)'
          : 'rgba(148, 163, 184, 0.08)';
        ctx.beginPath();
        ctx.moveTo(box.x, y);
        ctx.lineTo(box.x + box.w, y);
        ctx.stroke();
      }

      if (!isWaterfall || this.editMode === 'filter') {
        ctx.fillStyle = db === 0 ? '#94a3b8' : '#64748b';
        ctx.textAlign = 'right';
        const label = db === -60 ? '-∞' : db > 0 ? `+${db}` : `${db}`;
        ctx.fillText(label, box.x - 8, y);
      }
    }

    // Left axis unit label
    ctx.textAlign = 'right';
    if (isWaterfall && this.editMode !== 'filter') {
      ctx.fillStyle = '#64748b';
      ctx.fillText('NOW', box.x - 8, box.y + 6);
      ctx.fillText('−t', box.x - 8, box.y + box.h - 6);
      ctx.fillStyle = '#475569';
      ctx.fillText('WF', box.x - 8, box.y - 10);
    } else {
      ctx.fillStyle = '#475569';
      ctx.fillText('dB', box.x - 8, box.y - 10);
    }

    // Right axis: Pan (L/C/R), Delay (ms), or Spectrum (FS)
    ctx.textAlign = 'left';
    if (this.editMode === 'pan') {
      const panTicks = [
        { val: -1, label: 'L' },
        { val: -0.5, label: '50' },
        { val: 0, label: 'C' },
        { val: 0.5, label: '50' },
        { val: 1, label: 'R' },
      ];
      for (const tick of panTicks) {
        const y = Math.round(this.panToY(tick.val, box)) + 0.5;
        ctx.fillStyle = tick.val === 0 ? '#f0abfc' : '#e879f9';
        ctx.fillText(tick.label, box.x + box.w + 8, y);
      }
      ctx.fillStyle = '#c026d3';
      ctx.fillText('PAN', box.x + box.w + 8, box.y - 10);
    } else if (this.editMode === 'delay') {
      const msTicks = [2000, 1500, 1000, 500, 0];
      for (const ms of msTicks) {
        const y = Math.round(this.delayNormToY(ms / 2000, box)) + 0.5;
        ctx.fillStyle = '#a78bfa';
        ctx.fillText(`${ms}`, box.x + box.w + 8, y);
      }
      ctx.fillStyle = '#7c3aed';
      ctx.fillText('ms', box.x + box.w + 8, box.y - 10);
    } else if (isWaterfall) {
      // Compact vertical colormap legend on the right edge in Waterfall view mode
      const barX = box.x + box.w + 10;
      const barW = 8;
      const barY = box.y + 8;
      const barH = Math.max(40, box.h - 16);
      const grad = ctx.createLinearGradient(0, barY, 0, barY + barH);
      grad.addColorStop(0.0, '#fef3c7');
      grad.addColorStop(0.18, '#f97316');
      grad.addColorStop(0.46, '#c2410c');
      grad.addColorStop(0.76, '#383e4e');
      grad.addColorStop(1.0, '#171a21');
      ctx.fillStyle = grad;
      ctx.fillRect(barX, barY, barW, barH);
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.25)';
      ctx.strokeRect(barX + 0.5, barY + 0.5, barW - 1, barH - 1);

      ctx.fillStyle = '#64748b';
      ctx.fillText('0', barX + 12, barY + 4);
      ctx.fillText('-84', barX + 12, barY + barH - 4);
      ctx.fillStyle = '#475569';
      ctx.fillText('dB', box.x + box.w + 8, box.y - 10);
    } else {
      const specTicks = [0, -24, -48, -72];
      for (const sdb of specTicks) {
        const y = Math.round(this.specDbToY(sdb, box)) + 0.5;
        ctx.fillStyle = '#475569';
        ctx.fillText(`${sdb}`, box.x + box.w + 8, y);
      }
      ctx.fillStyle = '#475569';
      ctx.fillText('FS', box.x + box.w + 8, box.y - 10);
    }
    ctx.restore();

    // Clip plot contents cleanly inside graticule box
    ctx.save();
    ctx.beginPath();
    ctx.rect(box.x, box.y, box.w, box.h);
    ctx.clip();

    // 2. Draw Pre-FX, Sidechain B (optional), Memory Slot (optional), & Post-FX Traces in Curves mode
    if (!isWaterfall) {
      this.drawSpectrumTrace(ctx, this.preDb, box, false);
      if (this.showSidechainB && this.scValid) {
        this.drawSidechainTrace(ctx, this.scDb, box, 'rgba(251, 191, 36, 0.72)', [4, 3]);
      }
      if (this.memValid) {
        this.drawSidechainTrace(ctx, this.memDb, box, 'rgba(192, 132, 252, 0.82)', [2, 2]);
      }
      this.drawSpectrumTrace(ctx, this.postDb, box, true);
    }

    // 3. Draw Editable Curve Overlay (Filter, Spectral Delay, or Spectral Pan)
    if (this.editMode === 'filter') {
      this.drawFilterCurveOverlay(ctx, box, true);
    } else if (this.editMode === 'delay') {
      this.drawDelayCurveOverlay(ctx, box, true);
    } else if (this.editMode === 'pan') {
      this.drawPanCurveOverlay(ctx, box, true);
    } else {
      // Passive subtle curve indicators in View mode
      if (!this.filterBypassed) {
        this.drawFilterCurveOverlay(ctx, box, false);
      }
      if (!this.delayBypassed) {
        this.drawDelayCurveOverlay(ctx, box, false);
      }
      if (!this.panBypassed && this.panMode === 'curve') {
        this.drawPanCurveOverlay(ctx, box, false);
      }
    }

    // 4. Crosshair & Readout HUD
    if (this.hover) {
      const hx = Math.round(this.hover.x) + 0.5;
      const hy = Math.round(this.hover.y) + 0.5;
      ctx.strokeStyle = 'rgba(226, 232, 240, 0.3)';
      ctx.setLineDash([3, 3]);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(hx, box.y);
      ctx.lineTo(hx, box.y + box.h);
      ctx.moveTo(box.x, hy);
      ctx.lineTo(box.x + box.w, hy);
      ctx.stroke();
      ctx.setLineDash([]);

      const fStr = this.hover.freq >= 1000
        ? `${(this.hover.freq / 1000).toFixed(2)} kHz`
        : `${Math.round(this.hover.freq)} Hz`;
      let valStr;
      if (this.editMode === 'pan') {
        valStr = this.formatPanReadout(this.hover.pan);
      } else if (this.editMode === 'delay') {
        valStr = `${this.hover.ms} ms`;
      } else {
        valStr = this.hover.db <= -59.5
          ? '-∞ dB'
          : `${this.hover.db >= 0 ? '+' : ''}${this.hover.db.toFixed(1)} dB`;
      }
      const hudText = `${fStr}  ·  ${valStr}  ·  B${this.hover.band + 1}`;

      ctx.font = '11px "JetBrains Mono", ui-monospace, monospace';
      const tw = ctx.measureText(hudText).width;
      const hudX = box.x + box.w - tw - 22;
      const hudY = box.y + 10;
      ctx.fillStyle = 'rgba(23, 26, 33, 0.94)';
      ctx.fillRect(hudX, hudY, tw + 14, 22);
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.28)';
      ctx.strokeRect(hudX + 0.5, hudY + 0.5, tw + 13, 21);
      ctx.fillStyle = '#f4f4f6';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(hudText, hudX + 7, hudY + 11.5);
    }

    ctx.restore();

    // Crisp outer plot border
    ctx.strokeStyle = '#343b49';
    ctx.lineWidth = 1;
    ctx.strokeRect(box.x + 0.5, box.y + 0.5, box.w - 1, box.h - 1);
  }

  drawSidechainTrace(ctx, dbArray, box, strokeStyle = 'rgba(251, 191, 36, 0.72)', dash = [4, 3]) {
    const pts = this.visPoints;
    ctx.save();
    ctx.beginPath();
    for (let i = 0; i < pts; i++) {
      const x = box.x + (i / (pts - 1)) * box.w;
      const y = this.specDbToY(dbArray[i], box);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = strokeStyle;
    ctx.lineWidth = 1.35;
    ctx.setLineDash(dash);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }

  drawSpectrumTrace(ctx, dbArray, box, isPost) {
    const pts = this.visPoints;
    ctx.beginPath();
    for (let i = 0; i < pts; i++) {
      const x = box.x + (i / (pts - 1)) * box.w;
      const y = this.specDbToY(dbArray[i], box);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }

    if (isPost) {
      ctx.save();
      ctx.lineTo(box.x + box.w, box.y + box.h);
      ctx.lineTo(box.x, box.y + box.h);
      ctx.closePath();
      const grad = ctx.createLinearGradient(0, box.y, 0, box.y + box.h);
      grad.addColorStop(0, 'rgba(249, 115, 22, 0.28)');
      grad.addColorStop(0.7, 'rgba(249, 115, 22, 0.06)');
      grad.addColorStop(1, 'rgba(249, 115, 22, 0.0)');
      ctx.fillStyle = grad;
      ctx.fill();
      ctx.restore();

      ctx.beginPath();
      for (let i = 0; i < pts; i++) {
        const x = box.x + (i / (pts - 1)) * box.w;
        const y = this.specDbToY(dbArray[i], box);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = '#f97316';
      ctx.lineWidth = 1.8;
      ctx.stroke();
    } else {
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.45)';
      ctx.lineWidth = 1.25;
      ctx.stroke();
    }
  }

  drawFilterCurveOverlay(ctx, box, interactive) {
    const curve = this.filterCurveDb;
    const bandW = box.w / NUM_BANDS;
    const zeroY = this.filterDbToY(0, box);

    if (interactive) {
      ctx.strokeStyle = 'rgba(16, 185, 129, 0.45)';
      ctx.setLineDash([4, 4]);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(box.x, zeroY);
      ctx.lineTo(box.x + box.w, zeroY);
      ctx.stroke();
      ctx.setLineDash([]);

      for (let b = 0; b < NUM_BANDS; b++) {
        const bx = box.x + b * bandW;
        const by = this.filterDbToY(curve[b], box);
        ctx.fillStyle = curve[b] <= -59.5
          ? 'rgba(244, 63, 94, 0.2)'
          : 'rgba(16, 185, 129, 0.2)';
        const barTop = Math.min(by, zeroY);
        const barH = Math.max(1, Math.abs(by - zeroY));
        ctx.fillRect(bx + 0.5, barTop, Math.max(1, bandW - 1), barH);
      }
    }

    ctx.beginPath();
    for (let b = 0; b < NUM_BANDS; b++) {
      const cx = this.bandToX(b, box);
      const cy = this.filterDbToY(curve[b], box);
      if (b === 0) ctx.moveTo(cx, cy);
      else ctx.lineTo(cx, cy);
    }
    ctx.strokeStyle = interactive ? '#10b981' : 'rgba(16, 185, 129, 0.48)';
    ctx.lineWidth = interactive ? 2.2 : 1.25;
    ctx.stroke();
  }

  drawDelayCurveOverlay(ctx, box, interactive) {
    const curve = this.delayCurve;
    const spread = this.delaySpread;
    const bandW = box.w / NUM_BANDS;

    if (interactive) {
      for (let b = 0; b < NUM_BANDS; b++) {
        const bx = box.x + b * bandW;
        const by = this.delayNormToY(curve[b], box);
        ctx.fillStyle = 'rgba(167, 139, 250, 0.22)';
        ctx.fillRect(bx + 0.5, by, Math.max(1, bandW - 1), box.y + box.h - by);
      }
    }

    ctx.beginPath();
    for (let b = 0; b < NUM_BANDS; b++) {
      const cx = this.bandToX(b, box);
      const cy = this.delayNormToY(curve[b], box);
      if (b === 0) ctx.moveTo(cx, cy);
      else ctx.lineTo(cx, cy);
    }
    ctx.strokeStyle = interactive ? '#a78bfa' : 'rgba(167, 139, 250, 0.45)';
    ctx.lineWidth = interactive ? 2.0 : 1.2;
    ctx.stroke();

    if (interactive && Math.abs(spread) > 0.01) {
      ctx.beginPath();
      for (let b = 0; b < NUM_BANDS; b++) {
        const pos = b / (NUM_BANDS - 1);
        const eff = Math.max(0, Math.min(1, curve[b] + spread * (pos - 0.5)));
        const cx = this.bandToX(b, box);
        const cy = this.delayNormToY(eff, box);
        if (b === 0) ctx.moveTo(cx, cy);
        else ctx.lineTo(cx, cy);
      }
      ctx.strokeStyle = '#e9d5ff';
      ctx.setLineDash([5, 4]);
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  drawPanCurveOverlay(ctx, box, interactive) {
    const curve = this.panCurve;
    const bandW = box.w / NUM_BANDS;
    const midY = Math.round(this.panToY(0, box)) + 0.5;

    if (interactive) {
      // Dashed Center (C = 0%) reference line
      ctx.strokeStyle = 'rgba(232, 121, 249, 0.55)';
      ctx.setLineDash([5, 4]);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(box.x, midY);
      ctx.lineTo(box.x + box.w, midY);
      ctx.stroke();
      ctx.setLineDash([]);

      // 64 discrete pan bars rising from center toward L (top) or descending toward R (bottom)
      for (let b = 0; b < NUM_BANDS; b++) {
        const bx = box.x + b * bandW;
        const by = this.panToY(curve[b], box);
        const barTop = Math.min(by, midY);
        const barH = Math.max(1, Math.abs(by - midY));
        ctx.fillStyle = curve[b] < 0
          ? 'rgba(232, 121, 249, 0.28)'
          : 'rgba(192, 38, 211, 0.28)';
        ctx.fillRect(bx + 0.5, barTop, Math.max(1, bandW - 1), barH);
      }
    }

    // Continuous pan curve stroke
    ctx.beginPath();
    for (let b = 0; b < NUM_BANDS; b++) {
      const cx = this.bandToX(b, box);
      const cy = this.panToY(curve[b], box);
      if (b === 0) ctx.moveTo(cx, cy);
      else ctx.lineTo(cx, cy);
    }
    ctx.strokeStyle = interactive ? '#e879f9' : 'rgba(232, 121, 249, 0.45)';
    ctx.lineWidth = interactive ? 2.2 : 1.25;
    ctx.stroke();
  }
}
