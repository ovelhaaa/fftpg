/**
 * Modular Spectral Rack Renderer + Drag-and-Drop Reordering (Pure Vanilla JS)
 * Builds all 6 spectral effect cards, signal-flow strip, accessible reorder buttons,
 * drag-and-drop reordering without audio interruption, and precision sliders.
 */

import { MODULE_META } from '../dsp/presets.js';

function formatTimeMs(seconds) {
  if (seconds < 0.001) return '0 ms';
  if (seconds < 1) return `${Math.round(seconds * 1000)} ms`;
  return `${seconds.toFixed(2)} s`;
}

// Exponential slider mapping for Attack / Release (0..1 -> 0..3.0s)
function normToTimeSec(norm) {
  if (norm <= 0.001) return 0;
  return Number((3.0 * Math.pow(norm, 2.4)).toFixed(4));
}

function timeSecToNorm(sec) {
  if (sec <= 0) return 0;
  return Math.pow(Math.max(0, Math.min(3.0, sec)) / 3.0, 1 / 2.4);
}

export class ModularRackUI {
  constructor(rackContainer, flowContainer, callbacks = {}) {
    this.rackContainer = rackContainer;
    this.flowContainer = flowContainer;
    this.callbacks = callbacks;

    this.draggedId = null;
    this.activeEditModule = null; // 'filter' | 'delay' | null
    this.state = null;
  }

  render(state, activeEditModule) {
    this.state = state;
    this.activeEditModule = activeEditModule;
    this.renderSignalFlow(state);
    this.renderRackCards(state);
  }

  renderSignalFlow(state) {
    if (!this.flowContainer) return;
    this.flowContainer.innerHTML = '';

    const inNode = document.createElement('span');
    inNode.className = 'flow-endpoint';
    inNode.textContent = 'Entrada';
    this.flowContainer.appendChild(inNode);

    state.chainOrder.forEach((id, idx) => {
      const meta = MODULE_META[id];
      const mod = state.modules[id];

      const arrow = document.createElement('span');
      arrow.className = 'flow-arrow';
      arrow.setAttribute('aria-hidden', 'true');
      arrow.textContent = '→';
      this.flowContainer.appendChild(arrow);

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `flow-node ${mod.bypass ? 'is-bypassed' : 'is-active'}`;
      btn.style.setProperty('--mod-accent', meta.accent);
      btn.setAttribute('aria-label', `Alternar bypass de ${meta.name}`);
      btn.textContent = `${idx + 1}. ${meta.shortName}`;
      btn.addEventListener('click', () => {
        if (this.callbacks.onParamChange) {
          this.callbacks.onParamChange(id, 'bypass', !mod.bypass);
        }
      });
      this.flowContainer.appendChild(btn);
    });

    const arrowEnd = document.createElement('span');
    arrowEnd.className = 'flow-arrow';
    arrowEnd.setAttribute('aria-hidden', 'true');
    arrowEnd.textContent = '→';
    this.flowContainer.appendChild(arrowEnd);

    const outNode = document.createElement('span');
    outNode.className = 'flow-endpoint';
    outNode.textContent = 'Saída';
    this.flowContainer.appendChild(outNode);
  }

  renderRackCards(state) {
    if (!this.rackContainer) return;
    this.rackContainer.innerHTML = '';

    state.chainOrder.forEach((id, index) => {
      const meta = MODULE_META[id];
      const mod = state.modules[id];
      const isEditing = this.activeEditModule === id;

      const card = document.createElement('section');
      card.className = `module-card${mod.bypass ? ' is-bypassed' : ''}${isEditing ? ' is-editing' : ''}`;
      card.dataset.moduleId = id;
      card.dataset.orderIndex = String(index);
      card.style.setProperty('--mod-accent', meta.accent);
      card.setAttribute('draggable', 'true');
      card.setAttribute('aria-label', `${index + 1}. ${meta.name}`);

      // Drag-and-drop listeners
      card.addEventListener('dragstart', (e) => {
        // Prevent drag when dragging an input slider
        if (e.target && e.target.tagName === 'INPUT') {
          e.preventDefault();
          return;
        }
        this.draggedId = id;
        card.classList.add('is-dragging');
        if (e.dataTransfer) {
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', id);
        }
      });

      card.addEventListener('dragend', () => {
        this.draggedId = null;
        card.classList.remove('is-dragging');
        this.rackContainer.querySelectorAll('.is-drag-over').forEach((el) => {
          el.classList.remove('is-drag-over');
        });
      });

      card.addEventListener('dragover', (e) => {
        e.preventDefault();
        if (!this.draggedId || this.draggedId === id) return;
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
        card.classList.add('is-drag-over');
      });

      card.addEventListener('dragleave', () => {
        card.classList.remove('is-drag-over');
      });

      card.addEventListener('drop', (e) => {
        e.preventDefault();
        card.classList.remove('is-drag-over');
        const fromId = this.draggedId || (e.dataTransfer && e.dataTransfer.getData('text/plain'));
        if (!fromId || fromId === id) return;
        this.moveModuleBefore(fromId, id);
      });

      // Header row
      const header = document.createElement('div');
      header.className = 'module-header';

      const titleGroup = document.createElement('div');
      titleGroup.className = 'module-title-group';

      const dragGrip = document.createElement('span');
      dragGrip.className = 'drag-grip';
      dragGrip.setAttribute('aria-hidden', 'true');
      dragGrip.title = 'Arraste para reordenar';
      dragGrip.textContent = '⋮⋮';

      const idxLabel = document.createElement('span');
      idxLabel.className = 'module-index';
      idxLabel.textContent = String(index + 1).padStart(2, '0');

      const titleEl = document.createElement('h3');
      titleEl.className = 'module-title';
      titleEl.textContent = meta.name;

      titleGroup.append(dragGrip, idxLabel, titleEl);

      const headerActions = document.createElement('div');
      headerActions.className = 'module-header-actions';

      // Keyboard-accessible reorder buttons
      const moveLeftBtn = document.createElement('button');
      moveLeftBtn.type = 'button';
      moveLeftBtn.className = 'icon-btn';
      moveLeftBtn.textContent = '←';
      moveLeftBtn.disabled = index === 0;
      moveLeftBtn.setAttribute('aria-label', `Mover ${meta.shortName} para antes`);
      moveLeftBtn.addEventListener('click', () => this.shiftModule(id, -1));

      const moveRightBtn = document.createElement('button');
      moveRightBtn.type = 'button';
      moveRightBtn.className = 'icon-btn';
      moveRightBtn.textContent = '→';
      moveRightBtn.disabled = index === state.chainOrder.length - 1;
      moveRightBtn.setAttribute('aria-label', `Mover ${meta.shortName} para depois`);
      moveRightBtn.addEventListener('click', () => this.shiftModule(id, 1));

      const bypassBtn = document.createElement('button');
      bypassBtn.type = 'button';
      bypassBtn.className = `bypass-btn${mod.bypass ? ' is-bypassed' : ' is-on'}`;
      bypassBtn.setAttribute('aria-pressed', String(!mod.bypass));
      bypassBtn.setAttribute('aria-label', `Bypass ${meta.shortName}`);
      bypassBtn.textContent = mod.bypass ? 'Bypass' : 'Ativo';
      bypassBtn.addEventListener('click', () => {
        if (this.callbacks.onParamChange) {
          this.callbacks.onParamChange(id, 'bypass', !mod.bypass);
        }
      });

      headerActions.append(moveLeftBtn, moveRightBtn, bypassBtn);
      header.append(titleGroup, headerActions);

      const body = document.createElement('div');
      body.className = 'module-body';
      this.buildModuleControls(id, mod, body, isEditing);

      card.append(header, body);
      this.rackContainer.appendChild(card);
    });
  }

  moveModuleBefore(fromId, targetId) {
    const order = this.state.chainOrder.slice();
    const fromIdx = order.indexOf(fromId);
    const toIdx = order.indexOf(targetId);
    if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return;
    order.splice(fromIdx, 1);
    order.splice(toIdx, 0, fromId);
    if (this.callbacks.onReorder) {
      this.callbacks.onReorder(order);
    }
  }

  shiftModule(id, delta) {
    const order = this.state.chainOrder.slice();
    const idx = order.indexOf(id);
    const nextIdx = idx + delta;
    if (idx < 0 || nextIdx < 0 || nextIdx >= order.length) return;
    order.splice(idx, 1);
    order.splice(nextIdx, 0, id);
    if (this.callbacks.onReorder) {
      this.callbacks.onReorder(order);
    }
  }

  createSliderControl({ id, label, min, max, step, value, defaultValue, format, onInput }) {
    const row = document.createElement('div');
    row.className = 'control-row';

    const labelRow = document.createElement('div');
    labelRow.className = 'control-label-row';

    const labelEl = document.createElement('label');
    labelEl.className = 'control-label';
    labelEl.htmlFor = id;
    labelEl.textContent = label;

    const valEl = document.createElement('span');
    valEl.className = 'control-value';
    valEl.textContent = format(value);

    labelRow.append(labelEl, valEl);

    const input = document.createElement('input');
    input.type = 'range';
    input.id = id;
    input.className = 'lab-slider';
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.value = String(value);

    input.addEventListener('input', () => {
      const v = Number(input.value);
      valEl.textContent = format(v);
      onInput(v);
    });

    input.addEventListener('dblclick', () => {
      if (defaultValue === undefined) return;
      input.value = String(defaultValue);
      valEl.textContent = format(defaultValue);
      onInput(defaultValue);
    });

    row.append(labelRow, input);
    return row;
  }

  buildModuleControls(id, mod, body, isEditing = false) {
    const emit = (key, val) => {
      if (this.callbacks.onParamChange) {
        this.callbacks.onParamChange(id, key, val);
      }
    };

    if (id === 'filter') {
      const info = document.createElement('p');
      info.className = 'module-hint';
      const cutCount = mod.curveDb.filter((v) => v <= -59.5).length;
      const maxDb = Math.max(...mod.curveDb);
      const minDb = Math.min(...mod.curveDb);
      info.textContent = `64 bandas log (20 Hz–20 kHz) · Pico ${maxDb >= 0 ? '+' : ''}${maxDb.toFixed(1)} dB · Mín ${minDb <= -59.5 ? '-∞' : `${minDb.toFixed(1)} dB`}${cutCount > 0 ? ` · ${cutCount} cortes` : ''}`;

      const editRow = document.createElement('div');
      editRow.className = 'control-btn-row';
      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = `btn-sm${isEditing ? ' is-accent-active' : ''}`;
      editBtn.setAttribute('aria-pressed', String(isEditing));
      editBtn.textContent = isEditing ? 'Editando no Canvas' : 'Desenhar no Canvas';
      editBtn.addEventListener('click', () => this.callbacks.onToggleCanvasEdit?.('filter'));
      editRow.appendChild(editBtn);

      const btnRow = document.createElement('div');
      btnRow.className = 'control-btn-row';

      const resetBtn = document.createElement('button');
      resetBtn.type = 'button';
      resetBtn.className = 'btn-sm';
      resetBtn.textContent = 'Reset';
      resetBtn.addEventListener('click', () => this.callbacks.onFilterAction?.('reset'));

      const invertBtn = document.createElement('button');
      invertBtn.type = 'button';
      invertBtn.className = 'btn-sm';
      invertBtn.textContent = 'Invert';
      invertBtn.addEventListener('click', () => this.callbacks.onFilterAction?.('invert'));

      const smoothBtn = document.createElement('button');
      smoothBtn.type = 'button';
      smoothBtn.className = 'btn-sm';
      smoothBtn.textContent = 'Smooth';
      smoothBtn.addEventListener('click', () => this.callbacks.onFilterAction?.('smooth'));

      btnRow.append(resetBtn, invertBtn, smoothBtn);
      body.append(info, editRow, btnRow);
      return;
    }

    if (id === 'blur') {
      body.appendChild(
        this.createSliderControl({
          id: 'ctrl-blur-attack',
          label: 'Attack',
          min: 0,
          max: 1,
          step: 0.005,
          value: timeSecToNorm(mod.attack),
          defaultValue: timeSecToNorm(0.05),
          format: (n) => formatTimeMs(normToTimeSec(n)),
          onInput: (n) => emit('attack', normToTimeSec(n)),
        })
      );

      body.appendChild(
        this.createSliderControl({
          id: 'ctrl-blur-release',
          label: 'Release',
          min: 0,
          max: 1,
          step: 0.005,
          value: timeSecToNorm(mod.release),
          defaultValue: timeSecToNorm(0.45),
          format: (n) => formatTimeMs(normToTimeSec(n)),
          onInput: (n) => emit('release', normToTimeSec(n)),
        })
      );

      const toggleRow = document.createElement('div');
      toggleRow.className = 'control-btn-row';

      const freezeBtn = document.createElement('button');
      freezeBtn.type = 'button';
      freezeBtn.className = `btn-sm${mod.freeze ? ' is-accent-active' : ''}`;
      freezeBtn.setAttribute('aria-pressed', String(mod.freeze));
      freezeBtn.textContent = mod.freeze ? 'Freeze: Travado' : 'Freeze';
      freezeBtn.addEventListener('click', () => emit('freeze', !mod.freeze));

      const phaseSeg = document.createElement('div');
      phaseSeg.className = 'seg-group';
      phaseSeg.setAttribute('role', 'group');
      phaseSeg.setAttribute('aria-label', 'Modo de fase no Freeze');

      const randBtn = document.createElement('button');
      randBtn.type = 'button';
      randBtn.className = `seg-btn${mod.phaseMode === 'random' ? ' is-selected' : ''}`;
      randBtn.textContent = 'Fase Aleatória';
      randBtn.addEventListener('click', () => emit('phaseMode', 'random'));

      const propBtn = document.createElement('button');
      propBtn.type = 'button';
      propBtn.className = `seg-btn${mod.phaseMode === 'propagate' ? ' is-selected' : ''}`;
      propBtn.textContent = 'Propagada';
      propBtn.addEventListener('click', () => emit('phaseMode', 'propagate'));

      phaseSeg.append(randBtn, propBtn);
      toggleRow.append(freezeBtn, phaseSeg);
      body.appendChild(toggleRow);
      return;
    }

    if (id === 'delay') {
      body.appendChild(
        this.createSliderControl({
          id: 'ctrl-delay-feedback',
          label: 'Feedback',
          min: 0,
          max: 0.92,
          step: 0.01,
          value: mod.feedback,
          defaultValue: 0.45,
          format: (v) => `${Math.round(v * 100)}%`,
          onInput: (v) => emit('feedback', v),
        })
      );

      body.appendChild(
        this.createSliderControl({
          id: 'ctrl-delay-spread',
          label: 'Spread / Tilt',
          min: -1,
          max: 1,
          step: 0.01,
          value: mod.spread,
          defaultValue: 0,
          format: (v) => {
            const pct = Math.round(v * 100);
            if (pct === 0) return '0% (Neutro)';
            return pct > 0 ? `+${pct}% (Agudos)` : `${pct}% (Graves)`;
          },
          onInput: (v) => emit('spread', v),
        })
      );

      body.appendChild(
        this.createSliderControl({
          id: 'ctrl-delay-mix',
          label: 'Mix',
          min: 0,
          max: 1,
          step: 0.01,
          value: mod.mix,
          defaultValue: 0.65,
          format: (v) => `${Math.round(v * 100)}%`,
          onInput: (v) => emit('mix', v),
        })
      );

      const btnRow = document.createElement('div');
      btnRow.className = 'control-btn-row';

      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = `btn-sm${isEditing ? ' is-accent-active' : ''}`;
      editBtn.setAttribute('aria-pressed', String(isEditing));
      editBtn.textContent = isEditing ? 'Editando' : 'Desenhar';
      editBtn.addEventListener('click', () => this.callbacks.onToggleCanvasEdit?.('delay'));

      const flatBtn = document.createElement('button');
      flatBtn.type = 'button';
      flatBtn.className = 'btn-sm';
      flatBtn.textContent = 'Plana';
      flatBtn.addEventListener('click', () => this.callbacks.onDelayAction?.('flat'));

      const rampUpBtn = document.createElement('button');
      rampUpBtn.type = 'button';
      rampUpBtn.className = 'btn-sm';
      rampUpBtn.textContent = 'Rampa +';
      rampUpBtn.addEventListener('click', () => this.callbacks.onDelayAction?.('rampUp'));

      const rampDownBtn = document.createElement('button');
      rampDownBtn.type = 'button';
      rampDownBtn.className = 'btn-sm';
      rampDownBtn.textContent = 'Rampa −';
      rampDownBtn.addEventListener('click', () => this.callbacks.onDelayAction?.('rampDown'));

      btnRow.append(editBtn, flatBtn, rampUpBtn, rampDownBtn);
      body.appendChild(btnRow);
      return;
    }

    if (id === 'pitch') {
      body.appendChild(
        this.createSliderControl({
          id: 'ctrl-pitch-semi',
          label: 'Pitch Shift',
          min: -12,
          max: 12,
          step: 0.5,
          value: mod.pitchSemitones,
          defaultValue: 0,
          format: (v) => `${v > 0 ? '+' : ''}${v.toFixed(1)} st`,
          onInput: (v) => emit('pitchSemitones', v),
        })
      );

      body.appendChild(
        this.createSliderControl({
          id: 'ctrl-pitch-freq',
          label: 'Freq Shift',
          min: -500,
          max: 500,
          step: 1,
          value: mod.freqShiftHz,
          defaultValue: 0,
          format: (v) => `${v > 0 ? '+' : ''}${Math.round(v)} Hz`,
          onInput: (v) => emit('freqShiftHz', v),
        })
      );

      const row = document.createElement('div');
      row.className = 'control-btn-row';
      const lockBtn = document.createElement('button');
      lockBtn.type = 'button';
      lockBtn.className = `btn-sm${mod.phaseLock ? ' is-accent-active' : ''}`;
      lockBtn.setAttribute('aria-pressed', String(mod.phaseLock));
      lockBtn.textContent = `Phase Lock: ${mod.phaseLock ? 'On' : 'Off'}`;
      lockBtn.addEventListener('click', () => emit('phaseLock', !mod.phaseLock));

      const zeroBtn = document.createElement('button');
      zeroBtn.type = 'button';
      zeroBtn.className = 'btn-sm';
      zeroBtn.textContent = 'Zerar Shift';
      zeroBtn.addEventListener('click', () => {
        emit('pitchSemitones', 0);
        emit('freqShiftHz', 0);
      });

      row.append(lockBtn, zeroBtn);
      body.appendChild(row);
      return;
    }

    if (id === 'tracer') {
      body.appendChild(
        this.createSliderControl({
          id: 'ctrl-tracer-topn',
          label: 'Top-N Bins',
          min: 1,
          max: 128,
          step: 1,
          value: mod.topN,
          defaultValue: 24,
          format: (v) => `${Math.round(v)} bins`,
          onInput: (v) => emit('topN', Math.round(v)),
        })
      );

      body.appendChild(
        this.createSliderControl({
          id: 'ctrl-tracer-contrast',
          label: 'Contrast',
          min: -1,
          max: 1,
          step: 0.02,
          value: mod.contrast,
          defaultValue: 0,
          format: (v) => `${v > 0 ? '+' : ''}${Math.round(v * 100)}%`,
          onInput: (v) => emit('contrast', v),
        })
      );

      const row = document.createElement('div');
      row.className = 'control-btn-row';
      const invBtn = document.createElement('button');
      invBtn.type = 'button';
      invBtn.className = `btn-sm${mod.invert ? ' is-accent-active' : ''}`;
      invBtn.setAttribute('aria-pressed', String(mod.invert));
      invBtn.textContent = mod.invert ? 'Invert: Fantasmas' : 'Invert: Off';
      invBtn.addEventListener('click', () => emit('invert', !mod.invert));
      row.appendChild(invBtn);
      body.appendChild(row);
      return;
    }

    if (id === 'phase') {
      body.appendChild(
        this.createSliderControl({
          id: 'ctrl-phase-jitter',
          label: 'Phase Jitter',
          min: 0,
          max: 1,
          step: 0.01,
          value: mod.jitter,
          defaultValue: 0,
          format: (v) => `${Math.round(v * 100)}%`,
          onInput: (v) => emit('jitter', v),
        })
      );

      body.appendChild(
        this.createSliderControl({
          id: 'ctrl-phase-crush',
          label: 'Phase Crush',
          min: 0,
          max: 16,
          step: 1,
          value: mod.crush,
          defaultValue: 0,
          format: (v) => (Math.round(v) === 0 ? 'Off' : `π/${Math.round(v)}`),
          onInput: (v) => emit('crush', Math.round(v)),
        })
      );

      const row = document.createElement('div');
      row.className = 'control-btn-row';
      const zeroBtn = document.createElement('button');
      zeroBtn.type = 'button';
      zeroBtn.className = `btn-sm${mod.zeroPhase ? ' is-accent-active' : ''}`;
      zeroBtn.setAttribute('aria-pressed', String(mod.zeroPhase));
      zeroBtn.textContent = mod.zeroPhase ? 'Zero Phase: On' : 'Zero Phase: Off';
      zeroBtn.addEventListener('click', () => emit('zeroPhase', !mod.zeroPhase));
      row.appendChild(zeroBtn);
      body.appendChild(row);
    }
  }
}
