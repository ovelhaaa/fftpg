/**
 * Collapsible 5-Tab Modulation Lab UI (M6.1 Parts G, H, I)
 *
 * Tabs:
 * - Sources: LFOs 1-4 (with SVG preview & Nyquist sync limit badge), Envelopes 1-2, Spectral Sources (6 meters)
 * - Matrix: Up to 32 modulation routes with simple primary row + collapsible advanced section
 * - Sequencers: SEQ 1 & SEQ 2 click-and-drag 16-step bar editors + Spectral Memory Sequencer
 * - Triggers: Up to 16 event trigger routes with contextual threshold/division/slot capture & safe overwrite opt-in
 * - MIDI: Web MIDI API status with graceful fallback banner, Learn mode, and binding modes
 */

import {
  MUSICAL_DIVISIONS,
} from '../dsp/modulation/transport.js';
import {
  LFO_IDS,
  LFO_WAVEFORMS,
  LFO_RATE_MODES,
  LFO_POLARITIES,
  LFO_RESET_MODES,
  LFO_ONE_SHOT_END_BEHAVIORS,
} from '../dsp/modulation/lfo-engine.js';
import {
  ENV_IDS,
  ENV_SOURCES,
  ENV_DETECTORS,
  ENV_STEREO_MODES,
  ENV_CURVES,
} from '../dsp/modulation/envelope-follower.js';
import {
  SPECTRAL_MOD_SOURCE_IDS,
  SPECTRAL_MOD_INPUTS,
  BAND_ENERGY_MODES,
} from '../dsp/modulation/spectral-sources.js';
import {
  MOD_SOURCE_IDS,
  MOD_CURVES,
  MOD_POLARITIES,
  MOD_COMBINE_MODES,
  DEFAULT_MAX_MOD_ROUTES,
} from '../dsp/modulation/modulation-matrix.js';
import {
  STEP_SEQ_IDS,
  STEP_SEQ_DIRECTIONS,
  STEP_SEQ_SKIP_POLICIES,
  STEP_SEQ_MAX_STEPS,
} from '../dsp/modulation/step-sequencer.js';
import {
  MEM_SEQ_DIRECTIONS,
  MEM_SEQ_TRANSITION_MODES,
  MEM_SEQ_EMPTY_POLICIES,
  MEM_SEQ_MAX_STEPS,
} from '../dsp/modulation/memory-sequencer.js';
import {
  TRIGGER_SOURCES,
  TRIGGER_DESTINATIONS,
  TRIGGER_QUANTIZE_MODES,
  DEFAULT_MAX_TRIGGER_ROUTES,
} from '../dsp/modulation/trigger-engine.js';
import {
  MIDI_BINDING_MODES,
  MIDI_TAKEOVER_MODES,
  MIDI_COMMAND_DESTINATIONS,
} from '../dsp/modulation/midi-learn.js';
import { MEMORY_SLOT_IDS } from '../dsp/core/spectral-memory-bank.js';
import { listModulatableDestinations } from '../dsp/registry/parameter-schema.js';
import { buildGroupedDestinationSelect } from './transport-macros.js';

const SOURCE_LABELS = {
  lfo1: 'LFO 1',
  lfo2: 'LFO 2',
  lfo3: 'LFO 3',
  lfo4: 'LFO 4',
  env1: 'Envelope 1',
  env2: 'Envelope 2',
  bandLow: 'Band Low (Graves)',
  bandMid: 'Band Mid (Médios)',
  bandHigh: 'Band High (Agudos)',
  spectralCentroid: 'Centroid (Brilho)',
  spectralFlux: 'Spectral Flux (Ataques)',
  spectralFlatness: 'Spectral Flatness (Ruído vs Tom)',
  macro1: 'Macro 1',
  macro2: 'Macro 2',
  macro3: 'Macro 3',
  macro4: 'Macro 4',
  seq1: 'Step Seq 1',
  seq2: 'Step Seq 2',
  midiCC1: 'MIDI CC 1',
  midiCC2: 'MIDI CC 2',
  midiCC3: 'MIDI CC 3',
  midiCC4: 'MIDI CC 4',
};

const SPECTRAL_DESCRIPTIONS = {
  bandLow: 'Energia nos graves (abaixo do corte Low)',
  bandMid: 'Energia nos médios (entre Low e High)',
  bandHigh: 'Energia nos agudos (acima do corte Mid)',
  spectralCentroid: 'Centro de massa espectral: brilho percebido',
  spectralFlux: 'Taxa de mudança quadro a quadro (transientes)',
  spectralFlatness: '0 = tonal / harmônico · 1 = ruidoso / percussivo',
};

const TABS = [
  { id: 'sources', label: 'Fontes (LFO · Env · Spectral)' },
  { id: 'matrix', label: 'Matrix' },
  { id: 'sequencers', label: 'Sequencers' },
  { id: 'triggers', label: 'Triggers' },
  { id: 'midi', label: 'MIDI' },
];

function evaluateWaveformPreviewY(waveform, p, pulseWidth = 0.5) {
  switch (waveform) {
    case 'sine':
      return Math.sin(p * Math.PI * 2);
    case 'triangle':
      if (p < 0.25) return p * 4;
      if (p < 0.75) return 2 - p * 4;
      return p * 4 - 4;
    case 'square':
      return p < 0.5 ? 1 : -1;
    case 'sawUp':
      return p * 2 - 1;
    case 'sawDown':
      return 1 - p * 2;
    case 'pulse':
      return p < pulseWidth ? 1 : -1;
    case 'expRise':
      return Math.pow(p, 2.5) * 2 - 1;
    case 'expFall':
      return Math.pow(1 - p, 2.5) * 2 - 1;
    case 'staircase':
      return (Math.floor(p * 4) / 3) * 2 - 1;
    case 'sampleHold': {
      const idx = Math.floor(p * 8);
      return ((idx * 37) % 11) / 5.5 - 1;
    }
    case 'smoothRandom':
      return Math.sin(p * Math.PI * 2) * 0.6 + Math.cos(p * Math.PI * 6) * 0.4;
    default:
      return Math.sin(p * Math.PI * 2);
  }
}

function buildLfoSvgMarkup(lfo) {
  const pts = [];
  const w = 200;
  const h = 44;
  const mid = h / 2;
  const amp = (h / 2 - 5) * Math.max(0.05, Math.min(1, lfo.depth ?? 1));
  const phaseShift = ((Number(lfo.phaseOffsetDeg) || 0) / 360) % 1;
  for (let i = 0; i <= 48; i++) {
    const u = i / 48;
    const p = (u + phaseShift + 1) % 1;
    let yVal = evaluateWaveformPreviewY(lfo.waveform, p, lfo.pulseWidth ?? 0.5);
    if (lfo.polarity === 'unipolar') yVal = 0.5 * (yVal + 1) * 2 - 1;
    const x = (u * w).toFixed(1);
    const y = (mid - yVal * amp).toFixed(1);
    pts.push(`${i === 0 ? 'M' : 'L'}${x},${y}`);
  }
  return `<svg class="lfo-preview-svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">
    <line x1="0" y1="${mid}" x2="${w}" y2="${mid}" stroke="#343b49" stroke-width="1" stroke-dasharray="3,3" />
    <path d="${pts.join(' ')}" fill="none" stroke="#f97316" stroke-width="1.75" />
  </svg>`;
}

function buildSparklineSvg(bins) {
  if (!Array.isArray(bins) || !bins.length) {
    return '<div class="mem-seq-spark" title="Slot vazio"></div>';
  }
  const w = 80;
  const h = 20;
  const maxVal = Math.max(1e-4, ...bins);
  const pts = bins.map((v, idx) => {
    const x = (idx / Math.max(1, bins.length - 1)) * w;
    const norm = Math.max(0, Math.min(1, v / maxVal));
    const y = h - 2 - norm * (h - 4);
    return `${idx === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
  });
  return `<svg class="mem-seq-spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">
    <path d="${pts.join(' ')}" fill="none" stroke="#f97316" stroke-width="1.3" />
  </svg>`;
}

export class ModulationLabUI {
  constructor(container, callbacks = {}) {
    this.container = container;
    this.callbacks = callbacks;

    this.isExpanded = false;
    this.activeTab = 'sources';
    this.expandedRouteAdvIds = new Set();
    this.selectedSeqStep = { seq1: 0, seq2: 0 };

    this.modState = null;
    this.memoryBankSummary = null;
    this.midiStatus = {
      supported: typeof navigator !== 'undefined' && typeof navigator.requestMIDIAccess === 'function',
      initialized: false,
      permissionDenied: false,
      error: null,
      inputs: [],
      learning: false,
      learnTarget: null,
    };

    // Live meter elements updated exclusively via telemetry
    this._lfoTelemetryEls = new Map();
    this._envTelemetryEls = new Map();
    this._spectralMeterEls = new Map();
    this._seqStepEls = { seq1: [], seq2: [] };
    this._memSeqStepEls = [];
    this._matrixCountEl = null;

    this.render();
  }

  setExpanded(expanded, tabId = null) {
    this.isExpanded = Boolean(expanded);
    if (tabId && TABS.some((t) => t.id === tabId)) {
      this.activeTab = tabId;
    }
    this.render();
  }

  openMatrixWithRouteForDestination(destinationId) {
    if (!this.modState) return;
    const routes = Array.isArray(this.modState.routes) ? this.modState.routes : [];
    const hasExisting = routes.some((r) => r.destinationId === destinationId);
    if (!hasExisting && routes.length < DEFAULT_MAX_MOD_ROUTES) {
      routes.push({
        id: `route_${Date.now()}_${routes.length + 1}`,
        enabled: true,
        sourceId: 'lfo1',
        destinationId,
        depth: 0.35,
        curve: 'linear',
        polarity: 'bipolar',
        combineMode: 'additive',
        invert: false,
        min: 0,
        max: 1,
      });
      this.modState.routes = routes;
      this.callbacks.onModulationPatch?.({ routes });
    }
    this.isExpanded = true;
    this.activeTab = 'matrix';
    this.render();
  }

  syncState(modState) {
    this.modState = modState ? JSON.parse(JSON.stringify(modState)) : null;
    this.render();
  }

  setMemoryBankSummary(summary) {
    this.memoryBankSummary = summary || null;
    if (this.isExpanded && this.activeTab === 'sequencers') {
      this.render();
    }
  }

  setMidiStatus(status) {
    const s = status || {};
    this.midiStatus = {
      ...this.midiStatus,
      ...s,
      initialized: Boolean(s.supported && !s.error),
    };
    if (this.isExpanded && this.activeTab === 'midi') {
      this.render();
    }
  }

  setLearnStatus(learnStatus) {
    this.midiStatus.learning = Boolean(learnStatus?.learning);
    this.midiStatus.learnTarget =
      learnStatus?.learnTarget || learnStatus?.destination || learnStatus?.target || null;
    if (Array.isArray(learnStatus?.bindings) && this.modState) {
      this.modState.midiBindings = learnStatus.bindings.map((b) => ({ ...b }));
    } else if (learnStatus?.learnedBinding && this.modState) {
      const bindings = Array.isArray(this.modState.midiBindings) ? this.modState.midiBindings : [];
      const bnd = learnStatus.learnedBinding;
      const existing = bindings.findIndex((b) => b.id === bnd.id);
      if (existing >= 0) bindings[existing] = bnd;
      else bindings.push(bnd);
      this.modState.midiBindings = bindings;
    }
    if (this.isExpanded && this.activeTab === 'midi') {
      this.render();
    }
  }

  updateTelemetry(telemetry) {
    if (!telemetry) return;

    if (Array.isArray(telemetry.lfos)) {
      for (const lfo of telemetry.lfos) {
        const els = this._lfoTelemetryEls.get(lfo.id);
        if (!els) continue;
        if (els.meterFill) {
          const pct = lfo.polarity === 'unipolar'
            ? Math.max(0, Math.min(100, lfo.value * 100))
            : Math.max(0, Math.min(100, (lfo.value * 0.5 + 0.5) * 100));
          els.meterFill.style.width = `${pct.toFixed(1)}%`;
        }
        if (els.valReadout) {
          els.valReadout.textContent = Number(lfo.value || 0).toFixed(2);
        }
        if (els.syncLimitBadge) {
          els.syncLimitBadge.hidden = !lfo.syncRateLimited;
          if (lfo.syncRateLimited) {
            els.syncLimitBadge.textContent = `Limitado (${Number(lfo.effectiveFreqHz || 0).toFixed(1)} Hz)`;
          }
        }
        if (els.oneShotBadge && lfo.rateMode === 'oneShot') {
          els.oneShotBadge.textContent = lfo.oneShotState || 'idle';
        }
      }
    }

    if (Array.isArray(telemetry.envelopes)) {
      for (const env of telemetry.envelopes) {
        const els = this._envTelemetryEls.get(env.id);
        if (!els) continue;
        if (els.meterFill) {
          els.meterFill.style.width = `${Math.max(0, Math.min(100, (env.value || 0) * 100)).toFixed(1)}%`;
        }
        if (els.gateBadge) {
          els.gateBadge.classList.toggle('badge-warn', Boolean(env.gateOpen));
          els.gateBadge.textContent = env.gateOpen ? 'Gate ON' : 'Gate OFF';
        }
      }
    }

    if (telemetry.spectralSources) {
      for (const id of SPECTRAL_MOD_SOURCE_IDS) {
        const fill = this._spectralMeterEls.get(id);
        if (fill) {
          const val = Number(telemetry.spectralSources[id] || 0);
          fill.style.width = `${Math.max(0, Math.min(100, val * 100)).toFixed(1)}%`;
        }
      }
    }

    if (Array.isArray(telemetry.stepSequencers)) {
      for (const seq of telemetry.stepSequencers) {
        const cols = this._seqStepEls[seq.id];
        if (!cols) continue;
        const activeStep = Number(seq.currentStepIndex ?? seq.currentStep ?? -1);
        for (let i = 0; i < cols.length; i++) {
          cols[i].classList.toggle('is-playhead', Boolean(seq.enabled) && i === activeStep);
        }
      }
    }

    if (telemetry.memorySequencer && Array.isArray(this._memSeqStepEls)) {
      const mSeq = telemetry.memorySequencer;
      const activeStep = Number(mSeq.currentStepIndex ?? mSeq.currentStep ?? -1);
      for (let i = 0; i < this._memSeqStepEls.length; i++) {
        this._memSeqStepEls[i].classList.toggle('is-playhead', Boolean(mSeq.enabled) && i === activeStep);
      }
    }
  }

  render() {
    if (!this.container) return;
    this.container.innerHTML = '';
    this._lfoTelemetryEls.clear();
    this._envTelemetryEls.clear();
    this._spectralMeterEls.clear();
    this._seqStepEls = { seq1: [], seq2: [] };
    this._memSeqStepEls = [];

    const header = document.createElement('div');
    header.className = 'mod-lab-header';

    const titleRow = document.createElement('div');
    titleRow.className = 'mod-lab-title-row';

    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.id = 'btn-toggle-mod-lab';
    toggleBtn.className = 'btn-sm';
    toggleBtn.textContent = this.isExpanded ? '▾ Ocultar Modulation Lab' : '▸ Modulation Lab';
    toggleBtn.setAttribute('aria-expanded', String(this.isExpanded));
    toggleBtn.addEventListener('click', () => {
      this.isExpanded = !this.isExpanded;
      this.render();
    });

    const routeCount = this.modState?.routes?.length || 0;
    const activeLfos = (this.modState?.lfos || []).filter((l) => l.enabled).length;
    const summarySpan = document.createElement('span');
    summarySpan.className = 'panel-meta mono-readout';
    summarySpan.textContent = `${routeCount}/${DEFAULT_MAX_MOD_ROUTES} rotas · ${activeLfos}/4 LFOs`;
    this._matrixCountEl = summarySpan;

    titleRow.append(toggleBtn, summarySpan);

    const tabsWrap = document.createElement('div');
    tabsWrap.className = 'mod-tabs';
    for (const tab of TABS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.id = `mod-tab-${tab.id}`;
      btn.className = `mod-tab-btn${this.isExpanded && this.activeTab === tab.id ? ' is-active' : ''}`;
      btn.textContent = tab.label;
      btn.addEventListener('click', () => {
        this.isExpanded = true;
        this.activeTab = tab.id;
        this.render();
      });
      tabsWrap.appendChild(btn);
    }

    header.append(titleRow, tabsWrap);
    this.container.appendChild(header);

    if (!this.isExpanded || !this.modState) return;

    const body = document.createElement('div');
    body.className = 'mod-lab-body';

    if (this.activeTab === 'sources') body.appendChild(this._renderSourcesTab());
    else if (this.activeTab === 'matrix') body.appendChild(this._renderMatrixTab());
    else if (this.activeTab === 'sequencers') body.appendChild(this._renderSequencersTab());
    else if (this.activeTab === 'triggers') body.appendChild(this._renderTriggersTab());
    else if (this.activeTab === 'midi') body.appendChild(this._renderMidiTab());

    this.container.appendChild(body);
  }

  _emitPatch(patch) {
    this.callbacks.onModulationPatch?.(patch);
  }

  /* ==================== TAB 1: SOURCES ==================== */

  _renderSourcesTab() {
    const frag = document.createDocumentFragment();

    // Section A: LFOs 1-4
    const lfoTitle = document.createElement('h3');
    lfoTitle.className = 'panel-title';
    lfoTitle.textContent = 'LFOs 1–4 (Geradores Periódicos & One-Shot)';
    frag.appendChild(lfoTitle);

    const lfoGrid = document.createElement('div');
    lfoGrid.className = 'mod-grid-4';

    const lfos = this.modState.lfos || [];
    for (let i = 0; i < 4; i++) {
      const lfo = lfos[i] || { id: LFO_IDS[i], enabled: false, waveform: 'sine', rateMode: 'sync', rateHz: 0.5, division: '1/4', depth: 1, polarity: 'bipolar', resetMode: 'freeRunning', oneShotEndBehavior: 'hold' };
      const card = document.createElement('div');
      card.className = 'mod-subcard';
      card.dataset.lfoId = lfo.id;

      const cardHdr = document.createElement('div');
      cardHdr.className = 'mod-subcard-header';
      const enableLabel = document.createElement('label');
      enableLabel.style.display = 'inline-flex';
      enableLabel.style.alignItems = 'center';
      enableLabel.style.gap = '6px';
      const enCheck = document.createElement('input');
      enCheck.type = 'checkbox';
      enCheck.checked = Boolean(lfo.enabled);
      enCheck.addEventListener('change', () => {
        lfo.enabled = enCheck.checked;
        this._emitPatch({ lfos });
      });
      enableLabel.append(enCheck, document.createTextNode(`LFO ${i + 1}`));

      const valReadout = document.createElement('span');
      valReadout.className = 'mono-readout panel-meta';
      valReadout.textContent = '0.00';

      cardHdr.append(enableLabel, valReadout);
      card.appendChild(cardHdr);

      const svgWrap = document.createElement('div');
      svgWrap.innerHTML = buildLfoSvgMarkup(lfo);
      card.appendChild(svgWrap.firstElementChild);

      // Meter bar
      const meterTrack = document.createElement('div');
      meterTrack.className = 'mod-meter-track';
      const meterFill = document.createElement('div');
      meterFill.className = 'mod-meter-fill';
      meterFill.style.width = '50%';
      meterTrack.appendChild(meterFill);
      card.appendChild(meterTrack);

      // Sync limit badge
      const syncLimitBadge = document.createElement('span');
      syncLimitBadge.className = 'badge-warn';
      syncLimitBadge.hidden = true;
      card.appendChild(syncLimitBadge);

      // Waveform
      const wfSelect = this._createSelect(LFO_WAVEFORMS, lfo.waveform, (v) => {
        lfo.waveform = v;
        this._emitPatch({ lfos });
        this.render();
      }, 'Onda');
      card.appendChild(this._labeledRow('Waveform', wfSelect));

      // Rate mode
      const rmSelect = this._createSelect(LFO_RATE_MODES, lfo.rateMode, (v) => {
        lfo.rateMode = v;
        this._emitPatch({ lfos });
        this.render();
      }, 'Modo de Taxa');
      card.appendChild(this._labeledRow('Rate Mode', rmSelect));

      // Contextual Free/OneShot Rate Hz vs Sync Musical Division
      if (lfo.rateMode === 'free' || lfo.rateMode === 'oneShot') {
        const rateInput = document.createElement('input');
        rateInput.type = 'number';
        rateInput.className = 'transport-select';
        rateInput.min = '0.01';
        rateInput.max = '20';
        rateInput.step = '0.05';
        rateInput.value = String(lfo.rateHz ?? 0.5);
        rateInput.addEventListener('change', () => {
          lfo.rateHz = Math.max(0.01, Math.min(20, Number(rateInput.value) || 0.5));
          this._emitPatch({ lfos });
        });
        card.appendChild(this._labeledRow('Rate (Hz)', rateInput));
      } else {
        const divSelect = this._createSelect(MUSICAL_DIVISIONS, lfo.division || '1/4', (v) => {
          lfo.division = v;
          this._emitPatch({ lfos });
        }, 'Divisão');
        card.appendChild(this._labeledRow('Divisão', divSelect));
      }

      let oneShotBadge = null;
      if (lfo.rateMode === 'oneShot') {
        const endSelect = this._createSelect(LFO_ONE_SHOT_END_BEHAVIORS, lfo.oneShotEndBehavior || 'hold', (v) => {
          lfo.oneShotEndBehavior = v;
          this._emitPatch({ lfos });
        }, 'Fim One-Shot');
        card.appendChild(this._labeledRow('Ao terminar', endSelect));

        const osRow = document.createElement('div');
        osRow.className = 'mod-subcard-header';
        oneShotBadge = document.createElement('span');
        oneShotBadge.className = 'badge-neutral mono-readout';
        oneShotBadge.textContent = 'idle';
        const trigBtn = document.createElement('button');
        trigBtn.type = 'button';
        trigBtn.className = 'btn-xs';
        trigBtn.textContent = 'Disparar One-Shot';
        trigBtn.addEventListener('click', () => {
          this.callbacks.onTriggerLfoOneShot?.(lfo.id);
        });
        osRow.append(oneShotBadge, trigBtn);
        card.appendChild(osRow);
      }

      // Depth & Polarity
      const depthSlider = document.createElement('input');
      depthSlider.type = 'range';
      depthSlider.className = 'lab-slider';
      depthSlider.min = '0';
      depthSlider.max = '1';
      depthSlider.step = '0.01';
      depthSlider.value = String(lfo.depth ?? 1);
      depthSlider.addEventListener('input', () => {
        lfo.depth = Number(depthSlider.value);
        this._emitPatch({ lfos });
      });
      card.appendChild(this._labeledRow('Depth', depthSlider));

      const polSelect = this._createSelect(LFO_POLARITIES, lfo.polarity || 'bipolar', (v) => {
        lfo.polarity = v;
        this._emitPatch({ lfos });
        this.render();
      }, 'Polaridade');
      const rstSelect = this._createSelect(LFO_RESET_MODES, lfo.resetMode || 'freeRunning', (v) => {
        lfo.resetMode = v;
        this._emitPatch({ lfos });
      }, 'Reset');
      card.append(this._labeledRow('Polaridade', polSelect), this._labeledRow('Reset', rstSelect));

      lfoGrid.appendChild(card);
      this._lfoTelemetryEls.set(lfo.id, { meterFill, valReadout, syncLimitBadge, oneShotBadge });
    }
    frag.appendChild(lfoGrid);

    // Section B: Envelope Followers 1-2
    const envTitle = document.createElement('h3');
    envTitle.className = 'panel-title';
    envTitle.textContent = 'Envelope Followers 1–2';
    frag.appendChild(envTitle);

    const envGrid = document.createElement('div');
    envGrid.className = 'mod-grid-2';
    const envelopes = this.modState.envelopes || [];
    for (let i = 0; i < 2; i++) {
      const env = envelopes[i] || { id: ENV_IDS[i], enabled: false, source: 'inputA', detector: 'rms', stereoMode: 'linkedRms', attackMs: 12, releaseMs: 160, sensitivity: 1.5, threshold: 0.01, curve: 'linear' };
      const card = document.createElement('div');
      card.className = 'mod-subcard';

      const hdr = document.createElement('div');
      hdr.className = 'mod-subcard-header';
      const lbl = document.createElement('label');
      lbl.style.display = 'inline-flex';
      lbl.style.alignItems = 'center';
      lbl.style.gap = '6px';
      const chk = document.createElement('input');
      chk.type = 'checkbox';
      chk.checked = Boolean(env.enabled);
      chk.addEventListener('change', () => {
        env.enabled = chk.checked;
        this._emitPatch({ envelopes });
      });
      lbl.append(chk, document.createTextNode(`Envelope ${i + 1}`));

      const gateBadge = document.createElement('span');
      gateBadge.className = 'badge-neutral mono-readout';
      gateBadge.textContent = 'Gate OFF';
      hdr.append(lbl, gateBadge);
      card.appendChild(hdr);

      const meterTrack = document.createElement('div');
      meterTrack.className = 'mod-meter-track';
      const meterFill = document.createElement('div');
      meterFill.className = 'mod-meter-fill';
      meterTrack.appendChild(meterFill);
      card.appendChild(meterTrack);

      const controlsGrid = document.createElement('div');
      controlsGrid.className = 'mod-grid-2';
      controlsGrid.append(
        this._labeledRow('Fonte', this._createSelect(ENV_SOURCES, env.source, (v) => { env.source = v; this._emitPatch({ envelopes }); })),
        this._labeledRow('Detector', this._createSelect(ENV_DETECTORS, env.detector, (v) => { env.detector = v; this._emitPatch({ envelopes }); })),
        this._labeledRow('Estéreo', this._createSelect(ENV_STEREO_MODES, env.stereoMode, (v) => { env.stereoMode = v; this._emitPatch({ envelopes }); })),
        this._labeledRow('Curva', this._createSelect(ENV_CURVES, env.curve, (v) => { env.curve = v; this._emitPatch({ envelopes }); })),
        this._labeledRow('Attack (ms)', this._createNumber(env.attackMs, 1, 500, 1, (v) => { env.attackMs = v; this._emitPatch({ envelopes }); })),
        this._labeledRow('Release (ms)', this._createNumber(env.releaseMs, 5, 2000, 5, (v) => { env.releaseMs = v; this._emitPatch({ envelopes }); })),
        this._labeledRow('Sensibilidade', this._createNumber(env.sensitivity, 0.1, 10, 0.1, (v) => { env.sensitivity = v; this._emitPatch({ envelopes }); })),
        this._labeledRow('Threshold', this._createNumber(env.threshold, 0, 1, 0.01, (v) => { env.threshold = v; this._emitPatch({ envelopes }); })),
      );
      card.appendChild(controlsGrid);
      envGrid.appendChild(card);
      this._envTelemetryEls.set(env.id, { meterFill, gateBadge });
    }
    frag.appendChild(envGrid);

    // Section C: Spectral Sources
    const specTitle = document.createElement('h3');
    specTitle.className = 'panel-title';
    specTitle.textContent = 'Spectral Sources (Descritores Espectrais ao Vivo)';
    frag.appendChild(specTitle);

    const specCard = document.createElement('div');
    specCard.className = 'mod-subcard';
    const sc = this.modState.spectralSources || { source: 'inputA', bandMode: 'relative', fluxSensitivity: 2.5, smoothingMs: 18, bands: { low: { minHz: 20, maxHz: 250 }, mid: { minHz: 250, maxHz: 2500 }, high: { minHz: 2500, maxHz: 16000 } } };

    const scTop = document.createElement('div');
    scTop.className = 'mod-grid-4';
    scTop.append(
      this._labeledRow('Ponto de Análise', this._createSelect(SPECTRAL_MOD_INPUTS, sc.source, (v) => { sc.source = v; this._emitPatch({ spectralSources: sc }); })),
      this._labeledRow('Modo Bandas', this._createSelect(BAND_ENERGY_MODES, sc.bandMode, (v) => { sc.bandMode = v; this._emitPatch({ spectralSources: sc }); })),
      this._labeledRow('Sens. Flux', this._createNumber(sc.fluxSensitivity, 0.2, 10, 0.1, (v) => { sc.fluxSensitivity = v; this._emitPatch({ spectralSources: sc }); })),
      this._labeledRow('Suavização (ms)', this._createNumber(sc.smoothingMs, 0, 300, 1, (v) => { sc.smoothingMs = v; this._emitPatch({ spectralSources: sc }); })),
    );
    specCard.appendChild(scTop);

    const metersGrid = document.createElement('div');
    metersGrid.className = 'mod-grid-2';
    for (const id of SPECTRAL_MOD_SOURCE_IDS) {
      const mBox = document.createElement('div');
      mBox.style.display = 'flex';
      mBox.style.flexDirection = 'column';
      mBox.style.gap = '3px';
      const lbl = document.createElement('span');
      lbl.style.fontSize = '11.5px';
      lbl.textContent = `${SOURCE_LABELS[id] || id} — ${SPECTRAL_DESCRIPTIONS[id] || ''}`;
      const track = document.createElement('div');
      track.className = 'mod-meter-track';
      const fill = document.createElement('div');
      fill.className = 'mod-meter-fill';
      track.appendChild(fill);
      mBox.append(lbl, track);
      metersGrid.appendChild(mBox);
      this._spectralMeterEls.set(id, fill);
    }
    specCard.appendChild(metersGrid);
    frag.appendChild(specCard);

    return frag;
  }

  /* ==================== TAB 2: MATRIX ==================== */

  _renderMatrixTab() {
    const frag = document.createDocumentFragment();
    const routes = this.modState.routes || [];

    const bar = document.createElement('div');
    bar.className = 'panel-header';
    const info = document.createElement('span');
    info.className = 'panel-meta';
    info.textContent = `Rotas explícitas: ${routes.length}/${DEFAULT_MAX_MOD_ROUTES}. Destinos [Qualificado] atualizam coeficientes em lote de forma segura.`;

    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.id = 'btn-add-mod-route';
    addBtn.className = 'btn-sm';
    addBtn.textContent = '+ Adicionar Rota';
    addBtn.disabled = routes.length >= DEFAULT_MAX_MOD_ROUTES;
    addBtn.addEventListener('click', () => {
      const dests = listModulatableDestinations({ includeExpensive: true });
      routes.push({
        id: `route_${Date.now()}_${routes.length + 1}`,
        enabled: true,
        sourceId: 'lfo1',
        destinationId: dests[0]?.destinationId || 'delay.mix',
        depth: 0.35,
        curve: 'linear',
        polarity: 'bipolar',
        combineMode: 'additive',
        invert: false,
        min: 0,
        max: 1,
      });
      this.modState.routes = routes;
      this._emitPatch({ routes });
      this.render();
    });
    bar.append(info, addBtn);
    frag.appendChild(bar);

    if (!routes.length) {
      const empty = document.createElement('div');
      empty.className = 'mod-subcard';
      empty.textContent = 'Nenhuma rota de modulação ativa. Clique em "+ Adicionar Rota" ou use o botão "+Mod" em qualquer controle do Rack.';
      frag.appendChild(empty);
      return frag;
    }

    for (let idx = 0; idx < routes.length; idx++) {
      const route = routes[idx];
      const row = document.createElement('div');
      row.className = 'mod-route-row';
      row.dataset.routeId = route.id;

      const primary = document.createElement('div');
      primary.className = 'mod-route-primary';

      const enChk = document.createElement('input');
      enChk.type = 'checkbox';
      enChk.checked = route.enabled !== false;
      enChk.title = 'Ativar/Desativar rota';
      enChk.addEventListener('change', () => {
        route.enabled = enChk.checked;
        this._emitPatch({ routes });
      });

      const srcSelect = document.createElement('select');
      srcSelect.className = 'module-select';
      for (const s of MOD_SOURCE_IDS) {
        const opt = document.createElement('option');
        opt.value = s;
        opt.textContent = SOURCE_LABELS[s] || s;
        if (s === route.sourceId) opt.selected = true;
        srcSelect.appendChild(opt);
      }
      srcSelect.addEventListener('change', () => {
        route.sourceId = srcSelect.value;
        this._emitPatch({ routes });
      });

      const destSelect = buildGroupedDestinationSelect(route.destinationId, true);
      destSelect.addEventListener('change', () => {
        route.destinationId = destSelect.value;
        this._emitPatch({ routes });
      });

      const depthWrap = document.createElement('div');
      depthWrap.style.display = 'flex';
      depthWrap.style.alignItems = 'center';
      depthWrap.style.gap = '6px';
      const depthSlider = document.createElement('input');
      depthSlider.type = 'range';
      depthSlider.className = 'lab-slider';
      depthSlider.min = '-1';
      depthSlider.max = '1';
      depthSlider.step = '0.01';
      depthSlider.value = String(route.depth ?? 0.5);
      const depthTxt = document.createElement('span');
      depthTxt.className = 'mono-readout';
      depthTxt.style.fontSize = '11px';
      depthTxt.style.minWidth = '38px';
      depthTxt.textContent = `${Math.round((route.depth ?? 0.5) * 100)}%`;
      depthSlider.addEventListener('input', () => {
        route.depth = Number(depthSlider.value);
        depthTxt.textContent = `${Math.round(route.depth * 100)}%`;
        this._emitPatch({ routes });
      });
      depthWrap.append(depthSlider, depthTxt);

      const curveSelect = this._createSelect(MOD_CURVES, route.curve || 'linear', (v) => {
        route.curve = v;
        this._emitPatch({ routes });
      });

      const advBtn = document.createElement('button');
      advBtn.type = 'button';
      advBtn.className = `btn-xs${this.expandedRouteAdvIds.has(route.id) ? ' is-accent-active' : ''}`;
      advBtn.textContent = 'Adv';
      advBtn.addEventListener('click', () => {
        if (this.expandedRouteAdvIds.has(route.id)) this.expandedRouteAdvIds.delete(route.id);
        else this.expandedRouteAdvIds.add(route.id);
        this.render();
      });

      const rmBtn = document.createElement('button');
      rmBtn.type = 'button';
      rmBtn.className = 'btn-xs';
      rmBtn.textContent = 'Remover';
      rmBtn.addEventListener('click', () => {
        routes.splice(idx, 1);
        this._emitPatch({ routes });
        this.render();
      });

      primary.append(enChk, srcSelect, destSelect, depthWrap, curveSelect, advBtn, rmBtn);
      row.appendChild(primary);

      if (this.expandedRouteAdvIds.has(route.id)) {
        const adv = document.createElement('div');
        adv.className = 'mod-route-adv';
        adv.append(
          this._labeledRow('Polaridade', this._createSelect(MOD_POLARITIES, route.polarity || 'bipolar', (v) => { route.polarity = v; this._emitPatch({ routes }); })),
          this._labeledRow('Combinação', this._createSelect(MOD_COMBINE_MODES, route.combineMode || 'additive', (v) => { route.combineMode = v; this._emitPatch({ routes }); })),
          this._labeledRow('Mín (0–1)', this._createNumber(route.min ?? 0, 0, 1, 0.05, (v) => { route.min = v; this._emitPatch({ routes }); })),
          this._labeledRow('Máx (0–1)', this._createNumber(route.max ?? 1, 0, 1, 0.05, (v) => { route.max = v; this._emitPatch({ routes }); })),
        );
        const invLabel = document.createElement('label');
        invLabel.style.display = 'inline-flex';
        invLabel.style.alignItems = 'center';
        invLabel.style.gap = '6px';
        const invChk = document.createElement('input');
        invChk.type = 'checkbox';
        invChk.checked = Boolean(route.invert);
        invChk.addEventListener('change', () => {
          route.invert = invChk.checked;
          this._emitPatch({ routes });
        });
        invLabel.append(invChk, document.createTextNode('Inverter curva (bipolar: -x / unipolar: 1-x)'));
        adv.appendChild(invLabel);
        row.appendChild(adv);
      }

      frag.appendChild(row);
    }

    return frag;
  }

  /* ==================== TAB 3: SEQUENCERS ==================== */

  _renderSequencersTab() {
    const frag = document.createDocumentFragment();
    const seqs = this.modState.stepSequencers || [];

    const seqTitle = document.createElement('h3');
    seqTitle.className = 'panel-title';
    seqTitle.textContent = 'Step Sequencers 1–2 (Modulação por Passos Sincronizada ao BPM)';
    frag.appendChild(seqTitle);

    const seqGrid = document.createElement('div');
    seqGrid.className = 'mod-grid-2';

    for (let sIdx = 0; sIdx < 2; sIdx++) {
      const seq = seqs[sIdx] || { id: STEP_SEQ_IDS[sIdx], enabled: false, division: '1/16', length: 8, direction: 'forward', skipPolicy: 'hold', swing: 0, globalGlide: 0, steps: [] };
      const card = document.createElement('div');
      card.className = 'mod-subcard';

      const hdr = document.createElement('div');
      hdr.className = 'mod-subcard-header';
      const lbl = document.createElement('label');
      lbl.style.display = 'inline-flex';
      lbl.style.alignItems = 'center';
      lbl.style.gap = '6px';
      const chk = document.createElement('input');
      chk.type = 'checkbox';
      chk.checked = Boolean(seq.enabled);
      chk.addEventListener('change', () => {
        seq.enabled = chk.checked;
        this._emitPatch({ stepSequencers: seqs });
      });
      lbl.append(chk, document.createTextNode(`Step Sequencer ${sIdx + 1} (${seq.id})`));
      hdr.appendChild(lbl);
      card.appendChild(hdr);

      const cfgRow = document.createElement('div');
      cfgRow.className = 'mod-grid-2';
      cfgRow.append(
        this._labeledRow('Divisão', this._createSelect(MUSICAL_DIVISIONS, seq.division, (v) => { seq.division = v; this._emitPatch({ stepSequencers: seqs }); })),
        this._labeledRow('Passos (Length)', this._createNumber(seq.length, 1, STEP_SEQ_MAX_STEPS, 1, (v) => { seq.length = Math.round(v); this._emitPatch({ stepSequencers: seqs }); this.render(); })),
        this._labeledRow('Direção', this._createSelect(STEP_SEQ_DIRECTIONS, seq.direction, (v) => { seq.direction = v; this._emitPatch({ stepSequencers: seqs }); })),
        this._labeledRow('Skip Policy', this._createSelect(STEP_SEQ_SKIP_POLICIES, seq.skipPolicy, (v) => { seq.skipPolicy = v; this._emitPatch({ stepSequencers: seqs }); })),
        this._labeledRow('Swing', this._createNumber(seq.swing, 0, 0.5, 0.05, (v) => { seq.swing = v; this._emitPatch({ stepSequencers: seqs }); })),
        this._labeledRow('Glide Global', this._createNumber(seq.globalGlide, 0, 1, 0.05, (v) => { seq.globalGlide = v; this._emitPatch({ stepSequencers: seqs }); })),
      );
      card.appendChild(cfgRow);

      // 16-step graphical bar editor (click and drag)
      const bars = document.createElement('div');
      bars.className = 'step-bars';
      let dragging = false;

      const updateStepFromPointer = (col, clientY) => {
        const idx = Number(col.dataset.stepIndex);
        const step = seq.steps[idx];
        if (!step) return;
        const rect = col.querySelector('.step-bar-track').getBoundingClientRect();
        const norm = Math.max(0, Math.min(1, 1 - (clientY - rect.top) / Math.max(1, rect.height)));
        step.value = Math.round(norm * 100) / 100;
        col.querySelector('.step-bar-fill').style.height = `${Math.round(step.value * 100)}%`;
        this.selectedSeqStep[seq.id] = idx;
        this._emitPatch({ stepSequencers: seqs });
      };

      bars.addEventListener('pointerup', () => {
        dragging = false;
      });
      bars.addEventListener('pointerleave', () => {
        dragging = false;
      });

      const stepCols = [];
      for (let stepIdx = 0; stepIdx < STEP_SEQ_MAX_STEPS; stepIdx++) {
        const st = seq.steps[stepIdx] || { value: 0.5, enabled: true, probability: 1, glide: 0 };
        const col = document.createElement('div');
        col.className = `step-bar-col${stepIdx >= (seq.length || 8) || !st.enabled ? ' is-inactive' : ''}`;
        col.dataset.stepIndex = String(stepIdx);

        const track = document.createElement('div');
        track.className = 'step-bar-track';
        const fill = document.createElement('div');
        fill.className = 'step-bar-fill';
        fill.style.height = `${Math.round((st.value ?? 0.5) * 100)}%`;
        track.appendChild(fill);

        const num = document.createElement('span');
        num.className = 'step-bar-num';
        num.textContent = String(stepIdx + 1);

        col.append(track, num);
        col.addEventListener('pointerdown', (e) => {
          dragging = true;
          updateStepFromPointer(col, e.clientY);
        });
        col.addEventListener('pointermove', (e) => {
          if (dragging) updateStepFromPointer(col, e.clientY);
        });

        bars.appendChild(col);
        stepCols.push(col);
      }
      this._seqStepEls[seq.id] = stepCols;
      card.appendChild(bars);

      // Selected step mini editor (Active / Probability / Glide)
      const selIdx = Math.min(STEP_SEQ_MAX_STEPS - 1, this.selectedSeqStep[seq.id] || 0);
      const selStep = seq.steps[selIdx] || { value: 0.5, enabled: true, probability: 1, glide: 0 };
      const stepDetail = document.createElement('div');
      stepDetail.className = 'mod-subcard-header';
      const stepChkLabel = document.createElement('label');
      stepChkLabel.style.fontSize = '11px';
      const stepChk = document.createElement('input');
      stepChk.type = 'checkbox';
      stepChk.checked = selStep.enabled !== false;
      stepChk.addEventListener('change', () => {
        selStep.enabled = stepChk.checked;
        this._emitPatch({ stepSequencers: seqs });
        this.render();
      });
      stepChkLabel.append(stepChk, document.createTextNode(` Passo ${selIdx + 1} ativo`));
      stepDetail.append(
        stepChkLabel,
        this._labeledRow('Prob.', this._createNumber(selStep.probability ?? 1, 0, 1, 0.1, (v) => { selStep.probability = v; this._emitPatch({ stepSequencers: seqs }); })),
        this._labeledRow('Glide', this._createNumber(selStep.glide ?? 0, 0, 1, 0.1, (v) => { selStep.glide = v; this._emitPatch({ stepSequencers: seqs }); })),
      );
      card.appendChild(stepDetail);

      seqGrid.appendChild(card);
    }
    frag.appendChild(seqGrid);

    // Spectral Memory Sequencer
    const memSeqTitle = document.createElement('h3');
    memSeqTitle.className = 'panel-title';
    memSeqTitle.textContent = 'Spectral Memory Sequencer (Sequenciação dos Slots M1–M8)';
    frag.appendChild(memSeqTitle);

    const ms = this.modState.memorySequencer || { enabled: false, division: '1/4', length: 4, direction: 'forward', transitionMode: 'crossfade', crossfadeMs: 35, emptySlotPolicy: 'hold', steps: [] };
    const msCard = document.createElement('div');
    msCard.className = 'mod-subcard';

    const msHeader = document.createElement('div');
    msHeader.className = 'mod-subcard-header';
    const msLbl = document.createElement('label');
    msLbl.style.display = 'inline-flex';
    msLbl.style.alignItems = 'center';
    msLbl.style.gap = '6px';
    const msChk = document.createElement('input');
    msChk.type = 'checkbox';
    msChk.checked = Boolean(ms.enabled);
    msChk.addEventListener('change', () => {
      ms.enabled = msChk.checked;
      this._emitPatch({ memorySequencer: ms });
    });
    msLbl.append(msChk, document.createTextNode('Ativar Spectral Memory Sequencer (fonte memSeq em Morph / Math / Resonator)'));
    msHeader.appendChild(msLbl);
    msCard.appendChild(msHeader);

    const msCfg = document.createElement('div');
    msCfg.className = 'mod-grid-4';
    msCfg.append(
      this._labeledRow('Divisão', this._createSelect(MUSICAL_DIVISIONS, ms.division, (v) => { ms.division = v; this._emitPatch({ memorySequencer: ms }); })),
      this._labeledRow('Passos (1–16)', this._createNumber(ms.length, 1, MEM_SEQ_MAX_STEPS, 1, (v) => { ms.length = Math.round(v); this._emitPatch({ memorySequencer: ms }); this.render(); })),
      this._labeledRow('Direção', this._createSelect(MEM_SEQ_DIRECTIONS, ms.direction, (v) => { ms.direction = v; this._emitPatch({ memorySequencer: ms }); })),
      this._labeledRow('Transição', this._createSelect(MEM_SEQ_TRANSITION_MODES, ms.transitionMode, (v) => { ms.transitionMode = v; this._emitPatch({ memorySequencer: ms }); })),
      this._labeledRow('Crossfade (ms)', this._createNumber(ms.crossfadeMs, 0, 2000, 5, (v) => { ms.crossfadeMs = v; this._emitPatch({ memorySequencer: ms }); })),
      this._labeledRow('Slot Vazio', this._createSelect(MEM_SEQ_EMPTY_POLICIES, ms.emptySlotPolicy, (v) => { ms.emptySlotPolicy = v; this._emitPatch({ memorySequencer: ms }); })),
    );
    msCard.appendChild(msCfg);

    const stepsWrap = document.createElement('div');
    stepsWrap.className = 'mem-seq-steps';
    const slotInfoById = new Map();
    if (Array.isArray(this.memoryBankSummary?.slots)) {
      for (const slot of this.memoryBankSummary.slots) {
        slotInfoById.set(slot.id || slot.slotId, slot);
      }
    }

    const activeLen = Math.max(1, Math.min(MEM_SEQ_MAX_STEPS, ms.length || 4));
    for (let i = 0; i < activeLen; i++) {
      const st = ms.steps[i] || { slotId: MEMORY_SLOT_IDS[i % MEMORY_SLOT_IDS.length], enabled: true, probability: 1 };
      const slotSummary = slotInfoById.get(st.slotId);
      const cell = document.createElement('div');
      cell.className = 'mem-seq-step-cell';

      const cellTop = document.createElement('div');
      cellTop.className = 'mod-subcard-header';
      cellTop.innerHTML = `<span class="mono-readout">#${i + 1}</span><span class="panel-meta">${slotSummary?.occupied ? 'OK' : 'Vazio'}</span>`;

      const slotSelect = this._createSelect(MEMORY_SLOT_IDS, st.slotId, (v) => {
        st.slotId = v;
        this._emitPatch({ memorySequencer: ms });
        this.render();
      });

      const sparkWrap = document.createElement('div');
      sparkWrap.innerHTML = buildSparklineSvg(slotSummary?.sparkline);

      const probInput = this._createNumber(st.probability ?? 1, 0, 1, 0.1, (v) => {
        st.probability = v;
        this._emitPatch({ memorySequencer: ms });
      });
      cell.append(cellTop, slotSelect, sparkWrap.firstElementChild, probInput);
      stepsWrap.appendChild(cell);
      this._memSeqStepEls.push(cell);
    }
    msCard.appendChild(stepsWrap);
    frag.appendChild(msCard);

    return frag;
  }

  /* ==================== TAB 4: TRIGGERS ==================== */

  _renderTriggersTab() {
    const frag = document.createDocumentFragment();
    const triggers = this.modState.triggers || [];

    const bar = document.createElement('div');
    bar.className = 'panel-header';
    const info = document.createElement('span');
    info.className = 'panel-meta';
    info.textContent = `Trigger Routes: ${triggers.length}/${DEFAULT_MAX_TRIGGER_ROUTES}. Eventos musicais para Capture, Hold, Freeze e Clear.`;

    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.id = 'btn-add-trigger';
    addBtn.className = 'btn-sm';
    addBtn.textContent = '+ Adicionar Trigger';
    addBtn.disabled = triggers.length >= DEFAULT_MAX_TRIGGER_ROUTES;
    addBtn.addEventListener('click', () => {
      triggers.push({
        id: `trig_${Date.now()}_${triggers.length + 1}`,
        enabled: true,
        source: 'manual',
        destination: 'selectiveFreezeCapture',
        division: '1/4',
        threshold: 0.5,
        hysteresis: 0.1,
        quantize: 'immediate',
        quantizeDivision: '1/4',
        captureSlotId: 'M1',
        allowOverwritePersonal: false,
      });
      this.modState.triggers = triggers;
      this._emitPatch({ triggers });
      this.render();
    });
    bar.append(info, addBtn);
    frag.appendChild(bar);

    if (!triggers.length) {
      const empty = document.createElement('div');
      empty.className = 'mod-subcard';
      empty.textContent = 'Nenhuma rota de trigger configurada. Clique em "+ Adicionar Trigger".';
      frag.appendChild(empty);
      return frag;
    }

    for (let idx = 0; idx < triggers.length; idx++) {
      const trig = triggers[idx];
      const card = document.createElement('div');
      card.className = 'mod-subcard';

      const top = document.createElement('div');
      top.className = 'mod-route-primary';

      const enChk = document.createElement('input');
      enChk.type = 'checkbox';
      enChk.checked = trig.enabled !== false;
      enChk.addEventListener('change', () => {
        trig.enabled = enChk.checked;
        this._emitPatch({ triggers });
      });

      const srcSel = this._createSelect(TRIGGER_SOURCES, trig.source, (v) => {
        trig.source = v;
        this._emitPatch({ triggers });
        this.render();
      });

      const destSel = this._createSelect(TRIGGER_DESTINATIONS, trig.destination, (v) => {
        trig.destination = v;
        this._emitPatch({ triggers });
        this.render();
      });

      const qSel = this._createSelect(TRIGGER_QUANTIZE_MODES, trig.quantize || 'immediate', (v) => {
        trig.quantize = v;
        this._emitPatch({ triggers });
        this.render();
      });

      const fireBtn = document.createElement('button');
      fireBtn.type = 'button';
      fireBtn.className = 'btn-xs';
      fireBtn.textContent = 'Disparar';
      fireBtn.addEventListener('click', () => {
        this.callbacks.onTriggerManual?.(trig.id);
      });

      const rmBtn = document.createElement('button');
      rmBtn.type = 'button';
      rmBtn.className = 'btn-xs';
      rmBtn.textContent = 'Remover';
      rmBtn.addEventListener('click', () => {
        triggers.splice(idx, 1);
        this._emitPatch({ triggers });
        this.render();
      });

      top.append(enChk, srcSel, destSel, qSel, fireBtn, rmBtn);
      card.appendChild(top);

      // Contextual options
      const ctxRow = document.createElement('div');
      ctxRow.className = 'mod-grid-4';
      const needsThresh = ['env1Threshold', 'env2Threshold', 'spectralFluxThreshold', 'midiCCThreshold'].includes(trig.source);
      if (needsThresh) {
        ctxRow.append(
          this._labeledRow('Threshold', this._createNumber(trig.threshold ?? 0.5, 0.01, 0.99, 0.02, (v) => { trig.threshold = v; this._emitPatch({ triggers }); })),
          this._labeledRow('Histerese', this._createNumber(trig.hysteresis ?? 0.1, 0, 0.5, 0.02, (v) => { trig.hysteresis = v; this._emitPatch({ triggers }); })),
        );
      }
      if (trig.source === 'clockDivision' || trig.quantize === 'subdivision') {
        ctxRow.appendChild(
          this._labeledRow('Divisão', this._createSelect(MUSICAL_DIVISIONS, trig.division || '1/4', (v) => { trig.division = v; trig.quantizeDivision = v; this._emitPatch({ triggers }); }))
        );
      }
      if (trig.destination === 'memoryCapture') {
        ctxRow.appendChild(
          this._labeledRow('Slot Alvo', this._createSelect(MEMORY_SLOT_IDS, trig.captureSlotId || 'M1', (v) => { trig.captureSlotId = v; this._emitPatch({ triggers }); }))
        );
        const owLbl = document.createElement('label');
        owLbl.style.display = 'inline-flex';
        owLbl.style.alignItems = 'center';
        owLbl.style.gap = '5px';
        owLbl.style.fontSize = '11px';
        const owChk = document.createElement('input');
        owChk.type = 'checkbox';
        owChk.checked = Boolean(trig.allowOverwritePersonal);
        owChk.addEventListener('change', () => {
          trig.allowOverwritePersonal = owChk.checked;
          this._emitPatch({ triggers });
        });
        owLbl.append(owChk, document.createTextNode('Permitir sobrescrever slot pessoal'));
        ctxRow.appendChild(owLbl);
      }
      if (ctxRow.childElementCount > 0) {
        card.appendChild(ctxRow);
      }

      frag.appendChild(card);
    }

    return frag;
  }

  /* ==================== TAB 5: MIDI ==================== */

  _renderMidiTab() {
    const frag = document.createDocumentFragment();
    const ms = this.midiStatus;

    if (!ms.supported || ms.permissionDenied || ms.error) {
      const banner = document.createElement('div');
      banner.className = 'midi-unavailable-banner';
      banner.id = 'midi-unavailable-banner';
      banner.textContent = ms.error
        ? `MIDI indisponível: ${ms.error}. Os controles locais, Macros e Automação continuam funcionando normalmente.`
        : ms.permissionDenied
        ? 'Permissão Web MIDI negada no navegador. Habilite nas configurações do site caso deseje usar controladores físicos.'
        : 'Web MIDI API não suportada neste navegador (ou ambiente headless). Nenhuma ação é necessária para usar o restante do laboratório.';
      frag.appendChild(banner);
    }

    const ctrlCard = document.createElement('div');
    ctrlCard.className = 'mod-subcard';
    const top = document.createElement('div');
    top.className = 'mod-subcard-header';

    const statusTxt = document.createElement('span');
    statusTxt.className = 'panel-meta';
    statusTxt.id = 'midi-status-readout';
    statusTxt.textContent = !ms.supported
      ? 'Web MIDI: Não suportado'
      : ms.connected && ms.deviceName
      ? `Dispositivo conectado: ${ms.deviceName} (${ms.inputCount || 1})`
      : ms.initialized
      ? 'Web MIDI ativo · Nenhum controlador USB/MIDI detectado'
      : 'Web MIDI pronto para inicializar';

    const connectBtn = document.createElement('button');
    connectBtn.type = 'button';
    connectBtn.id = 'btn-init-midi';
    connectBtn.className = 'btn-sm';
    connectBtn.textContent = ms.initialized ? 'Atualizar MIDI' : 'Conectar MIDI';
    connectBtn.disabled = !ms.supported;
    connectBtn.addEventListener('click', () => {
      this.callbacks.onInitMidi?.();
    });
    top.append(statusTxt, connectBtn);
    ctrlCard.appendChild(top);

    if (ms.supported && ms.initialized && !ms.connected && !ms.error) {
      const noDevBanner = document.createElement('div');
      noDevBanner.className = 'midi-unavailable-banner';
      noDevBanner.id = 'midi-no-device-banner';
      noDevBanner.textContent =
        'Web MIDI conectado sem controladores externos detectados. Você pode usar Macros, Sequencers e Modulação interna normalmente.';
      ctrlCard.appendChild(noDevBanner);
    }

    // Learn bar
    const learnRow = document.createElement('div');
    learnRow.className = 'mod-subcard-header';
    const learnTargetSel = document.createElement('select');
    learnTargetSel.className = 'module-select';
    learnTargetSel.id = 'select-midi-learn-target';

    const macroGroup = document.createElement('optgroup');
    macroGroup.label = 'Performance Macros';
    for (let i = 1; i <= 4; i++) {
      const opt = document.createElement('option');
      opt.value = `macro${i}`;
      opt.textContent = `Macro ${i}`;
      macroGroup.appendChild(opt);
    }
    learnTargetSel.appendChild(macroGroup);

    const cmdGroup = document.createElement('optgroup');
    cmdGroup.label = 'Comandos Globais';
    for (const cmd of MIDI_COMMAND_DESTINATIONS) {
      const opt = document.createElement('option');
      opt.value = cmd;
      opt.textContent = cmd;
      cmdGroup.appendChild(opt);
    }
    learnTargetSel.appendChild(cmdGroup);

    const armBtn = document.createElement('button');
    armBtn.type = 'button';
    armBtn.id = 'btn-arm-midi-learn';
    armBtn.className = `btn-sm${ms.learning ? ' is-accent-active' : ''}`;
    armBtn.textContent = ms.learning ? `Aprendendo (${ms.learnTarget}) · Cancelar` : 'MIDI Learn';
    armBtn.addEventListener('click', () => {
      if (ms.learning) {
        this.callbacks.onCancelMidiLearn?.();
      } else {
        this.callbacks.onArmMidiLearn?.(learnTargetSel.value, {});
      }
    });

    learnRow.append(learnTargetSel, armBtn);
    ctrlCard.appendChild(learnRow);
    frag.appendChild(ctrlCard);

    // Bindings list
    const bindings = this.modState.midiBindings || [];
    if (!bindings.length) {
      const empty = document.createElement('div');
      empty.className = 'mod-subcard';
      empty.textContent = 'Nenhum mapeamento MIDI cadastrado. Escolha um alvo acima e clique em "MIDI Learn".';
      frag.appendChild(empty);
      return frag;
    }

    for (let idx = 0; idx < bindings.length; idx++) {
      const b = bindings[idx];
      const row = document.createElement('div');
      row.className = 'mod-route-primary';
      row.style.backgroundColor = 'var(--bg-surface)';
      row.style.padding = '8px 10px';
      row.style.borderRadius = '4px';

      const idTxt = document.createElement('span');
      idTxt.className = 'mono-readout';
      idTxt.style.fontSize = '11.5px';
      idTxt.textContent = `Ch ${b.channel === 0 ? 'Omni' : b.channel} · ${b.messageType} #${b.controller} → ${b.destination}`;

      const modeSel = this._createSelect(MIDI_BINDING_MODES, b.mode || 'continuous', (v) => {
        b.mode = v;
        this._emitPatch({ midiBindings: bindings });
      });

      const takeoverSel = this._createSelect(MIDI_TAKEOVER_MODES, b.takeoverMode || 'absolute', (v) => {
        b.takeoverMode = v;
        this._emitPatch({ midiBindings: bindings });
      });

      const invChkLbl = document.createElement('label');
      invChkLbl.style.fontSize = '11px';
      const invChk = document.createElement('input');
      invChk.type = 'checkbox';
      invChk.checked = Boolean(b.invert);
      invChk.addEventListener('change', () => {
        b.invert = invChk.checked;
        this._emitPatch({ midiBindings: bindings });
      });
      invChkLbl.append(invChk, document.createTextNode('Inv'));

      const rmBtn = document.createElement('button');
      rmBtn.type = 'button';
      rmBtn.className = 'btn-xs';
      rmBtn.textContent = 'Remover';
      rmBtn.addEventListener('click', () => {
        bindings.splice(idx, 1);
        this._emitPatch({ midiBindings: bindings });
        this.render();
      });

      row.append(idTxt, modeSel, takeoverSel, invChkLbl, rmBtn);
      frag.appendChild(row);
    }

    return frag;
  }

  /* ==================== HELPERS ==================== */

  _createSelect(options, current, onChange, ariaLabel = '') {
    const sel = document.createElement('select');
    sel.className = 'module-select';
    if (ariaLabel) sel.setAttribute('aria-label', ariaLabel);
    for (const val of options) {
      const opt = document.createElement('option');
      opt.value = val;
      opt.textContent = val;
      if (val === current) opt.selected = true;
      sel.appendChild(opt);
    }
    sel.addEventListener('change', () => onChange(sel.value));
    return sel;
  }

  _createNumber(val, min, max, step, onChange) {
    const inp = document.createElement('input');
    inp.type = 'number';
    inp.className = 'transport-select';
    inp.min = String(min);
    inp.max = String(max);
    inp.step = String(step);
    inp.value = String(val);
    inp.addEventListener('change', () => {
      const num = Math.max(min, Math.min(max, Number(inp.value) || min));
      inp.value = String(num);
      onChange(num);
    });
    return inp;
  }

  _labeledRow(labelText, el) {
    const wrap = document.createElement('div');
    wrap.style.display = 'flex';
    wrap.style.flexDirection = 'column';
    wrap.style.gap = '3px';
    const lbl = document.createElement('span');
    lbl.className = 'panel-meta';
    lbl.style.fontSize = '10.5px';
    lbl.textContent = labelText;
    wrap.append(lbl, el);
    return wrap;
  }
}
