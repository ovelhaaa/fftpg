/**
 * Spectral Lab — FFT Playground
 * Main Vanilla JS Application Controller
 */

import { SpectralAudioEngine } from './audio/engine.js';
import {
  FACTORY_PRESETS,
  NUM_BANDS,
  cloneState,
  createDefaultState,
  createFlatDelayCurve,
  createFlatFilterCurve,
  invertFilterCurve,
  parseAndValidatePresetJson,
  serializePresetJson,
  smoothCurve,
} from './dsp/presets.js';
import { ModularRackUI } from './ui/rack.js';
import { SpectrumCanvas } from './ui/spectrum-canvas.js';

function formatClock(sec) {
  const s = Math.max(0, Math.floor(sec || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

function linearToDbStr(peak) {
  if (!peak || peak < 1e-4) return '-∞ dB';
  const db = 20 * Math.log10(peak);
  return `${db.toFixed(1)} dB`;
}

function linearToPct(peak) {
  if (!peak || peak < 1e-4) return 0;
  const db = Math.max(-60, Math.min(0, 20 * Math.log10(peak)));
  return ((db + 60) / 60) * 100;
}

class SpectralLabApp {
  constructor() {
    this.state = createDefaultState();
    this.canvasEditMode = 'view'; // 'view' | 'filter' | 'delay'
    this.sampleRate = 48000;
    this.statusTimer = null;

    this.dom = {
      audioToggleBtn: document.getElementById('btn-audio-toggle'),
      audioStateLabel: document.getElementById('audio-state-label'),
      statusBanner: document.getElementById('status-banner'),
      presetSelect: document.getElementById('preset-select'),
      exportJsonBtn: document.getElementById('btn-export-json'),
      importJsonBtn: document.getElementById('btn-import-json'),
      importJsonInput: document.getElementById('input-import-json'),

      // Source tabs & panes
      sourceTabs: Array.from(document.querySelectorAll('[data-source]')),
      sourcePanes: {
        internal: document.getElementById('source-panel-internal'),
        file: document.getElementById('source-panel-file'),
        mic: document.getElementById('source-panel-mic'),
      },
      genModeBtns: Array.from(document.querySelectorAll('[data-gen-mode]')),
      audioFileInput: document.getElementById('input-audio-file'),
      fileInfo: document.getElementById('file-info'),
      filePlayBtn: document.getElementById('btn-file-play'),
      fileLoopBtn: document.getElementById('btn-file-loop'),
      fileTime: document.getElementById('file-time'),
      fileProgressFill: document.getElementById('file-progress-fill'),
      micStatus: document.getElementById('mic-status'),
      micGainSlider: document.getElementById('ctrl-mic-gain'),
      micGainVal: document.getElementById('val-mic-gain'),

      // Peak meters
      meterInFill: document.getElementById('meter-in-fill'),
      meterOutFill: document.getElementById('meter-out-fill'),
      meterInDb: document.getElementById('meter-in-db'),
      meterOutDb: document.getElementById('meter-out-db'),

      // Global STFT controls
      fftSizeBtns: Array.from(document.querySelectorAll('[data-fft-size]')),
      overlapBtns: Array.from(document.querySelectorAll('[data-overlap]')),
      windowBtns: Array.from(document.querySelectorAll('[data-window]')),
      dryWetSlider: document.getElementById('ctrl-dry-wet'),
      dryWetVal: document.getElementById('val-dry-wet'),
      srReadout: document.getElementById('stft-sr-readout'),
      specLatency: document.getElementById('spec-latency'),
      specBinRes: document.getElementById('spec-bin-res'),
      specHop: document.getElementById('spec-hop'),

      // Canvas & toolbar
      canvas: document.getElementById('spectrum-canvas'),
      canvasModeBtns: Array.from(document.querySelectorAll('[data-canvas-mode]')),
      canvasFilterTools: document.getElementById('canvas-filter-tools'),
      canvasFilterReset: document.getElementById('btn-canvas-filter-reset'),
      canvasFilterInvert: document.getElementById('btn-canvas-filter-invert'),
      canvasFilterSmooth: document.getElementById('btn-canvas-filter-smooth'),
      canvasDelayTools: document.getElementById('canvas-delay-tools'),
      canvasDelayFlat: document.getElementById('btn-canvas-delay-flat'),
      canvasDelayUp: document.getElementById('btn-canvas-delay-up'),
      canvasDelayDown: document.getElementById('btn-canvas-delay-down'),

      // Signal flow & rack
      flowChain: document.getElementById('signal-flow-chain'),
      rack: document.getElementById('modular-rack'),
    };

    this.engine = new SpectralAudioEngine({
      onSpectrum: (msg) => this.handleSpectrumMessage(msg),
      onConfigured: (info) => {
        if (info.sampleRate) this.sampleRate = info.sampleRate;
        this.updateStftSpecs();
      },
      onFileEnded: () => {
        this.dom.filePlayBtn.textContent = 'Play';
      },
      onMicReady: (label) => {
        this.dom.micStatus.textContent = `Ativo: ${label}`;
      },
      onMicError: (errMsg) => {
        this.dom.micStatus.textContent = errMsg;
        this.showBanner(errMsg, true);
      },
    });

    this.canvas = new SpectrumCanvas(this.dom.canvas, {
      onFilterCurveChange: (curveDb) => {
        this.state.modules.filter.curveDb = curveDb;
        if (this.state.modules.filter.bypass) {
          this.state.modules.filter.bypass = false;
          this.engine.setModuleParam('filter', 'bypass', false);
          this.rackUI.render(this.state, this.canvasEditMode === 'view' ? null : this.canvasEditMode);
        }
        this.engine.setModuleParam('filter', 'curveDb', curveDb);
        this.updateFilterCardSummary();
      },
      onDelayCurveChange: (curve) => {
        this.state.modules.delay.curve = curve;
        if (this.state.modules.delay.bypass) {
          this.state.modules.delay.bypass = false;
          this.engine.setModuleParam('delay', 'bypass', false);
          this.rackUI.render(this.state, this.canvasEditMode === 'view' ? null : this.canvasEditMode);
        }
        this.engine.setModuleParam('delay', 'curve', curve);
      },
    });

    this.rackUI = new ModularRackUI(this.dom.rack, this.dom.flowChain, {
      onReorder: (newOrder) => {
        this.state.chainOrder = newOrder;
        this.engine.setChainOrder(newOrder);
        this.rackUI.render(this.state, this.canvasEditMode === 'view' ? null : this.canvasEditMode);
      },
      onParamChange: (moduleId, key, value) => {
        this.state.modules[moduleId][key] = value;
        this.engine.setModuleParam(moduleId, key, value);
        this.canvas.syncCurves(this.state);
        // Re-render rack when discrete toggles or bypasses change so button states stay exact
        if (
          key === 'bypass' ||
          key === 'freeze' ||
          key === 'phaseMode' ||
          key === 'phaseLock' ||
          key === 'invert' ||
          key === 'zeroPhase'
        ) {
          this.rackUI.render(this.state, this.canvasEditMode === 'view' ? null : this.canvasEditMode);
        }
      },
      onToggleCanvasEdit: (moduleId) => {
        const nextMode = this.canvasEditMode === moduleId ? 'view' : moduleId;
        this.setCanvasEditMode(nextMode);
      },
      onFilterAction: (action) => this.applyFilterCurveAction(action),
      onDelayAction: (action) => this.applyDelayCurveAction(action),
    });

    this.bindControls();
    this.syncUiFromState();
    this.startFileProgressLoop();
  }

  bindControls() {
    // Primary Start / Stop Audio CTA
    this.dom.audioToggleBtn.addEventListener('click', () => this.toggleAudio());

    // Source tabs
    this.dom.sourceTabs.forEach((tab) => {
      tab.addEventListener('click', async () => {
        const src = tab.dataset.source;
        this.selectSourceTab(src);
        await this.engine.setSourceType(src);
      });
    });

    // Internal generator modes
    this.dom.genModeBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.genMode;
        this.dom.genModeBtns.forEach((b) => {
          const active = b.dataset.genMode === mode;
          b.classList.toggle('is-selected', active);
          b.setAttribute('aria-pressed', String(active));
        });
        this.engine.setInternalMode(mode);
      });
    });

    // File player
    this.dom.audioFileInput.addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      this.dom.fileInfo.textContent = `Decodificando ${file.name}...`;
      try {
        const info = await this.engine.loadAudioFile(file);
        if (info) {
          this.dom.fileInfo.textContent = `${info.name} (${formatClock(info.duration)} · ${info.channels}ch)`;
          this.dom.filePlayBtn.disabled = false;
          this.dom.filePlayBtn.textContent = 'Play';
          this.dom.fileTime.textContent = `00:00 / ${formatClock(info.duration)}`;
          this.dom.fileProgressFill.style.width = '0%';
          this.showBanner(`Arquivo carregado: ${info.name}`);
        }
      } catch (err) {
        this.dom.fileInfo.textContent = 'Falha ao decodificar arquivo de áudio.';
        this.showBanner(`Erro ao ler arquivo: ${err.message || 'formato não suportado'}`, true);
      }
      e.target.value = '';
    });

    this.dom.filePlayBtn.addEventListener('click', async () => {
      if (!this.engine.isRunning) {
        await this.toggleAudio();
      }
      const playing = this.engine.toggleFilePlayback();
      this.dom.filePlayBtn.textContent = playing ? 'Pause' : 'Play';
    });

    this.dom.fileLoopBtn.addEventListener('click', () => {
      const next = !this.engine.fileLoop;
      this.engine.setFileLoop(next);
      this.dom.fileLoopBtn.textContent = `Loop: ${next ? 'On' : 'Off'}`;
      this.dom.fileLoopBtn.classList.toggle('is-accent-active', next);
      this.dom.fileLoopBtn.setAttribute('aria-pressed', String(next));
    });

    // Mic gain
    this.dom.micGainSlider.addEventListener('input', () => {
      const val = Number(this.dom.micGainSlider.value);
      this.dom.micGainVal.textContent = `${Math.round(val * 100)}%`;
      this.engine.setMicGain(val);
    });

    // Global STFT controls
    this.dom.fftSizeBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const fftSize = Number(btn.dataset.fftSize);
        this.state.global.fftSize = fftSize;
        this.engine.configureStft(fftSize, this.state.global.overlap, this.state.global.windowType);
        this.updateGlobalStftUi();
      });
    });

    this.dom.overlapBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const overlap = Number(btn.dataset.overlap);
        this.state.global.overlap = overlap;
        this.engine.configureStft(this.state.global.fftSize, overlap, this.state.global.windowType);
        this.updateGlobalStftUi();
      });
    });

    this.dom.windowBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const windowType = btn.dataset.window;
        this.state.global.windowType = windowType;
        this.engine.configureStft(this.state.global.fftSize, this.state.global.overlap, windowType);
        this.updateGlobalStftUi();
      });
    });

    this.dom.dryWetSlider.addEventListener('input', () => {
      const val = Number(this.dom.dryWetSlider.value);
      this.state.global.dryWet = val;
      this.dom.dryWetVal.textContent = `${Math.round(val * 100)}%`;
      this.engine.setDryWet(val);
    });

    this.dom.dryWetSlider.addEventListener('dblclick', () => {
      this.state.global.dryWet = 1.0;
      this.dom.dryWetSlider.value = '1';
      this.dom.dryWetVal.textContent = '100%';
      this.engine.setDryWet(1.0);
    });

    // Canvas mode buttons
    this.dom.canvasModeBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        this.setCanvasEditMode(btn.dataset.canvasMode);
      });
    });

    this.dom.canvasFilterReset.addEventListener('click', () => this.applyFilterCurveAction('reset'));
    this.dom.canvasFilterInvert.addEventListener('click', () => this.applyFilterCurveAction('invert'));
    this.dom.canvasFilterSmooth.addEventListener('click', () => this.applyFilterCurveAction('smooth'));
    this.dom.canvasDelayFlat.addEventListener('click', () => this.applyDelayCurveAction('flat'));
    this.dom.canvasDelayUp.addEventListener('click', () => this.applyDelayCurveAction('rampUp'));
    this.dom.canvasDelayDown.addEventListener('click', () => this.applyDelayCurveAction('rampDown'));

    // Presets & JSON Export / Import
    this.dom.presetSelect.addEventListener('change', () => {
      const presetId = this.dom.presetSelect.value;
      if (presetId === 'init') {
        this.loadState(createDefaultState());
        this.showBanner('Preset carregado: Neutro (Init)');
        return;
      }
      const preset = FACTORY_PRESETS.find((p) => p.id === presetId);
      if (preset) {
        this.loadState(cloneState(preset.state));
        this.showBanner(`Preset carregado: ${preset.name} — ${preset.description}`);
      }
    });

    this.dom.exportJsonBtn.addEventListener('click', () => this.exportJson());
    this.dom.importJsonBtn.addEventListener('click', () => this.dom.importJsonInput.click());
    this.dom.importJsonInput.addEventListener('change', (e) => this.handleImportJson(e));
  }

  async toggleAudio() {
    if (this.engine.isRunning) {
      await this.engine.stop();
      this.canvas.setAudioActive(false);
      document.body.dataset.audioState = 'idle';
      this.dom.audioToggleBtn.textContent = 'Iniciar Áudio';
      this.dom.audioToggleBtn.classList.remove('is-running');
      this.dom.audioToggleBtn.setAttribute('aria-pressed', 'false');
      this.dom.audioStateLabel.textContent = 'Em espera';
      this.updateMeters(0, 0);
      return;
    }

    try {
      this.dom.audioToggleBtn.disabled = true;
      await this.engine.start(this.state);
      this.sampleRate = this.engine.getSampleRate();
      this.canvas.setAudioActive(true);
      document.body.dataset.audioState = 'running';
      this.dom.audioToggleBtn.textContent = 'Parar Áudio';
      this.dom.audioToggleBtn.classList.add('is-running');
      this.dom.audioToggleBtn.setAttribute('aria-pressed', 'true');
      this.dom.audioStateLabel.textContent = 'Ativo';
      this.updateStftSpecs();
    } catch (err) {
      this.showBanner(`Falha ao iniciar motor de áudio: ${err.message || err}`, true);
    } finally {
      this.dom.audioToggleBtn.disabled = false;
    }
  }

  selectSourceTab(src) {
    this.dom.sourceTabs.forEach((tab) => {
      const selected = tab.dataset.source === src;
      tab.classList.toggle('is-selected', selected);
      tab.setAttribute('aria-selected', String(selected));
    });
    Object.keys(this.dom.sourcePanes).forEach((key) => {
      this.dom.sourcePanes[key].hidden = key !== src;
    });
  }

  setCanvasEditMode(mode) {
    this.canvasEditMode = mode;
    this.canvas.setEditMode(mode);

    this.dom.canvasModeBtns.forEach((btn) => {
      btn.classList.toggle('is-selected', btn.dataset.canvasMode === mode);
    });
    this.dom.canvasFilterTools.hidden = mode !== 'filter';
    this.dom.canvasDelayTools.hidden = mode !== 'delay';
    this.rackUI.render(this.state, mode === 'view' ? null : mode);
  }

  applyFilterCurveAction(action) {
    let next = this.state.modules.filter.curveDb.slice();
    if (action === 'reset') {
      next = createFlatFilterCurve(0);
    } else if (action === 'invert') {
      next = invertFilterCurve(next);
    } else if (action === 'smooth') {
      next = smoothCurve(next, -60, 6);
    }
    this.state.modules.filter.curveDb = next;
    this.engine.setModuleParam('filter', 'curveDb', next);
    this.canvas.syncCurves(this.state);
    this.updateFilterCardSummary();
  }

  applyDelayCurveAction(action) {
    let next;
    if (action === 'flat') {
      next = createFlatDelayCurve(0.25);
    } else if (action === 'rampUp') {
      next = Array.from({ length: NUM_BANDS }, (_, i) => Number((0.05 + 0.85 * (i / (NUM_BANDS - 1))).toFixed(3)));
    } else {
      next = Array.from({ length: NUM_BANDS }, (_, i) => Number((0.9 - 0.85 * (i / (NUM_BANDS - 1))).toFixed(3)));
    }
    this.state.modules.delay.curve = next;
    this.engine.setModuleParam('delay', 'curve', next);
    this.canvas.syncCurves(this.state);
  }

  updateFilterCardSummary() {
    const card = this.dom.rack.querySelector('[data-module-id="filter"] .module-hint');
    if (!card) return;
    const curve = this.state.modules.filter.curveDb;
    const cutCount = curve.filter((v) => v <= -59.5).length;
    const maxDb = Math.max(...curve);
    const minDb = Math.min(...curve);
    card.textContent = `64 bandas log (20 Hz–20 kHz) · Pico ${maxDb >= 0 ? '+' : ''}${maxDb.toFixed(1)} dB · Mín ${minDb <= -59.5 ? '-∞' : `${minDb.toFixed(1)} dB`}${cutCount > 0 ? ` · ${cutCount} cortes` : ''}`;
  }

  loadState(newState) {
    this.state = newState;
    this.engine.applyFullState(this.state);
    this.syncUiFromState();
  }

  syncUiFromState() {
    this.updateGlobalStftUi();
    this.canvas.syncCurves(this.state);
    this.rackUI.render(this.state, this.canvasEditMode === 'view' ? null : this.canvasEditMode);
  }

  updateGlobalStftUi() {
    const g = this.state.global;
    this.dom.fftSizeBtns.forEach((btn) => {
      btn.classList.toggle('is-selected', Number(btn.dataset.fftSize) === g.fftSize);
    });
    this.dom.overlapBtns.forEach((btn) => {
      btn.classList.toggle('is-selected', Number(btn.dataset.overlap) === g.overlap);
    });
    this.dom.windowBtns.forEach((btn) => {
      btn.classList.toggle('is-selected', btn.dataset.window === g.windowType);
    });
    this.dom.dryWetSlider.value = String(g.dryWet);
    this.dom.dryWetVal.textContent = `${Math.round(g.dryWet * 100)}%`;
    this.updateStftSpecs();
  }

  updateStftSpecs() {
    const { fftSize, overlap } = this.state.global;
    const sr = this.sampleRate || 48000;
    const hop = fftSize / overlap;
    const latencyMs = ((fftSize - 1) / sr) * 1000;
    const binHz = sr / fftSize;

    this.dom.srReadout.textContent = `${(sr / 1000).toFixed(1)} kHz`;
    this.dom.specLatency.textContent = `${latencyMs.toFixed(1)} ms`;
    this.dom.specBinRes.textContent = `${binHz.toFixed(1)} Hz`;
    this.dom.specHop.textContent = `${hop} smp`;
  }

  handleSpectrumMessage(msg) {
    this.canvas.pushSpectrumFrame(msg);
    this.updateMeters(msg.peakIn || 0, msg.peakOut || 0);
  }

  updateMeters(peakIn, peakOut) {
    this.dom.meterInFill.style.width = `${linearToPct(peakIn)}%`;
    this.dom.meterOutFill.style.width = `${linearToPct(peakOut)}%`;
    this.dom.meterInDb.textContent = linearToDbStr(peakIn);
    this.dom.meterOutDb.textContent = linearToDbStr(peakOut);
  }

  exportJson() {
    const json = serializePresetJson(this.state);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const safeName = (this.state.presetName || 'spectral-lab-preset')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');
    a.href = url;
    a.download = `${safeName || 'spectral-lab-preset'}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    this.showBanner(`Preset exportado como ${a.download}`);
  }

  async handleImportJson(event) {
    const file = event.target.files && event.target.files[0];
    if (!file) return;
    try {
      const text = await file.text();
      const validated = parseAndValidatePresetJson(text);
      this.loadState(validated);
      this.dom.presetSelect.value = 'init';
      this.showBanner(`Preset importado com sucesso: ${validated.presetName}`);
    } catch (err) {
      this.showBanner(err.message || 'Erro ao importar JSON.', true);
    }
    event.target.value = '';
  }

  showBanner(message, isError = false) {
    const el = this.dom.statusBanner;
    el.textContent = message;
    el.classList.toggle('is-error', isError);
    el.hidden = false;

    if (this.statusTimer) window.clearTimeout(this.statusTimer);
    this.statusTimer = window.setTimeout(() => {
      el.hidden = true;
    }, isError ? 6000 : 3500);
  }

  startFileProgressLoop() {
    window.setInterval(() => {
      if (!this.engine.fileBuffer) return;
      const { current, duration } = this.engine.getFilePlaybackPosition();
      if (duration > 0) {
        this.dom.fileTime.textContent = `${formatClock(current)} / ${formatClock(duration)}`;
        this.dom.fileProgressFill.style.width = `${Math.min(100, (current / duration) * 100)}%`;
      }
    }, 150);
  }
}

window.addEventListener('DOMContentLoaded', () => {
  window.__spectralLabApp = new SpectralLabApp();
});
