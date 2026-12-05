/**
 * Real-Data Waveform, Loop Region, Playhead, Output Meter & Spectrum Canvas View.
 * Never renders decorative dummy data; supports hiding revealing spectral plots in Blind Mode.
 */

import { Radix2FFT } from '../dsp/core/fft.js';

const SPEC_FFT = 1024;
let specFft = null;
let specHann = null;

function ensureSpecFft() {
  if (!specFft) {
    specFft = new Radix2FFT(SPEC_FFT);
    specHann = new Float32Array(SPEC_FFT);
    for (let i = 0; i < SPEC_FFT; i++) {
      specHann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (SPEC_FFT - 1)));
    }
  }
  return { fft: specFft, hann: specHann };
}

export class AuditionWaveformView {
  constructor(canvas, options = {}) {
    this.canvas = canvas;
    this.ctx2d = canvas ? canvas.getContext('2d') : null;
    this.viewMode = 'waveform'; // 'waveform' | 'spectrum' | 'spectrogram'
    this.blindMaskVisuals = false;
    this.onSeek = options.onSeek || (() => {});

    this._bundle = null;
    this._activeTrackId = 'dry';
    this._positionSec = 0;
    this._durationSec = 2.0;
    this._loopStartSec = 0;
    this._loopEndSec = 2.0;
    this._peaks = null;
    this._peaksTrackKey = '';
    this._spectrogramImg = null;
    this._spectrogramTrackKey = '';

    if (this.canvas) {
      this.canvas.addEventListener('pointerdown', (e) => {
        if (!this._durationSec) return;
        const rect = this.canvas.getBoundingClientRect();
        const norm = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
        this.onSeek(norm * this._durationSec);
      });
    }
  }

  setViewMode(mode) {
    this.viewMode = mode === 'spectrum' || mode === 'spectrogram' ? mode : 'waveform';
    this.render();
  }

  setBlindMaskVisuals(masked) {
    this.blindMaskVisuals = Boolean(masked);
    this.render();
  }

  setState({ bundle, activeTrackId, positionSec, durationSec, loopStartSec, loopEndSec }) {
    if (bundle !== undefined) this._bundle = bundle;
    if (activeTrackId !== undefined) this._activeTrackId = activeTrackId;
    if (positionSec !== undefined) this._positionSec = positionSec;
    if (durationSec !== undefined) this._durationSec = durationSec;
    if (loopStartSec !== undefined) this._loopStartSec = loopStartSec;
    if (loopEndSec !== undefined) this._loopEndSec = loopEndSec;
    this.render();
  }

  _getAlignedSampleWindow(audioBuffer, offsetSec = 0) {
    const sr = audioBuffer.sampleRate || 48000;
    const totalLen = audioBuffer.length;
    const startSample = offsetSec > 0
      ? Math.max(0, Math.min(totalLen - 1, Math.floor(offsetSec * sr)))
      : 0;
    const spanSamples = this._durationSec > 0
      ? Math.max(1, Math.min(totalLen - startSample, Math.floor(this._durationSec * sr)))
      : totalLen - startSample;
    const endSample = Math.min(totalLen, startSample + spanSamples);
    return { startSample, endSample, spanLen: Math.max(1, endSample - startSample) };
  }

  _computeWaveformPeaks(audioBuffer, numCols, offsetSec = 0) {
    const { startSample, spanLen } = this._getAlignedSampleWindow(audioBuffer, offsetSec);
    const key = `${this._bundle?.caseId}:${this._activeTrackId}:${numCols}:${startSample}:${spanLen}`;
    if (this._peaks && this._peaksTrackKey === key) return this._peaks;

    const ch0 = audioBuffer.getChannelData(0);
    const ch1 = audioBuffer.numberOfChannels > 1 ? audioBuffer.getChannelData(1) : ch0;
    const minArr = new Float32Array(numCols);
    const maxArr = new Float32Array(numCols);
    const step = Math.max(1, Math.floor(spanLen / numCols));

    for (let x = 0; x < numCols; x++) {
      const start = startSample + Math.floor((x * spanLen) / numCols);
      const end = Math.min(startSample + spanLen, start + step);
      let mn = 1;
      let mx = -1;
      const stride = Math.max(1, Math.floor((end - start) / 64));
      for (let i = start; i < end; i += stride) {
        const s = 0.5 * (ch0[i] + ch1[i]);
        if (s < mn) mn = s;
        if (s > mx) mx = s;
      }
      if (mn > mx) {
        mn = 0;
        mx = 0;
      }
      minArr[x] = mn;
      maxArr[x] = mx;
    }

    this._peaks = { minArr, maxArr };
    this._peaksTrackKey = key;
    return this._peaks;
  }

  render() {
    if (!this.ctx2d || !this.canvas) return;
    const w = this.canvas.width;
    const h = this.canvas.height;
    const g = this.ctx2d;

    g.clearRect(0, 0, w, h);
    g.fillStyle = '#181b22';
    g.fillRect(0, 0, w, h);

    const track = this._bundle?.tracks?.get(this._activeTrackId);
    if (!track || !track.buffer) {
      g.fillStyle = '#6b7280';
      g.font = '12px monospace';
      g.fillText('Nenhum áudio carregado', 14, h / 2 + 4);
      return;
    }

    if (this.blindMaskVisuals && this.viewMode !== 'waveform') {
      g.fillStyle = '#9ca3af';
      g.font = '12px monospace';
      g.fillText('Visualização espectral oculta no Modo Blind', 14, h / 2 + 4);
      this._drawPlayheadAndLoop(g, w, h);
      return;
    }

    const offsetSec = track.latencyOffsetSec || 0;
    if (this.viewMode === 'spectrum') {
      this._drawSpectrum(g, w, h, track.buffer, offsetSec);
    } else if (this.viewMode === 'spectrogram') {
      this._drawSpectrogram(g, w, h, track.buffer, offsetSec);
    } else {
      this._drawWaveform(g, w, h, track.buffer, offsetSec);
    }

    this._drawPlayheadAndLoop(g, w, h);
  }

  _drawWaveform(g, w, h, audioBuffer, offsetSec = 0) {
    const { minArr, maxArr } = this._computeWaveformPeaks(audioBuffer, w, offsetSec);
    const mid = h / 2;
    g.strokeStyle = '#374151';
    g.beginPath();
    g.moveTo(0, mid);
    g.lineTo(w, mid);
    g.stroke();

    g.fillStyle = this.blindMaskVisuals ? '#60a5fa' : '#f97316';
    for (let x = 0; x < w; x++) {
      const yTop = mid - maxArr[x] * (mid - 6);
      const yBot = mid - minArr[x] * (mid - 6);
      g.fillRect(x, yTop, 1, Math.max(1, yBot - yTop));
    }
  }

  _drawSpectrum(g, w, h, audioBuffer, offsetSec) {
    const sr = audioBuffer.sampleRate || 48000;
    const ch0 = audioBuffer.getChannelData(0);
    const centerSample = Math.floor((this._positionSec + offsetSec) * sr);
    const start = Math.max(0, Math.min(ch0.length - SPEC_FFT, centerSample - (SPEC_FFT >> 1)));
    const { fft, hann } = ensureSpecFft();
    const re = new Float32Array(SPEC_FFT);
    const im = new Float32Array(SPEC_FFT);
    for (let i = 0; i < SPEC_FFT; i++) {
      re[i] = (ch0[start + i] || 0) * hann[i];
    }
    fft.forward(re, im);

    const numBins = (SPEC_FFT >> 1) + 1;
    g.strokeStyle = '#f97316';
    g.lineWidth = 1.5;
    g.beginPath();
    for (let x = 0; x < w; x++) {
      const norm = x / Math.max(1, w - 1);
      const hz = 20 * Math.pow((sr * 0.48) / 20, norm);
      const k = Math.max(1, Math.min(numBins - 1, Math.round((hz * SPEC_FFT) / sr)));
      const mag = Math.hypot(re[k], im[k]) / (SPEC_FFT * 0.25);
      const db = Math.max(-72, Math.min(0, 20 * Math.log10(Math.max(1e-6, mag))));
      const y = h - 8 - ((db + 72) / 72) * (h - 16);
      if (x === 0) g.moveTo(x, y);
      else g.lineTo(x, y);
    }
    g.stroke();
  }

  _drawSpectrogram(g, w, h, audioBuffer, offsetSec = 0) {
    const { startSample, endSample, spanLen } = this._getAlignedSampleWindow(audioBuffer, offsetSec);
    const key = `${this._bundle?.caseId}:${this._activeTrackId}:${w}x${h}:${startSample}:${spanLen}`;
    if (!this._spectrogramImg || this._spectrogramTrackKey !== key) {
      const img = g.createImageData(w, h);
      const ch0 = audioBuffer.getChannelData(0);
      const { fft, hann } = ensureSpecFft();
      const re = new Float32Array(SPEC_FFT);
      const im = new Float32Array(SPEC_FFT);
      const sr = audioBuffer.sampleRate || 48000;
      const numBins = (SPEC_FFT >> 1) + 1;
      const usableSpan = Math.max(1, endSample - startSample - SPEC_FFT);

      for (let x = 0; x < w; x++) {
        const start = startSample + Math.floor((x / w) * usableSpan);
        for (let i = 0; i < SPEC_FFT; i++) {
          re[i] = (ch0[start + i] || 0) * hann[i];
          im[i] = 0;
        }
        fft.forward(re, im);
        for (let y = 0; y < h; y++) {
          const normY = 1 - y / Math.max(1, h - 1);
          const hz = 30 * Math.pow((sr * 0.45) / 30, normY);
          const k = Math.max(1, Math.min(numBins - 1, Math.round((hz * SPEC_FFT) / sr)));
          const mag = Math.hypot(re[k], im[k]) / (SPEC_FFT * 0.25);
          const db = Math.max(-68, Math.min(0, 20 * Math.log10(Math.max(1e-6, mag))));
          const normVal = (db + 68) / 68;
          const idx = (y * w + x) * 4;
          img.data[idx] = Math.round(24 + normVal * 225);
          img.data[idx + 1] = Math.round(27 + normVal * normVal * 115);
          img.data[idx + 2] = Math.round(34 + (1 - normVal) * 48);
          img.data[idx + 3] = 255;
        }
      }
      this._spectrogramImg = img;
      this._spectrogramTrackKey = key;
    }
    g.putImageData(this._spectrogramImg, 0, 0);
  }

  _drawPlayheadAndLoop(g, w, h) {
    const dur = Math.max(0.05, this._durationSec || 1);
    const lx0 = (this._loopStartSec / dur) * w;
    const lx1 = (this._loopEndSec / dur) * w;
    if (this._loopStartSec > 0.01 || this._loopEndSec < dur - 0.01) {
      g.fillStyle = 'rgba(249, 115, 22, 0.14)';
      g.fillRect(lx0, 0, Math.max(2, lx1 - lx0), h);
      g.strokeStyle = 'rgba(249, 115, 22, 0.75)';
      g.beginPath();
      g.moveTo(lx0, 0);
      g.lineTo(lx0, h);
      g.moveTo(lx1, 0);
      g.lineTo(lx1, h);
      g.stroke();
    }

    const px = Math.max(0, Math.min(w - 1, (this._positionSec / dur) * w));
    g.strokeStyle = '#ffffff';
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(px, 0);
    g.lineTo(px, h);
    g.stroke();
    g.lineWidth = 1;
  }
}
