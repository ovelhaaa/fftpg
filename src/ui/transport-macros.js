/**
 * Global Transport Bar & Performance Macros UI (M6.1 Parts E & F)
 *
 * Pure Vanilla JS UI components strictly driven by DSP telemetry for readouts/LEDs:
 * - Zero UI timers driving modulation or musical clocks.
 * - Macro assignments show real physical units derived from parameter-schema.js.
 */

import {
  TRANSPORT_MIN_BPM,
  TRANSPORT_MAX_BPM,
} from '../dsp/modulation/transport.js';
import {
  MACRO_IDS,
  MAX_MACRO_ASSIGNMENTS_PER_MACRO,
  MAX_TOTAL_MACRO_ASSIGNMENTS,
} from '../dsp/modulation/macros.js';
import {
  MOD_CURVES,
  normalizedToValue,
  valueToNormalized,
} from '../dsp/modulation/modulation-matrix.js';
import {
  listModulatableDestinations,
  getParameterModulationSpec,
  MODULE_PARAM_SPECS,
  GLOBAL_PARAM_SPECS,
  MODULATION_CLASSES,
} from '../dsp/registry/parameter-schema.js';
import { MODULE_META } from '../dsp/presets.js';

const TIME_SIGNATURES = [
  { label: '4/4', num: 4, den: 4 },
  { label: '3/4', num: 3, den: 4 },
  { label: '6/8', num: 6, den: 8 },
  { label: '5/4', num: 5, den: 4 },
  { label: '7/8', num: 7, den: 8 },
];

const CURVE_LABELS = {
  linear: 'Linear',
  exponential: 'Exponencial',
  logarithmic: 'Logarítmica',
  smoothstep: 'Curva S',
  inverted: 'Invertida',
};

function clamp01(v) {
  return Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0));
}

export function formatPhysicalParamValue(spec, normVal) {
  if (!spec) return `${Math.round(clamp01(normVal) * 100)}%`;
  const val = normalizedToValue(
    clamp01(normVal),
    spec.min,
    spec.max,
    spec.isExponential,
    spec.isInteger
  );
  const unit = spec.unit ? ` ${spec.unit}` : '';
  if (spec.isInteger) {
    return `${Math.round(val)}${unit}`;
  }
  const abs = Math.abs(val);
  const decimals = abs >= 100 ? 1 : abs >= 10 ? 1 : abs >= 1 ? 2 : 3;
  return `${val.toFixed(decimals)}${unit}`;
}

export function buildGroupedDestinationSelect(selectedId, includeModOfMod = true) {
  const select = document.createElement('select');
  select.className = 'module-select';

  const dests = listModulatableDestinations({ includeExpensive: true });
  const byModule = new Map();

  for (const dest of dests) {
    if (!byModule.has(dest.moduleId)) byModule.set(dest.moduleId, []);
    byModule.get(dest.moduleId).push(dest);
  }

  for (const [moduleId, list] of byModule.entries()) {
    const group = document.createElement('optgroup');
    const modMeta = MODULE_META[moduleId];
    group.label = moduleId === 'global' ? 'Global STFT' : modMeta ? modMeta.name : moduleId;
    const rawSpecs = moduleId === 'global' ? GLOBAL_PARAM_SPECS : MODULE_PARAM_SPECS[moduleId];
    for (const d of list) {
      const opt = document.createElement('option');
      opt.value = d.destinationId;
      const qualTag =
        d.classification === MODULATION_CLASSES.CONTINUOUS_QUALIFIED ? ' [Qualificado]' : '';
      const rawUnit = rawSpecs && rawSpecs[d.key] && rawSpecs[d.key].unit ? rawSpecs[d.key].unit : '';
      const unitTag = rawUnit ? ` (${rawUnit})` : '';
      opt.textContent = `${d.key}${unitTag}${qualTag}`;
      if (d.destinationId === selectedId) opt.selected = true;
      group.appendChild(opt);
    }
    select.appendChild(group);
  }

  if (includeModOfMod) {
    const modGroup = document.createElement('optgroup');
    modGroup.label = 'Moduladores (LFO 1–4)';
    for (let i = 1; i <= 4; i++) {
      const depthOpt = document.createElement('option');
      depthOpt.value = `lfo${i}.depth`;
      depthOpt.textContent = `LFO ${i} · Depth`;
      if (depthOpt.value === selectedId) depthOpt.selected = true;
      modGroup.appendChild(depthOpt);

      const rateOpt = document.createElement('option');
      rateOpt.value = `lfo${i}.rateHz`;
      rateOpt.textContent = `LFO ${i} · Rate (Hz)`;
      if (rateOpt.value === selectedId) rateOpt.selected = true;
      modGroup.appendChild(rateOpt);
    }
    select.appendChild(modGroup);
  }

  return select;
}

export function lookupDestinationSpec(destinationId) {
  if (!destinationId || typeof destinationId !== 'string') return null;
  if (destinationId.startsWith('lfo') && destinationId.endsWith('.depth')) {
    return {
      min: 0,
      max: 1,
      unit: '',
      isExponential: false,
      isInteger: false,
      modulationClass: 'continuous_safe',
    };
  }
  if (destinationId.startsWith('lfo') && destinationId.endsWith('.rateHz')) {
    return {
      min: 0.01,
      max: 20,
      unit: 'Hz',
      isExponential: true,
      isInteger: false,
      modulationClass: 'continuous_safe',
    };
  }
  const dot = destinationId.indexOf('.');
  if (dot <= 0) return null;
  const modId = destinationId.slice(0, dot);
  const key = destinationId.slice(dot + 1);
  const spec = getParameterModulationSpec(modId, key);
  if (!spec) return null;
  const rawSpecs = modId === 'global' ? GLOBAL_PARAM_SPECS : MODULE_PARAM_SPECS[modId];
  const rawParam = rawSpecs ? rawSpecs[key] : null;
  return {
    ...spec,
    unit: rawParam && rawParam.unit ? rawParam.unit : '',
    isExponential: spec.scale === 'exponential',
    isInteger: spec.type === 'int',
  };
}

export class TransportMacrosUI {
  constructor(transportContainer, macrosContainer, callbacks = {}) {
    this.transportContainer = transportContainer;
    this.macrosContainer = macrosContainer;
    this.callbacks = callbacks;

    this.transport = {
      bpm: 120,
      playing: true,
      timeSignatureNumerator: 4,
      timeSignatureDenominator: 4,
    };
    this.macros = [];
    this.openMacroEditorId = null;

    this._leds = [];
    this._beatPosEl = null;
    this._syncPillEl = null;
    this._playBtnEl = null;
    this._bpmInputEl = null;
    this._tsSelectEl = null;

    this._macroCardEls = new Map();
    this._renderTransport();
    this._renderMacros();
  }

  syncState(modState) {
    if (!modState) return;
    if (modState.transport) {
      this.transport = {
        bpm: Number(modState.transport.bpm) || 120,
        playing: Boolean(modState.transport.playing),
        timeSignatureNumerator: Number(modState.transport.timeSignatureNumerator) || 4,
        timeSignatureDenominator: Number(modState.transport.timeSignatureDenominator) || 4,
      };
    }
    if (Array.isArray(modState.macros)) {
      this.macros = modState.macros.map((m) => ({
        ...m,
        assignments: Array.isArray(m.assignments) ? m.assignments.map((a) => ({ ...a })) : [],
      }));
    }
    this._syncTransportControls();
    this._renderMacros();
  }

  updateTelemetry(telemetry) {
    if (!telemetry || !telemetry.transport) return;
    const tr = telemetry.transport;
    const numBeats = Math.max(1, Number(tr.timeSignatureNumerator) || this.transport.timeSignatureNumerator || 4);
    if (this._leds.length !== numBeats) {
      this._rebuildBeatLeds(numBeats);
    }

    const bar = Math.floor(Number(tr.bar) || 0) + 1;
    const beatInBar0 = Math.floor(Number(tr.beatInBar) || 0);
    const beatInBar = (beatInBar0 % numBeats) + 1;
    const isPlaying = Boolean(tr.playing);
    const activeBeatIdx = beatInBar0 % numBeats;

    for (let i = 0; i < this._leds.length; i++) {
      this._leds[i].classList.toggle('is-lit', isPlaying && i === activeBeatIdx);
    }
    if (this._beatPosEl) {
      const barPad = String(bar).padStart(3, '0');
      this._beatPosEl.textContent = `${barPad}:${beatInBar}`;
    }
    if (this._syncPillEl) {
      const effBpm = Number(tr.bpm || this.transport.bpm || 120).toFixed(1);
      this._syncPillEl.textContent = isPlaying
        ? `Transport Ativo · ${effBpm} BPM`
        : `Pausado · ${effBpm} BPM`;
      this._syncPillEl.classList.toggle('is-playing', isPlaying);
    }
    if (Array.isArray(telemetry.macros)) {
      for (const m of telemetry.macros) {
        const card = this._macroCardEls.get(m.id);
        if (card && card.effectiveEl && Math.abs(m.smoothedValue - m.value) > 0.015) {
          card.effectiveEl.textContent = `(${Math.round(m.smoothedValue * 100)}%)`;
        } else if (card && card.effectiveEl) {
          card.effectiveEl.textContent = '';
        }
      }
    }
  }

  _renderTransport() {
    if (!this.transportContainer) return;
    this.transportContainer.innerHTML = '';

    const leftGroup = document.createElement('div');
    leftGroup.className = 'transport-group';

    const playBtn = document.createElement('button');
    playBtn.type = 'button';
    playBtn.id = 'btn-transport-play';
    playBtn.className = 'transport-btn';
    playBtn.textContent = 'Play';
    playBtn.addEventListener('click', () => {
      const next = !this.transport.playing;
      this.transport.playing = next;
      this._syncTransportControls();
      this.callbacks.onTransportChange?.({ action: next ? 'start' : 'pause', playing: next });
    });
    this._playBtnEl = playBtn;

    const stopBtn = document.createElement('button');
    stopBtn.type = 'button';
    stopBtn.id = 'btn-transport-stop';
    stopBtn.className = 'transport-btn';
    stopBtn.textContent = 'Stop';
    stopBtn.addEventListener('click', () => {
      this.transport.playing = false;
      this._syncTransportControls();
      this.callbacks.onTransportChange?.({ action: 'stop', playing: false });
    });

    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.id = 'btn-transport-reset';
    resetBtn.className = 'transport-btn';
    resetBtn.textContent = 'Reset';
    resetBtn.title = 'Reinicia o contador de compasso e batida para 001:1';
    resetBtn.addEventListener('click', () => {
      this.callbacks.onTransportChange?.({ action: 'restart' });
    });

    const bpmWrap = document.createElement('label');
    bpmWrap.className = 'transport-bpm-wrap';
    bpmWrap.title = `Tempo musical em BPM (${TRANSPORT_MIN_BPM}–${TRANSPORT_MAX_BPM})`;
    const bpmInput = document.createElement('input');
    bpmInput.type = 'number';
    bpmInput.id = 'input-transport-bpm';
    bpmInput.className = 'transport-bpm-input';
    bpmInput.min = String(TRANSPORT_MIN_BPM);
    bpmInput.max = String(TRANSPORT_MAX_BPM);
    bpmInput.step = '0.5';
    bpmInput.value = String(this.transport.bpm);
    bpmInput.setAttribute('aria-label', 'BPM do Transport Global');
    bpmInput.addEventListener('change', () => {
      const raw = Number(bpmInput.value);
      const clamped = Math.max(TRANSPORT_MIN_BPM, Math.min(TRANSPORT_MAX_BPM, Number.isFinite(raw) ? raw : 120));
      bpmInput.value = String(clamped);
      this.transport.bpm = clamped;
      this.callbacks.onTransportChange?.({ bpm: clamped });
    });
    this._bpmInputEl = bpmInput;
    const bpmUnit = document.createElement('span');
    bpmUnit.className = 'transport-bpm-unit';
    bpmUnit.textContent = 'BPM';
    bpmWrap.append(bpmInput, bpmUnit);

    const tapBtn = document.createElement('button');
    tapBtn.type = 'button';
    tapBtn.id = 'btn-tap-tempo';
    tapBtn.className = 'transport-btn';
    tapBtn.textContent = 'Tap Tempo';
    tapBtn.title = 'Clique ritmicamente no andamento desejado';
    tapBtn.addEventListener('click', () => {
      this.callbacks.onTapTempo?.(performance.now());
    });

    const tsSelect = document.createElement('select');
    tsSelect.id = 'select-time-signature';
    tsSelect.className = 'transport-select';
    tsSelect.setAttribute('aria-label', 'Fórmula de Compasso');
    for (const ts of TIME_SIGNATURES) {
      const opt = document.createElement('option');
      opt.value = ts.label;
      opt.textContent = ts.label;
      tsSelect.appendChild(opt);
    }
    tsSelect.addEventListener('change', () => {
      const [nStr, dStr] = tsSelect.value.split('/');
      const num = Number(nStr) || 4;
      const den = Number(dStr) || 4;
      this.transport.timeSignatureNumerator = num;
      this.transport.timeSignatureDenominator = den;
      this._rebuildBeatLeds(num);
      this.callbacks.onTransportChange?.({
        timeSignatureNumerator: num,
        timeSignatureDenominator: den,
      });
    });
    this._tsSelectEl = tsSelect;

    leftGroup.append(playBtn, stopBtn, resetBtn, bpmWrap, tapBtn, tsSelect);

    const rightGroup = document.createElement('div');
    rightGroup.className = 'transport-group';

    const ledsWrap = document.createElement('div');
    ledsWrap.id = 'transport-beat-leds';
    ledsWrap.className = 'beat-leds';
    this._ledsWrapEl = ledsWrap;
    this._rebuildBeatLeds(this.transport.timeSignatureNumerator || 4);

    const posEl = document.createElement('span');
    posEl.id = 'transport-position';
    posEl.className = 'transport-position';
    posEl.textContent = '001:1';
    this._beatPosEl = posEl;

    const syncPill = document.createElement('span');
    syncPill.id = 'transport-sync-pill';
    syncPill.className = 'transport-sync-pill';
    syncPill.title =
      'O Transport Global sincroniza o tempo musical (LFOs Sync, Delay/Pan Sync, Sequencers e Triggers). ' +
      'Ele é independente da fonte de áudio ao vivo (Mic, Oscilador ou Arquivo).';
    syncPill.textContent = 'Transport Ativo · 120.0 BPM';
    this._syncPillEl = syncPill;

    rightGroup.append(ledsWrap, posEl, syncPill);
    this.transportContainer.append(leftGroup, rightGroup);
    this._syncTransportControls();
  }

  _rebuildBeatLeds(count) {
    if (!this._ledsWrapEl) return;
    this._ledsWrapEl.innerHTML = '';
    this._leds = [];
    for (let i = 0; i < count; i++) {
      const led = document.createElement('span');
      led.className = i === 0 ? 'beat-led is-downbeat' : 'beat-led';
      this._ledsWrapEl.appendChild(led);
      this._leds.push(led);
    }
  }

  _syncTransportControls() {
    if (this._playBtnEl) {
      this._playBtnEl.textContent = this.transport.playing ? 'Pause' : 'Play';
      this._playBtnEl.classList.toggle('is-active', this.transport.playing);
    }
    if (this._bpmInputEl && document.activeElement !== this._bpmInputEl) {
      this._bpmInputEl.value = String(Math.round(this.transport.bpm * 100) / 100);
    }
    if (this._tsSelectEl) {
      const key = `${this.transport.timeSignatureNumerator}/${this.transport.timeSignatureDenominator}`;
      if (this._tsSelectEl.value !== key) {
        this._tsSelectEl.value = key;
      }
    }
    if (this._syncPillEl) {
      const bpmTxt = Number(this.transport.bpm || 120).toFixed(1);
      this._syncPillEl.textContent = this.transport.playing
        ? `Transport Ativo · ${bpmTxt} BPM`
        : `Pausado · ${bpmTxt} BPM`;
      this._syncPillEl.classList.toggle('is-playing', this.transport.playing);
    }
  }

  _getTotalAssignmentsCount() {
    return this.macros.reduce((acc, m) => acc + (m.assignments ? m.assignments.length : 0), 0);
  }

  _renderMacros() {
    if (!this.macrosContainer) return;
    this.macrosContainer.innerHTML = '';
    this._macroCardEls.clear();

    const header = document.createElement('div');
    header.className = 'panel-header';
    const title = document.createElement('h2');
    title.className = 'panel-title';
    title.textContent = 'Performance Macros (1–4)';
    const meta = document.createElement('span');
    meta.className = 'panel-meta mono-readout';
    meta.textContent = `${this._getTotalAssignmentsCount()}/${MAX_TOTAL_MACRO_ASSIGNMENTS} alvos`;
    header.append(title, meta);

    const grid = document.createElement('div');
    grid.className = 'macros-grid';

    for (let i = 0; i < 4; i++) {
      const id = MACRO_IDS[i];
      const macro = this.macros.find((m) => m.id === id) || {
        id,
        name: `Macro ${i + 1}`,
        value: 0,
        defaultValue: 0,
        smoothingMs: 15,
        assignments: [],
      };
      const card = document.createElement('div');
      card.className = 'macro-card';
      card.dataset.macroId = id;

      const top = document.createElement('div');
      top.className = 'macro-card-top';

      const nameInput = document.createElement('input');
      nameInput.type = 'text';
      nameInput.className = 'macro-name-input';
      nameInput.value = macro.name || `Macro ${i + 1}`;
      nameInput.maxLength = 32;
      nameInput.setAttribute('aria-label', `Nome do ${id}`);
      nameInput.addEventListener('change', () => {
        macro.name = nameInput.value.trim() || `Macro ${i + 1}`;
        this._emitMacroConfigChange();
      });

      const valBadge = document.createElement('span');
      valBadge.className = 'macro-val-badge';
      valBadge.textContent = `${Math.round(clamp01(macro.value) * 100)}%`;

      const effSpan = document.createElement('span');
      effSpan.className = 'macro-val-badge';

      top.append(nameInput, valBadge, effSpan);

      const slider = document.createElement('input');
      slider.type = 'range';
      slider.className = 'lab-slider';
      slider.id = `slider-${id}`;
      slider.min = '0';
      slider.max = '1';
      slider.step = '0.002';
      slider.value = String(clamp01(macro.value));
      slider.setAttribute('aria-label', `${macro.name} slider`);
      slider.addEventListener('input', () => {
        const val = clamp01(Number(slider.value));
        macro.value = val;
        valBadge.textContent = `${Math.round(val * 100)}%`;
        this.callbacks.onMacroValueChange?.(id, val, false);
      });

      const footer = document.createElement('div');
      footer.className = 'macro-card-footer';

      const countTxt = document.createElement('span');
      countTxt.textContent = `${macro.assignments.length}/${MAX_MACRO_ASSIGNMENTS_PER_MACRO} alvos`;

      const btnGroup = document.createElement('div');
      btnGroup.className = 'transport-group';

      const resetBtn = document.createElement('button');
      resetBtn.type = 'button';
      resetBtn.className = 'btn-xs';
      resetBtn.textContent = 'Reset';
      resetBtn.addEventListener('click', () => {
        const defVal = clamp01(macro.defaultValue ?? 0);
        macro.value = defVal;
        slider.value = String(defVal);
        valBadge.textContent = `${Math.round(defVal * 100)}%`;
        this.callbacks.onMacroValueChange?.(id, defVal, true);
      });

      const midiBtn = document.createElement('button');
      midiBtn.type = 'button';
      midiBtn.className = 'btn-xs';
      midiBtn.textContent = 'MIDI';
      midiBtn.title = `Aprender CC MIDI para ${macro.name}`;
      midiBtn.addEventListener('click', () => {
        this.callbacks.onArmMidiLearn?.(id, { mode: 'continuous' });
      });

      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = `btn-xs${this.openMacroEditorId === id ? ' is-accent-active' : ''}`;
      editBtn.textContent = this.openMacroEditorId === id ? 'Fechar' : 'Alvos';
      editBtn.addEventListener('click', () => {
        this.openMacroEditorId = this.openMacroEditorId === id ? null : id;
        this._renderMacros();
      });

      btnGroup.append(resetBtn, midiBtn, editBtn);
      footer.append(countTxt, btnGroup);

      card.append(top, slider, footer);
      grid.appendChild(card);
      this._macroCardEls.set(id, { sliderEl: slider, valBadgeEl: valBadge, effectiveEl: effSpan });
    }

    this.macrosContainer.append(header, grid);

    if (this.openMacroEditorId) {
      const targetMacro = this.macros.find((m) => m.id === this.openMacroEditorId);
      if (targetMacro) {
        this.macrosContainer.appendChild(this._buildMacroAssignEditor(targetMacro));
      }
    }
  }

  _buildMacroAssignEditor(macro) {
    const box = document.createElement('div');
    box.className = 'macro-assign-editor';

    const topRow = document.createElement('div');
    topRow.className = 'panel-header';
    const title = document.createElement('strong');
    title.style.fontSize = '12px';
    title.textContent = `Atribuições de ${macro.name} (${macro.assignments.length}/${MAX_MACRO_ASSIGNMENTS_PER_MACRO})`;

    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'btn-xs';
    addBtn.textContent = '+ Adicionar Alvo';
    addBtn.disabled =
      macro.assignments.length >= MAX_MACRO_ASSIGNMENTS_PER_MACRO ||
      this._getTotalAssignmentsCount() >= MAX_TOTAL_MACRO_ASSIGNMENTS;
    addBtn.addEventListener('click', () => {
      const dests = listModulatableDestinations({ includeExpensive: true });
      const firstId = dests[0]?.destinationId || 'delay.mix';
      macro.assignments.push({
        destinationId: firstId,
        min: 0,
        max: 1,
        invert: false,
        curve: 'linear',
      });
      this._emitMacroConfigChange();
      this._renderMacros();
    });

    topRow.append(title, addBtn);
    box.appendChild(topRow);

    if (!macro.assignments.length) {
      const empty = document.createElement('span');
      empty.className = 'panel-meta';
      empty.textContent = 'Nenhum destino atribuído ainda. Clique em "+ Adicionar Alvo".';
      box.appendChild(empty);
      return box;
    }

    for (let idx = 0; idx < macro.assignments.length; idx++) {
      const assign = macro.assignments[idx];
      const spec = lookupDestinationSpec(assign.destinationId);

      const row = document.createElement('div');
      row.className = 'macro-assign-row';

      const destSelect = buildGroupedDestinationSelect(assign.destinationId, true);
      destSelect.addEventListener('change', () => {
        assign.destinationId = destSelect.value;
        this._emitMacroConfigChange();
        this._renderMacros();
      });

      const minWrap = document.createElement('div');
      minWrap.style.display = 'flex';
      minWrap.style.flexDirection = 'column';
      const minInput = document.createElement('input');
      minInput.type = 'number';
      minInput.className = 'transport-select';
      minInput.step = spec?.isInteger ? '1' : '0.01';
      if (spec) {
        minInput.min = String(spec.min);
        minInput.max = String(spec.max);
        minInput.value = String(
          Number(
            normalizedToValue(
              clamp01(assign.min),
              spec.min,
              spec.max,
              spec.isExponential,
              spec.isInteger
            ).toFixed(spec.isInteger ? 0 : 3)
          )
        );
      } else {
        minInput.min = '0';
        minInput.max = '1';
        minInput.value = String(clamp01(assign.min).toFixed(2));
      }
      minInput.title = 'Valor físico mínimo (Macro = 0%)';
      const minPhysLabel = document.createElement('span');
      minPhysLabel.className = 'panel-meta';
      minPhysLabel.textContent = `Mín: ${formatPhysicalParamValue(spec, assign.min)}`;
      minInput.addEventListener('change', () => {
        const physVal = Number(minInput.value);
        if (spec && Number.isFinite(physVal)) {
          assign.min = clamp01(valueToNormalized(physVal, spec.min, spec.max, spec.isExponential));
        } else if (Number.isFinite(physVal)) {
          assign.min = clamp01(physVal);
        }
        minPhysLabel.textContent = `Mín: ${formatPhysicalParamValue(spec, assign.min)}`;
        this._emitMacroConfigChange();
      });
      minWrap.append(minInput, minPhysLabel);

      const maxWrap = document.createElement('div');
      maxWrap.style.display = 'flex';
      maxWrap.style.flexDirection = 'column';
      const maxInput = document.createElement('input');
      maxInput.type = 'number';
      maxInput.className = 'transport-select';
      maxInput.step = spec?.isInteger ? '1' : '0.01';
      if (spec) {
        maxInput.min = String(spec.min);
        maxInput.max = String(spec.max);
        maxInput.value = String(
          Number(
            normalizedToValue(
              clamp01(assign.max),
              spec.min,
              spec.max,
              spec.isExponential,
              spec.isInteger
            ).toFixed(spec.isInteger ? 0 : 3)
          )
        );
      } else {
        maxInput.min = '0';
        maxInput.max = '1';
        maxInput.value = String(clamp01(assign.max).toFixed(2));
      }
      maxInput.title = 'Valor físico máximo (Macro = 100%)';
      const maxPhysLabel = document.createElement('span');
      maxPhysLabel.className = 'panel-meta';
      maxPhysLabel.textContent = `Máx: ${formatPhysicalParamValue(spec, assign.max)}`;
      maxInput.addEventListener('change', () => {
        const physVal = Number(maxInput.value);
        if (spec && Number.isFinite(physVal)) {
          assign.max = clamp01(valueToNormalized(physVal, spec.min, spec.max, spec.isExponential));
        } else if (Number.isFinite(physVal)) {
          assign.max = clamp01(physVal);
        }
        maxPhysLabel.textContent = `Máx: ${formatPhysicalParamValue(spec, assign.max)}`;
        this._emitMacroConfigChange();
      });
      maxWrap.append(maxInput, maxPhysLabel);

      const curveSelect = document.createElement('select');
      curveSelect.className = 'module-select';
      for (const c of MOD_CURVES) {
        const opt = document.createElement('option');
        opt.value = c;
        opt.textContent = CURVE_LABELS[c] || c;
        if (c === (assign.curve || 'linear')) opt.selected = true;
        curveSelect.appendChild(opt);
      }
      curveSelect.addEventListener('change', () => {
        assign.curve = curveSelect.value;
        this._emitMacroConfigChange();
      });

      const invLabel = document.createElement('label');
      invLabel.style.display = 'inline-flex';
      invLabel.style.alignItems = 'center';
      invLabel.style.gap = '4px';
      const invCheck = document.createElement('input');
      invCheck.type = 'checkbox';
      invCheck.checked = Boolean(assign.invert);
      invCheck.addEventListener('change', () => {
        assign.invert = invCheck.checked;
        this._emitMacroConfigChange();
      });
      invLabel.append(invCheck, document.createTextNode('Inv'));

      const rmBtn = document.createElement('button');
      rmBtn.type = 'button';
      rmBtn.className = 'btn-xs';
      rmBtn.textContent = 'Remover';
      rmBtn.addEventListener('click', () => {
        macro.assignments.splice(idx, 1);
        this._emitMacroConfigChange();
        this._renderMacros();
      });

      row.append(destSelect, minWrap, maxWrap, curveSelect, invLabel, rmBtn);
      box.appendChild(row);
    }

    return box;
  }

  _emitMacroConfigChange() {
    this.callbacks.onMacroConfigChange?.(this.macros);
  }
}
