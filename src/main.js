/**
 * Spectral Lab — FFT Playground (v2)
 * Main Vanilla JS Application Controller
 */

import { ENGINE_STATES, SpectralAudioEngine } from './audio/engine.js';
import {
  FACTORY_PRESETS,
  NUM_BANDS,
  buildFactoryMemoryAsset,
  cloneState,
  createDefaultState,
  createFlatDelayCurve,
  createFlatFilterCurve,
  createFlatPanCurve,
  invertFilterCurve,
  parseAndValidatePresetJson,
  serializePresetJson,
  smoothCurve,
} from './dsp/presets.js';
import { ModularRackUI } from './ui/rack.js';
import { SpectrumCanvas } from './ui/spectrum-canvas.js';
import { TransportMacrosUI } from './ui/transport-macros.js';
import { ModulationLabUI } from './ui/modulation-lab.js';
import { ManualDrawerUI } from './ui/manual-drawer.js';
import {
  createDefaultModulationState,
  mergeModulationPatch,
} from './dsp/modulation/default-state.js';
import {
  analyzeChainResources,
  formatResourceBytes,
} from './dsp/resources/resource-model.js';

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
    if (!this.state.modulation) {
      this.state.modulation = createDefaultModulationState();
    }
    this.canvasViewMode = 'curves'; // 'curves' | 'waterfall'
    this.canvasEditMode = 'view'; // 'view' | 'filter' | 'delay' | 'pan'
    this.sampleRate = 48000;
    this.statusTimer = null;
    this.recTimerInterval = null;

    // Vocoder Synth keyboard state
    this.vocOctave = 3; // C3 = MIDI 48 (range C1..C5)
    this.pcKeyboardEnabled = true;
    this.activePcKeys = new Map(); // KeyboardEvent.code -> midiNote
    this.activePointerNotes = new Map(); // pointerId -> midiNote
    this.lastActiveVocNotes = [];

    this.dom = {
      audioToggleBtn: document.getElementById('btn-audio-toggle'),
      audioStateLabel: document.getElementById('audio-state-label'),
      recToggleBtn: document.getElementById('btn-rec-toggle'),
      recBtnLabel: document.getElementById('rec-btn-label'),
      recTimer: document.getElementById('rec-timer'),
      statusBanner: document.getElementById('status-banner'),
      statusBannerText: document.getElementById('status-banner-text'),
      recoverAudioBtn: document.getElementById('btn-recover-audio'),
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

      // Sidechain / Carrier (Channel B)
      scStateLabel: document.getElementById('sc-state-label'),
      scTabs: Array.from(document.querySelectorAll('[data-sc-source]')),
      scPanes: {
        synth: document.getElementById('sc-panel-synth'),
        file: document.getElementById('sc-panel-file'),
        noise: document.getElementById('sc-panel-noise'),
      },
      vocWaveBtns: Array.from(document.querySelectorAll('[data-voc-wave]')),
      vocChordBtns: Array.from(document.querySelectorAll('[data-voc-chord]')),
      vocOffBtn: document.getElementById('btn-voc-off'),
      vocHoldBtn: document.getElementById('btn-voc-hold'),
      vocKeyboard: document.getElementById('voc-keyboard'),
      vocKeys: Array.from(document.querySelectorAll('#voc-keyboard [data-key-offset]')),
      vocOctDownBtn: document.getElementById('btn-voc-oct-down'),
      vocOctUpBtn: document.getElementById('btn-voc-oct-up'),
      vocOctaveLabel: document.getElementById('voc-octave-label'),
      vocPcKeysBtn: document.getElementById('btn-voc-pc-keys'),
      midiStatusLabel: document.getElementById('midi-status-label'),
      midiConnectBtn: document.getElementById('btn-midi-connect'),
      scFileInput: document.getElementById('input-sc-file'),
      scFileInfo: document.getElementById('sc-file-info'),
      scFilePlayBtn: document.getElementById('btn-sc-file-play'),
      scFileLoopBtn: document.getElementById('btn-sc-file-loop'),
      scFileTime: document.getElementById('sc-file-time'),
      scFileProgressFill: document.getElementById('sc-file-progress-fill'),
      scGainSlider: document.getElementById('ctrl-sc-gain'),
      scGainVal: document.getElementById('val-sc-gain'),
      meterScFill: document.getElementById('meter-sc-fill'),
      meterScDb: document.getElementById('meter-sc-db'),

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
      specMemActive: document.getElementById('spec-mem-active'),
      specChainDeps: document.getElementById('spec-chain-deps'),

      // Canvas & toolbar
      canvas: document.getElementById('spectrum-canvas'),
      legendScB: document.getElementById('legend-sc-b'),
      toggleScOverlayBtn: document.getElementById('btn-toggle-sc-overlay'),
      canvasViewBtns: Array.from(document.querySelectorAll('[data-canvas-view]')),
      canvasModeBtns: Array.from(document.querySelectorAll('[data-canvas-mode]')),
      canvasFilterTools: document.getElementById('canvas-filter-tools'),
      canvasFilterReset: document.getElementById('btn-canvas-filter-reset'),
      canvasFilterInvert: document.getElementById('btn-canvas-filter-invert'),
      canvasFilterSmooth: document.getElementById('btn-canvas-filter-smooth'),
      canvasDelayTools: document.getElementById('canvas-delay-tools'),
      canvasDelayFlat: document.getElementById('btn-canvas-delay-flat'),
      canvasDelayUp: document.getElementById('btn-canvas-delay-up'),
      canvasDelayDown: document.getElementById('btn-canvas-delay-down'),
      canvasPanTools: document.getElementById('canvas-pan-tools'),
      canvasPanCenter: document.getElementById('btn-canvas-pan-center'),
      canvasPanAlternate: document.getElementById('btn-canvas-pan-alternate'),
      canvasPanFan: document.getElementById('btn-canvas-pan-fan'),
      canvasPanSmooth: document.getElementById('btn-canvas-pan-smooth'),

      // Signal flow & rack
      flowChain: document.getElementById('signal-flow-chain'),
      rack: document.getElementById('modular-rack'),

      // M4 Spectral Memory Bank
      memBankStatus: document.getElementById('mem-bank-status'),
      memCapturePoint: document.getElementById('mem-capture-point'),
      memCaptureMode: document.getElementById('mem-capture-mode'),
      memCaptureRepr: document.getElementById('mem-capture-repr'),
      memCaptureChan: document.getElementById('mem-capture-chan'),
      memCaptureDur: document.getElementById('mem-capture-dur'),
      memCaptureDurVal: document.getElementById('val-mem-dur'),
      memSlotsList: document.getElementById('mem-slots-list'),
      memExportBtn: document.getElementById('btn-mem-export'),
      memImportBtn: document.getElementById('btn-mem-import'),
      memImportInput: document.getElementById('input-mem-import'),

      // M6.1 UI containers
      transportBar: document.getElementById('transport-bar'),
      performanceMacros: document.getElementById('performance-macros'),
      modulationLab: document.getElementById('modulation-lab'),
      openManualBtn: document.getElementById('btn-open-manual'),
      manualBackdrop: document.getElementById('manual-backdrop'),
      manualDrawer: document.getElementById('manual-drawer'),
    };
    this.selectedMemorySlotId = 'M1';
    this.memoryBankSummary = null;

    this.engine = new SpectralAudioEngine({
      onSpectrum: (msg) => this.handleSpectrumMessage(msg),
      onConfigured: (info) => {
        if (info.sampleRate) this.sampleRate = info.sampleRate;
        this.updateStftSpecs();
      },
      onAudioReady: (info) => {
        if (info.sampleRate) this.sampleRate = info.sampleRate;
        this.updateStftSpecs();
      },
      onEngineStateChange: (ev) => {
        this.syncEngineStateUi(ev);
      },
      onProcessorError: (errMsg, meta = {}) => {
        if (meta.recovering) {
          this.showBanner(`Falha no AudioWorklet: ${errMsg} Tentando recuperação automática...`, true, {
            persistent: true,
            showRecover: false,
          });
        } else {
          this.showBanner(`Falha no AudioWorklet: ${errMsg}`, true, {
            persistent: true,
            showRecover: Boolean(meta.canManualRecover),
          });
        }
      },
      onRecovered: (info) => {
        this.showBanner(
          info && info.automatic
            ? 'Motor AudioWorklet DSP recuperado automaticamente com estado preservado.'
            : 'Motor AudioWorklet DSP recuperado com sucesso.',
          false
        );
      },
      onTransactionTimeout: () => {
        this.showBanner('Reconfiguração STFT demorou mais que o esperado; verifique o motor de áudio.', true);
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
      onRecordingSaved: (filename) => {
        this.syncRecordingUi(false);
        if (filename) {
          this.showBanner(`Gravação salva: ${filename}`);
        }
      },
      onRecordingError: (errMsg) => {
        this.syncRecordingUi(false);
        this.showBanner(errMsg, true);
      },
      onVocoderNotesChange: (activeMidiNotes) => {
        this.lastActiveVocNotes = activeMidiNotes;
        this.updateVocoderKeyboardHighlights(activeMidiNotes);
      },
      onMidiStatus: (status) => {
        this.updateMidiStatusUi(status);
      },
      onModulationTelemetry: (telemetry) => {
        this.handleModulationTelemetry(telemetry);
      },
      onModulationAck: (ack) => {
        if (!ack) return;
        const rejected = ack.status === 'rejected' || ack.ok === false;
        if (rejected) {
          const msgText = ack.error || ack.reason || 'Alteração de modulação rejeitada.';
          this.showBanner(`Modulação: ${msgText}`, true);
          if (ack.isLatestRequested && ack.modulation) {
            this.state.modulation = ack.modulation;
            if (this.transportMacrosUI) this.transportMacrosUI.syncState(this.state.modulation);
            if (this.modulationLabUI) this.modulationLabUI.syncState(this.state.modulation);
          }
          return;
        }
        // Only overwrite interactive UI controls if this ACK matches the latest requested revision
        // so rapid slider drags are never reverted by older in-flight ACKs.
        if (ack.isLatestRequested && ack.modulation) {
          this.state.modulation = ack.modulation;
          if (this.transportMacrosUI) this.transportMacrosUI.syncState(this.state.modulation);
          if (this.modulationLabUI) this.modulationLabUI.syncState(this.state.modulation);
        }
      },
      onMidiLearnStatus: (learnMsg) => {
        if (this.modulationLabUI) {
          this.modulationLabUI.setLearnStatus(learnMsg);
        }
        if (learnMsg && learnMsg.error) {
          this.showBanner(`MIDI Learn: ${learnMsg.error}`, true);
        } else if (learnMsg && learnMsg.learnedBinding) {
          const b = learnMsg.learnedBinding;
          if (this.state.modulation && Array.isArray(learnMsg.bindings)) {
            this.state.modulation.midiBindings = learnMsg.bindings.map((x) => ({ ...x }));
          }
          this.showBanner(`MIDI aprendido: CC/Note #${b.controller} → ${b.destination}`);
        } else if (learnMsg && learnMsg.learning) {
          this.showBanner(`MIDI Learn armado para ${learnMsg.learnTarget} — mova um controle MIDI.`);
        }
      },
      onSidechainFileEnded: () => {
        if (this.dom.scFilePlayBtn) this.dom.scFilePlayBtn.textContent = 'Play';
      },
      onMemoryBank: (summary, importResult) => {
        if (summary) this.updateMemoryBankUi(summary);
        if (importResult && !importResult.ok) {
          this.showBanner(`Erro ao importar memória: ${importResult.error}`, true);
        } else if (importResult && importResult.ok) {
          this.showBanner(`Memória importada no slot ${importResult.slotId}`);
        }
      },
      onMemoryExport: (slotId, asset) => {
        if (!asset) {
          this.showBanner(`Slot ${slotId} está vazio — nada para exportar.`, true);
          return;
        }
        const blob = new Blob([JSON.stringify(asset, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `spectral-memory-${slotId.toLowerCase()}.json`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        this.showBanner(`Slot ${slotId} exportado como ${a.download}`);
      },
    });

    this.canvas = new SpectrumCanvas(this.dom.canvas, {
      onFilterCurveChange: (curveDb) => {
        this.state.modules.filter.curveDb = curveDb;
        if (this.state.modules.filter.bypass) {
          this.state.modules.filter.bypass = false;
          this.engine.setModuleParam('filter', 'bypass', false);
          this.rackUI.syncState(this.state, this.canvasEditMode === 'view' ? null : this.canvasEditMode);
        }
        this.engine.setModuleParam('filter', 'curveDb', curveDb);
        this.updateFilterCardSummary();
      },
      onDelayCurveChange: (curve) => {
        this.state.modules.delay.curve = curve;
        if (this.state.modules.delay.bypass) {
          this.state.modules.delay.bypass = false;
          this.engine.setModuleParam('delay', 'bypass', false);
          this.rackUI.syncState(this.state, this.canvasEditMode === 'view' ? null : this.canvasEditMode);
          this.updateStftSpecs();
        }
        this.engine.setModuleParam('delay', 'curve', curve);
      },
      onPanCurveChange: (curvePan) => {
        this.state.modules.pan.curvePan = curvePan;
        let needSync = false;
        if (this.state.modules.pan.bypass) {
          this.state.modules.pan.bypass = false;
          this.engine.setModuleParam('pan', 'bypass', false);
          needSync = true;
        }
        if (this.state.modules.pan.mode !== 'curve') {
          this.state.modules.pan.mode = 'curve';
          this.engine.setModuleParam('pan', 'mode', 'curve');
          needSync = true;
        }
        if (needSync) {
          this.rackUI.syncState(this.state, this.canvasEditMode === 'view' ? null : this.canvasEditMode);
          this.updateStftSpecs();
        }
        this.engine.setModuleParam('pan', 'curvePan', curvePan);
      },
    });

    this.rackUI = new ModularRackUI(this.dom.rack, this.dom.flowChain, {
      onReorder: (newOrder) => {
        this.state.chainOrder = newOrder;
        this.engine.setChainOrder(newOrder);
        this.rackUI.render(this.state, this.canvasEditMode === 'view' ? null : this.canvasEditMode);
        this.updateStftSpecs();
      },
      onParamChange: (moduleId, key, value) => {
        this.state.modules[moduleId][key] = value;
        this.engine.setModuleParam(moduleId, key, value);
        this.canvas.syncCurves(this.state);
        // Surgically sync discrete toggles / bypasses / warp amount / vocoder routing & bands without destroying DOM focus
        if (
          key === 'bypass' ||
          key === 'freeze' ||
          key === 'phaseMode' ||
          key === 'phaseLock' ||
          key === 'invert' ||
          key === 'zeroPhase' ||
          key === 'mode' ||
          key === 'routing' ||
          key === 'bands' ||
          key === 'source' ||
          key === 'operation' ||
          key === 'selectMode' ||
          key === 'hold' ||
          key === 'infinite' ||
          key === 'outputComp' ||
          key === 'stereoMode' ||
          key === 'envResolution' ||
          key === 'syncMode' ||
          key === 'syncDivision' ||
          key === 'memorySlot' ||
          (moduleId === 'warp' && key === 'amount')
        ) {
          this.rackUI.syncState(this.state, this.canvasEditMode === 'view' ? null : this.canvasEditMode);
          if (key === 'bypass' || key === 'source' || key === 'memorySlot') {
            this.updateStftSpecs();
          }
        }
      },
      onOpenModMatrixForDest: (destId) => {
        if (this.modulationLabUI) {
          this.modulationLabUI.openMatrixWithRouteForDestination(destId);
        }
      },
      onOpenModuleHelp: (moduleId) => {
        if (this.manualDrawer) {
          this.manualDrawer.openTopic(`module:${moduleId}`);
        }
      },
      onSelectiveFreezeCapture: () => {
        this.engine.triggerSelectiveFreezeCapture();
      },
      onBloomClear: () => {
        this.engine.clearBloomMemory();
      },
      onResonatorClear: () => {
        this.engine.clearResonatorMemory();
      },
      onDiffusionReverbClear: () => {
        this.engine.clearDiffusionReverbMemory();
      },
      onFeedbackMatrixClear: () => {
        this.engine.clearFeedbackMatrixMemory();
      },
      onGranulatorSpawn: () => {
        this.engine.requestGranulatorSpawn();
      },
      onGranulatorClear: () => {
        this.engine.clearGranulatorHistory();
      },
      onLooperCommand: (action, options) => {
        this.engine.sendLooperCommand(action, options || {});
      },
      onLooperCaptureMemory: (slotId) => {
        this.engine.captureLooperToMemory(slotId || 'M1');
      },
      onScramblerReseed: () => {
        this.engine.reseedScrambler();
      },
      onToggleCanvasEdit: (moduleId) => {
        const nextMode = this.canvasEditMode === moduleId ? 'view' : moduleId;
        this.setCanvasEditMode(nextMode);
      },
      onFilterAction: (action) => this.applyFilterCurveAction(action),
      onDelayAction: (action) => this.applyDelayCurveAction(action),
      onPanAction: (action) => this.applyPanCurveAction(action),
    });

    this.transportMacrosUI = new TransportMacrosUI(
      this.dom.transportBar,
      this.dom.performanceMacros,
      {
        onTransportChange: (patch) => {
          if (!this.state.modulation) this.state.modulation = createDefaultModulationState();
          if (typeof patch.bpm === 'number') this.state.modulation.transport.bpm = patch.bpm;
          if (typeof patch.playing === 'boolean') this.state.modulation.transport.playing = patch.playing;
          if (typeof patch.timeSignatureNumerator === 'number') {
            this.state.modulation.transport.timeSignatureNumerator = patch.timeSignatureNumerator;
          }
          if (typeof patch.timeSignatureDenominator === 'number') {
            this.state.modulation.transport.timeSignatureDenominator = patch.timeSignatureDenominator;
          }
          this.engine.setTransport(patch);
        },
        onTapTempo: (timestampMs) => {
          this.engine.tapTempo(timestampMs);
        },
        onMacroValueChange: (macroId, value, snap) => {
          if (!this.state.modulation) this.state.modulation = createDefaultModulationState();
          const m = this.state.modulation.macros?.find((x) => x.id === macroId);
          if (m) m.value = value;
          this.engine.setMacroValue(macroId, value, snap);
        },
        onMacroConfigChange: (macrosArray) => {
          this.applyModulationPatchPatch({ macros: macrosArray });
        },
        onArmMidiLearn: (dest, opts) => {
          this.engine.initMidi?.().catch(() => {});
          this.engine.armMidiLearn(dest, opts);
        },
      }
    );

    this.modulationLabUI = new ModulationLabUI(this.dom.modulationLab, {
      onModulationPatch: (patch) => {
        this.applyModulationPatchPatch(patch);
      },
      onTriggerManual: (routeId) => {
        this.engine.triggerManual(routeId);
      },
      onTriggerLfoOneShot: (lfoId) => {
        if (!this.state.modulation) this.state.modulation = createDefaultModulationState();
        const triggers = Array.isArray(this.state.modulation.triggers)
          ? this.state.modulation.triggers
          : [];
        const dest = `${lfoId}Trigger`;
        let route = triggers.find((r) => r.source === 'manual' && r.destination === dest && r.enabled !== false);
        if (!route) {
          route = {
            id: `trig_manual_${lfoId}`,
            enabled: true,
            source: 'manual',
            destination: dest,
            quantize: 'immediate',
          };
          triggers.push(route);
          this.applyModulationPatchPatch({ triggers });
        }
        this.engine.triggerManual(route.id);
      },
      onInitMidi: () => {
        this.engine.initMidi().catch(() => {});
      },
      onArmMidiLearn: (dest, opts) => {
        this.engine.initMidi?.().catch(() => {});
        this.engine.armMidiLearn(dest, opts);
      },
      onCancelMidiLearn: () => {
        this.engine.cancelMidiLearn();
      },
    });

    this.manualDrawer = new ManualDrawerUI(this.dom.manualDrawer, this.dom.manualBackdrop, {
      onLoadPreset: (presetId) => {
        this.loadPresetById(presetId);
      },
    });

    this.populatePresetSelect();
    this.bindControls();
    this.applyAuditionHandoffIfPresent();
    this.syncUiFromState();
    this.startFileProgressLoop();
  }

  applyAuditionHandoffIfPresent() {
    try {
      const params = new URLSearchParams(window.location.search);
      if (params.get('handoff') !== 'm81') return false;
      const raw = localStorage.getItem('fftpg-playground-handoff-v1');
      if (!raw) return false;
      const handoff = JSON.parse(raw);
      if (!handoff || handoff.schema !== 'fftpg.playground-handoff') return false;

      const nextState = createDefaultState();
      if (handoff.stft) {
        if (handoff.stft.fftSize) nextState.global.fftSize = handoff.stft.fftSize;
        if (handoff.stft.overlap) nextState.global.overlap = handoff.stft.overlap;
        if (handoff.stft.windowType) nextState.global.windowType = handoff.stft.windowType;
      }
      for (const id of Object.keys(nextState.modules)) {
        nextState.modules[id].bypass = true;
      }
      if (Array.isArray(handoff.chainOrder) && handoff.chainOrder.length === nextState.chainOrder.length) {
        nextState.chainOrder = handoff.chainOrder.slice();
      }
      if (handoff.modules && typeof handoff.modules === 'object') {
        for (const [modId, modParams] of Object.entries(handoff.modules)) {
          if (nextState.modules[modId] && modParams && typeof modParams === 'object') {
            nextState.modules[modId] = { ...nextState.modules[modId], ...modParams };
          }
        }
      }
      nextState.presetName = `M8.1: ${handoff.caseId} (${handoff.candidateId})`;
      nextState.auditionSettings = {
        seed: handoff.seed,
        internalPolicies: handoff.internalPolicies,
        explicitSeeds: handoff.explicitSeeds || null,
      };
      this.loadState(nextState);
      const prep = Array.isArray(handoff.prepNotes) && handoff.prepNotes.length > 0
        ? ` · Preparação: ${handoff.prepNotes.join(' ')}`
        : '';
      this.showBanner(`Candidato M8.1 carregado: ${handoff.label || handoff.candidateId}${prep}`, false, { persistent: true });
      return true;
    } catch {
      return false;
    }
  }

  populatePresetSelect() {
    const sel = this.dom.presetSelect;
    if (!sel) return;
    const existing = new Set(Array.from(sel.options).map((o) => o.value));
    for (const preset of FACTORY_PRESETS) {
      if (!existing.has(preset.id)) {
        const opt = document.createElement('option');
        opt.value = preset.id;
        opt.textContent = preset.name;
        sel.appendChild(opt);
      }
    }
  }

  bindControls() {
    // Primary Start / Stop Audio CTA, Direct Output Rec Button & Manual DSP Recovery
    this.dom.audioToggleBtn.addEventListener('click', () => this.toggleAudio());
    this.dom.recToggleBtn.addEventListener('click', () => this.toggleRecording());
    if (this.dom.recoverAudioBtn) {
      this.dom.recoverAudioBtn.addEventListener('click', () => this.handleManualRecovery());
    }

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

    // Canvas view mode (Curves vs Waterfall)
    this.dom.canvasViewBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        this.setCanvasViewMode(btn.dataset.canvasView);
      });
    });

    // Canvas edit mode (View / Filter / Delay / Pan)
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
    this.dom.canvasPanCenter.addEventListener('click', () => this.applyPanCurveAction('center'));
    this.dom.canvasPanAlternate.addEventListener('click', () => this.applyPanCurveAction('alternate'));
    this.dom.canvasPanFan.addEventListener('click', () => this.applyPanCurveAction('fan'));
    this.dom.canvasPanSmooth.addEventListener('click', () => this.applyPanCurveAction('smooth'));

    // Presets & JSON Export / Import + Manual Drawer
    this.dom.presetSelect.addEventListener('change', () => {
      this.loadPresetById(this.dom.presetSelect.value);
    });

    if (this.dom.openManualBtn) {
      this.dom.openManualBtn.addEventListener('click', () => {
        this.manualDrawer?.openTopic('stft');
      });
    }

    this.dom.exportJsonBtn.addEventListener('click', () => this.exportJson());
    this.dom.importJsonBtn.addEventListener('click', () => this.dom.importJsonInput.click());
    this.dom.importJsonInput.addEventListener('change', (e) => this.handleImportJson(e));

    this.bindSidechainControls();
  }

  bindSidechainControls() {
    // Sidechain B source tabs
    this.dom.scTabs.forEach((tab) => {
      tab.addEventListener('click', () => {
        const src = tab.dataset.scSource;
        this.selectSidechainTab(src);
        this.engine.setSidechainSourceType(src);
      });
    });

    // Vocoder Synth waveform buttons
    this.dom.vocWaveBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const wave = btn.dataset.vocWave;
        this.dom.vocWaveBtns.forEach((b) => {
          const active = b.dataset.vocWave === wave;
          b.classList.toggle('is-selected', active);
          b.setAttribute('aria-pressed', String(active));
        });
        this.engine.setVocoderWave(wave);
      });
    });

    // Quick chords
    const QUICK_CHORDS = {
      cm9: [48, 51, 55, 58, 62],
      abmaj7: [44, 48, 51, 55, 60],
      fm9: [41, 48, 51, 55, 56],
      g7: [43, 47, 50, 53, 55],
    };

    this.dom.vocChordBtns.forEach((btn) => {
      btn.addEventListener('click', async () => {
        const chordId = btn.dataset.vocChord;
        const notes = QUICK_CHORDS[chordId];
        if (!notes) return;
        if (!this.engine.isRunning) {
          await this.toggleAudio();
          if (!this.engine.isRunning) return;
        }
        if (this.engine.sidechainSourceType !== 'synth') {
          this.selectSidechainTab('synth');
          this.engine.setSidechainSourceType('synth');
        }
        this.engine.playVocoderChord(notes);
      });
    });

    this.dom.vocOffBtn.addEventListener('click', () => {
      this.activePcKeys.clear();
      this.activePointerNotes.clear();
      this.engine.vocoderAllNotesOff();
    });

    this.dom.vocHoldBtn.addEventListener('click', () => {
      const next = !this.engine.vocoderHold;
      this.engine.setVocoderHold(next);
      this.dom.vocHoldBtn.classList.toggle('is-accent-active', next);
      this.dom.vocHoldBtn.setAttribute('aria-pressed', String(next));
    });

    // Clickable 1-octave mini-keyboard (pointer events without stuck notes)
    const releasePointerNote = (pointerId) => {
      if (!this.activePointerNotes.has(pointerId)) return;
      const midi = this.activePointerNotes.get(pointerId);
      this.activePointerNotes.delete(pointerId);
      this.engine.vocoderNoteOff(midi);
    };

    this.dom.vocKeys.forEach((keyEl) => {
      keyEl.addEventListener('pointerdown', async (e) => {
        e.preventDefault();
        const offset = Number(keyEl.dataset.keyOffset);
        const midi = (this.vocOctave + 1) * 12 + offset;
        if (!this.engine.isRunning) {
          await this.toggleAudio();
          if (!this.engine.isRunning) return;
        }
        if (this.engine.sidechainSourceType !== 'synth') {
          this.selectSidechainTab('synth');
          this.engine.setSidechainSourceType('synth');
        }
        try {
          keyEl.setPointerCapture(e.pointerId);
        } catch {
          // ignore if capture unavailable
        }
        this.activePointerNotes.set(e.pointerId, midi);
        this.engine.vocoderNoteOn(midi, 0.85);
      });

      keyEl.addEventListener('pointerup', (e) => releasePointerNote(e.pointerId));
      keyEl.addEventListener('pointercancel', (e) => releasePointerNote(e.pointerId));
      keyEl.addEventListener('lostpointercapture', (e) => releasePointerNote(e.pointerId));
    });

    // Octave controls (C1 .. C5, default C3)
    const updateOctave = (delta) => {
      const next = Math.max(1, Math.min(5, this.vocOctave + delta));
      if (next === this.vocOctave) return;
      this.vocOctave = next;
      this.dom.vocOctaveLabel.textContent = `C${this.vocOctave}`;
      this.updateVocoderKeyboardHighlights(this.lastActiveVocNotes);
    };
    this.dom.vocOctDownBtn.addEventListener('click', () => updateOctave(-1));
    this.dom.vocOctUpBtn.addEventListener('click', () => updateOctave(1));

    // PC Keyboard toggle
    this.dom.vocPcKeysBtn.addEventListener('click', () => {
      this.pcKeyboardEnabled = !this.pcKeyboardEnabled;
      this.dom.vocPcKeysBtn.classList.toggle('is-accent-active', this.pcKeyboardEnabled);
      this.dom.vocPcKeysBtn.setAttribute('aria-pressed', String(this.pcKeyboardEnabled));
      if (!this.pcKeyboardEnabled && this.activePcKeys.size > 0) {
        for (const midi of this.activePcKeys.values()) {
          this.engine.vocoderNoteOff(midi);
        }
        this.activePcKeys.clear();
      }
    });

    // PC QWERTY Keyboard mapping (A W S E D F T G Y H U J K)
    const QWERTY_OFFSET_MAP = {
      KeyA: 0,
      KeyW: 1,
      KeyS: 2,
      KeyE: 3,
      KeyD: 4,
      KeyF: 5,
      KeyT: 6,
      KeyG: 7,
      KeyY: 8,
      KeyH: 9,
      KeyU: 10,
      KeyJ: 11,
      KeyK: 12,
    };

    const isEditableTarget = (target) => {
      if (!target) return false;
      const tag = target.tagName;
      return tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || target.isContentEditable;
    };

    window.addEventListener('keydown', (e) => {
      if (!this.pcKeyboardEnabled || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      if (this.engine.sidechainSourceType !== 'synth' || !this.engine.isRunning) return;
      if (isEditableTarget(e.target)) return;

      const offset = QWERTY_OFFSET_MAP[e.code];
      if (offset === undefined) return;
      if (this.activePcKeys.has(e.code)) return;

      const midi = (this.vocOctave + 1) * 12 + offset;
      this.activePcKeys.set(e.code, midi);
      this.engine.vocoderNoteOn(midi, 0.85);
    });

    window.addEventListener('keyup', (e) => {
      if (!this.activePcKeys.has(e.code)) return;
      const midi = this.activePcKeys.get(e.code);
      this.activePcKeys.delete(e.code);
      this.engine.vocoderNoteOff(midi);
    });

    window.addEventListener('blur', () => {
      if (this.activePcKeys.size > 0) {
        for (const midi of this.activePcKeys.values()) {
          this.engine.vocoderNoteOff(midi);
        }
        this.activePcKeys.clear();
      }
      if (this.activePointerNotes.size > 0) {
        for (const midi of this.activePointerNotes.values()) {
          this.engine.vocoderNoteOff(midi);
        }
        this.activePointerNotes.clear();
      }
    });

    // Web MIDI Connect button
    this.dom.midiConnectBtn.addEventListener('click', async () => {
      const status = await this.engine.initMidi();
      if (status && status.error) {
        this.showBanner(status.error, !status.supported ? false : true);
      } else if (status && status.connected) {
        this.showBanner(`MIDI conectado: ${status.deviceName}`);
      } else if (status && status.supported) {
        this.showBanner('Web MIDI pronto — conecte um controlador USB/MIDI.');
      }
    });

    // Sidechain File B player
    this.dom.scFileInput.addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      this.dom.scFileInfo.textContent = `Decodificando ${file.name}...`;
      try {
        const info = await this.engine.loadSidechainFile(file);
        if (info) {
          this.dom.scFileInfo.textContent = `${info.name} (${formatClock(info.duration)} · ${info.channels}ch)`;
          this.dom.scFilePlayBtn.disabled = false;
          this.dom.scFilePlayBtn.textContent = 'Play';
          this.dom.scFileTime.textContent = `00:00 / ${formatClock(info.duration)}`;
          this.dom.scFileProgressFill.style.width = '0%';
          this.showBanner(`Arquivo B carregado: ${info.name}`);
        }
      } catch (err) {
        this.dom.scFileInfo.textContent = 'Falha ao decodificar arquivo B.';
        this.showBanner(`Erro ao ler arquivo B: ${err.message || 'formato não suportado'}`, true);
      }
      e.target.value = '';
    });

    this.dom.scFilePlayBtn.addEventListener('click', async () => {
      if (!this.engine.isRunning) {
        await this.toggleAudio();
        if (!this.engine.isRunning) return;
      }
      const playing = this.engine.toggleSidechainFilePlayback();
      this.dom.scFilePlayBtn.textContent = playing ? 'Pause' : 'Play';
    });

    this.dom.scFileLoopBtn.addEventListener('click', () => {
      const next = !this.engine.scFileLoop;
      this.engine.setSidechainFileLoop(next);
      this.dom.scFileLoopBtn.textContent = `Loop: ${next ? 'On' : 'Off'}`;
      this.dom.scFileLoopBtn.classList.toggle('is-accent-active', next);
      this.dom.scFileLoopBtn.setAttribute('aria-pressed', String(next));
    });

    // Sidechain B gain slider
    this.dom.scGainSlider.addEventListener('input', () => {
      const val = Number(this.dom.scGainSlider.value);
      this.dom.scGainVal.textContent = `${Math.round(val * 100)}%`;
      this.engine.setSidechainGain(val);
    });

    this.dom.scGainSlider.addEventListener('dblclick', () => {
      this.dom.scGainSlider.value = '1';
      this.dom.scGainVal.textContent = '100%';
      this.engine.setSidechainGain(1.0);
    });

    if (this.dom.toggleScOverlayBtn) {
      this.dom.toggleScOverlayBtn.addEventListener('click', () => {
        const next = !this.canvas.showSidechainB;
        this.canvas.setShowSidechainB(next);
        this.dom.toggleScOverlayBtn.classList.toggle('is-accent-active', next);
        this.dom.toggleScOverlayBtn.setAttribute('aria-pressed', String(next));
      });
    }

    // M4 Spectral Memory Bank controls
    if (this.dom.memCaptureDur && this.dom.memCaptureDurVal) {
      this.dom.memCaptureDur.addEventListener('input', () => {
        this.dom.memCaptureDurVal.textContent = `${Number(this.dom.memCaptureDur.value).toFixed(1)} s`;
      });
    }
    if (this.dom.memExportBtn) {
      this.dom.memExportBtn.addEventListener('click', () => {
        this.engine.exportMemoryAsset(this.selectedMemorySlotId);
      });
    }
    if (this.dom.memImportBtn && this.dom.memImportInput) {
      this.dom.memImportBtn.addEventListener('click', () => this.dom.memImportInput.click());
      this.dom.memImportInput.addEventListener('change', async (e) => {
        const file = e.target.files && e.target.files[0];
        if (!file) return;
        try {
          const text = await file.text();
          this.engine.importMemoryAsset(this.selectedMemorySlotId, text);
        } catch (err) {
          this.showBanner(`Erro ao importar memória: ${err.message}`, true);
        }
        e.target.value = '';
      });
    }
    this.renderMemoryBankSlots(null);
  }

  updateMemoryBankUi(summary) {
    this.memoryBankSummary = summary;
    if (this.dom.memBankStatus && summary && summary.memory) {
      this.dom.memBankStatus.textContent = `${summary.memory.occupiedSlots}/${summary.slotCount} · ${formatResourceBytes(summary.memory.occupiedDataBytes)}`;
    }
    this.renderMemoryBankSlots(summary);
    if (this.modulationLabUI) {
      this.modulationLabUI.setMemoryBankSummary(summary);
    }
  }

  renderMemoryBankSlots(summary) {
    const container = this.dom.memSlotsList;
    if (!container) return;
    const slots =
      summary && Array.isArray(summary.slots)
        ? summary.slots
        : Array.from({ length: 8 }, (_, i) => ({
            id: `M${i + 1}`,
            name: `Memory ${i + 1}`,
            occupied: false,
            representation: 'magnitude',
            channels: 1,
          }));

    container.innerHTML = '';
    slots.forEach((slot) => {
      const row = document.createElement('div');
      row.className = `mem-slot-row${slot.occupied ? ' is-occupied' : ''}${
        this.selectedMemorySlotId === slot.id ? ' is-selected' : ''
      }`;

      const info = document.createElement('div');
      info.className = 'mem-slot-info';
      info.title = 'Clique para selecionar e sobrepor este slot no espectro';
      info.addEventListener('click', () => {
        this.selectedMemorySlotId = slot.id;
        this.engine.setSelectedMemoryVisSlot(slot.occupied ? slot.id : null);
        this.renderMemoryBankSlots(this.memoryBankSummary);
      });

      const title = document.createElement('span');
      title.className = 'mem-slot-title';
      title.textContent = `${slot.id} · ${slot.name}`;

      const meta = document.createElement('span');
      meta.className = 'mem-slot-meta';
      if (summary && summary.captureActive && summary.captureSlotId === slot.id) {
        meta.textContent = `Capturando... ${Math.round((summary.captureProgress || 0) * 100)}%`;
      } else if (slot.occupied) {
        meta.textContent = `${slot.representation}${slot.channels === 2 ? ' · 2ch' : ''}${
          slot.phaseInvalidatedByReconfig ? ' (fase inv.)' : ''
        }`;
      } else {
        meta.textContent = 'Vazio';
      }
      info.append(title, meta);

      const actions = document.createElement('div');
      actions.className = 'mem-slot-actions';

      const capBtn = document.createElement('button');
      capBtn.type = 'button';
      capBtn.className = 'btn-sm';
      capBtn.textContent = 'Cap';
      capBtn.title = `Capturar espectro no slot ${slot.id}`;
      capBtn.addEventListener('click', () => {
        this.selectedMemorySlotId = slot.id;
        this.engine.requestMemoryCapture(slot.id, {
          capturePoint: this.dom.memCapturePoint ? this.dom.memCapturePoint.value : 'inputA',
          captureMode: this.dom.memCaptureMode ? this.dom.memCaptureMode.value : 'instant',
          representation: this.dom.memCaptureRepr ? this.dom.memCaptureRepr.value : 'magnitude',
          channelMode: this.dom.memCaptureChan ? this.dom.memCaptureChan.value : 'stereoEnergyMean',
          durationSec: this.dom.memCaptureDur ? Number(this.dom.memCaptureDur.value) : 0.5,
        });
        this.engine.setSelectedMemoryVisSlot(slot.id);
      });

      const clrBtn = document.createElement('button');
      clrBtn.type = 'button';
      clrBtn.className = 'btn-sm';
      clrBtn.textContent = '×';
      clrBtn.title = `Limpar slot ${slot.id}`;
      clrBtn.disabled = !slot.occupied;
      clrBtn.addEventListener('click', () => {
        this.engine.clearMemorySlot(slot.id);
      });

      actions.append(capBtn, clrBtn);
      row.append(info, actions);
      container.appendChild(row);
    });
  }

  selectSidechainTab(src) {
    const labels = {
      synth: 'Vocoder Synth',
      file: 'Arquivo B',
      noise: 'Ruído Rosa',
    };
    if (this.dom.scStateLabel) {
      this.dom.scStateLabel.textContent = labels[src] || 'Vocoder Synth';
    }
    this.dom.scTabs.forEach((tab) => {
      const selected = tab.dataset.scSource === src;
      tab.classList.toggle('is-selected', selected);
      tab.setAttribute('aria-selected', String(selected));
    });
    Object.keys(this.dom.scPanes).forEach((key) => {
      this.dom.scPanes[key].hidden = key !== src;
    });
  }

  updateVocoderKeyboardHighlights(activeMidiNotes) {
    const baseMidi = (this.vocOctave + 1) * 12;
    const exactSet = new Set(activeMidiNotes || []);
    const outOfRangePitchClasses = new Set();
    for (const n of exactSet) {
      if (n < baseMidi || n > baseMidi + 12) {
        outOfRangePitchClasses.add(((n % 12) + 12) % 12);
      }
    }

    this.dom.vocKeys.forEach((keyEl) => {
      const offset = Number(keyEl.dataset.keyOffset);
      const midi = baseMidi + offset;
      const pc = offset % 12;
      const isActive = exactSet.has(midi) || (offset < 12 && outOfRangePitchClasses.has(pc));
      keyEl.classList.toggle('is-active', isActive);
    });
  }

  updateMidiStatusUi(status) {
    if (this.modulationLabUI) {
      this.modulationLabUI.setMidiStatus(status);
    }
    if (!this.dom.midiStatusLabel) return;
    if (!status || !status.supported) {
      this.dom.midiStatusLabel.textContent = 'MIDI: Indisponível';
      this.dom.midiStatusLabel.classList.remove('is-connected');
      return;
    }
    if (status.connected) {
      this.dom.midiStatusLabel.textContent = `MIDI: ${status.deviceName}`;
      this.dom.midiStatusLabel.classList.add('is-connected');
      if (this.dom.midiConnectBtn) {
        this.dom.midiConnectBtn.textContent = 'MIDI Ativo';
        this.dom.midiConnectBtn.classList.add('is-accent-active');
      }
    } else {
      this.dom.midiStatusLabel.textContent = 'MIDI: Pronto (0 disp.)';
      this.dom.midiStatusLabel.classList.remove('is-connected');
      if (this.dom.midiConnectBtn) {
        this.dom.midiConnectBtn.textContent = 'Conectar MIDI';
        this.dom.midiConnectBtn.classList.remove('is-accent-active');
      }
    }
  }

  syncEngineStateUi(ev) {
    const state = ev && ev.state ? ev.state : this.engine.getEngineState();
    const lower = state.toLowerCase();
    document.body.dataset.audioState = lower;

    const labels = {
      [ENGINE_STATES.IDLE]: 'Em espera',
      [ENGINE_STATES.STARTING]: 'Iniciando...',
      [ENGINE_STATES.RUNNING]: 'Ativo',
      [ENGINE_STATES.STOPPING]: 'Parando...',
      [ENGINE_STATES.FAILED]: 'Falha DSP',
      [ENGINE_STATES.RECOVERING]: 'Recuperando...',
    };
    this.dom.audioStateLabel.textContent = labels[state] || 'Em espera';

    const running = state === ENGINE_STATES.RUNNING;
    const busy = state === ENGINE_STATES.STARTING || state === ENGINE_STATES.STOPPING || state === ENGINE_STATES.RECOVERING;
    this.canvas.setAudioActive(running);
    this.dom.audioToggleBtn.disabled = busy;
    this.dom.audioToggleBtn.classList.toggle('is-running', running);
    this.dom.audioToggleBtn.setAttribute('aria-pressed', String(running));
    this.dom.audioToggleBtn.textContent = running ? 'Parar Áudio' : 'Iniciar Áudio';

    if (this.dom.recoverAudioBtn) {
      this.dom.recoverAudioBtn.hidden = state !== ENGINE_STATES.FAILED;
      this.dom.recoverAudioBtn.disabled = state === ENGINE_STATES.RECOVERING;
    }

    if (state === ENGINE_STATES.IDLE || state === ENGINE_STATES.FAILED) {
      this.updateMeters(0, 0, 0);
    }
  }

  async handleManualRecovery() {
    if (this.dom.recoverAudioBtn) {
      this.dom.recoverAudioBtn.disabled = true;
    }
    const ok = await this.engine.recoverWorklet({ automatic: false });
    if (ok) {
      this.sampleRate = this.engine.getSampleRate();
      this.updateStftSpecs();
    } else if (this.dom.recoverAudioBtn) {
      this.dom.recoverAudioBtn.disabled = false;
    }
  }

  async toggleAudio() {
    const st = this.engine.getEngineState();
    if (st === ENGINE_STATES.RUNNING) {
      await this.engine.stop();
      this.syncRecordingUi(false);
      this.dom.filePlayBtn.textContent = 'Play';
      if (this.dom.scFilePlayBtn) this.dom.scFilePlayBtn.textContent = 'Play';
      this.updateMeters(0, 0, 0);
      return;
    }

    try {
      this.dom.audioToggleBtn.disabled = true;
      await this.engine.start(this.state);
      this.sampleRate = this.engine.getSampleRate();
      this.updateStftSpecs();
    } catch (err) {
      this.showBanner(`Falha ao iniciar motor de áudio: ${err.message || err}`, true, {
        persistent: true,
        showRecover: this.engine.getEngineState() === ENGINE_STATES.FAILED,
      });
    } finally {
      this.syncEngineStateUi({ state: this.engine.getEngineState() });
    }
  }

  async toggleRecording() {
    if (this.engine.isRecording) {
      await this.engine.stopRecording();
      this.syncRecordingUi(false);
      return;
    }

    try {
      if (!this.engine.isRunning) {
        await this.toggleAudio();
        if (!this.engine.isRunning) return;
      }
      this.engine.startRecording();
      this.syncRecordingUi(true);
      this.showBanner('Gravando saída master...');
    } catch (err) {
      this.syncRecordingUi(false);
      this.showBanner(`Não foi possível gravar: ${err.message || err}`, true);
    }
  }

  syncRecordingUi(recording) {
    if (this.recTimerInterval !== null) {
      window.clearInterval(this.recTimerInterval);
      this.recTimerInterval = null;
    }

    this.dom.recToggleBtn.classList.toggle('is-recording', recording);
    this.dom.recToggleBtn.setAttribute('aria-pressed', String(recording));
    this.dom.recBtnLabel.textContent = recording ? 'Parar Rec' : 'Rec';
    document.body.dataset.recording = recording ? 'true' : 'false';

    if (recording) {
      this.dom.recTimer.textContent = '00:00';
      this.recTimerInterval = window.setInterval(() => {
        if (!this.engine.isRecording) {
          this.syncRecordingUi(false);
          return;
        }
        this.dom.recTimer.textContent = formatClock(this.engine.getRecordingElapsedSec());
      }, 250);
    } else {
      this.dom.recTimer.textContent = '00:00';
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

  setCanvasViewMode(viewMode) {
    const mode = viewMode === 'waterfall' ? 'waterfall' : 'curves';
    this.canvasViewMode = mode;
    this.canvas.setViewMode(mode);
    this.dom.canvasViewBtns.forEach((btn) => {
      const active = btn.dataset.canvasView === mode;
      btn.classList.toggle('is-selected', active);
      btn.setAttribute('aria-pressed', String(active));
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
    this.dom.canvasPanTools.hidden = mode !== 'pan';
    this.rackUI.syncState(this.state, mode === 'view' ? null : mode);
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

  applyPanCurveAction(action) {
    let next = this.state.modules.pan.curvePan.slice();
    if (action === 'center') {
      next = createFlatPanCurve(0);
    } else if (action === 'alternate') {
      next = Array.from({ length: NUM_BANDS }, (_, i) => (i % 2 === 0 ? -0.85 : 0.85));
    } else if (action === 'fan') {
      next = Array.from({ length: NUM_BANDS }, (_, i) =>
        Number((-1 + 2 * (i / (NUM_BANDS - 1))).toFixed(3))
      );
    } else if (action === 'smooth') {
      next = smoothCurve(next, -1, 1);
    }

    this.state.modules.pan.curvePan = next;
    let needSync = false;
    if (this.state.modules.pan.mode !== 'curve') {
      this.state.modules.pan.mode = 'curve';
      this.engine.setModuleParam('pan', 'mode', 'curve');
      needSync = true;
    }
    this.engine.setModuleParam('pan', 'curvePan', next);
    this.canvas.syncCurves(this.state);
    if (needSync) {
      this.rackUI.syncState(this.state, this.canvasEditMode === 'view' ? null : this.canvasEditMode);
    }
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

  applyModulationPatchPatch(patch) {
    this.state.modulation = mergeModulationPatch(
      this.state.modulation || createDefaultModulationState(),
      patch
    );
    this.engine.setModulationState(patch, { mode: 'patch' });
    this.updateStftSpecs();
  }

  handleModulationTelemetry(telemetry) {
    if (!telemetry) return;
    if (this.transportMacrosUI) this.transportMacrosUI.updateTelemetry(telemetry);
    if (this.modulationLabUI) this.modulationLabUI.updateTelemetry(telemetry);
    if (this.rackUI) this.rackUI.updateEffectiveValues(telemetry);
  }

  loadPresetById(presetId) {
    if (this.dom.presetSelect) {
      this.dom.presetSelect.value = presetId;
    }
    if (presetId === 'init') {
      this.loadState(createDefaultState());
      this.showBanner('Preset carregado: Neutro (Init)');
      return true;
    }
    const preset = FACTORY_PRESETS.find((p) => p.id === presetId);
    if (!preset) return false;
    this.loadState(cloneState(preset.state));
    const preservedUserSlots = [];
    if (preset.factoryMemorySlots) {
      const sr = this.sampleRate || 48000;
      const fftSize = preset.state.global.fftSize || 2048;
      const slots = this.memoryBankSummary ? this.memoryBankSummary.slots : [];
      for (const [slotId, assetKind] of Object.entries(preset.factoryMemorySlots)) {
        const existing = slots.find((s) => s.id === slotId);
        if (!existing || !existing.occupied || existing.isFactory) {
          this.engine.importMemoryAsset(slotId, buildFactoryMemoryAsset(assetKind, fftSize, sr), { isFactory: true });
        } else {
          preservedUserSlots.push(slotId);
        }
      }
    }
    const preservedNote =
      preservedUserSlots.length > 0
        ? ` (Memória pessoal preservada em ${preservedUserSlots.join(', ')})`
        : '';
    this.showBanner(`Preset carregado: ${preset.name} — ${preset.description}${preservedNote}`);
    return true;
  }

  loadState(newState) {
    this.state = newState;
    if (!this.state.modulation) {
      this.state.modulation = createDefaultModulationState();
    }
    this.engine.applyFullState(this.state);
    this.syncUiFromState();
  }

  syncUiFromState() {
    if (!this.state.modulation) {
      this.state.modulation = createDefaultModulationState();
    }
    this.updateGlobalStftUi();
    this.canvas.syncCurves(this.state);
    this.rackUI.render(this.state, this.canvasEditMode === 'view' ? null : this.canvasEditMode);
    if (this.transportMacrosUI) {
      this.transportMacrosUI.syncState(this.state.modulation);
    }
    if (this.modulationLabUI) {
      this.modulationLabUI.syncState(this.state.modulation);
    }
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
    const sr = this.sampleRate || 48000;
    const report = analyzeChainResources({ sampleRate: sr }, this.state);
    const { stft, memory, dependencies } = report;

    this.dom.srReadout.textContent = `${(sr / 1000).toFixed(1)} kHz`;
    this.dom.specLatency.textContent = `${stft.latencyMs.toFixed(1)} ms · ${stft.latencySamples}`;
    this.dom.specBinRes.textContent = `${stft.binResolutionHz.toFixed(1)} Hz`;
    this.dom.specHop.textContent = `${stft.hopSize} smp · ${stft.framesPerSecond.toFixed(1)} fps`;

    if (this.dom.specMemActive) {
      const totalMods = this.state.chainOrder.length;
      this.dom.specMemActive.textContent = `${formatResourceBytes(memory.activeAlgorithmBytes)} / ${formatResourceBytes(memory.runtimeAllocatedBytes)}`;
      this.dom.specMemActive.title = `Ativa (algoritmo): ${formatResourceBytes(memory.activeAlgorithmBytes)} · Especializada est.: ${formatResourceBytes(memory.estimatedSpecializedBytes)} · Runtime total (${totalMods} módulos): ${formatResourceBytes(memory.runtimeAllocatedBytes)}`;
    }
    if (this.dom.specChainDeps) {
      const totalMods = this.state.chainOrder.length;
      const tags = [];
      if (dependencies.usesSidechain) tags.push('SC(1 FFT)');
      if (dependencies.usesMemoryBank) tags.push(`MEM(${dependencies.memorySlotsUsed.length})`);
      if (dependencies.usesPhaseVocoder) tags.push('PV');
      if (dependencies.usesStochastic) tags.push('RNG');
      this.dom.specChainDeps.textContent = `${dependencies.activeCount}/${totalMods} · ${tags.length > 0 ? tags.join('·') : 'Linear'}`;
      this.dom.specChainDeps.title = `Módulos ativos (${dependencies.activeCount}/${totalMods}): ${dependencies.activeModules.join(', ') || 'nenhum'}`;
    }
  }

  handleSpectrumMessage(msg) {
    this.canvas.pushSpectrumFrame(msg);
    this.updateMeters(msg.peakIn || 0, msg.peakOut || 0, msg.peakSc || 0);
    if (msg.memoryBank) {
      const prevCap = this.memoryBankSummary ? this.memoryBankSummary.captureActive : false;
      const prevOcc = this.memoryBankSummary ? this.memoryBankSummary.memory.occupiedSlots : -1;
      if (
        msg.memoryBank.captureActive ||
        prevCap !== msg.memoryBank.captureActive ||
        prevOcc !== msg.memoryBank.memory.occupiedSlots
      ) {
        this.updateMemoryBankUi(msg.memoryBank);
      }
    }
    if (msg.modulationTelemetry) {
      this.handleModulationTelemetry(msg.modulationTelemetry);
    }
    if (this.dom.legendScB) {
      if (!this.canvas.showSidechainB) {
        this.dom.legendScB.textContent = 'B: oculto';
        this.dom.legendScB.classList.remove('is-live');
      } else if (msg.scValid) {
        this.dom.legendScB.textContent = 'Sidechain B';
        this.dom.legendScB.classList.add('is-live');
      } else if (!msg.scRequired) {
        this.dom.legendScB.textContent = 'B: sem consumidor';
        this.dom.legendScB.classList.remove('is-live');
      } else {
        this.dom.legendScB.textContent = 'B: aguardando';
        this.dom.legendScB.classList.remove('is-live');
      }
    }
    if (this.rackUI && typeof this.rackUI.setSidechainConnected === 'function') {
      this.rackUI.setSidechainConnected(Boolean(msg.scConnected));
    }
  }

  updateMeters(peakIn, peakOut, peakSc = 0) {
    this.dom.meterInFill.style.width = `${linearToPct(peakIn)}%`;
    this.dom.meterOutFill.style.width = `${linearToPct(peakOut)}%`;
    this.dom.meterInDb.textContent = linearToDbStr(peakIn);
    this.dom.meterOutDb.textContent = linearToDbStr(peakOut);
    if (this.dom.meterScFill && this.dom.meterScDb) {
      this.dom.meterScFill.style.width = `${linearToPct(peakSc)}%`;
      this.dom.meterScDb.textContent = linearToDbStr(peakSc);
    }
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

  showBanner(message, isError = false, options = {}) {
    const el = this.dom.statusBanner;
    const textEl = this.dom.statusBannerText || el;
    textEl.textContent = message;
    el.classList.toggle('is-error', isError);
    el.hidden = false;

    if (this.dom.recoverAudioBtn) {
      this.dom.recoverAudioBtn.hidden = !options.showRecover;
    }

    if (this.statusTimer) window.clearTimeout(this.statusTimer);
    if (!options.persistent) {
      this.statusTimer = window.setTimeout(() => {
        el.hidden = true;
      }, isError ? 6000 : 3500);
    } else {
      this.statusTimer = null;
    }
  }

  startFileProgressLoop() {
    window.setInterval(() => {
      if (this.engine.fileBuffer) {
        const { current, duration } = this.engine.getFilePlaybackPosition();
        if (duration > 0) {
          this.dom.fileTime.textContent = `${formatClock(current)} / ${formatClock(duration)}`;
          this.dom.fileProgressFill.style.width = `${Math.min(100, (current / duration) * 100)}%`;
        }
      }
      if (this.engine.scFileBuffer && this.dom.scFileTime && this.dom.scFileProgressFill) {
        const { current, duration } = this.engine.getSidechainFilePlaybackPosition();
        if (duration > 0) {
          this.dom.scFileTime.textContent = `${formatClock(current)} / ${formatClock(duration)}`;
          this.dom.scFileProgressFill.style.width = `${Math.min(100, (current / duration) * 100)}%`;
        }
      }
    }, 150);
  }
}

window.addEventListener('DOMContentLoaded', () => {
  window.__spectralLabApp = new SpectralLabApp();
});
