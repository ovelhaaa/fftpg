/**
 * Interactive Logarithmic Spectrum Analyzer & Curve Editor Canvas (20 Hz - 20 kHz)
 * Renders Pre-FX ghost trace, Post-FX phosphor cyan trace, and allows direct drawing
 * of the 64-band Filter EQ mask or 64-band Spectral Delay time curve.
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

export class SpectrumCanvas {
  constructor(canvas, callbacks = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.callbacks = callbacks;

    this.width = 900;
    this.height = 340;
    this.pad = { top: 20, right: 54, bottom: 32, left: 48 };

    // Canvas mode: 'view' | 'filter' | 'delay'
    this.editMode = 'view';

    // State references updated by App
    this.filterCurveDb = new Array(NUM_BANDS).fill(0);
    this.filterBypassed = false;
    this.delayCurve = new Array(NUM_BANDS).fill(0.25);
    this.delaySpread = 0;
    this.delayBypassed = true;

    // Live smoothed spectrum data (256 log-spaced points for crisp curves)
    this.visPoints = 256;
    this.preDb = new Float32Array(this.visPoints).fill(SPEC_DB_MIN);
    this.postDb = new Float32Array(this.visPoints).fill(SPEC_DB_MIN);
    this.isAudioActive = false;

    // Pointer drawing state
    this.isDrawing = false;
    this.lastBand = -1;
    this.hover = null; // { x, y, freq, db, ms, band }

    this.rafId = null;
    this.dirty = true;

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
    }
    this.dirty = true;
  }

  syncCurves(state) {
    if (!state || !state.modules) return;
    this.filterCurveDb = state.modules.filter.curveDb.slice();
    this.filterBypassed = Boolean(state.modules.filter.bypass);
    this.delayCurve = state.modules.delay.curve.slice();
    this.delaySpread = Number(state.modules.delay.spread) || 0;
    this.delayBypassed = Boolean(state.modules.delay.bypass);
    this.dirty = true;
  }

  /**
   * Maps incoming FFT linear magnitude bins into 256 logarithmic display points.
   */
  pushSpectrumFrame(msg) {
    const { pre, post, fftSize, sampleRate } = msg;
    if (!pre || !post || !fftSize || !sampleRate) return;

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
      if (k0 === k1) {
        // Linear interpolation between adjacent FFT bins in low frequencies
        const exactBin = f0 / binHz;
        const lo = Math.max(0, Math.min(numBins - 1, Math.floor(exactBin)));
        const hi = Math.min(numBins - 1, lo + 1);
        const frac = exactBin - lo;
        prePeak = pre[lo] * (1 - frac) + pre[hi] * frac;
        postPeak = post[lo] * (1 - frac) + post[hi] * frac;
      } else {
        for (let k = k0; k <= k1; k++) {
          if (pre[k] > prePeak) prePeak = pre[k];
          if (post[k] > postPeak) postPeak = post[k];
        }
      }

      const rawPreDb = prePeak > 1e-6 ? 20 * Math.log10(prePeak) : SPEC_DB_MIN;
      const rawPostDb = postPeak > 1e-6 ? 20 * Math.log10(postPeak) : SPEC_DB_MIN;
      const clampedPre = Math.max(SPEC_DB_MIN, Math.min(SPEC_DB_MAX, rawPreDb));
      const clampedPost = Math.max(SPEC_DB_MIN, Math.min(SPEC_DB_MAX, rawPostDb));

      // Smooth temporal response (faster attack, smooth release)
      const prevPre = this.preDb[i];
      const prevPost = this.postDb[i];
      this.preDb[i] = clampedPre > prevPre
        ? prevPre * 0.45 + clampedPre * 0.55
        : prevPre * 0.78 + clampedPre * 0.22;
      this.postDb[i] = clampedPost > prevPost
        ? prevPost * 0.42 + clampedPost * 0.58
        : prevPost * 0.76 + clampedPost * 0.24;
    }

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
    this.hover = { x, y, freq, db, ms, band };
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
    }
  }

  onPointerDown(event) {
    if (event.button !== 0) return;
    const { x, y } = this.getLocalCoords(event);
    this.updateHover(x, y);
    if (this.editMode === 'filter' || this.editMode === 'delay') {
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

    // Deep obsidian oscilloscope screen background
    ctx.fillStyle = '#07090e';
    ctx.fillRect(0, 0, w, h);

    // Subtle recessed plot region
    ctx.fillStyle = '#0a0d14';
    ctx.fillRect(box.x, box.y, box.w, box.h);

    // 1. Graticule Grid (Logarithmic Frequency + dB / ms)
    ctx.save();
    ctx.lineWidth = 1;
    ctx.font = '11px "JetBrains Mono", ui-monospace, monospace';
    ctx.textBaseline = 'middle';

    // Vertical log frequency lines
    for (const f of FREQ_TICKS) {
      const x = Math.round(this.freqToX(f, box)) + 0.5;
      ctx.strokeStyle = f === 100 || f === 1000 || f === 10000
        ? 'rgba(148, 163, 184, 0.16)'
        : 'rgba(148, 163, 184, 0.08)';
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
      ctx.strokeStyle = db === 0
        ? 'rgba(148, 163, 184, 0.24)'
        : 'rgba(148, 163, 184, 0.08)';
      ctx.beginPath();
      ctx.moveTo(box.x, y);
      ctx.lineTo(box.x + box.w, y);
      ctx.stroke();

      ctx.fillStyle = db === 0 ? '#94a3b8' : '#64748b';
      ctx.textAlign = 'right';
      const label = db === -60 ? '-∞' : db > 0 ? `+${db}` : `${db}`;
      ctx.fillText(label, box.x - 8, y);
    }

    // Left axis unit label
    ctx.fillStyle = '#475569';
    ctx.textAlign = 'right';
    ctx.fillText('dB', box.x - 8, box.y - 10);

    // Right axis: Delay ms scale when in delay edit mode, otherwise Spectrum dBFS
    if (this.editMode === 'delay') {
      const msTicks = [2000, 1500, 1000, 500, 0];
      ctx.textAlign = 'left';
      for (const ms of msTicks) {
        const y = Math.round(this.delayNormToY(ms / 2000, box)) + 0.5;
        ctx.fillStyle = '#a78bfa';
        ctx.fillText(`${ms}`, box.x + box.w + 8, y);
      }
      ctx.fillStyle = '#7c3aed';
      ctx.fillText('ms', box.x + box.w + 8, box.y - 10);
    } else {
      const specTicks = [0, -24, -48, -72];
      ctx.textAlign = 'left';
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

    // 2. Draw Pre-FX Ghost Spectrum
    this.drawSpectrumTrace(ctx, this.preDb, box, false);

    // 3. Draw Post-FX Luminous Spectrum
    this.drawSpectrumTrace(ctx, this.postDb, box, true);

    // 4. Draw Editable Curve Overlay (Filter or Spectral Delay)
    if (this.editMode === 'filter') {
      this.drawFilterCurveOverlay(ctx, box, true);
    } else if (this.editMode === 'delay') {
      this.drawDelayCurveOverlay(ctx, box, true);
    } else {
      // Subtle passive indicator of active filter or delay curve in View mode
      if (!this.filterBypassed) {
        this.drawFilterCurveOverlay(ctx, box, false);
      }
      if (!this.delayBypassed) {
        this.drawDelayCurveOverlay(ctx, box, false);
      }
    }

    // 5. Crosshair & Readout HUD
    if (this.hover) {
      const hx = Math.round(this.hover.x) + 0.5;
      const hy = Math.round(this.hover.y) + 0.5;
      ctx.strokeStyle = 'rgba(226, 232, 240, 0.25)';
      ctx.setLineDash([3, 3]);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(hx, box.y);
      ctx.lineTo(hx, box.y + box.h);
      ctx.moveTo(box.x, hy);
      ctx.lineTo(box.x + box.w, hy);
      ctx.stroke();
      ctx.setLineDash([]);

      // Coordinate readout badge (top-right inside plot)
      const fStr = this.hover.freq >= 1000
        ? `${(this.hover.freq / 1000).toFixed(2)} kHz`
        : `${Math.round(this.hover.freq)} Hz`;
      const valStr = this.editMode === 'delay'
        ? `${this.hover.ms} ms`
        : this.hover.db <= -59.5
          ? '-∞ dB'
          : `${this.hover.db >= 0 ? '+' : ''}${this.hover.db.toFixed(1)} dB`;
      const hudText = `${fStr}  ·  ${valStr}  ·  B${this.hover.band + 1}`;

      ctx.font = '11px "JetBrains Mono", ui-monospace, monospace';
      const tw = ctx.measureText(hudText).width;
      const hudX = box.x + box.w - tw - 22;
      const hudY = box.y + 10;
      ctx.fillStyle = 'rgba(9, 11, 16, 0.88)';
      ctx.fillRect(hudX, hudY, tw + 14, 22);
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.25)';
      ctx.strokeRect(hudX + 0.5, hudY + 0.5, tw + 13, 21);
      ctx.fillStyle = '#e2e8f0';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(hudText, hudX + 7, hudY + 11.5);
    }

    ctx.restore();

    // Crisp outer plot border
    ctx.strokeStyle = '#232a3b';
    ctx.lineWidth = 1;
    ctx.strokeRect(box.x + 0.5, box.y + 0.5, box.w - 1, box.h - 1);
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
      // Save path for fill
      ctx.save();
      ctx.lineTo(box.x + box.w, box.y + box.h);
      ctx.lineTo(box.x, box.y + box.h);
      ctx.closePath();
      const grad = ctx.createLinearGradient(0, box.y, 0, box.y + box.h);
      grad.addColorStop(0, 'rgba(34, 211, 238, 0.26)');
      grad.addColorStop(0.7, 'rgba(34, 211, 238, 0.06)');
      grad.addColorStop(1, 'rgba(34, 211, 238, 0.0)');
      ctx.fillStyle = grad;
      ctx.fill();
      ctx.restore();

      // Re-stroke luminous phosphor cyan line
      ctx.beginPath();
      for (let i = 0; i < pts; i++) {
        const x = box.x + (i / (pts - 1)) * box.w;
        const y = this.specDbToY(dbArray[i], box);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = '#22d3ee';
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
      // 0 dB unity reference dashed line
      ctx.strokeStyle = 'rgba(16, 185, 129, 0.35)';
      ctx.setLineDash([4, 4]);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(box.x, zeroY);
      ctx.lineTo(box.x + box.w, zeroY);
      ctx.stroke();
      ctx.setLineDash([]);

      // 64 discrete band bars
      for (let b = 0; b < NUM_BANDS; b++) {
        const bx = box.x + b * bandW;
        const by = this.filterDbToY(curve[b], box);
        ctx.fillStyle = curve[b] <= -59.5
          ? 'rgba(244, 63, 94, 0.14)'
          : 'rgba(16, 185, 129, 0.16)';
        const barTop = Math.min(by, zeroY);
        const barH = Math.max(1, Math.abs(by - zeroY));
        ctx.fillRect(bx + 0.5, barTop, Math.max(1, bandW - 1), barH);
      }
    }

    // Continuous curve line
    ctx.beginPath();
    for (let b = 0; b < NUM_BANDS; b++) {
      const cx = this.bandToX(b, box);
      const cy = this.filterDbToY(curve[b], box);
      if (b === 0) ctx.moveTo(cx, cy);
      else ctx.lineTo(cx, cy);
    }
    ctx.strokeStyle = interactive ? '#10b981' : 'rgba(16, 185, 129, 0.38)';
    ctx.lineWidth = interactive ? 2.2 : 1.2;
    ctx.stroke();
  }

  drawDelayCurveOverlay(ctx, box, interactive) {
    const curve = this.delayCurve;
    const spread = this.delaySpread;
    const bandW = box.w / NUM_BANDS;

    if (interactive) {
      // Base 64-band delay bars
      for (let b = 0; b < NUM_BANDS; b++) {
        const bx = box.x + b * bandW;
        const by = this.delayNormToY(curve[b], box);
        ctx.fillStyle = 'rgba(167, 139, 250, 0.18)';
        ctx.fillRect(bx + 0.5, by, Math.max(1, bandW - 1), box.y + box.h - by);
      }
    }

    // Drawn base curve
    ctx.beginPath();
    for (let b = 0; b < NUM_BANDS; b++) {
      const cx = this.bandToX(b, box);
      const cy = this.delayNormToY(curve[b], box);
      if (b === 0) ctx.moveTo(cx, cy);
      else ctx.lineTo(cx, cy);
    }
    ctx.strokeStyle = interactive ? '#a78bfa' : 'rgba(167, 139, 250, 0.35)';
    ctx.lineWidth = interactive ? 2.0 : 1.1;
    ctx.stroke();

    // Effective tilted curve when Spread/Tilt is non-zero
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
}
