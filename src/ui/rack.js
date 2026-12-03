/**
 * Modular Spectral Rack Renderer + Drag-and-Drop Reordering (Pure Vanilla JS, v2)
 * Builds all 9 spectral effect cards in a 3x3 desktop grid, signal-flow strip,
 * accessible reorder buttons, drag-grip-only drag-and-drop without audio interruption,
 * and surgical in-place DOM sync preserving keyboard focus.
 */

import { MODULE_META, NOTE_NAMES, QUANTIZER_SCALES } from '../dsp/presets.js';
import { MUSICAL_DIVISIONS } from '../dsp/modulation/transport.js';
import { getParameterModulationSpec } from '../dsp/registry/parameter-schema.js';

const SLIDER_ID_TO_MOD_DEST = Object.freeze({
  'ctrl-quant-depth': 'quantizer.depth',
  'ctrl-quant-sharpness': 'quantizer.sharpness',
  'ctrl-blur-attack': 'blur.attack',
  'ctrl-blur-release': 'blur.release',
  'ctrl-delay-feedback': 'delay.feedback',
  'ctrl-delay-spread': 'delay.spread',
  'ctrl-delay-mix': 'delay.mix',
  'ctrl-pitch-semi': 'pitch.pitchSemitones',
  'ctrl-pitch-freq': 'pitch.freqShiftHz',
  'ctrl-tracer-contrast': 'tracer.contrast',
  'ctrl-dec-thresh': 'decimator.gateThresh',
  'ctrl-dec-smooth': 'decimator.gateSmooth',
  'ctrl-phase-jitter': 'phase.jitter',
  'ctrl-pan-width': 'pan.width',
  'ctrl-pan-rate': 'pan.rate',
  'ctrl-warp-amount': 'warp.amount',
  'ctrl-warp-pivot': 'warp.pivotHz',
  'ctrl-warp-lfo': 'warp.lfoRate',
  'ctrl-warp-mix': 'warp.mix',
  'ctrl-voc-formant': 'vocoder.formantShift',
  'ctrl-voc-release': 'vocoder.release',
  'ctrl-voc-sibilance': 'vocoder.sibilance',
  'ctrl-voc-mix': 'vocoder.mix',
  'ctrl-math-amount': 'math.amount',
  'ctrl-math-bgain': 'math.bGain',
  'ctrl-math-maxgain': 'math.maxGain',
  'ctrl-math-response': 'math.response',
  'ctrl-math-fmin': 'math.freqMin',
  'ctrl-math-fmax': 'math.freqMax',
  'ctrl-morph-pos': 'morph.morph',
  'ctrl-morph-bgain': 'morph.bGain',
  'ctrl-morph-response': 'morph.response',
  'ctrl-morph-maxgain': 'morph.maxGain',
  'ctrl-morph-fmin': 'morph.freqMin',
  'ctrl-morph-fmax': 'morph.freqMax',
  'ctrl-contrast-amount': 'contrast.amount',
  'ctrl-contrast-gamma': 'contrast.contrast',
  'ctrl-contrast-width': 'contrast.width',
  'ctrl-contrast-thresh': 'contrast.threshold',
  'ctrl-contrast-maxgain': 'contrast.maxGain',
  'ctrl-contrast-response': 'contrast.response',
  'ctrl-contrast-fmin': 'contrast.freqMin',
  'ctrl-contrast-fmax': 'contrast.freqMax',
  'ctrl-sf-amount': 'selectiveFreeze.amount',
  'ctrl-sf-fmin': 'selectiveFreeze.freqMin',
  'ctrl-sf-fmax': 'selectiveFreeze.freqMax',
  'ctrl-sf-thresh': 'selectiveFreeze.threshold',
  'ctrl-sf-attack': 'selectiveFreeze.attack',
  'ctrl-sf-release': 'selectiveFreeze.release',
  'ctrl-sf-decay': 'selectiveFreeze.decay',
  'ctrl-sf-diff': 'selectiveFreeze.diffusion',
  'ctrl-bloom-mix': 'bloom.mix',
  'ctrl-bloom-decay': 'bloom.decay',
  'ctrl-bloom-diff': 'bloom.diffusion',
  'ctrl-bloom-damp': 'bloom.damping',
  'ctrl-bloom-capgain': 'bloom.captureGain',
  'ctrl-bloom-attack': 'bloom.attack',
  'ctrl-bloom-thresh': 'bloom.threshold',
  'ctrl-bloom-maxe': 'bloom.maxEnergy',
  'ctrl-res-mix': 'resonator.mix',
  'ctrl-res-decay': 'resonator.decay',
  'ctrl-res-res': 'resonator.resonance',
  'ctrl-res-exgain': 'resonator.exciteGain',
  'ctrl-res-damp': 'resonator.damping',
  'ctrl-res-tilt': 'resonator.harmonicTilt',
  'ctrl-res-spread': 'resonator.spread',
  'ctrl-rev-mix': 'diffusionReverb.mix',
  'ctrl-rev-decay': 'diffusionReverb.decay',
  'ctrl-rev-density': 'diffusionReverb.density',
  'ctrl-rev-diff': 'diffusionReverb.diffusion',
  'ctrl-rev-damp': 'diffusionReverb.damping',
  'ctrl-rev-width': 'diffusionReverb.width',
  'ctrl-rev-attack': 'diffusionReverb.attack',
  'ctrl-rev-mod': 'diffusionReverb.modulation',
  'ctrl-fbm-mix': 'feedbackMatrix.mix',
  'ctrl-fbm-fb': 'feedbackMatrix.feedback',
  'ctrl-fbm-tr': 'feedbackMatrix.transfer',
  'ctrl-fbm-diff': 'feedbackMatrix.diffusion',
  'ctrl-fbm-damp': 'feedbackMatrix.damping',
  'ctrl-fbm-exc': 'feedbackMatrix.excitation',
  'ctrl-fbm-maxe': 'feedbackMatrix.maxEnergy',
  'ctrl-gran-mix': 'granulator.mix',
  'ctrl-gran-size': 'granulator.grainSizeMs',
  'ctrl-gran-dens': 'granulator.density',
  'ctrl-gran-pos': 'granulator.position',
  'ctrl-gran-pjitter': 'granulator.positionJitter',
  'ctrl-gran-rate': 'granulator.rate',
  'ctrl-gran-revprob': 'granulator.reverseProb',
  'ctrl-gran-pitch': 'granulator.pitchSemitones',
  'ctrl-gran-pjit': 'granulator.pitchJitter',
  'ctrl-gran-fmin': 'granulator.freqMin',
  'ctrl-gran-fmax': 'granulator.freqMax',
  'ctrl-gran-spread': 'granulator.spread',
  'ctrl-gran-gain': 'granulator.grainGain',
  'ctrl-loop-mix': 'looper.mix',
  'ctrl-loop-speed': 'looper.speed',
  'ctrl-loop-seam': 'looper.seamMs',
  'ctrl-loop-ogain': 'looper.overdubGain',
  'ctrl-loop-fb': 'looper.feedback',
  'ctrl-loop-start': 'looper.loopStart',
  'ctrl-loop-end': 'looper.loopEnd',
  'ctrl-smear-amount': 'smear.amount',
  'ctrl-smear-fwidth': 'smear.freqWidth',
  'ctrl-smear-lwidth': 'smear.lowWidth',
  'ctrl-smear-hwidth': 'smear.highWidth',
  'ctrl-smear-twidth': 'smear.timeWidth',
  'ctrl-smear-tprot': 'smear.transientProtection',
  'ctrl-smear-fmin': 'smear.freqMin',
  'ctrl-smear-fmax': 'smear.freqMax',
  'ctrl-smear-mix': 'smear.mix',
  'ctrl-scr-amount': 'scrambler.amount',
  'ctrl-scr-rate': 'scrambler.rate',
  'ctrl-scr-trans': 'scrambler.transitionMs',
  'ctrl-scr-fmin': 'scrambler.freqMin',
  'ctrl-scr-fmax': 'scrambler.freqMax',
  'ctrl-scr-mix': 'scrambler.mix',
  'ctrl-harm-mix': 'harmonizer.mix',
  'ctrl-harm-dry': 'harmonizer.dryLevel',
  'ctrl-harm-tprot': 'harmonizer.transientProtection',
  'ctrl-harm-formant': 'harmonizer.formantPreserve',
  'ctrl-harm-glide': 'harmonizer.glideMs',
});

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

// Logarithmic/exponential slider mapping for Warp Pivot (80 Hz .. 4000 Hz)
const WARP_PIVOT_MIN_HZ = 80;
const WARP_PIVOT_MAX_HZ = 4000;
const WARP_PIVOT_RATIO = WARP_PIVOT_MAX_HZ / WARP_PIVOT_MIN_HZ;

function normToPivotHz(norm) {
  const n = Math.max(0, Math.min(1, Number(norm) || 0));
  return Number((WARP_PIVOT_MIN_HZ * Math.pow(WARP_PIVOT_RATIO, n)).toFixed(1));
}

function pivotHzToNorm(hz) {
  const clamped = Math.max(WARP_PIVOT_MIN_HZ, Math.min(WARP_PIVOT_MAX_HZ, Number(hz) || 440));
  return Math.log(clamped / WARP_PIVOT_MIN_HZ) / Math.log(WARP_PIVOT_RATIO);
}

function formatPivotHz(hz) {
  const v = Number(hz) || 440;
  if (v >= 1000) return `${(v / 1000).toFixed(2)} kHz`;
  return `${Math.round(v)} Hz`;
}

function formatWarpAmount(amount, mode) {
  const a = Number(amount) || 0;
  if (mode === 'wave') {
    const pct = Math.round(a * 100);
    if (pct === 0) return '0%';
    return pct > 0 ? `+${pct}%` : `${pct}%`;
  }
  if (Math.abs(a) < 0.005) return 'Neutro';
  if (mode === 'mirror') {
    const pct = Math.round(Math.abs(a) * 100);
    return a >= 0 ? `Log ${pct}%` : `Lin ${pct}%`;
  }
  // 'stretch'
  return `${Math.pow(2, a).toFixed(2)}x`;
}

// Exponential slider mapping for Vocoder Release (5 ms .. 500 ms)
const VOC_REL_MIN_SEC = 0.005;
const VOC_REL_MAX_SEC = 0.5;
const VOC_REL_RATIO = VOC_REL_MAX_SEC / VOC_REL_MIN_SEC;

function normToVocReleaseSec(norm) {
  const n = Math.max(0, Math.min(1, Number(norm) || 0));
  return Number((VOC_REL_MIN_SEC * Math.pow(VOC_REL_RATIO, n)).toFixed(4));
}

function vocReleaseSecToNorm(sec) {
  const clamped = Math.max(VOC_REL_MIN_SEC, Math.min(VOC_REL_MAX_SEC, Number(sec) || 0.035));
  return Math.log(clamped / VOC_REL_MIN_SEC) / Math.log(VOC_REL_RATIO);
}

function formatVocRelease(sec) {
  return `${Math.round((Number(sec) || 0.035) * 1000)} ms`;
}

function formatFormantShift(st) {
  const v = Number(st) || 0;
  if (Math.abs(v) < 0.05) return '0.0 st';
  return `${v > 0 ? '+' : ''}${v.toFixed(1)} st`;
}

function formatVocRoutingBtn(routing) {
  return routing === 'sidechainMod' ? 'B (Mod) → A (Car)' : 'A (Mod) → B (Car)';
}

function formatVocRoutingHint(routing) {
  return routing === 'sidechainMod'
    ? 'Sidechain B esculpe Entrada A'
    : 'Entrada A esculpe Sidechain B';
}

export class ModularRackUI {
  constructor(rackContainer, flowContainer, callbacks = {}) {
    this.rackContainer = rackContainer;
    this.flowContainer = flowContainer;
    this.callbacks = callbacks;

    this.draggedId = null;
    this.activeEditModule = null; // 'filter' | 'delay' | 'pan' | null
    this.state = null;
    this.sidechainConnected = true;
  }

  setSidechainConnected(connected) {
    const next = Boolean(connected);
    if (this.sidechainConnected === next) return;
    this.sidechainConnected = next;
    if (!this.rackContainer) return;
    this.rackContainer.querySelectorAll('[data-role="m3-sc-badge"]').forEach((el) => {
      el.hidden = next;
    });
  }

  render(state, activeEditModule) {
    this.state = state;
    this.activeEditModule = activeEditModule;
    this.renderSignalFlow(state);
    this.renderRackCards(state);
  }

  /**
   * Surgical in-place DOM sync for discrete toggles, bypass switches, and canvas edit state.
   * Preserves keyboard focus without rebuilding innerHTML.
   */
  syncState(state, activeEditModule) {
    this.state = state;
    this.activeEditModule = activeEditModule;

    if (!this.rackContainer || !this.flowContainer) return;

    const existingCards = Array.from(this.rackContainer.querySelectorAll('.module-card'));
    const orderMatches =
      existingCards.length === state.chainOrder.length &&
      existingCards.every((el, idx) => el.dataset.moduleId === state.chainOrder[idx]);

    if (!orderMatches) {
      this.render(state, activeEditModule);
      return;
    }

    // 1. Update Signal Flow buttons in place
    state.chainOrder.forEach((id) => {
      const mod = state.modules[id];
      const flowBtn = this.flowContainer.querySelector(`.flow-node[data-module-id="${id}"]`);
      if (flowBtn) {
        flowBtn.classList.toggle('is-bypassed', mod.bypass);
        flowBtn.classList.toggle('is-active', !mod.bypass);
      }
    });

    // 2. Update each Module Card in place
    state.chainOrder.forEach((id) => {
      const mod = state.modules[id];
      const isEditing = activeEditModule === id;
      const card = this.rackContainer.querySelector(`.module-card[data-module-id="${id}"]`);
      if (!card) return;

      card.classList.toggle('is-bypassed', mod.bypass);
      card.classList.toggle('is-editing', isEditing);

      const bypassBtn = card.querySelector('.bypass-btn');
      if (bypassBtn) {
        bypassBtn.classList.toggle('is-bypassed', mod.bypass);
        bypassBtn.classList.toggle('is-on', !mod.bypass);
        bypassBtn.setAttribute('aria-pressed', String(!mod.bypass));
        bypassBtn.textContent = mod.bypass ? 'Bypass' : 'Ativo';
      }

      if (id === 'filter') {
        const editBtn = card.querySelector('[data-role="canvas-edit-btn"]');
        if (editBtn) {
          editBtn.classList.toggle('is-accent-active', isEditing);
          editBtn.setAttribute('aria-pressed', String(isEditing));
          editBtn.textContent = isEditing ? 'Editando no Canvas' : 'Desenhar no Canvas';
        }
        const hint = card.querySelector('.module-hint');
        if (hint) {
          const cutCount = mod.curveDb.filter((v) => v <= -59.5).length;
          const maxDb = Math.max(...mod.curveDb);
          const minDb = Math.min(...mod.curveDb);
          hint.textContent = `64 bandas log (20 Hz–20 kHz) · Pico ${maxDb >= 0 ? '+' : ''}${maxDb.toFixed(1)} dB · Mín ${minDb <= -59.5 ? '-∞' : `${minDb.toFixed(1)} dB`}${cutCount > 0 ? ` · ${cutCount} cortes` : ''}`;
        }
      } else if (id === 'blur') {
        const freezeBtn = card.querySelector('[data-role="freeze-btn"]');
        if (freezeBtn) {
          freezeBtn.classList.toggle('is-accent-active', mod.freeze);
          freezeBtn.setAttribute('aria-pressed', String(mod.freeze));
          freezeBtn.textContent = mod.freeze ? 'Freeze: Travado' : 'Freeze';
        }
        const randBtn = card.querySelector('[data-role="phase-mode-random"]');
        const propBtn = card.querySelector('[data-role="phase-mode-propagate"]');
        if (randBtn) randBtn.classList.toggle('is-selected', mod.phaseMode === 'random');
        if (propBtn) propBtn.classList.toggle('is-selected', mod.phaseMode === 'propagate');
      } else if (id === 'delay') {
        const editBtn = card.querySelector('[data-role="canvas-edit-btn"]');
        if (editBtn) {
          editBtn.classList.toggle('is-accent-active', isEditing);
          editBtn.setAttribute('aria-pressed', String(isEditing));
          editBtn.textContent = isEditing ? 'Editando' : 'Desenhar';
        }
        const freeBtn = card.querySelector('[data-role="delay-sync-free"]');
        const syncBtn = card.querySelector('[data-role="delay-sync-sync"]');
        const isSync = mod.syncMode === 'sync';
        if (freeBtn) freeBtn.classList.toggle('is-selected', !isSync);
        if (syncBtn) syncBtn.classList.toggle('is-selected', isSync);
        const divRow = card.querySelector('[data-role="delay-div-row"]');
        if (divRow) divRow.style.display = isSync ? '' : 'none';
        const divSel = card.querySelector('#ctrl-delay-sync-div');
        if (divSel && divSel.value !== (mod.syncDivision || '1/8')) divSel.value = mod.syncDivision || '1/8';
      } else if (id === 'pitch') {
        const lockBtn = card.querySelector('[data-role="phase-lock-btn"]');
        if (lockBtn) {
          lockBtn.classList.toggle('is-accent-active', mod.phaseLock);
          lockBtn.setAttribute('aria-pressed', String(mod.phaseLock));
          lockBtn.textContent = `Phase Lock: ${mod.phaseLock ? 'On' : 'Off'}`;
        }
      } else if (id === 'tracer') {
        const invBtn = card.querySelector('[data-role="invert-btn"]');
        if (invBtn) {
          invBtn.classList.toggle('is-accent-active', mod.invert);
          invBtn.setAttribute('aria-pressed', String(mod.invert));
          invBtn.textContent = mod.invert ? 'Invert: Fantasmas' : 'Invert: Off';
        }
      } else if (id === 'phase') {
        const zeroBtn = card.querySelector('[data-role="zero-phase-btn"]');
        if (zeroBtn) {
          zeroBtn.classList.toggle('is-accent-active', mod.zeroPhase);
          zeroBtn.setAttribute('aria-pressed', String(mod.zeroPhase));
          zeroBtn.textContent = mod.zeroPhase ? 'Zero Phase: On' : 'Zero Phase: Off';
        }
      } else if (id === 'pan') {
        const editBtn = card.querySelector('[data-role="canvas-edit-btn"]');
        if (editBtn) {
          editBtn.classList.toggle('is-accent-active', isEditing);
          editBtn.setAttribute('aria-pressed', String(isEditing));
          editBtn.textContent = isEditing ? 'Editando' : 'Desenhar';
        }
        const curveBtn = card.querySelector('[data-role="pan-mode-curve"]');
        const altBtn = card.querySelector('[data-role="pan-mode-alternate"]');
        const driftBtn = card.querySelector('[data-role="pan-mode-drift"]');
        if (curveBtn) curveBtn.classList.toggle('is-selected', mod.mode === 'curve');
        if (altBtn) altBtn.classList.toggle('is-selected', mod.mode === 'alternate');
        if (driftBtn) driftBtn.classList.toggle('is-selected', mod.mode === 'drift');
        const freeBtn = card.querySelector('[data-role="pan-sync-free"]');
        const syncBtn = card.querySelector('[data-role="pan-sync-sync"]');
        const isSync = mod.syncMode === 'sync';
        if (freeBtn) freeBtn.classList.toggle('is-selected', !isSync);
        if (syncBtn) syncBtn.classList.toggle('is-selected', isSync);
        const divRow = card.querySelector('[data-role="pan-div-row"]');
        if (divRow) divRow.style.display = isSync && mod.mode === 'drift' ? '' : 'none';
        const divSel = card.querySelector('#ctrl-pan-sync-div');
        if (divSel && divSel.value !== (mod.syncDivision || '1/4')) divSel.value = mod.syncDivision || '1/4';
      } else if (id === 'warp') {
        const stretchBtn = card.querySelector('[data-role="warp-mode-stretch"]');
        const waveBtn = card.querySelector('[data-role="warp-mode-wave"]');
        const mirrorBtn = card.querySelector('[data-role="warp-mode-mirror"]');
        if (stretchBtn) {
          stretchBtn.classList.toggle('is-selected', mod.mode === 'stretch');
          stretchBtn.setAttribute('aria-pressed', String(mod.mode === 'stretch'));
        }
        if (waveBtn) {
          waveBtn.classList.toggle('is-selected', mod.mode === 'wave');
          waveBtn.setAttribute('aria-pressed', String(mod.mode === 'wave'));
        }
        if (mirrorBtn) {
          mirrorBtn.classList.toggle('is-selected', mod.mode === 'mirror');
          mirrorBtn.setAttribute('aria-pressed', String(mod.mode === 'mirror'));
        }

        const amountInput = card.querySelector('#ctrl-warp-amount');
        if (amountInput && Math.abs(Number(amountInput.value) - mod.amount) > 1e-4) {
          amountInput.value = String(mod.amount);
        }
        const amountVal = card.querySelector('[data-role="warp-amount-value"]');
        if (amountVal) {
          amountVal.textContent = formatWarpAmount(mod.amount, mod.mode);
        }

        const phaseBtn = card.querySelector('[data-role="warp-phase-mode-btn"]');
        if (phaseBtn) {
          const isVocoder = mod.phaseMode !== 'raw';
          phaseBtn.classList.toggle('is-accent-active', isVocoder);
          phaseBtn.setAttribute('aria-pressed', String(isVocoder));
          phaseBtn.textContent = isVocoder ? 'Phase: Vocoder' : 'Phase: Raw';
        }
      } else if (id === 'vocoder') {
        const classicBtn = card.querySelector('[data-role="voc-mode-classic"]');
        const rawBtn = card.querySelector('[data-role="voc-mode-raw"]');
        const swapBtn = card.querySelector('[data-role="voc-mode-phaseSwap"]');
        if (classicBtn) {
          classicBtn.classList.toggle('is-selected', mod.mode === 'classic');
          classicBtn.setAttribute('aria-pressed', String(mod.mode === 'classic'));
        }
        if (rawBtn) {
          rawBtn.classList.toggle('is-selected', mod.mode === 'raw');
          rawBtn.setAttribute('aria-pressed', String(mod.mode === 'raw'));
        }
        if (swapBtn) {
          swapBtn.classList.toggle('is-selected', mod.mode === 'phaseSwap');
          swapBtn.setAttribute('aria-pressed', String(mod.mode === 'phaseSwap'));
        }

        const routingBtn = card.querySelector('[data-role="voc-routing-btn"]');
        if (routingBtn) {
          const isScMod = mod.routing === 'sidechainMod';
          routingBtn.classList.toggle('is-accent-active', isScMod);
          routingBtn.setAttribute('aria-pressed', String(isScMod));
          routingBtn.textContent = formatVocRoutingBtn(mod.routing);
        }
        const routingHint = card.querySelector('[data-role="voc-routing-hint"]');
        if (routingHint) {
          routingHint.textContent = formatVocRoutingHint(mod.routing);
        }

        const bandsRow = card.querySelector('[data-role="voc-bands-row"]');
        if (bandsRow) {
          bandsRow.classList.toggle('is-dimmed', mod.mode !== 'classic');
        }
        card.querySelectorAll('[data-voc-bands]').forEach((btn) => {
          const selected = Number(btn.dataset.vocBands) === Number(mod.bands);
          btn.classList.toggle('is-selected', selected);
          btn.setAttribute('aria-pressed', String(selected));
        });
      } else if (id === 'math') {
        const srcSel = card.querySelector('#ctrl-math-source');
        if (srcSel && srcSel.value !== (mod.source || 'liveB')) srcSel.value = mod.source || 'liveB';
        const isComplex =
          mod.operation === 'complexAdd' ||
          mod.operation === 'complexSubtract' ||
          mod.operation === 'complexMultiply' ||
          mod.operation === 'complexConjMultiply';
        const opSel = card.querySelector('#ctrl-math-operation');
        if (opSel && opSel.value !== mod.operation) opSel.value = mod.operation;
        const normSel = card.querySelector('#ctrl-math-norm');
        if (normSel && normSel.value !== mod.normalization) normSel.value = mod.normalization;
        const phaseRow = card.querySelector('[data-role="math-phase-row"]');
        if (phaseRow) phaseRow.classList.toggle('is-dimmed', isComplex);
        const phaseSel = card.querySelector('#ctrl-math-phase');
        if (phaseSel) phaseSel.value = isComplex ? 'complex' : mod.phaseMode;
        const compBtn = card.querySelector('[data-role="math-outcomp-btn"]');
        if (compBtn) {
          compBtn.classList.toggle('is-accent-active', Boolean(mod.outputComp));
          compBtn.setAttribute('aria-pressed', String(Boolean(mod.outputComp)));
          compBtn.textContent = `Comp. Energia: ${mod.outputComp ? 'On' : 'Off'}`;
        }
      } else if (id === 'morph') {
        const srcSel = card.querySelector('#ctrl-morph-source');
        if (srcSel && srcSel.value !== (mod.source || 'liveB')) srcSel.value = mod.source || 'liveB';
        const isEnv = mod.mode === 'envelope' || mod.mode === 'detail';
        const isComplex = mod.mode === 'complex';
        const modeSel = card.querySelector('#ctrl-morph-mode');
        if (modeSel && modeSel.value !== mod.mode) modeSel.value = mod.mode;
        const envRow = card.querySelector('[data-role="morph-env-row"]');
        if (envRow) envRow.classList.toggle('is-dimmed', !isEnv);
        card.querySelectorAll('[data-morph-env-res]').forEach((btn) => {
          const selected = Number(btn.dataset.morphEnvRes) === Number(mod.envResolution);
          btn.classList.toggle('is-selected', selected);
          btn.setAttribute('aria-pressed', String(selected));
        });
        const phaseRow = card.querySelector('[data-role="morph-phase-row"]');
        if (phaseRow) phaseRow.classList.toggle('is-dimmed', isComplex);
        const phaseSel = card.querySelector('#ctrl-morph-phase');
        if (phaseSel) phaseSel.value = isComplex ? 'complex' : mod.phaseMode;
        const normSel = card.querySelector('#ctrl-morph-norm');
        if (normSel && normSel.value !== mod.normalization) normSel.value = mod.normalization;
        const compBtn = card.querySelector('[data-role="morph-outcomp-btn"]');
        if (compBtn) {
          compBtn.classList.toggle('is-accent-active', Boolean(mod.outputComp));
          compBtn.setAttribute('aria-pressed', String(Boolean(mod.outputComp)));
          compBtn.textContent = `Comp. Energia: ${mod.outputComp ? 'On' : 'Off'}`;
        }
      } else if (id === 'contrast') {
        const modeSel = card.querySelector('#ctrl-contrast-mode');
        if (modeSel && modeSel.value !== mod.mode) modeSel.value = mod.mode;
        const expNote = card.querySelector('[data-role="contrast-exp-note"]');
        if (expNote) expNote.hidden = mod.mode !== 'spectralNegative';
        const linkedBtn = card.querySelector('[data-role="contrast-stereo-linked"]');
        const indepBtn = card.querySelector('[data-role="contrast-stereo-independent"]');
        if (linkedBtn) {
          linkedBtn.classList.toggle('is-selected', mod.stereoMode !== 'independent');
          linkedBtn.setAttribute('aria-pressed', String(mod.stereoMode !== 'independent'));
        }
        if (indepBtn) {
          indepBtn.classList.toggle('is-selected', mod.stereoMode === 'independent');
          indepBtn.setAttribute('aria-pressed', String(mod.stereoMode === 'independent'));
        }
        const compBtn = card.querySelector('[data-role="contrast-outcomp-btn"]');
        if (compBtn) {
          compBtn.classList.toggle('is-accent-active', Boolean(mod.outputComp));
          compBtn.setAttribute('aria-pressed', String(Boolean(mod.outputComp)));
          compBtn.textContent = `Comp. Energia: ${mod.outputComp ? 'On' : 'Off'}`;
        }
      } else if (id === 'selectiveFreeze') {
        const holdBtn = card.querySelector('[data-role="sf-hold-btn"]');
        if (holdBtn) {
          holdBtn.classList.toggle('is-accent-active', Boolean(mod.hold));
          holdBtn.setAttribute('aria-pressed', String(Boolean(mod.hold)));
          holdBtn.textContent = mod.hold ? 'Hold: Travado' : 'Hold: Off';
        }
        const selMode = card.querySelector('#ctrl-sf-select');
        if (selMode && selMode.value !== mod.selectMode) selMode.value = mod.selectMode;
        const phMode = card.querySelector('#ctrl-sf-phase');
        if (phMode && phMode.value !== mod.phaseMode) phMode.value = mod.phaseMode;
        const srcSel = card.querySelector('#ctrl-sf-source');
        if (srcSel && srcSel.value !== (mod.source || 'local')) srcSel.value = mod.source || 'local';
      } else if (id === 'bloom') {
        const modeSel = card.querySelector('#ctrl-bloom-mode');
        if (modeSel && modeSel.value !== mod.mode) modeSel.value = mod.mode;
        const infBtn = card.querySelector('[data-role="bloom-inf-btn"]');
        if (infBtn) {
          infBtn.classList.toggle('is-accent-active', Boolean(mod.infinite));
          infBtn.setAttribute('aria-pressed', String(Boolean(mod.infinite)));
          infBtn.textContent = mod.infinite ? 'Infinite: On' : 'Infinite: Off';
        }
        const holdBtn = card.querySelector('[data-role="bloom-hold-btn"]');
        if (holdBtn) {
          holdBtn.classList.toggle('is-accent-active', Boolean(mod.hold));
          holdBtn.setAttribute('aria-pressed', String(Boolean(mod.hold)));
          holdBtn.textContent = mod.hold ? 'Hold: On' : 'Hold: Off';
        }
        const phSel = card.querySelector('#ctrl-bloom-phase');
        if (phSel && phSel.value !== mod.phaseMode) phSel.value = mod.phaseMode;
      } else if (id === 'resonator') {
        const modeSel = card.querySelector('#ctrl-res-mode');
        if (modeSel && modeSel.value !== mod.mode) modeSel.value = mod.mode;
        const rootSel = card.querySelector('#ctrl-res-root');
        if (rootSel && Number(rootSel.value) !== mod.root) rootSel.value = String(mod.root);
        const chordSel = card.querySelector('#ctrl-res-chord');
        if (chordSel && chordSel.value !== mod.chord) chordSel.value = mod.chord;
        const scaleSel = card.querySelector('#ctrl-res-scale');
        if (scaleSel && scaleSel.value !== mod.scale) scaleSel.value = mod.scale;
        const memSel = card.querySelector('#ctrl-res-mem');
        if (memSel && memSel.value !== mod.memorySlot) memSel.value = mod.memorySlot;
        const excSel = card.querySelector('#ctrl-res-exc');
        if (excSel && excSel.value !== mod.excitation) excSel.value = mod.excitation;
        const chordRow = card.querySelector('[data-role="res-chord-row"]');
        if (chordRow) chordRow.style.display = mod.mode === 'chord' ? '' : 'none';
        const scaleRow = card.querySelector('[data-role="res-scale-row"]');
        if (scaleRow) scaleRow.style.display = mod.mode === 'scale' ? '' : 'none';
        const memRow = card.querySelector('[data-role="res-mem-row"]');
        if (memRow) memRow.style.display = mod.mode === 'memory' ? '' : 'none';
      } else if (id === 'diffusionReverb') {
        const modeSel = card.querySelector('#ctrl-rev-mode');
        if (modeSel && modeSel.value !== mod.mode) modeSel.value = mod.mode;
        const archSel = card.querySelector('#ctrl-rev-arch');
        if (archSel && archSel.value !== mod.architecture) archSel.value = mod.architecture;
        const frzBtn = card.querySelector('[data-role="rev-freeze-btn"]');
        if (frzBtn) {
          frzBtn.classList.toggle('is-accent-active', Boolean(mod.freeze));
          frzBtn.setAttribute('aria-pressed', String(Boolean(mod.freeze)));
          frzBtn.textContent = mod.freeze ? 'Freeze: On' : 'Freeze: Off';
        }
      } else if (id === 'feedbackMatrix') {
        const modeSel = card.querySelector('#ctrl-fbm-mode');
        if (modeSel && modeSel.value !== mod.mode) modeSel.value = mod.mode;
        const phSel = card.querySelector('#ctrl-fbm-phase');
        if (phSel && phSel.value !== mod.phaseMode) phSel.value = mod.phaseMode;
        const memSel = card.querySelector('#ctrl-fbm-mem');
        if (memSel && memSel.value !== mod.memorySlot) memSel.value = mod.memorySlot;
      } else if (id === 'granulator') {
        const srcSel = card.querySelector('#ctrl-gran-source');
        if (srcSel && srcSel.value !== mod.source) srcSel.value = mod.source;
        const profSel = card.querySelector('#ctrl-gran-profile');
        if (profSel && profSel.value !== mod.capacityProfile) profSel.value = mod.capacityProfile;
        const holdBtn = card.querySelector('[data-role="gran-hold-btn"]');
        if (holdBtn) {
          holdBtn.classList.toggle('is-accent-active', Boolean(mod.holdHistory));
          holdBtn.setAttribute('aria-pressed', String(Boolean(mod.holdHistory)));
          holdBtn.textContent = mod.holdHistory ? 'Hold: Travado' : 'Hold History';
        }
        const envSel = card.querySelector('#ctrl-gran-env');
        if (envSel && envSel.value !== mod.envelope) envSel.value = mod.envelope;
        const phSel = card.querySelector('#ctrl-gran-phase');
        if (phSel && phSel.value !== mod.phaseMode) phSel.value = mod.phaseMode;
        const bandSel = card.querySelector('#ctrl-gran-band');
        if (bandSel && bandSel.value !== mod.bandMode) bandSel.value = mod.bandMode;
        const syncSel = card.querySelector('#ctrl-gran-sync');
        if (syncSel && syncSel.value !== mod.syncMode) syncSel.value = mod.syncMode;
      } else if (id === 'looper') {
        const lenModeSel = card.querySelector('#ctrl-loop-lenmode');
        if (lenModeSel && lenModeSel.value !== mod.lengthMode) lenModeSel.value = mod.lengthMode;
        const profSel = card.querySelector('#ctrl-loop-profile');
        if (profSel && profSel.value !== mod.capacityProfile) profSel.value = mod.capacityProfile;
        const dirSel = card.querySelector('#ctrl-loop-dir');
        if (dirSel && dirSel.value !== mod.direction) dirSel.value = mod.direction;
        const ovSel = card.querySelector('#ctrl-loop-overdubmode');
        if (ovSel && ovSel.value !== mod.overdubMode) ovSel.value = mod.overdubMode;
        const qSel = card.querySelector('#ctrl-loop-quantize');
        if (qSel && qSel.value !== mod.quantize) qSel.value = mod.quantize;
      } else if (id === 'smear') {
        const dirSel = card.querySelector('#ctrl-smear-dir');
        if (dirSel && dirSel.value !== mod.direction) dirSel.value = mod.direction;
        const kSel = card.querySelector('#ctrl-smear-kernel');
        if (kSel && kSel.value !== mod.kernel) kSel.value = mod.kernel;
        const phSel = card.querySelector('#ctrl-smear-phase');
        if (phSel && phSel.value !== mod.phaseMode) phSel.value = mod.phaseMode;
        const enSel = card.querySelector('#ctrl-smear-energy');
        if (enSel && enSel.value !== mod.energyMode) enSel.value = mod.energyMode;
      } else if (id === 'scrambler') {
        const modeSel = card.querySelector('#ctrl-scr-mode');
        if (modeSel && modeSel.value !== mod.mode) modeSel.value = mod.mode;
        const grpSel = card.querySelector('#ctrl-scr-grouping');
        if (grpSel && grpSel.value !== mod.groupingMode) grpSel.value = mod.groupingMode;
        const evSel = card.querySelector('#ctrl-scr-evol');
        if (evSel && evSel.value !== mod.evolution) evSel.value = mod.evolution;
        const phSel = card.querySelector('#ctrl-scr-phase');
        if (phSel && phSel.value !== mod.phaseMode) phSel.value = mod.phaseMode;
      } else if (id === 'harmonizer') {
        const modeSel = card.querySelector('#ctrl-harm-mode');
        if (modeSel && modeSel.value !== mod.mode) modeSel.value = mod.mode;
        const chSel = card.querySelector('#ctrl-harm-chord');
        if (chSel && chSel.value !== mod.chordPreset) chSel.value = mod.chordPreset;
        const chRow = card.querySelector('[data-role="harm-chord-row"]');
        if (chRow) chRow.style.display = mod.mode === 'chordStack' ? '' : 'none';
        for (let v = 1; v <= 4; v++) {
          const enCb = card.querySelector(`#ctrl-harm-v${v}-en`);
          if (enCb) enCb.checked = Boolean(mod[`v${v}Enabled`]);
          const semiIn = card.querySelector(`#ctrl-harm-v${v}-semi`);
          if (semiIn && document.activeElement !== semiIn) semiIn.value = String(mod[`v${v}Semitones`]);
          const fineIn = card.querySelector(`#ctrl-harm-v${v}-fine`);
          if (fineIn && document.activeElement !== fineIn) fineIn.value = String(mod[`v${v}Fine`]);
          const gainIn = card.querySelector(`#ctrl-harm-v${v}-gain`);
          if (gainIn && document.activeElement !== gainIn) gainIn.value = String(mod[`v${v}Gain`]);
          const panIn = card.querySelector(`#ctrl-harm-v${v}-pan`);
          if (panIn && document.activeElement !== panIn) panIn.value = String(mod[`v${v}Pan`]);
        }
      }
    });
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
      if (!meta || !mod) return;

      const arrow = document.createElement('span');
      arrow.className = 'flow-arrow';
      arrow.setAttribute('aria-hidden', 'true');
      arrow.textContent = '→';
      this.flowContainer.appendChild(arrow);

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `flow-node ${mod.bypass ? 'is-bypassed' : 'is-active'}`;
      btn.dataset.moduleId = id;
      btn.style.setProperty('--mod-accent', meta.accent);
      btn.setAttribute('aria-label', `Alternar bypass de ${meta.name}`);
      btn.textContent = `${idx + 1}. ${meta.shortName}`;
      btn.addEventListener('click', () => {
        if (this.callbacks.onParamChange) {
          const currentBypass = this.state.modules[id].bypass;
          this.callbacks.onParamChange(id, 'bypass', !currentBypass);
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
      if (!meta || !mod) return;
      const isEditing = this.activeEditModule === id;

      const card = document.createElement('section');
      card.className = `module-card${mod.bypass ? ' is-bypassed' : ''}${isEditing ? ' is-editing' : ''}`;
      card.dataset.moduleId = id;
      card.dataset.orderIndex = String(index);
      card.style.setProperty('--mod-accent', meta.accent);
      // Draggable stays false by default so range sliders never accidentally drag the card
      card.draggable = false;
      card.setAttribute('aria-label', `${index + 1}. ${meta.name}`);

      card.addEventListener('dragstart', (e) => {
        if (!card.draggable) {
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

      const disableDrag = () => {
        card.draggable = false;
      };

      card.addEventListener('dragend', () => {
        this.draggedId = null;
        card.draggable = false;
        card.classList.remove('is-dragging');
        this.rackContainer.querySelectorAll('.is-drag-over').forEach((el) => {
          el.classList.remove('is-drag-over');
        });
      });

      card.addEventListener('pointerup', disableDrag);
      card.addEventListener('pointercancel', disableDrag);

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
      dragGrip.addEventListener('pointerdown', () => {
        card.draggable = true;
      });
      dragGrip.addEventListener('pointerup', disableDrag);
      dragGrip.addEventListener('pointercancel', disableDrag);

      const idxLabel = document.createElement('span');
      idxLabel.className = 'module-index';
      idxLabel.textContent = String(index + 1).padStart(2, '0');

      const titleEl = document.createElement('h3');
      titleEl.className = 'module-title';
      titleEl.textContent = meta.name;

      titleGroup.append(dragGrip, idxLabel, titleEl);

      const headerActions = document.createElement('div');
      headerActions.className = 'module-header-actions';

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
          const currentBypass = this.state.modules[id].bypass;
          this.callbacks.onParamChange(id, 'bypass', !currentBypass);
        }
      });

      const helpBtn = document.createElement('button');
      helpBtn.type = 'button';
      helpBtn.className = 'icon-btn card-help-btn';
      helpBtn.dataset.role = 'help-btn';
      helpBtn.title = `Guia do módulo ${meta.label}`;
      helpBtn.setAttribute('aria-label', `Ajuda do módulo ${meta.label}`);
      helpBtn.textContent = '?';
      helpBtn.addEventListener('click', () => this.callbacks.onOpenModuleHelp?.(id));

      headerActions.append(moveLeftBtn, moveRightBtn, helpBtn, bypassBtn);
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

  updateEffectiveValues(telemetry) {
    if (!this.rackContainer) return;
    const effMap = telemetry?.effectiveDestinations || {};
    const rows = this.rackContainer.querySelectorAll('.control-row[data-mod-dest]');
    for (const row of rows) {
      const destId = row.dataset.modDest;
      const entry = effMap[destId];
      const marker = row.querySelector('[data-role="mod-marker"]');
      const effBadge = row.querySelector('[data-role="mod-eff-badge"]');
      const hookBtn = row.querySelector('[data-role="mod-hook-btn"]');
      const input = row.querySelector('input[type="range"]');

      if (!entry || !input) {
        if (marker) marker.classList.remove('is-visible');
        if (effBadge) effBadge.textContent = '';
        if (hookBtn) hookBtn.classList.remove('is-modulated');
        continue;
      }

      const effPhysical = Number(entry.effective);
      let sliderVal = effPhysical;
      if (input.id === 'ctrl-blur-attack' || input.id === 'ctrl-blur-release') {
        sliderVal = timeSecToNorm(effPhysical);
      } else if (input.id === 'ctrl-warp-pivot') {
        sliderVal = pivotHzToNorm(effPhysical);
      } else if (input.id === 'ctrl-voc-release') {
        sliderVal = vocReleaseSecToNorm(effPhysical);
      }
      const min = Number(input.min);
      const max = Number(input.max);
      const span = max - min || 1;
      const pct = Math.max(0, Math.min(100, ((sliderVal - min) / span) * 100));

      if (marker) {
        marker.style.left = `${pct.toFixed(1)}%`;
        marker.classList.add('is-visible');
      }
      if (effBadge) {
        effBadge.textContent = `→ ${row._formatFn ? row._formatFn(sliderVal) : effPhysical.toFixed(2)}`;
      }
      if (hookBtn) {
        hookBtn.classList.add('is-modulated');
      }
    }

    // Update Delay 2s Sync cap indicator if present
    const clampBadge = this.rackContainer.querySelector('[data-role="delay-sync-clamp"]');
    if (clampBadge) {
      const ds = telemetry?.delaySync;
      const isSync = this.state?.modules?.delay?.syncMode === 'sync';
      if (isSync && ds && ds.isClampedByHistory) {
        clampBadge.hidden = false;
        clampBadge.textContent = `Limitado a 2.0 s (pedido ${(ds.requestedSyncSec || 0).toFixed(2)} s)`;
      } else {
        clampBadge.hidden = true;
      }
    }

    // M7 Live telemetry badges & indicators
    const granBadge = this.rackContainer.querySelector('[data-role="gran-live-badge"]');
    if (granBadge && telemetry?.granulator) {
      const g = telemetry.granulator;
      granBadge.textContent = g.allocated
        ? `Vozes: ${g.activeVoices}/${g.maxVoices} · Frames: ${g.occupiedFrames}/${g.maxFrames}`
        : 'Timeline em standby (Bypass)';
    }
    const loopStateBadge = this.rackContainer.querySelector('[data-role="looper-state-badge"]');
    const loopFill = this.rackContainer.querySelector('[data-role="looper-progress-fill"]');
    const loopWarn = this.rackContainer.querySelector('[data-role="looper-cap-warn"]');
    if (loopStateBadge && telemetry?.looper) {
      const l = telemetry.looper;
      const pend = l.pendingCommand ? ` → ${l.pendingCommand}` : '';
      loopStateBadge.textContent = `${l.state}${pend} · ${l.recordedFrames}/${l.maxFrames}f`;
      if (loopFill) loopFill.style.width = `${Math.round((l.playheadNorm || 0) * 100)}%`;
      if (loopWarn) {
        if (l.capacityWarning) {
          loopWarn.hidden = false;
          loopWarn.textContent = l.capacityWarningReason || 'Capacidade do Timeline excedida';
        } else {
          loopWarn.hidden = true;
        }
      }
    }
    const scrStrip = this.rackContainer.querySelector('[data-role="scrambler-perm-strip"]');
    if (scrStrip && telemetry?.scrambler?.mapPreview?.length) {
      const bars = scrStrip.querySelectorAll('.m7-perm-bar');
      const arr = telemetry.scrambler.mapPreview;
      for (let i = 0; i < bars.length && i < arr.length; i++) {
        const h = Math.max(15, Math.min(100, Math.round((arr[i] || 0) * 100)));
        bars[i].style.height = `${h}%`;
      }
    }
  }

  createSliderControl({ id, label, min, max, step, value, defaultValue, format, onInput }) {
    const row = document.createElement('div');
    row.className = 'control-row';
    row._formatFn = format;

    const destId = SLIDER_ID_TO_MOD_DEST[id] || null;
    let isModulatable = false;
    if (destId) {
      const dot = destId.indexOf('.');
      const spec = getParameterModulationSpec(destId.slice(0, dot), destId.slice(dot + 1));
      isModulatable = Boolean(spec && spec.supported);
      if (isModulatable) {
        row.dataset.modDest = destId;
      }
    }

    const labelRow = document.createElement('div');
    labelRow.className = 'control-label-row';

    const labelEl = document.createElement('label');
    labelEl.className = 'control-label';
    labelEl.htmlFor = id;
    labelEl.textContent = label;

    const rightWrap = document.createElement('div');
    rightWrap.className = 'control-label-actions';

    const valEl = document.createElement('span');
    valEl.className = 'control-value';
    valEl.textContent = format(value);
    rightWrap.appendChild(valEl);

    if (isModulatable) {
      const effBadge = document.createElement('span');
      effBadge.className = 'mod-effective-badge';
      effBadge.dataset.role = 'mod-eff-badge';
      rightWrap.appendChild(effBadge);

      const modBtn = document.createElement('button');
      modBtn.type = 'button';
      modBtn.className = 'control-mod-hook';
      modBtn.dataset.role = 'mod-hook-btn';
      modBtn.textContent = '+Mod';
      modBtn.title = `Criar ou editar modulação para ${destId}`;
      modBtn.addEventListener('click', () => {
        this.callbacks.onOpenModMatrixForDest?.(destId);
      });
      rightWrap.appendChild(modBtn);
    }

    labelRow.append(labelEl, rightWrap);

    const sliderWrap = document.createElement('div');
    sliderWrap.className = 'control-slider-wrap';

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

    sliderWrap.appendChild(input);
    if (isModulatable) {
      const marker = document.createElement('span');
      marker.className = 'mod-effective-marker';
      marker.dataset.role = 'mod-marker';
      sliderWrap.appendChild(marker);
    }

    row.append(labelRow, sliderWrap);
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
      editBtn.dataset.role = 'canvas-edit-btn';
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

    if (id === 'quantizer') {
      const selectGrid = document.createElement('div');
      selectGrid.className = 'control-inline-grid';

      // Root note select
      const rootWrap = document.createElement('div');
      rootWrap.className = 'control-row';
      const rootLabel = document.createElement('label');
      rootLabel.className = 'control-label';
      rootLabel.htmlFor = 'ctrl-quant-root';
      rootLabel.textContent = 'Fundamental';
      const rootSel = document.createElement('select');
      rootSel.id = 'ctrl-quant-root';
      rootSel.className = 'module-select';
      NOTE_NAMES.forEach((name, idx) => {
        const opt = document.createElement('option');
        opt.value = String(idx);
        opt.textContent = name;
        if (idx === mod.root) opt.selected = true;
        rootSel.appendChild(opt);
      });
      rootSel.addEventListener('change', () => emit('root', Number(rootSel.value)));
      rootWrap.append(rootLabel, rootSel);

      // Scale select
      const scaleWrap = document.createElement('div');
      scaleWrap.className = 'control-row';
      const scaleLabel = document.createElement('label');
      scaleLabel.className = 'control-label';
      scaleLabel.htmlFor = 'ctrl-quant-scale';
      scaleLabel.textContent = 'Escala';
      const scaleSel = document.createElement('select');
      scaleSel.id = 'ctrl-quant-scale';
      scaleSel.className = 'module-select';
      QUANTIZER_SCALES.forEach((sc) => {
        const opt = document.createElement('option');
        opt.value = sc.id;
        opt.textContent = sc.name;
        if (sc.id === mod.scale) opt.selected = true;
        scaleSel.appendChild(opt);
      });
      scaleSel.addEventListener('change', () => emit('scale', scaleSel.value));
      scaleWrap.append(scaleLabel, scaleSel);

      selectGrid.append(rootWrap, scaleWrap);
      body.appendChild(selectGrid);

      body.appendChild(
        this.createSliderControl({
          id: 'ctrl-quant-depth',
          label: 'Depth (Rejeição)',
          min: 0,
          max: 1,
          step: 0.01,
          value: mod.depth,
          defaultValue: 0.85,
          format: (v) => `${Math.round(v * 100)}%`,
          onInput: (v) => emit('depth', v),
        })
      );

      body.appendChild(
        this.createSliderControl({
          id: 'ctrl-quant-sharpness',
          label: 'Sharpness (Q)',
          min: 0.1,
          max: 1.0,
          step: 0.01,
          value: mod.sharpness,
          defaultValue: 0.65,
          format: (v) => `${Math.round(v * 100)}%`,
          onInput: (v) => emit('sharpness', v),
        })
      );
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
      freezeBtn.dataset.role = 'freeze-btn';
      freezeBtn.className = `btn-sm${mod.freeze ? ' is-accent-active' : ''}`;
      freezeBtn.setAttribute('aria-pressed', String(mod.freeze));
      freezeBtn.textContent = mod.freeze ? 'Freeze: Travado' : 'Freeze';
      freezeBtn.addEventListener('click', () => emit('freeze', !this.state.modules.blur.freeze));

      const phaseSeg = document.createElement('div');
      phaseSeg.className = 'seg-group';
      phaseSeg.setAttribute('role', 'group');
      phaseSeg.setAttribute('aria-label', 'Modo de fase no Freeze');

      const randBtn = document.createElement('button');
      randBtn.type = 'button';
      randBtn.dataset.role = 'phase-mode-random';
      randBtn.className = `seg-btn${mod.phaseMode === 'random' ? ' is-selected' : ''}`;
      randBtn.textContent = 'Fase Aleatória';
      randBtn.addEventListener('click', () => emit('phaseMode', 'random'));

      const propBtn = document.createElement('button');
      propBtn.type = 'button';
      propBtn.dataset.role = 'phase-mode-propagate';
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

      const syncSeg = document.createElement('div');
      syncSeg.className = 'seg-group seg-group-full';
      const isSync = mod.syncMode === 'sync';
      [
        ['free', 'Free (Curva 0–2s)', 'delay-sync-free'],
        ['sync', 'Sync BPM', 'delay-sync-sync'],
      ].forEach(([val, lbl, role]) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.dataset.role = role;
        b.className = `seg-btn${(isSync ? 'sync' : 'free') === val ? ' is-selected' : ''}`;
        b.textContent = lbl;
        b.addEventListener('click', () => emit('syncMode', val));
        syncSeg.appendChild(b);
      });
      body.appendChild(syncSeg);

      const divRow = document.createElement('div');
      divRow.className = 'm3-select-row';
      divRow.dataset.role = 'delay-div-row';
      divRow.style.display = isSync ? '' : 'none';
      const divLbl = document.createElement('label');
      divLbl.className = 'control-label';
      divLbl.htmlFor = 'ctrl-delay-sync-div';
      divLbl.textContent = 'Divisão Musical';
      const divSel = document.createElement('select');
      divSel.id = 'ctrl-delay-sync-div';
      MUSICAL_DIVISIONS.forEach((d) => {
        const opt = document.createElement('option');
        opt.value = d;
        opt.textContent = d;
        opt.selected = (mod.syncDivision || '1/8') === d;
        divSel.appendChild(opt);
      });
      divSel.addEventListener('change', () => emit('syncDivision', divSel.value));
      divRow.append(divLbl, divSel);
      body.appendChild(divRow);

      const clampBadge = document.createElement('span');
      clampBadge.className = 'badge-warn';
      clampBadge.dataset.role = 'delay-sync-clamp';
      clampBadge.hidden = true;
      body.appendChild(clampBadge);

      const btnRow = document.createElement('div');
      btnRow.className = 'control-btn-row';

      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.dataset.role = 'canvas-edit-btn';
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
      const formatSemi = (v) => `${v > 0 ? '+' : ''}${v.toFixed(1)} st`;
      const formatFreq = (v) => `${v > 0 ? '+' : ''}${Math.round(v)} Hz`;

      const semiRow = this.createSliderControl({
        id: 'ctrl-pitch-semi',
        label: 'Pitch Shift',
        min: -12,
        max: 12,
        step: 0.5,
        value: mod.pitchSemitones,
        defaultValue: 0,
        format: formatSemi,
        onInput: (v) => emit('pitchSemitones', v),
      });
      body.appendChild(semiRow);

      const freqRow = this.createSliderControl({
        id: 'ctrl-pitch-freq',
        label: 'Freq Shift',
        min: -500,
        max: 500,
        step: 1,
        value: mod.freqShiftHz,
        defaultValue: 0,
        format: formatFreq,
        onInput: (v) => emit('freqShiftHz', v),
      });
      body.appendChild(freqRow);

      const row = document.createElement('div');
      row.className = 'control-btn-row';
      const lockBtn = document.createElement('button');
      lockBtn.type = 'button';
      lockBtn.dataset.role = 'phase-lock-btn';
      lockBtn.className = `btn-sm${mod.phaseLock ? ' is-accent-active' : ''}`;
      lockBtn.setAttribute('aria-pressed', String(mod.phaseLock));
      lockBtn.textContent = `Phase Lock: ${mod.phaseLock ? 'On' : 'Off'}`;
      lockBtn.addEventListener('click', () => emit('phaseLock', !this.state.modules.pitch.phaseLock));

      const zeroBtn = document.createElement('button');
      zeroBtn.type = 'button';
      zeroBtn.className = 'btn-sm';
      zeroBtn.textContent = 'Zerar Shift';
      zeroBtn.addEventListener('click', () => {
        const semiInput = semiRow.querySelector('#ctrl-pitch-semi');
        const semiVal = semiRow.querySelector('.control-value');
        const freqInput = freqRow.querySelector('#ctrl-pitch-freq');
        const freqVal = freqRow.querySelector('.control-value');
        if (semiInput) semiInput.value = '0';
        if (semiVal) semiVal.textContent = formatSemi(0);
        if (freqInput) freqInput.value = '0';
        if (freqVal) freqVal.textContent = formatFreq(0);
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
      invBtn.dataset.role = 'invert-btn';
      invBtn.className = `btn-sm${mod.invert ? ' is-accent-active' : ''}`;
      invBtn.setAttribute('aria-pressed', String(mod.invert));
      invBtn.textContent = mod.invert ? 'Invert: Fantasmas' : 'Invert: Off';
      invBtn.addEventListener('click', () => emit('invert', !this.state.modules.tracer.invert));
      row.appendChild(invBtn);
      body.appendChild(row);
      return;
    }

    if (id === 'decimator') {
      body.appendChild(
        this.createSliderControl({
          id: 'ctrl-dec-thresh',
          label: 'Gate Thresh',
          min: 0,
          max: 1,
          step: 0.01,
          value: mod.gateThresh,
          defaultValue: 0,
          format: (v) => (v <= 0.005 ? 'Off' : `${Math.round(v * 100)}%`),
          onInput: (v) => emit('gateThresh', v),
        })
      );

      body.appendChild(
        this.createSliderControl({
          id: 'ctrl-dec-smooth',
          label: 'Gate Smooth',
          min: 0,
          max: 1,
          step: 0.01,
          value: mod.gateSmooth,
          defaultValue: 0.5,
          format: (v) => `${Math.round(v * 100)}%`,
          onInput: (v) => emit('gateSmooth', v),
        })
      );

      body.appendChild(
        this.createSliderControl({
          id: 'ctrl-dec-bingroup',
          label: 'Bin Group',
          min: 1,
          max: 16,
          step: 1,
          value: mod.binGroup,
          defaultValue: 1,
          format: (v) => (Math.round(v) <= 1 ? '1 bin (Off)' : `${Math.round(v)} bins`),
          onInput: (v) => emit('binGroup', Math.round(v)),
        })
      );

      body.appendChild(
        this.createSliderControl({
          id: 'ctrl-dec-framehold',
          label: 'Frame Hold',
          min: 1,
          max: 32,
          step: 1,
          value: mod.frameHold,
          defaultValue: 1,
          format: (v) => (Math.round(v) <= 1 ? '1 fr (Off)' : `${Math.round(v)} frames`),
          onInput: (v) => emit('frameHold', Math.round(v)),
        })
      );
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
      zeroBtn.dataset.role = 'zero-phase-btn';
      zeroBtn.className = `btn-sm${mod.zeroPhase ? ' is-accent-active' : ''}`;
      zeroBtn.setAttribute('aria-pressed', String(mod.zeroPhase));
      zeroBtn.textContent = mod.zeroPhase ? 'Zero Phase: On' : 'Zero Phase: Off';
      zeroBtn.addEventListener('click', () => emit('zeroPhase', !this.state.modules.phase.zeroPhase));
      row.appendChild(zeroBtn);
      body.appendChild(row);
      return;
    }

    if (id === 'pan') {
      const modeSeg = document.createElement('div');
      modeSeg.className = 'seg-group seg-group-full';
      modeSeg.setAttribute('role', 'group');
      modeSeg.setAttribute('aria-label', 'Modo do Spectral Pan');

      const modes = [
        { val: 'curve', label: 'Curva', role: 'pan-mode-curve' },
        { val: 'alternate', label: 'Alternar', role: 'pan-mode-alternate' },
        { val: 'drift', label: 'Drift', role: 'pan-mode-drift' },
      ];
      modes.forEach((m) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.dataset.role = m.role;
        btn.className = `seg-btn${mod.mode === m.val ? ' is-selected' : ''}`;
        btn.textContent = m.label;
        btn.addEventListener('click', () => emit('mode', m.val));
        modeSeg.appendChild(btn);
      });
      body.appendChild(modeSeg);

      body.appendChild(
        this.createSliderControl({
          id: 'ctrl-pan-width',
          label: 'Width',
          min: 0,
          max: 1,
          step: 0.01,
          value: mod.width,
          defaultValue: 0.85,
          format: (v) => `${Math.round(v * 100)}%`,
          onInput: (v) => emit('width', v),
        })
      );

      body.appendChild(
        this.createSliderControl({
          id: 'ctrl-pan-rate',
          label: 'Drift Rate',
          min: 0.05,
          max: 2.0,
          step: 0.01,
          value: mod.rate,
          defaultValue: 0.25,
          format: (v) => `${v.toFixed(2)} Hz`,
          onInput: (v) => emit('rate', v),
        })
      );

      const panSyncSeg = document.createElement('div');
      panSyncSeg.className = 'seg-group seg-group-full';
      const panIsSync = mod.syncMode === 'sync';
      [
        ['free', 'Drift Free (Hz)', 'pan-sync-free'],
        ['sync', 'Drift Sync (BPM)', 'pan-sync-sync'],
      ].forEach(([val, lbl, role]) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.dataset.role = role;
        b.className = `seg-btn${(panIsSync ? 'sync' : 'free') === val ? ' is-selected' : ''}`;
        b.textContent = lbl;
        b.addEventListener('click', () => emit('syncMode', val));
        panSyncSeg.appendChild(b);
      });
      body.appendChild(panSyncSeg);

      const panDivRow = document.createElement('div');
      panDivRow.className = 'm3-select-row';
      panDivRow.dataset.role = 'pan-div-row';
      panDivRow.style.display = panIsSync && mod.mode === 'drift' ? '' : 'none';
      const panDivLbl = document.createElement('label');
      panDivLbl.className = 'control-label';
      panDivLbl.htmlFor = 'ctrl-pan-sync-div';
      panDivLbl.textContent = 'Divisão Drift';
      const panDivSel = document.createElement('select');
      panDivSel.id = 'ctrl-pan-sync-div';
      MUSICAL_DIVISIONS.forEach((d) => {
        const opt = document.createElement('option');
        opt.value = d;
        opt.textContent = d;
        opt.selected = (mod.syncDivision || '1/4') === d;
        panDivSel.appendChild(opt);
      });
      panDivSel.addEventListener('change', () => emit('syncDivision', panDivSel.value));
      panDivRow.append(panDivLbl, panDivSel);
      body.appendChild(panDivRow);

      const btnRow = document.createElement('div');
      btnRow.className = 'control-btn-row';

      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.dataset.role = 'canvas-edit-btn';
      editBtn.className = `btn-sm${isEditing ? ' is-accent-active' : ''}`;
      editBtn.setAttribute('aria-pressed', String(isEditing));
      editBtn.textContent = isEditing ? 'Editando' : 'Desenhar';
      editBtn.addEventListener('click', () => this.callbacks.onToggleCanvasEdit?.('pan'));

      const centerBtn = document.createElement('button');
      centerBtn.type = 'button';
      centerBtn.className = 'btn-sm';
      centerBtn.textContent = 'Centro';
      centerBtn.addEventListener('click', () => this.callbacks.onPanAction?.('center'));

      const altBtn = document.createElement('button');
      altBtn.type = 'button';
      altBtn.className = 'btn-sm';
      altBtn.textContent = 'Alternar';
      altBtn.addEventListener('click', () => this.callbacks.onPanAction?.('alternate'));

      const fanBtn = document.createElement('button');
      fanBtn.type = 'button';
      fanBtn.className = 'btn-sm';
      fanBtn.textContent = 'Leque L→R';
      fanBtn.addEventListener('click', () => this.callbacks.onPanAction?.('fan'));

      btnRow.append(editBtn, centerBtn, altBtn, fanBtn);
      body.appendChild(btnRow);
      return;
    }

    if (id === 'warp') {
      const modeSeg = document.createElement('div');
      modeSeg.className = 'seg-group seg-group-full';
      modeSeg.setAttribute('role', 'group');
      modeSeg.setAttribute('aria-label', 'Modo do Stretch & Warp');

      const modes = [
        { val: 'stretch', label: 'Stretch', role: 'warp-mode-stretch' },
        { val: 'wave', label: 'Wave', role: 'warp-mode-wave' },
        { val: 'mirror', label: 'Mirror', role: 'warp-mode-mirror' },
      ];
      modes.forEach((m) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.dataset.role = m.role;
        btn.className = `seg-btn${mod.mode === m.val ? ' is-selected' : ''}`;
        btn.setAttribute('aria-pressed', String(mod.mode === m.val));
        btn.textContent = m.label;
        btn.addEventListener('click', () => emit('mode', m.val));
        modeSeg.appendChild(btn);
      });
      body.appendChild(modeSeg);

      const amountRow = this.createSliderControl({
        id: 'ctrl-warp-amount',
        label: 'Amount',
        min: -1,
        max: 1,
        step: 0.01,
        value: mod.amount,
        defaultValue: 0,
        format: (v) => formatWarpAmount(v, this.state?.modules?.warp?.mode || mod.mode),
        onInput: (v) => emit('amount', v),
      });
      const amountValEl = amountRow.querySelector('.control-value');
      if (amountValEl) amountValEl.dataset.role = 'warp-amount-value';
      body.appendChild(amountRow);

      body.appendChild(
        this.createSliderControl({
          id: 'ctrl-warp-pivot',
          label: 'Pivot',
          min: 0,
          max: 1,
          step: 0.002,
          value: pivotHzToNorm(mod.pivotHz),
          defaultValue: pivotHzToNorm(440),
          format: (n) => formatPivotHz(normToPivotHz(n)),
          onInput: (n) => emit('pivotHz', normToPivotHz(n)),
        })
      );

      body.appendChild(
        this.createSliderControl({
          id: 'ctrl-warp-lfo',
          label: 'LFO Rate',
          min: 0,
          max: 2.0,
          step: 0.02,
          value: mod.lfoRate,
          defaultValue: 0,
          format: (v) => (v <= 0.005 ? 'Off' : `${v.toFixed(2)} Hz`),
          onInput: (v) => emit('lfoRate', v),
        })
      );

      body.appendChild(
        this.createSliderControl({
          id: 'ctrl-warp-mix',
          label: 'Mix',
          min: 0,
          max: 1,
          step: 0.01,
          value: mod.mix,
          defaultValue: 1.0,
          format: (v) => `${Math.round(v * 100)}%`,
          onInput: (v) => emit('mix', v),
        })
      );

      const actionRow = document.createElement('div');
      actionRow.className = 'control-btn-row';

      const isVocoder = mod.phaseMode !== 'raw';
      const phaseBtn = document.createElement('button');
      phaseBtn.type = 'button';
      phaseBtn.dataset.role = 'warp-phase-mode-btn';
      phaseBtn.className = `btn-sm${isVocoder ? ' is-accent-active' : ''}`;
      phaseBtn.setAttribute('aria-pressed', String(isVocoder));
      phaseBtn.textContent = isVocoder ? 'Phase: Vocoder' : 'Phase: Raw';
      phaseBtn.addEventListener('click', () => {
        const nextPhaseMode = this.state.modules.warp.phaseMode === 'raw' ? 'vocoder' : 'raw';
        emit('phaseMode', nextPhaseMode);
      });

      const zeroBtn = document.createElement('button');
      zeroBtn.type = 'button';
      zeroBtn.dataset.role = 'warp-zero-btn';
      zeroBtn.className = 'btn-sm';
      zeroBtn.textContent = 'Zerar';
      zeroBtn.addEventListener('click', () => {
        const input = amountRow.querySelector('#ctrl-warp-amount');
        const valEl = amountRow.querySelector('[data-role="warp-amount-value"]');
        if (input) input.value = '0';
        if (valEl) valEl.textContent = formatWarpAmount(0, this.state.modules.warp.mode);
        emit('amount', 0);
      });

      actionRow.append(phaseBtn, zeroBtn);
      body.appendChild(actionRow);
      return;
    }

    if (id === 'vocoder') {
      const modeSeg = document.createElement('div');
      modeSeg.className = 'seg-group seg-group-full';
      modeSeg.setAttribute('role', 'group');
      modeSeg.setAttribute('aria-label', 'Modo do Vocoder');

      const modes = [
        { val: 'classic', label: 'Classic', role: 'voc-mode-classic' },
        { val: 'raw', label: 'Raw', role: 'voc-mode-raw' },
        { val: 'phaseSwap', label: 'Phase Swap', role: 'voc-mode-phaseSwap' },
      ];
      modes.forEach((m) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.dataset.role = m.role;
        btn.className = `seg-btn${mod.mode === m.val ? ' is-selected' : ''}`;
        btn.setAttribute('aria-pressed', String(mod.mode === m.val));
        btn.textContent = m.label;
        btn.addEventListener('click', () => emit('mode', m.val));
        modeSeg.appendChild(btn);
      });
      body.appendChild(modeSeg);

      const routingRow = document.createElement('div');
      routingRow.className = 'voc-routing-row';

      const isScMod = mod.routing === 'sidechainMod';
      const routingBtn = document.createElement('button');
      routingBtn.type = 'button';
      routingBtn.dataset.role = 'voc-routing-btn';
      routingBtn.className = `btn-sm${isScMod ? ' is-accent-active' : ''}`;
      routingBtn.setAttribute('aria-pressed', String(isScMod));
      routingBtn.textContent = formatVocRoutingBtn(mod.routing);
      routingBtn.addEventListener('click', () => {
        const nextRouting =
          this.state.modules.vocoder.routing === 'sidechainMod' ? 'mainMod' : 'sidechainMod';
        emit('routing', nextRouting);
      });

      const routingHint = document.createElement('span');
      routingHint.className = 'voc-routing-hint';
      routingHint.dataset.role = 'voc-routing-hint';
      routingHint.textContent = formatVocRoutingHint(mod.routing);

      routingRow.append(routingBtn, routingHint);
      body.appendChild(routingRow);

      const bandsRow = document.createElement('div');
      bandsRow.className = `voc-bands-row${mod.mode !== 'classic' ? ' is-dimmed' : ''}`;
      bandsRow.dataset.role = 'voc-bands-row';

      const bandsLabel = document.createElement('span');
      bandsLabel.className = 'control-label';
      bandsLabel.textContent = 'Bands (Classic)';

      const bandsSeg = document.createElement('div');
      bandsSeg.className = 'seg-group seg-group-full';
      bandsSeg.setAttribute('role', 'group');
      bandsSeg.setAttribute('aria-label', 'Número de bandas do Vocoder');

      [8, 16, 24, 32, 48].forEach((b) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.dataset.vocBands = String(b);
        const selected = Number(mod.bands) === b;
        btn.className = `seg-btn${selected ? ' is-selected' : ''}`;
        btn.setAttribute('aria-pressed', String(selected));
        btn.textContent = String(b);
        btn.addEventListener('click', () => emit('bands', b));
        bandsSeg.appendChild(btn);
      });

      bandsRow.append(bandsLabel, bandsSeg);
      body.appendChild(bandsRow);

      body.appendChild(
        this.createSliderControl({
          id: 'ctrl-voc-formant',
          label: 'Formant Shift',
          min: -12,
          max: 12,
          step: 0.5,
          value: mod.formantShift,
          defaultValue: 0,
          format: formatFormantShift,
          onInput: (v) => emit('formantShift', v),
        })
      );

      body.appendChild(
        this.createSliderControl({
          id: 'ctrl-voc-release',
          label: 'Release',
          min: 0,
          max: 1,
          step: 0.005,
          value: vocReleaseSecToNorm(mod.release),
          defaultValue: vocReleaseSecToNorm(0.035),
          format: (n) => formatVocRelease(normToVocReleaseSec(n)),
          onInput: (n) => emit('release', normToVocReleaseSec(n)),
        })
      );

      body.appendChild(
        this.createSliderControl({
          id: 'ctrl-voc-sibilance',
          label: 'Sibilance',
          min: 0,
          max: 1,
          step: 0.01,
          value: mod.sibilance,
          defaultValue: 0.4,
          format: (v) => `${Math.round(v * 100)}%`,
          onInput: (v) => emit('sibilance', v),
        })
      );

      body.appendChild(
        this.createSliderControl({
          id: 'ctrl-voc-mix',
          label: 'Mix',
          min: 0,
          max: 1,
          step: 0.01,
          value: mod.mix,
          defaultValue: 1.0,
          format: (v) => `${Math.round(v * 100)}%`,
          onInput: (v) => emit('mix', v),
        })
      );
      return;
    }

    if (id === 'math') {
      const scBadge = document.createElement('div');
      scBadge.className = 'm3-sc-badge';
      scBadge.dataset.role = 'm3-sc-badge';
      scBadge.textContent = 'Sidechain B desconectado — passthrough seguro de A';
      scBadge.hidden = this.sidechainConnected || (mod.source && mod.source !== 'liveB');
      body.appendChild(scBadge);

      const srcRow = document.createElement('div');
      srcRow.className = 'm3-select-row';
      const srcLabel = document.createElement('label');
      srcLabel.className = 'control-label';
      srcLabel.htmlFor = 'ctrl-math-source';
      srcLabel.textContent = 'Fonte Espectral (B / Memória)';
      const srcSelect = document.createElement('select');
      srcSelect.id = 'ctrl-math-source';
      [
        ['liveB', 'Live Sidechain B'],
        ['M1', 'Memory M1'],
        ['M2', 'Memory M2'],
        ['M3', 'Memory M3'],
        ['M4', 'Memory M4'],
        ['M5', 'Memory M5'],
        ['M6', 'Memory M6'],
        ['M7', 'Memory M7'],
        ['M8', 'Memory M8'],
        ['memSeq', 'Memory Sequencer (memSeq)'],
        ['loopOut', 'Spectral Looper (loopOut)'],
      ].forEach(([val, text]) => {
        const opt = document.createElement('option');
        opt.value = val;
        opt.textContent = text;
        opt.selected = (mod.source || 'liveB') === val;
        srcSelect.appendChild(opt);
      });
      srcSelect.addEventListener('change', () => emit('source', srcSelect.value));
      srcRow.append(srcLabel, srcSelect);
      body.appendChild(srcRow);

      const isComplex =
        mod.operation === 'complexAdd' ||
        mod.operation === 'complexSubtract' ||
        mod.operation === 'complexMultiply' ||
        mod.operation === 'complexConjMultiply';

      const opRow = document.createElement('div');
      opRow.className = 'm3-select-row';
      const opLabel = document.createElement('label');
      opLabel.className = 'control-label';
      opLabel.htmlFor = 'ctrl-math-operation';
      opLabel.textContent = 'Operação Espectral';
      const opSelect = document.createElement('select');
      opSelect.id = 'ctrl-math-operation';
      opSelect.title = 'Operação matemática entre espectro A e Sidechain B';
      const opGroups = [
        {
          label: 'Domínio de Magnitude',
          items: [
            ['add', 'Add (A + B)'],
            ['subtract', 'Subtract (max(0, A − B))'],
            ['difference', 'Difference (|A − B|)'],
            ['multiply', 'Multiply / Cross Mask (A × Bnorm)'],
            ['divide', 'Divide / Inverse (A / Bnorm)'],
            ['min', 'Minimum / Intersection'],
            ['max', 'Maximum / Union'],
            ['geometricMean', 'Geometric Mean (√(A·B))'],
            ['xor', 'Spectral XOR (Exclusão Suave)'],
            ['inverseMask', 'Inverse Mask (A × (1 − Bnorm))'],
          ],
        },
        {
          label: 'Domínio Complexo',
          items: [
            ['complexAdd', 'Complex Add (ZA + ZB)'],
            ['complexSubtract', 'Complex Subtract (ZA − ZB)'],
            ['complexMultiply', 'Complex Multiply (ZA × ZBnorm)'],
            ['complexConjMultiply', 'Complex Conj Multiply (ZA × ZB*)'],
          ],
        },
      ];
      opGroups.forEach((grp) => {
        const og = document.createElement('optgroup');
        og.label = grp.label;
        grp.items.forEach(([val, text]) => {
          const opt = document.createElement('option');
          opt.value = val;
          opt.textContent = text;
          opt.selected = mod.operation === val;
          og.appendChild(opt);
        });
        opSelect.appendChild(og);
      });
      opSelect.addEventListener('change', () => emit('operation', opSelect.value));
      opRow.append(opLabel, opSelect);
      body.appendChild(opRow);

      body.appendChild(
        this.createSliderControl({
          id: 'ctrl-math-amount',
          label: 'Amount',
          min: 0,
          max: 1,
          step: 0.01,
          value: mod.amount,
          defaultValue: 1.0,
          format: (v) => `${Math.round(v * 100)}%`,
          onInput: (v) => emit('amount', v),
        })
      );

      body.appendChild(
        this.createSliderControl({
          id: 'ctrl-math-bgain',
          label: 'B Gain',
          min: 0,
          max: 4,
          step: 0.02,
          value: mod.bGain,
          defaultValue: 1.0,
          format: (v) => `${v.toFixed(2)}x`,
          onInput: (v) => emit('bGain', v),
        })
      );

      const normRow = document.createElement('div');
      normRow.className = 'm3-select-row';
      const normLabel = document.createElement('label');
      normLabel.className = 'control-label';
      normLabel.htmlFor = 'ctrl-math-norm';
      normLabel.textContent = 'Normalização de B';
      const normSelect = document.createElement('select');
      normSelect.id = 'ctrl-math-norm';
      [
        ['mask01', 'Mask 0–1 (Máscaras)'],
        ['energyMatch', 'Energy Match (RMS A/B)'],
        ['peakMatch', 'Peak Match (Pico A/B)'],
        ['envelopeNorm', 'Envelope Normalize'],
        ['raw', 'Raw (Sem escala)'],
      ].forEach(([val, text]) => {
        const opt = document.createElement('option');
        opt.value = val;
        opt.textContent = text;
        opt.selected = mod.normalization === val;
        normSelect.appendChild(opt);
      });
      normSelect.addEventListener('change', () => emit('normalization', normSelect.value));
      normRow.append(normLabel, normSelect);
      body.appendChild(normRow);

      const phaseRow = document.createElement('div');
      phaseRow.className = `m3-select-row${isComplex ? ' is-dimmed' : ''}`;
      phaseRow.dataset.role = 'math-phase-row';
      const phaseLabel = document.createElement('label');
      phaseLabel.className = 'control-label';
      phaseLabel.htmlFor = 'ctrl-math-phase';
      phaseLabel.textContent = 'Política de Fase';
      const phaseSelect = document.createElement('select');
      phaseSelect.id = 'ctrl-math-phase';
      [
        ['phaseA', 'Phase A (Preservar A)'],
        ['phaseB', 'Phase B (Fase de B)'],
        ['phaseBlend', 'Phase Blend (Angular)'],
        ['complex', 'Complex Result'],
      ].forEach(([val, text]) => {
        const opt = document.createElement('option');
        opt.value = val;
        opt.textContent = text;
        opt.selected = (isComplex ? 'complex' : mod.phaseMode) === val;
        phaseSelect.appendChild(opt);
      });
      phaseSelect.addEventListener('change', () => emit('phaseMode', phaseSelect.value));
      phaseRow.append(phaseLabel, phaseSelect);
      body.appendChild(phaseRow);

      const adv = document.createElement('details');
      adv.className = 'm3-advanced';
      const advSum = document.createElement('summary');
      advSum.textContent = 'Avançado (Floor · Ganho · Faixa Hz)';
      const advBody = document.createElement('div');
      advBody.className = 'm3-advanced-body';

      advBody.appendChild(
        this.createSliderControl({
          id: 'ctrl-math-floor',
          label: 'Floor (Regularização)',
          min: 0.001,
          max: 0.5,
          step: 0.005,
          value: mod.floor,
          defaultValue: 0.05,
          format: (v) => v.toFixed(3),
          onInput: (v) => emit('floor', v),
        })
      );
      advBody.appendChild(
        this.createSliderControl({
          id: 'ctrl-math-maxgain',
          label: 'Max Gain',
          min: 1,
          max: 16,
          step: 0.25,
          value: mod.maxGain,
          defaultValue: 4.0,
          format: (v) => `${v.toFixed(1)}x`,
          onInput: (v) => emit('maxGain', v),
        })
      );
      advBody.appendChild(
        this.createSliderControl({
          id: 'ctrl-math-response',
          label: 'Response',
          min: 0,
          max: 0.5,
          step: 0.005,
          value: mod.response,
          defaultValue: 0.02,
          format: formatTimeMs,
          onInput: (v) => emit('response', v),
        })
      );
      advBody.appendChild(
        this.createSliderControl({
          id: 'ctrl-math-fmin',
          label: 'Freq Mín',
          min: 20,
          max: 10000,
          step: 10,
          value: mod.freqMin,
          defaultValue: 20,
          format: formatPivotHz,
          onInput: (v) => emit('freqMin', v),
        })
      );
      advBody.appendChild(
        this.createSliderControl({
          id: 'ctrl-math-fmax',
          label: 'Freq Máx',
          min: 100,
          max: 20000,
          step: 20,
          value: mod.freqMax,
          defaultValue: 20000,
          format: formatPivotHz,
          onInput: (v) => emit('freqMax', v),
        })
      );
      const compBtn = document.createElement('button');
      compBtn.type = 'button';
      compBtn.dataset.role = 'math-outcomp-btn';
      compBtn.className = `btn-sm${mod.outputComp ? ' is-accent-active' : ''}`;
      compBtn.setAttribute('aria-pressed', String(Boolean(mod.outputComp)));
      compBtn.textContent = `Comp. Energia: ${mod.outputComp ? 'On' : 'Off'}`;
      compBtn.title = 'Compensação opcional de energia na saída (limitada, nunca amplifica silêncio)';
      compBtn.addEventListener('click', () => emit('outputComp', !this.state.modules.math.outputComp));
      advBody.appendChild(compBtn);

      adv.append(advSum, advBody);
      body.appendChild(adv);
      return;
    }

    if (id === 'morph') {
      const scBadge = document.createElement('div');
      scBadge.className = 'm3-sc-badge';
      scBadge.dataset.role = 'm3-sc-badge';
      scBadge.textContent = 'Sidechain B desconectado — passthrough seguro de A';
      scBadge.hidden = this.sidechainConnected || (mod.source && mod.source !== 'liveB');
      body.appendChild(scBadge);

      const srcRow = document.createElement('div');
      srcRow.className = 'm3-select-row';
      const srcLabel = document.createElement('label');
      srcLabel.className = 'control-label';
      srcLabel.htmlFor = 'ctrl-morph-source';
      srcLabel.textContent = 'Fonte Alvo (B / Memória)';
      const srcSelect = document.createElement('select');
      srcSelect.id = 'ctrl-morph-source';
      [
        ['liveB', 'Live Sidechain B'],
        ['M1', 'Memory M1'],
        ['M2', 'Memory M2'],
        ['M3', 'Memory M3'],
        ['M4', 'Memory M4'],
        ['M5', 'Memory M5'],
        ['M6', 'Memory M6'],
        ['M7', 'Memory M7'],
        ['M8', 'Memory M8'],
        ['memSeq', 'Memory Sequencer (memSeq)'],
        ['loopOut', 'Spectral Looper (loopOut)'],
      ].forEach(([val, text]) => {
        const opt = document.createElement('option');
        opt.value = val;
        opt.textContent = text;
        opt.selected = (mod.source || 'liveB') === val;
        srcSelect.appendChild(opt);
      });
      srcSelect.addEventListener('change', () => emit('source', srcSelect.value));
      srcRow.append(srcLabel, srcSelect);
      body.appendChild(srcRow);

      const isEnv = mod.mode === 'envelope' || mod.mode === 'detail';
      const isComplex = mod.mode === 'complex';

      const modeRow = document.createElement('div');
      modeRow.className = 'm3-select-row';
      const modeLabel = document.createElement('label');
      modeLabel.className = 'control-label';
      modeLabel.htmlFor = 'ctrl-morph-mode';
      modeLabel.textContent = 'Modo de Morph';
      const modeSelect = document.createElement('select');
      modeSelect.id = 'ctrl-morph-mode';
      [
        ['envelope', 'Envelope Morph (Timbre B → A)'],
        ['detail', 'Detail Morph (Detalhes B → A)'],
        ['log', 'Logarithmic Magnitude'],
        ['power', 'Power Morph (Energia)'],
        ['linear', 'Linear Magnitude'],
        ['complex', 'Complex Morph (Referência)'],
      ].forEach(([val, text]) => {
        const opt = document.createElement('option');
        opt.value = val;
        opt.textContent = text;
        opt.selected = mod.mode === val;
        modeSelect.appendChild(opt);
      });
      modeSelect.addEventListener('change', () => emit('mode', modeSelect.value));
      modeRow.append(modeLabel, modeSelect);
      body.appendChild(modeRow);

      body.appendChild(
        this.createSliderControl({
          id: 'ctrl-morph-pos',
          label: 'Morph (A → B)',
          min: 0,
          max: 1,
          step: 0.01,
          value: mod.morph,
          defaultValue: 0.5,
          format: (v) => `${Math.round(v * 100)}%`,
          onInput: (v) => emit('morph', v),
        })
      );

      const envRow = document.createElement('div');
      envRow.className = `voc-bands-row${!isEnv ? ' is-dimmed' : ''}`;
      envRow.dataset.role = 'morph-env-row';
      const envLabel = document.createElement('span');
      envLabel.className = 'control-label';
      envLabel.textContent = 'Resolução do Envelope';
      const envSeg = document.createElement('div');
      envSeg.className = 'seg-group seg-group-full';
      [8, 16, 24, 32, 48].forEach((b) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.dataset.morphEnvRes = String(b);
        const selected = Number(mod.envResolution) === b;
        btn.className = `seg-btn${selected ? ' is-selected' : ''}`;
        btn.setAttribute('aria-pressed', String(selected));
        btn.textContent = String(b);
        btn.addEventListener('click', () => emit('envResolution', b));
        envSeg.appendChild(btn);
      });
      envRow.append(envLabel, envSeg);
      body.appendChild(envRow);

      const phaseRow = document.createElement('div');
      phaseRow.className = `m3-select-row${isComplex ? ' is-dimmed' : ''}`;
      phaseRow.dataset.role = 'morph-phase-row';
      const phaseLabel = document.createElement('label');
      phaseLabel.className = 'control-label';
      phaseLabel.htmlFor = 'ctrl-morph-phase';
      phaseLabel.textContent = 'Política de Fase';
      const phaseSelect = document.createElement('select');
      phaseSelect.id = 'ctrl-morph-phase';
      [
        ['phaseA', 'Keep A'],
        ['phaseB', 'Keep B'],
        ['circularBlend', 'Circular Blend'],
        ['energyWeighted', 'Energy-Weighted (Exp.)'],
        ['complex', 'Complex Result'],
      ].forEach(([val, text]) => {
        const opt = document.createElement('option');
        opt.value = val;
        opt.textContent = text;
        opt.selected = (isComplex ? 'complex' : mod.phaseMode) === val;
        phaseSelect.appendChild(opt);
      });
      phaseSelect.addEventListener('change', () => emit('phaseMode', phaseSelect.value));
      phaseRow.append(phaseLabel, phaseSelect);
      body.appendChild(phaseRow);

      body.appendChild(
        this.createSliderControl({
          id: 'ctrl-morph-bgain',
          label: 'B Gain',
          min: 0,
          max: 4,
          step: 0.02,
          value: mod.bGain,
          defaultValue: 1.0,
          format: (v) => `${v.toFixed(2)}x`,
          onInput: (v) => emit('bGain', v),
        })
      );

      const adv = document.createElement('details');
      adv.className = 'm3-advanced';
      const advSum = document.createElement('summary');
      advSum.textContent = 'Avançado (Norm · Envelope · Faixa Hz)';
      const advBody = document.createElement('div');
      advBody.className = 'm3-advanced-body';

      const normRow = document.createElement('div');
      normRow.className = 'm3-select-row';
      const normLabel = document.createElement('label');
      normLabel.className = 'control-label';
      normLabel.htmlFor = 'ctrl-morph-norm';
      normLabel.textContent = 'Normalização A/B';
      const normSelect = document.createElement('select');
      normSelect.id = 'ctrl-morph-norm';
      [
        ['energyMatch', 'Energy Match'],
        ['peakMatch', 'Peak Match'],
        ['raw', 'Raw'],
      ].forEach(([val, text]) => {
        const opt = document.createElement('option');
        opt.value = val;
        opt.textContent = text;
        opt.selected = mod.normalization === val;
        normSelect.appendChild(opt);
      });
      normSelect.addEventListener('change', () => emit('normalization', normSelect.value));
      normRow.append(normLabel, normSelect);
      advBody.appendChild(normRow);

      advBody.appendChild(
        this.createSliderControl({
          id: 'ctrl-morph-envsmooth',
          label: 'Env Smooth (Passes)',
          min: 0,
          max: 6,
          step: 1,
          value: mod.envSmooth,
          defaultValue: 2,
          format: (v) => `${Math.round(v)}`,
          onInput: (v) => emit('envSmooth', Math.round(v)),
        })
      );
      advBody.appendChild(
        this.createSliderControl({
          id: 'ctrl-morph-response',
          label: 'Response',
          min: 0,
          max: 0.5,
          step: 0.005,
          value: mod.response,
          defaultValue: 0.025,
          format: formatTimeMs,
          onInput: (v) => emit('response', v),
        })
      );
      advBody.appendChild(
        this.createSliderControl({
          id: 'ctrl-morph-maxgain',
          label: 'Max Gain',
          min: 1,
          max: 16,
          step: 0.25,
          value: mod.maxGain,
          defaultValue: 4.0,
          format: (v) => `${v.toFixed(1)}x`,
          onInput: (v) => emit('maxGain', v),
        })
      );
      advBody.appendChild(
        this.createSliderControl({
          id: 'ctrl-morph-fmin',
          label: 'Freq Mín',
          min: 20,
          max: 10000,
          step: 10,
          value: mod.freqMin,
          defaultValue: 20,
          format: formatPivotHz,
          onInput: (v) => emit('freqMin', v),
        })
      );
      advBody.appendChild(
        this.createSliderControl({
          id: 'ctrl-morph-fmax',
          label: 'Freq Máx',
          min: 100,
          max: 20000,
          step: 20,
          value: mod.freqMax,
          defaultValue: 20000,
          format: formatPivotHz,
          onInput: (v) => emit('freqMax', v),
        })
      );
      const compBtn = document.createElement('button');
      compBtn.type = 'button';
      compBtn.dataset.role = 'morph-outcomp-btn';
      compBtn.className = `btn-sm${mod.outputComp ? ' is-accent-active' : ''}`;
      compBtn.setAttribute('aria-pressed', String(Boolean(mod.outputComp)));
      compBtn.textContent = `Comp. Energia: ${mod.outputComp ? 'On' : 'Off'}`;
      compBtn.addEventListener('click', () => emit('outputComp', !this.state.modules.morph.outputComp));
      advBody.appendChild(compBtn);

      adv.append(advSum, advBody);
      body.appendChild(adv);
      return;
    }

    if (id === 'contrast') {
      const modeRow = document.createElement('div');
      modeRow.className = 'm3-select-row';
      const modeLabel = document.createElement('label');
      modeLabel.className = 'control-label';
      modeLabel.htmlFor = 'ctrl-contrast-mode';
      modeLabel.textContent = 'Modo de Contraste';
      const modeSelect = document.createElement('select');
      modeSelect.id = 'ctrl-contrast-mode';
      [
        ['enhancePeaks', 'Enhance Peaks (Expandir)'],
        ['flatten', 'Flatten (Comprimir)'],
        ['excavate', 'Excavate (Escavar Vales)'],
        ['revealDetails', 'Reveal Details (Revelar)'],
        ['peakIsolation', 'Peak Isolation (Suave)'],
        ['spectralNegative', 'Spectral Negative (Exp.)'],
      ].forEach(([val, text]) => {
        const opt = document.createElement('option');
        opt.value = val;
        opt.textContent = text;
        opt.selected = mod.mode === val;
        modeSelect.appendChild(opt);
      });
      modeSelect.addEventListener('change', () => emit('mode', modeSelect.value));
      modeRow.append(modeLabel, modeSelect);
      body.appendChild(modeRow);

      const expNote = document.createElement('div');
      expNote.className = 'm3-experimental-note';
      expNote.dataset.role = 'contrast-exp-note';
      expNote.textContent = 'Modo experimental: inversão regularizada em torno do envelope local.';
      expNote.hidden = mod.mode !== 'spectralNegative';
      body.appendChild(expNote);

      body.appendChild(
        this.createSliderControl({
          id: 'ctrl-contrast-amount',
          label: 'Amount',
          min: 0,
          max: 1,
          step: 0.01,
          value: mod.amount,
          defaultValue: 0.75,
          format: (v) => `${Math.round(v * 100)}%`,
          onInput: (v) => emit('amount', v),
        })
      );

      body.appendChild(
        this.createSliderControl({
          id: 'ctrl-contrast-gamma',
          label: 'Contrast (γ)',
          min: 0.1,
          max: 4.0,
          step: 0.05,
          value: mod.contrast,
          defaultValue: 1.8,
          format: (v) => v.toFixed(2),
          onInput: (v) => emit('contrast', v),
        })
      );

      body.appendChild(
        this.createSliderControl({
          id: 'ctrl-contrast-width',
          label: 'Width (Referência)',
          min: 0.1,
          max: 2.0,
          step: 0.05,
          value: mod.width,
          defaultValue: 0.5,
          format: (v) => `${v.toFixed(2)} oct`,
          onInput: (v) => emit('width', v),
        })
      );

      const stereoSeg = document.createElement('div');
      stereoSeg.className = 'seg-group seg-group-full';
      stereoSeg.setAttribute('role', 'group');
      stereoSeg.setAttribute('aria-label', 'Link Estéreo do Contrast');
      [
        { val: 'linked', label: 'Stereo: Linked', role: 'contrast-stereo-linked' },
        { val: 'independent', label: 'Independent', role: 'contrast-stereo-independent' },
      ].forEach((m) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.dataset.role = m.role;
        const selected = (mod.stereoMode || 'linked') === m.val;
        btn.className = `seg-btn${selected ? ' is-selected' : ''}`;
        btn.setAttribute('aria-pressed', String(selected));
        btn.textContent = m.label;
        btn.addEventListener('click', () => emit('stereoMode', m.val));
        stereoSeg.appendChild(btn);
      });
      body.appendChild(stereoSeg);

      const adv = document.createElement('details');
      adv.className = 'm3-advanced';
      const advSum = document.createElement('summary');
      advSum.textContent = 'Avançado (Threshold · Floor · Faixa Hz)';
      const advBody = document.createElement('div');
      advBody.className = 'm3-advanced-body';

      advBody.appendChild(
        this.createSliderControl({
          id: 'ctrl-contrast-thresh',
          label: 'Threshold (Relativo)',
          min: 0.25,
          max: 3.0,
          step: 0.05,
          value: mod.threshold,
          defaultValue: 1.0,
          format: (v) => `${v.toFixed(2)}x`,
          onInput: (v) => emit('threshold', v),
        })
      );
      advBody.appendChild(
        this.createSliderControl({
          id: 'ctrl-contrast-floor',
          label: 'Floor',
          min: 0.001,
          max: 0.5,
          step: 0.005,
          value: mod.floor,
          defaultValue: 0.02,
          format: (v) => v.toFixed(3),
          onInput: (v) => emit('floor', v),
        })
      );
      advBody.appendChild(
        this.createSliderControl({
          id: 'ctrl-contrast-maxgain',
          label: 'Max Gain',
          min: 1,
          max: 12,
          step: 0.25,
          value: mod.maxGain,
          defaultValue: 4.0,
          format: (v) => `${v.toFixed(1)}x`,
          onInput: (v) => emit('maxGain', v),
        })
      );
      advBody.appendChild(
        this.createSliderControl({
          id: 'ctrl-contrast-response',
          label: 'Response',
          min: 0,
          max: 0.5,
          step: 0.005,
          value: mod.response,
          defaultValue: 0.02,
          format: formatTimeMs,
          onInput: (v) => emit('response', v),
        })
      );
      advBody.appendChild(
        this.createSliderControl({
          id: 'ctrl-contrast-fmin',
          label: 'Freq Mín',
          min: 20,
          max: 10000,
          step: 10,
          value: mod.freqMin,
          defaultValue: 20,
          format: formatPivotHz,
          onInput: (v) => emit('freqMin', v),
        })
      );
      advBody.appendChild(
        this.createSliderControl({
          id: 'ctrl-contrast-fmax',
          label: 'Freq Máx',
          min: 100,
          max: 20000,
          step: 20,
          value: mod.freqMax,
          defaultValue: 20000,
          format: formatPivotHz,
          onInput: (v) => emit('freqMax', v),
        })
      );
      const compBtn = document.createElement('button');
      compBtn.type = 'button';
      compBtn.dataset.role = 'contrast-outcomp-btn';
      compBtn.className = `btn-sm${mod.outputComp ? ' is-accent-active' : ''}`;
      compBtn.setAttribute('aria-pressed', String(Boolean(mod.outputComp)));
      compBtn.textContent = `Comp. Energia: ${mod.outputComp ? 'On' : 'Off'}`;
      compBtn.addEventListener('click', () => emit('outputComp', !this.state.modules.contrast.outputComp));
      advBody.appendChild(compBtn);

      adv.append(advSum, advBody);
      body.appendChild(adv);
      return;
    }

    if (id === 'selectiveFreeze') {
      const actionRow = document.createElement('div');
      actionRow.className = 'control-btn-row';

      const capBtn = document.createElement('button');
      capBtn.type = 'button';
      capBtn.className = 'btn-sm is-accent-active';
      capBtn.textContent = 'Capturar';
      capBtn.title = 'Capturar ou recapturar o espectro no próximo frame válido';
      capBtn.addEventListener('click', () => {
        if (this.callbacks.onSelectiveFreezeCapture) this.callbacks.onSelectiveFreezeCapture();
      });

      const holdBtn = document.createElement('button');
      holdBtn.type = 'button';
      holdBtn.dataset.role = 'sf-hold-btn';
      holdBtn.className = `btn-sm${mod.hold ? ' is-accent-active' : ''}`;
      holdBtn.setAttribute('aria-pressed', String(Boolean(mod.hold)));
      holdBtn.textContent = mod.hold ? 'Hold: Travado' : 'Hold: Off';
      holdBtn.addEventListener('click', () => emit('hold', !this.state.modules.selectiveFreeze.hold));

      actionRow.append(capBtn, holdBtn);
      body.appendChild(actionRow);

      const selRow = document.createElement('div');
      selRow.className = 'm3-select-row';
      const selLabel = document.createElement('label');
      selLabel.className = 'control-label';
      selLabel.htmlFor = 'ctrl-sf-select';
      selLabel.textContent = 'Modo de Seleção';
      const selSelect = document.createElement('select');
      selSelect.id = 'ctrl-sf-select';
      [
        ['band', 'Band Freeze (Faixa Hz)'],
        ['full', 'Full Freeze (Referência)'],
        ['peak', 'Peak Freeze (Picos Dominantes)'],
        ['texture', 'Texture Freeze (Complementar)'],
        ['inverse', 'Inverse Band (Fora da Faixa)'],
      ].forEach(([val, text]) => {
        const opt = document.createElement('option');
        opt.value = val;
        opt.textContent = text;
        opt.selected = mod.selectMode === val;
        selSelect.appendChild(opt);
      });
      selSelect.addEventListener('change', () => emit('selectMode', selSelect.value));
      selRow.append(selLabel, selSelect);
      body.appendChild(selRow);

      const phRow = document.createElement('div');
      phRow.className = 'm3-select-row';
      const phLabel = document.createElement('label');
      phLabel.className = 'control-label';
      phLabel.htmlFor = 'ctrl-sf-phase';
      phLabel.textContent = 'Política de Fase';
      const phSelect = document.createElement('select');
      phSelect.id = 'ctrl-sf-phase';
      [
        ['coherent', 'Coherent Freeze (Freq. Instantânea)'],
        ['diffuse', 'Diffuse Freeze (Atmosférico)'],
        ['live', 'Live Phase (Fase ao Vivo)'],
      ].forEach(([val, text]) => {
        const opt = document.createElement('option');
        opt.value = val;
        opt.textContent = text;
        opt.selected = mod.phaseMode === val;
        phSelect.appendChild(opt);
      });
      phSelect.addEventListener('change', () => emit('phaseMode', phSelect.value));
      phRow.append(phLabel, phSelect);
      body.appendChild(phRow);

      body.appendChild(
        this.createSliderControl({
          id: 'ctrl-sf-amount',
          label: 'Amount',
          min: 0,
          max: 1,
          step: 0.01,
          value: mod.amount,
          defaultValue: 0.85,
          format: (v) => `${Math.round(v * 100)}%`,
          onInput: (v) => emit('amount', v),
        })
      );

      const srcRow = document.createElement('div');
      srcRow.className = 'm3-select-row';
      const srcLabel = document.createElement('label');
      srcLabel.className = 'control-label';
      srcLabel.htmlFor = 'ctrl-sf-source';
      srcLabel.textContent = 'Fonte de Captura';
      const srcSelect = document.createElement('select');
      srcSelect.id = 'ctrl-sf-source';
      [
        ['local', 'Captura Local (Estéreo)'],
        ['M1', 'Memory M1'],
        ['M2', 'Memory M2'],
        ['M3', 'Memory M3'],
        ['M4', 'Memory M4'],
        ['M5', 'Memory M5'],
        ['M6', 'Memory M6'],
        ['M7', 'Memory M7'],
        ['M8', 'Memory M8'],
      ].forEach(([val, text]) => {
        const opt = document.createElement('option');
        opt.value = val;
        opt.textContent = text;
        opt.selected = (mod.source || 'local') === val;
        srcSelect.appendChild(opt);
      });
      srcSelect.addEventListener('change', () => emit('source', srcSelect.value));
      srcRow.append(srcLabel, srcSelect);
      body.appendChild(srcRow);

      const adv = document.createElement('details');
      adv.className = 'm3-advanced';
      const advSum = document.createElement('summary');
      advSum.textContent = 'Avançado (Faixa Hz · Env · Decay)';
      const advBody = document.createElement('div');
      advBody.className = 'm3-advanced-body';

      advBody.appendChild(
        this.createSliderControl({
          id: 'ctrl-sf-fmin',
          label: 'Freq Mín',
          min: 20,
          max: 10000,
          step: 10,
          value: mod.freqMin,
          defaultValue: 200,
          format: formatPivotHz,
          onInput: (v) => emit('freqMin', v),
        })
      );
      advBody.appendChild(
        this.createSliderControl({
          id: 'ctrl-sf-fmax',
          label: 'Freq Máx',
          min: 100,
          max: 20000,
          step: 20,
          value: mod.freqMax,
          defaultValue: 4000,
          format: formatPivotHz,
          onInput: (v) => emit('freqMax', v),
        })
      );
      advBody.appendChild(
        this.createSliderControl({
          id: 'ctrl-sf-thresh',
          label: 'Threshold (Peak/Tex)',
          min: 0.25,
          max: 3.0,
          step: 0.05,
          value: mod.threshold,
          defaultValue: 1.25,
          format: (v) => `${v.toFixed(2)}x`,
          onInput: (v) => emit('threshold', v),
        })
      );
      advBody.appendChild(
        this.createSliderControl({
          id: 'ctrl-sf-attack',
          label: 'Attack',
          min: 0.005,
          max: 2.0,
          step: 0.01,
          value: mod.attack,
          defaultValue: 0.06,
          format: formatTimeMs,
          onInput: (v) => emit('attack', v),
        })
      );
      advBody.appendChild(
        this.createSliderControl({
          id: 'ctrl-sf-release',
          label: 'Release',
          min: 0.005,
          max: 3.0,
          step: 0.01,
          value: mod.release,
          defaultValue: 0.25,
          format: formatTimeMs,
          onInput: (v) => emit('release', v),
        })
      );
      advBody.appendChild(
        this.createSliderControl({
          id: 'ctrl-sf-decay',
          label: 'Decay',
          min: 0,
          max: 1,
          step: 0.01,
          value: mod.decay,
          defaultValue: 0,
          format: (v) => (v <= 0.005 ? '∞' : `${Math.round(v * 100)}%`),
          onInput: (v) => emit('decay', v),
        })
      );
      advBody.appendChild(
        this.createSliderControl({
          id: 'ctrl-sf-diff',
          label: 'Diffusion',
          min: 0,
          max: 1,
          step: 0.01,
          value: mod.diffusion,
          defaultValue: 0.35,
          format: (v) => `${Math.round(v * 100)}%`,
          onInput: (v) => emit('diffusion', v),
        })
      );

      adv.append(advSum, advBody);
      body.appendChild(adv);
      return;
    }

    if (id === 'bloom') {
      const modeRow = document.createElement('div');
      modeRow.className = 'm3-select-row';
      const modeLabel = document.createElement('label');
      modeLabel.className = 'control-label';
      modeLabel.htmlFor = 'ctrl-bloom-mode';
      modeLabel.textContent = 'Modo de Acumulação';
      const modeSelect = document.createElement('select');
      modeSelect.id = 'ctrl-bloom-mode';
      [
        ['energy', 'Energy Bloom (Saturante)'],
        ['max', 'Max Bloom (Peak Hold)'],
        ['soft', 'Soft Accumulation'],
        ['harmonic', 'Harmonic Bloom (Escala)'],
      ].forEach(([val, text]) => {
        const opt = document.createElement('option');
        opt.value = val;
        opt.textContent = text;
        opt.selected = mod.mode === val;
        modeSelect.appendChild(opt);
      });
      modeSelect.addEventListener('change', () => emit('mode', modeSelect.value));
      modeRow.append(modeLabel, modeSelect);
      body.appendChild(modeRow);

      const actionRow = document.createElement('div');
      actionRow.className = 'control-btn-row';

      const infBtn = document.createElement('button');
      infBtn.type = 'button';
      infBtn.dataset.role = 'bloom-inf-btn';
      infBtn.className = `btn-sm${mod.infinite ? ' is-accent-active' : ''}`;
      infBtn.setAttribute('aria-pressed', String(Boolean(mod.infinite)));
      infBtn.textContent = mod.infinite ? 'Infinite: On' : 'Infinite: Off';
      infBtn.addEventListener('click', () => emit('infinite', !this.state.modules.bloom.infinite));

      const holdBtn = document.createElement('button');
      holdBtn.type = 'button';
      holdBtn.dataset.role = 'bloom-hold-btn';
      holdBtn.className = `btn-sm${mod.hold ? ' is-accent-active' : ''}`;
      holdBtn.setAttribute('aria-pressed', String(Boolean(mod.hold)));
      holdBtn.textContent = mod.hold ? 'Hold: On' : 'Hold: Off';
      holdBtn.addEventListener('click', () => emit('hold', !this.state.modules.bloom.hold));

      const clearBtn = document.createElement('button');
      clearBtn.type = 'button';
      clearBtn.className = 'btn-sm';
      clearBtn.textContent = 'Clear';
      clearBtn.title = 'Limpa imediatamente a nuvem acumulada';
      clearBtn.addEventListener('click', () => {
        if (this.callbacks.onBloomClear) this.callbacks.onBloomClear();
      });

      actionRow.append(infBtn, holdBtn, clearBtn);
      body.appendChild(actionRow);

      body.appendChild(
        this.createSliderControl({
          id: 'ctrl-bloom-mix',
          label: 'Mix',
          min: 0,
          max: 1,
          step: 0.01,
          value: mod.mix,
          defaultValue: 0.75,
          format: (v) => `${Math.round(v * 100)}%`,
          onInput: (v) => emit('mix', v),
        })
      );

      body.appendChild(
        this.createSliderControl({
          id: 'ctrl-bloom-decay',
          label: 'Decay (T60)',
          min: 0.2,
          max: 30,
          step: 0.2,
          value: mod.decay,
          defaultValue: 6.0,
          format: (v) => `${v.toFixed(1)} s`,
          onInput: (v) => emit('decay', v),
        })
      );

      body.appendChild(
        this.createSliderControl({
          id: 'ctrl-bloom-diff',
          label: 'Diffusion',
          min: 0,
          max: 1,
          step: 0.01,
          value: mod.diffusion,
          defaultValue: 0.25,
          format: (v) => `${Math.round(v * 100)}%`,
          onInput: (v) => emit('diffusion', v),
        })
      );

      body.appendChild(
        this.createSliderControl({
          id: 'ctrl-bloom-damp',
          label: 'Damping (HF)',
          min: 0,
          max: 1,
          step: 0.01,
          value: mod.damping,
          defaultValue: 0.45,
          format: (v) => `${Math.round(v * 100)}%`,
          onInput: (v) => emit('damping', v),
        })
      );

      const adv = document.createElement('details');
      adv.className = 'm3-advanced';
      const advSum = document.createElement('summary');
      advSum.textContent = 'Avançado (Gain · Fase · Teto · Escala)';
      const advBody = document.createElement('div');
      advBody.className = 'm3-advanced-body';

      advBody.appendChild(
        this.createSliderControl({
          id: 'ctrl-bloom-capgain',
          label: 'Capture Gain',
          min: 0,
          max: 2.0,
          step: 0.02,
          value: mod.captureGain,
          defaultValue: 0.85,
          format: (v) => `${v.toFixed(2)}x`,
          onInput: (v) => emit('captureGain', v),
        })
      );
      advBody.appendChild(
        this.createSliderControl({
          id: 'ctrl-bloom-attack',
          label: 'Attack',
          min: 0.01,
          max: 2.0,
          step: 0.01,
          value: mod.attack,
          defaultValue: 0.18,
          format: formatTimeMs,
          onInput: (v) => emit('attack', v),
        })
      );
      advBody.appendChild(
        this.createSliderControl({
          id: 'ctrl-bloom-thresh',
          label: 'Threshold',
          min: 0,
          max: 0.5,
          step: 0.005,
          value: mod.threshold,
          defaultValue: 0.02,
          format: (v) => v.toFixed(3),
          onInput: (v) => emit('threshold', v),
        })
      );
      advBody.appendChild(
        this.createSliderControl({
          id: 'ctrl-bloom-maxe',
          label: 'Max Energy',
          min: 0.2,
          max: 4.0,
          step: 0.05,
          value: mod.maxEnergy,
          defaultValue: 1.2,
          format: (v) => `${v.toFixed(2)}x`,
          onInput: (v) => emit('maxEnergy', v),
        })
      );

      const phRow = document.createElement('div');
      phRow.className = 'm3-select-row';
      const phLabel = document.createElement('label');
      phLabel.className = 'control-label';
      phLabel.htmlFor = 'ctrl-bloom-phase';
      phLabel.textContent = 'Fase de Ressíntese';
      const phSelect = document.createElement('select');
      phSelect.id = 'ctrl-bloom-phase';
      [
        ['propagated', 'Propagated (Coerente)'],
        ['diffuse', 'Diffuse (Nuvem)'],
        ['dominant', 'Dominant (Tracking)'],
      ].forEach(([val, text]) => {
        const opt = document.createElement('option');
        opt.value = val;
        opt.textContent = text;
        opt.selected = mod.phaseMode === val;
        phSelect.appendChild(opt);
      });
      phSelect.addEventListener('change', () => emit('phaseMode', phSelect.value));
      phRow.append(phLabel, phSelect);
      advBody.appendChild(phRow);

      const scaleRow = document.createElement('div');
      scaleRow.className = 'm3-select-row';
      const scaleLabel = document.createElement('label');
      scaleLabel.className = 'control-label';
      scaleLabel.htmlFor = 'ctrl-bloom-scale';
      scaleLabel.textContent = 'Escala (Harmonic Bloom)';
      const scaleSelect = document.createElement('select');
      scaleSelect.id = 'ctrl-bloom-scale';
      QUANTIZER_SCALES.forEach((sc) => {
        const opt = document.createElement('option');
        opt.value = sc.id;
        opt.textContent = sc.name;
        opt.selected = mod.scale === sc.id;
        scaleSelect.appendChild(opt);
      });
      scaleSelect.addEventListener('change', () => emit('scale', scaleSelect.value));
      scaleRow.append(scaleLabel, scaleSelect);
      advBody.appendChild(scaleRow);

      adv.append(advSum, advBody);
      body.appendChild(adv);
    }

    if (id === 'resonator') {
      const modeRow = document.createElement('div');
      modeRow.className = 'm3-select-row';
      const modeLabel = document.createElement('label');
      modeLabel.className = 'control-label';
      modeLabel.htmlFor = 'ctrl-res-mode';
      modeLabel.textContent = 'Modo de Afinação';
      const modeSel = document.createElement('select');
      modeSel.id = 'ctrl-res-mode';
      [
        ['harmonic', 'Harmonic Series'],
        ['chord', 'Chord Resonator'],
        ['scale', 'Scale Resonator'],
        ['inharmonic', 'Inharmonic (Bells/Metal)'],
        ['memory', 'Memory Resonator (Slot)'],
      ].forEach(([val, text]) => {
        const opt = document.createElement('option');
        opt.value = val;
        opt.textContent = text;
        opt.selected = mod.mode === val;
        modeSel.appendChild(opt);
      });
      modeSel.addEventListener('change', () => emit('mode', modeSel.value));
      modeRow.append(modeLabel, modeSel);
      body.appendChild(modeRow);

      const rootRow = document.createElement('div');
      rootRow.className = 'm3-select-row';
      const rootLabel = document.createElement('label');
      rootLabel.className = 'control-label';
      rootLabel.htmlFor = 'ctrl-res-root';
      rootLabel.textContent = 'Nota Fundamental';
      const rootSel = document.createElement('select');
      rootSel.id = 'ctrl-res-root';
      NOTE_NAMES.forEach((n, idx) => {
        const opt = document.createElement('option');
        opt.value = String(idx);
        opt.textContent = n;
        opt.selected = mod.root === idx;
        rootSel.appendChild(opt);
      });
      rootSel.addEventListener('change', () => emit('root', Number(rootSel.value)));
      rootRow.append(rootLabel, rootSel);
      body.appendChild(rootRow);

      const chordRow = document.createElement('div');
      chordRow.className = 'm3-select-row';
      chordRow.dataset.role = 'res-chord-row';
      chordRow.style.display = mod.mode === 'chord' ? '' : 'none';
      const chordLabel = document.createElement('label');
      chordLabel.className = 'control-label';
      chordLabel.htmlFor = 'ctrl-res-chord';
      chordLabel.textContent = 'Acorde';
      const chordSel = document.createElement('select');
      chordSel.id = 'ctrl-res-chord';
      [
        ['major', 'Major'], ['minor', 'Minor'], ['sus2', 'Sus2'], ['sus4', 'Sus4'],
        ['major7', 'Major 7'], ['minor7', 'Minor 7'], ['dominant7', 'Dominant 7'],
        ['major9', 'Major 9'], ['minor9', 'Minor 9'], ['fifths', 'Fifths'], ['octaves', 'Octaves'],
      ].forEach(([val, text]) => {
        const opt = document.createElement('option');
        opt.value = val;
        opt.textContent = text;
        opt.selected = mod.chord === val;
        chordSel.appendChild(opt);
      });
      chordSel.addEventListener('change', () => emit('chord', chordSel.value));
      chordRow.append(chordLabel, chordSel);
      body.appendChild(chordRow);

      const scaleRow = document.createElement('div');
      scaleRow.className = 'm3-select-row';
      scaleRow.dataset.role = 'res-scale-row';
      scaleRow.style.display = mod.mode === 'scale' ? '' : 'none';
      const scaleLabel = document.createElement('label');
      scaleLabel.className = 'control-label';
      scaleLabel.htmlFor = 'ctrl-res-scale';
      scaleLabel.textContent = 'Escala';
      const scaleSel = document.createElement('select');
      scaleSel.id = 'ctrl-res-scale';
      [
        ['major', 'Major'], ['naturalMinor', 'Natural Minor'], ['dorian', 'Dorian'],
        ['mixolydian', 'Mixolydian'], ['pentatonicMajor', 'Pentatonic Major'],
        ['pentatonicMinor', 'Pentatonic Minor'], ['wholeTone', 'Whole Tone'], ['chromatic', 'Chromatic'],
      ].forEach(([val, text]) => {
        const opt = document.createElement('option');
        opt.value = val;
        opt.textContent = text;
        opt.selected = mod.scale === val;
        scaleSel.appendChild(opt);
      });
      scaleSel.addEventListener('change', () => emit('scale', scaleSel.value));
      scaleRow.append(scaleLabel, scaleSel);
      body.appendChild(scaleRow);

      const memRow = document.createElement('div');
      memRow.className = 'm3-select-row';
      memRow.dataset.role = 'res-mem-row';
      memRow.style.display = mod.mode === 'memory' ? '' : 'none';
      const memLabel = document.createElement('label');
      memLabel.className = 'control-label';
      memLabel.htmlFor = 'ctrl-res-mem';
      memLabel.textContent = 'Memory Slot';
      const memSel = document.createElement('select');
      memSel.id = 'ctrl-res-mem';
      ['M1', 'M2', 'M3', 'M4', 'M5', 'M6', 'M7', 'M8', 'memSeq'].forEach((slotId) => {
        const opt = document.createElement('option');
        opt.value = slotId;
        opt.textContent = slotId === 'memSeq' ? 'Memory Sequencer (memSeq)' : slotId;
        opt.selected = mod.memorySlot === slotId;
        memSel.appendChild(opt);
      });
      memSel.addEventListener('change', () => emit('memorySlot', memSel.value));
      memRow.append(memLabel, memSel);
      body.appendChild(memRow);

      const excRow = document.createElement('div');
      excRow.className = 'm3-select-row';
      const excLabel = document.createElement('label');
      excLabel.className = 'control-label';
      excLabel.htmlFor = 'ctrl-res-exc';
      excLabel.textContent = 'Excitação';
      const excSel = document.createElement('select');
      excSel.id = 'ctrl-res-exc';
      [
        ['direct', 'Direct (Seletiva)'],
        ['broadband', 'Broadband (Global)'],
        ['transient', 'Transient (Ataques)'],
        ['continuous', 'Continuous (Sustentada)'],
      ].forEach(([val, text]) => {
        const opt = document.createElement('option');
        opt.value = val;
        opt.textContent = text;
        opt.selected = mod.excitation === val;
        excSel.appendChild(opt);
      });
      excSel.addEventListener('change', () => emit('excitation', excSel.value));
      excRow.append(excLabel, excSel);
      body.appendChild(excRow);

      body.appendChild(this.createSliderControl({ id: 'ctrl-res-mix', label: 'Mix', min: 0, max: 1, step: 0.01, value: mod.mix, format: (v) => `${Math.round(v * 100)}%`, onInput: (v) => emit('mix', v) }));
      body.appendChild(this.createSliderControl({ id: 'ctrl-res-decay', label: 'Decay (T60)', min: 0.08, max: 15, step: 0.05, value: mod.decay, format: (v) => `${v.toFixed(2)} s`, onInput: (v) => emit('decay', v) }));
      body.appendChild(this.createSliderControl({ id: 'ctrl-res-res', label: 'Resonance', min: 0, max: 1, step: 0.01, value: mod.resonance, format: (v) => `${Math.round(v * 100)}%`, onInput: (v) => emit('resonance', v) }));
      body.appendChild(this.createSliderControl({ id: 'ctrl-res-oct', label: 'Octave', min: 1, max: 6, step: 1, value: mod.octave, format: (v) => `Oct ${Math.round(v)}`, onInput: (v) => emit('octave', Math.round(v)) }));

      const clrRow = document.createElement('div');
      clrRow.className = 'control-btn-row';
      const clrBtn = document.createElement('button');
      clrBtn.type = 'button';
      clrBtn.className = 'btn btn-xs btn-ghost';
      clrBtn.textContent = 'Clear Modes';
      clrBtn.addEventListener('click', () => { if (this.callbacks.onResonatorClear) this.callbacks.onResonatorClear(); });
      clrRow.appendChild(clrBtn);
      body.appendChild(clrRow);

      const adv = document.createElement('details');
      adv.className = 'm3-advanced';
      const advSum = document.createElement('summary');
      advSum.textContent = 'Parciais, Damping & Estéreo';
      const advBody = document.createElement('div');
      advBody.className = 'm3-advanced-body';
      advBody.appendChild(this.createSliderControl({ id: 'ctrl-res-partials', label: 'Partials', min: 1, max: 64, step: 1, value: mod.partials, format: (v) => `${Math.round(v)}`, onInput: (v) => emit('partials', Math.round(v)) }));
      advBody.appendChild(this.createSliderControl({ id: 'ctrl-res-exgain', label: 'Excite Gain', min: 0, max: 2.5, step: 0.05, value: mod.exciteGain, format: (v) => `${v.toFixed(2)}x`, onInput: (v) => emit('exciteGain', v) }));
      advBody.appendChild(this.createSliderControl({ id: 'ctrl-res-damp', label: 'Damping (HF)', min: 0, max: 1, step: 0.01, value: mod.damping, format: (v) => `${Math.round(v * 100)}%`, onInput: (v) => emit('damping', v) }));
      advBody.appendChild(this.createSliderControl({ id: 'ctrl-res-tilt', label: 'Harmonic Tilt', min: -1, max: 1, step: 0.02, value: mod.harmonicTilt, format: (v) => `${v >= 0 ? '+' : ''}${v.toFixed(2)}`, onInput: (v) => emit('harmonicTilt', v) }));
      advBody.appendChild(this.createSliderControl({ id: 'ctrl-res-inharm', label: 'Inharmonicity', min: 0, max: 1, step: 0.01, value: mod.inharmonicity, format: (v) => `${Math.round(v * 100)}%`, onInput: (v) => emit('inharmonicity', v) }));
      advBody.appendChild(this.createSliderControl({ id: 'ctrl-res-spread', label: 'Stereo Spread', min: 0, max: 1, step: 0.01, value: mod.spread, format: (v) => `${Math.round(v * 100)}%`, onInput: (v) => emit('spread', v) }));
      adv.append(advSum, advBody);
      body.appendChild(adv);
    }

    if (id === 'diffusionReverb') {
      const modeRow = document.createElement('div');
      modeRow.className = 'm3-select-row';
      const modeLabel = document.createElement('label');
      modeLabel.className = 'control-label';
      modeLabel.htmlFor = 'ctrl-rev-mode';
      modeLabel.textContent = 'Caráter do Espaço';
      const modeSel = document.createElement('select');
      modeSel.id = 'ctrl-rev-mode';
      [
        ['cloud', 'Cloud (Atmosférico)'],
        ['glass', 'Glass (Brilhante)'],
        ['darkSpace', 'Dark Space (Profundo)'],
        ['harmonicSpace', 'Harmonic Space (Coerente)'],
      ].forEach(([val, text]) => {
        const opt = document.createElement('option');
        opt.value = val;
        opt.textContent = text;
        opt.selected = mod.mode === val;
        modeSel.appendChild(opt);
      });
      modeSel.addEventListener('change', () => emit('mode', modeSel.value));
      modeRow.append(modeLabel, modeSel);
      body.appendChild(modeRow);

      const actionRow = document.createElement('div');
      actionRow.className = 'control-btn-row';
      const frzBtn = document.createElement('button');
      frzBtn.type = 'button';
      frzBtn.dataset.role = 'rev-freeze-btn';
      frzBtn.className = `btn btn-xs ${mod.freeze ? 'is-accent-active' : 'btn-ghost'}`;
      frzBtn.setAttribute('aria-pressed', String(Boolean(mod.freeze)));
      frzBtn.textContent = mod.freeze ? 'Freeze: On' : 'Freeze: Off';
      frzBtn.addEventListener('click', () => emit('freeze', !this.state.modules.diffusionReverb.freeze));
      const clrBtn = document.createElement('button');
      clrBtn.type = 'button';
      clrBtn.className = 'btn btn-xs btn-ghost';
      clrBtn.textContent = 'Clear Tail';
      clrBtn.addEventListener('click', () => { if (this.callbacks.onDiffusionReverbClear) this.callbacks.onDiffusionReverbClear(); });
      actionRow.append(frzBtn, clrBtn);
      body.appendChild(actionRow);

      body.appendChild(this.createSliderControl({ id: 'ctrl-rev-mix', label: 'Mix', min: 0, max: 1, step: 0.01, value: mod.mix, format: (v) => `${Math.round(v * 100)}%`, onInput: (v) => emit('mix', v) }));
      body.appendChild(this.createSliderControl({ id: 'ctrl-rev-decay', label: 'Decay (T60)', min: 0.15, max: 25, step: 0.1, value: mod.decay, format: (v) => `${v.toFixed(1)} s`, onInput: (v) => emit('decay', v) }));
      body.appendChild(this.createSliderControl({ id: 'ctrl-rev-size', label: 'Size', min: 0, max: 1, step: 0.01, value: mod.size, format: (v) => `${Math.round(v * 100)}%`, onInput: (v) => emit('size', v) }));
      body.appendChild(this.createSliderControl({ id: 'ctrl-rev-density', label: 'Density', min: 0, max: 1, step: 0.01, value: mod.density, format: (v) => `${Math.round(v * 100)}%`, onInput: (v) => emit('density', v) }));
      body.appendChild(this.createSliderControl({ id: 'ctrl-rev-diff', label: 'Diffusion', min: 0, max: 1, step: 0.01, value: mod.diffusion, format: (v) => `${Math.round(v * 100)}%`, onInput: (v) => emit('diffusion', v) }));
      body.appendChild(this.createSliderControl({ id: 'ctrl-rev-damp', label: 'Damping (HF)', min: 0, max: 1, step: 0.01, value: mod.damping, format: (v) => `${Math.round(v * 100)}%`, onInput: (v) => emit('damping', v) }));

      const adv = document.createElement('details');
      adv.className = 'm3-advanced';
      const advSum = document.createElement('summary');
      advSum.textContent = 'Espacialidade, Pre-delay & Arquitetura';
      const advBody = document.createElement('div');
      advBody.className = 'm3-advanced-body';
      advBody.appendChild(this.createSliderControl({ id: 'ctrl-rev-width', label: 'Width', min: 0, max: 1, step: 0.01, value: mod.width, format: (v) => `${Math.round(v * 100)}%`, onInput: (v) => emit('width', v) }));
      advBody.appendChild(this.createSliderControl({ id: 'ctrl-rev-attack', label: 'Attack', min: 0, max: 1, step: 0.01, value: mod.attack, format: (v) => `${Math.round(v * 100)}%`, onInput: (v) => emit('attack', v) }));
      advBody.appendChild(this.createSliderControl({ id: 'ctrl-rev-predelay', label: 'Pre-delay', min: 0, max: 0.15, step: 0.005, value: mod.preDelay, format: (v) => `${Math.round(v * 1000)} ms`, onInput: (v) => emit('preDelay', v) }));
      advBody.appendChild(this.createSliderControl({ id: 'ctrl-rev-mod', label: 'Modulation', min: 0, max: 1, step: 0.01, value: mod.modulation, format: (v) => `${Math.round(v * 100)}%`, onInput: (v) => emit('modulation', v) }));
      const archRow = document.createElement('div');
      archRow.className = 'm3-select-row';
      const archLabel = document.createElement('label');
      archLabel.className = 'control-label';
      archLabel.htmlFor = 'ctrl-rev-arch';
      archLabel.textContent = 'Arquitetura FDN';
      const archSel = document.createElement('select');
      archSel.id = 'ctrl-rev-arch';
      [['multiLayer', 'Multi-Layer (Coprime Delays)'], ['compact', 'Compact (1-Frame O(K))']].forEach(([val, text]) => {
        const opt = document.createElement('option');
        opt.value = val;
        opt.textContent = text;
        opt.selected = mod.architecture === val;
        archSel.appendChild(opt);
      });
      archSel.addEventListener('change', () => emit('architecture', archSel.value));
      archRow.append(archLabel, archSel);
      advBody.appendChild(archRow);
      adv.append(advSum, advBody);
      body.appendChild(adv);
    }

    if (id === 'feedbackMatrix') {
      const modeRow = document.createElement('div');
      modeRow.className = 'm3-select-row';
      const modeLabel = document.createElement('label');
      modeLabel.className = 'control-label';
      modeLabel.htmlFor = 'ctrl-fbm-mode';
      modeLabel.textContent = 'Operador de Roteamento';
      const modeSel = document.createElement('select');
      modeSel.id = 'ctrl-fbm-mode';
      [
        ['upward', 'Upward (Ascendente)'],
        ['downward', 'Downward (Sub-harmônico)'],
        ['octaveCascade', 'Octave Cascade'],
        ['harmonicCascade', 'Harmonic Cascade'],
        ['mirror', 'Mirror (Espelhado)'],
        ['cyclic', 'Cyclic (Órbita 16 Bandas)'],
        ['diffuse', 'Diffuse (Vizinhança)'],
      ].forEach(([val, text]) => {
        const opt = document.createElement('option');
        opt.value = val;
        opt.textContent = text;
        opt.selected = mod.mode === val;
        modeSel.appendChild(opt);
      });
      modeSel.addEventListener('change', () => emit('mode', modeSel.value));
      modeRow.append(modeLabel, modeSel);
      body.appendChild(modeRow);

      body.appendChild(this.createSliderControl({ id: 'ctrl-fbm-mix', label: 'Mix', min: 0, max: 1, step: 0.01, value: mod.mix, format: (v) => `${Math.round(v * 100)}%`, onInput: (v) => emit('mix', v) }));
      body.appendChild(this.createSliderControl({ id: 'ctrl-fbm-fb', label: 'Feedback', min: 0, max: 0.96, step: 0.01, value: mod.feedback, format: (v) => `${Math.round(v * 100)}%`, onInput: (v) => emit('feedback', v) }));
      body.appendChild(this.createSliderControl({ id: 'ctrl-fbm-tr', label: 'Transfer', min: 0, max: 1, step: 0.01, value: mod.transfer, format: (v) => `${Math.round(v * 100)}%`, onInput: (v) => emit('transfer', v) }));
      body.appendChild(this.createSliderControl({ id: 'ctrl-fbm-int', label: 'Interval', min: -24, max: 24, step: 1, value: mod.interval, format: (v) => `${v >= 0 ? '+' : ''}${Math.round(v)} st`, onInput: (v) => emit('interval', Math.round(v)) }));

      const clrRow = document.createElement('div');
      clrRow.className = 'control-btn-row';
      const clrBtn = document.createElement('button');
      clrBtn.type = 'button';
      clrBtn.className = 'btn btn-xs btn-ghost';
      clrBtn.textContent = 'Clear Matrix';
      clrBtn.addEventListener('click', () => { if (this.callbacks.onFeedbackMatrixClear) this.callbacks.onFeedbackMatrixClear(); });
      clrRow.appendChild(clrBtn);
      body.appendChild(clrRow);

      const adv = document.createElement('details');
      adv.className = 'm3-advanced';
      const advSum = document.createElement('summary');
      advSum.textContent = 'Mirror, Damping, Energia & Fase';
      const advBody = document.createElement('div');
      advBody.className = 'm3-advanced-body';
      advBody.appendChild(this.createSliderControl({ id: 'ctrl-fbm-center', label: 'Center (Mirror)', min: 100, max: 8000, step: 20, value: mod.center, format: (v) => `${Math.round(v)} Hz`, onInput: (v) => emit('center', v) }));
      advBody.appendChild(this.createSliderControl({ id: 'ctrl-fbm-diff', label: 'Diffusion', min: 0, max: 1, step: 0.01, value: mod.diffusion, format: (v) => `${Math.round(v * 100)}%`, onInput: (v) => emit('diffusion', v) }));
      advBody.appendChild(this.createSliderControl({ id: 'ctrl-fbm-damp', label: 'Damping (HF)', min: 0, max: 1, step: 0.01, value: mod.damping, format: (v) => `${Math.round(v * 100)}%`, onInput: (v) => emit('damping', v) }));
      advBody.appendChild(this.createSliderControl({ id: 'ctrl-fbm-exc', label: 'Excitation', min: 0, max: 2, step: 0.02, value: mod.excitation, format: (v) => `${v.toFixed(2)}x`, onInput: (v) => emit('excitation', v) }));
      advBody.appendChild(this.createSliderControl({ id: 'ctrl-fbm-maxe', label: 'Max Energy', min: 0.2, max: 4, step: 0.05, value: mod.maxEnergy, format: (v) => `${v.toFixed(2)}`, onInput: (v) => emit('maxEnergy', v) }));

      const phRow = document.createElement('div');
      phRow.className = 'm3-select-row';
      const phLabel = document.createElement('label');
      phLabel.className = 'control-label';
      phLabel.htmlFor = 'ctrl-fbm-phase';
      phLabel.textContent = 'Política de Fase';
      const phSel = document.createElement('select');
      phSel.id = 'ctrl-fbm-phase';
      [['propagate', 'Propagate (Coerente)'], ['preserve', 'Preserve Input'], ['diffuse', 'Diffuse']].forEach(([val, text]) => {
        const opt = document.createElement('option');
        opt.value = val;
        opt.textContent = text;
        opt.selected = mod.phaseMode === val;
        phSel.appendChild(opt);
      });
      phSel.addEventListener('change', () => emit('phaseMode', phSel.value));
      phRow.append(phLabel, phSel);
      advBody.appendChild(phRow);

      const memRow = document.createElement('div');
      memRow.className = 'm3-select-row';
      const memLabel = document.createElement('label');
      memLabel.className = 'control-label';
      memLabel.htmlFor = 'ctrl-fbm-mem';
      memLabel.textContent = 'Memory Mask';
      const memSel = document.createElement('select');
      memSel.id = 'ctrl-fbm-mem';
      ['none', 'M1', 'M2', 'M3', 'M4', 'M5', 'M6', 'M7', 'M8'].forEach((slotId) => {
        const opt = document.createElement('option');
        opt.value = slotId;
        opt.textContent = slotId === 'none' ? 'Off (Uniforme)' : slotId;
        opt.selected = mod.memorySlot === slotId;
        memSel.appendChild(opt);
      });
      memSel.addEventListener('change', () => emit('memorySlot', memSel.value));
      memRow.append(memLabel, memSel);
      advBody.appendChild(memRow);

      adv.append(advSum, advBody);
      body.appendChild(adv);
    } else if (id === 'granulator') {
      this._buildGranulatorControls(mod, body, emit);
    } else if (id === 'looper') {
      this._buildLooperControls(mod, body, emit);
    } else if (id === 'smear') {
      this._buildSmearControls(mod, body, emit);
    } else if (id === 'scrambler') {
      this._buildScramblerControls(mod, body, emit);
    } else if (id === 'harmonizer') {
      this._buildHarmonizerControls(mod, body, emit);
    }
  }

  _makeSelectRow(id, labelText, options, currentVal, onChange) {
    const row = document.createElement('div');
    row.className = 'm3-select-row';
    const label = document.createElement('label');
    label.className = 'control-label';
    label.htmlFor = id;
    label.textContent = labelText;
    const sel = document.createElement('select');
    sel.id = id;
    for (let i = 0; i < options.length; i++) {
      const [val, text] = options[i];
      const opt = document.createElement('option');
      opt.value = val;
      opt.textContent = text;
      opt.selected = String(currentVal) === String(val);
      sel.appendChild(opt);
    }
    sel.addEventListener('change', () => onChange(sel.value));
    row.append(label, sel);
    return row;
  }

  _buildGranulatorControls(mod, body, emit) {
    const badge = document.createElement('div');
    badge.className = 'm7-status-strip';
    badge.dataset.role = 'gran-live-badge';
    badge.textContent = mod.bypass ? 'Timeline em standby (Bypass)' : 'Timeline ativo';
    body.appendChild(badge);

    body.appendChild(
      this._makeSelectRow(
        'ctrl-gran-source',
        'Fonte Timeline',
        [
          ['moduleInput', 'Entrada do Módulo (Pipeline)'],
          ['inputA', 'Entrada A (Original)'],
          ['inputB', 'Sidechain B'],
          ['loopOut', 'Spectral Looper (loopOut)'],
        ],
        mod.source,
        (v) => emit('source', v)
      )
    );
    body.appendChild(
      this._makeSelectRow(
        'ctrl-gran-profile',
        'Capacidade Timeline',
        [
          ['compact', 'Compact (0.5s Mono, 4v)'],
          ['standard', 'Standard (2.0s Stereo, 6v)'],
          ['extended', 'Extended (4.0s Stereo, 8v)'],
        ],
        mod.capacityProfile,
        (v) => emit('capacityProfile', v)
      )
    );

    body.appendChild(this.createSliderControl({ id: 'ctrl-gran-mix', label: 'Mix', min: 0, max: 1, step: 0.01, value: mod.mix, format: (v) => `${Math.round(v * 100)}%`, onInput: (v) => emit('mix', v) }));
    body.appendChild(this.createSliderControl({ id: 'ctrl-gran-size', label: 'Grain Size', min: 20, max: 500, step: 5, value: mod.grainSizeMs, format: (v) => `${Math.round(v)} ms`, onInput: (v) => emit('grainSizeMs', v) }));
    body.appendChild(this.createSliderControl({ id: 'ctrl-gran-dens', label: 'Density', min: 0.5, max: 30, step: 0.25, value: mod.density, format: (v) => `${v.toFixed(1)} g/s`, onInput: (v) => emit('density', v) }));
    body.appendChild(this.createSliderControl({ id: 'ctrl-gran-pos', label: 'Position (Idade)', min: 0, max: 1, step: 0.01, value: mod.position, format: (v) => `${Math.round(v * 100)}%`, onInput: (v) => emit('position', v) }));
    body.appendChild(this.createSliderControl({ id: 'ctrl-gran-pitch', label: 'Pitch Shift', min: -24, max: 24, step: 0.25, value: mod.pitchSemitones, format: (v) => `${v >= 0 ? '+' : ''}${v.toFixed(2)} st`, onInput: (v) => emit('pitchSemitones', v) }));
    body.appendChild(this.createSliderControl({ id: 'ctrl-gran-rate', label: 'Playback Rate', min: 0.25, max: 4, step: 0.05, value: mod.rate, format: (v) => `${v.toFixed(2)}x`, onInput: (v) => emit('rate', v) }));

    const btnRow = document.createElement('div');
    btnRow.className = 'control-btn-row';
    const spawnBtn = document.createElement('button');
    spawnBtn.type = 'button';
    spawnBtn.className = 'btn btn-xs btn-ghost';
    spawnBtn.textContent = 'Spawn Grain';
    spawnBtn.addEventListener('click', () => { if (this.callbacks.onGranulatorSpawn) this.callbacks.onGranulatorSpawn(); });

    const holdBtn = document.createElement('button');
    holdBtn.type = 'button';
    holdBtn.className = `btn btn-xs btn-ghost${mod.holdHistory ? ' is-accent-active' : ''}`;
    holdBtn.dataset.role = 'gran-hold-btn';
    holdBtn.setAttribute('aria-pressed', String(Boolean(mod.holdHistory)));
    holdBtn.textContent = mod.holdHistory ? 'Hold: Travado' : 'Hold History';
    holdBtn.addEventListener('click', () => emit('holdHistory', !this.state.modules.granulator.holdHistory));

    const clrBtn = document.createElement('button');
    clrBtn.type = 'button';
    clrBtn.className = 'btn btn-xs btn-ghost';
    clrBtn.textContent = 'Clear';
    clrBtn.addEventListener('click', () => { if (this.callbacks.onGranulatorClear) this.callbacks.onGranulatorClear(); });

    btnRow.append(spawnBtn, holdBtn, clrBtn);
    body.appendChild(btnRow);

    const adv = document.createElement('details');
    adv.className = 'm3-advanced';
    const advSum = document.createElement('summary');
    advSum.textContent = 'Envoltória, Fase, Bandas & Jitter';
    const advBody = document.createElement('div');
    advBody.className = 'm3-advanced-body';

    advBody.appendChild(
      this._makeSelectRow(
        'ctrl-gran-env',
        'Envoltória',
        [
          ['hann', 'Hann'],
          ['triangle', 'Triangle'],
          ['trapezoid', 'Trapezoid'],
          ['exp', 'Exp Attack'],
          ['revExp', 'Rev Exp Decay'],
          ['gaussian', 'Gaussian'],
        ],
        mod.envelope,
        (v) => emit('envelope', v)
      )
    );
    advBody.appendChild(
      this._makeSelectRow(
        'ctrl-gran-phase',
        'Política de Fase',
        [
          ['propagate', 'Propagate (ω Coerente)'],
          ['source', 'Source Lock'],
          ['diffuse', 'Diffuse (Textura)'],
        ],
        mod.phaseMode,
        (v) => emit('phaseMode', v)
      )
    );
    advBody.appendChild(
      this._makeSelectRow(
        'ctrl-gran-band',
        'Band Mode',
        [
          ['full', 'Full Spectrum'],
          ['band', 'Sub-banda [fMin..fMax]'],
          ['randomBand', 'Banda Aleatória/Grão'],
        ],
        mod.bandMode,
        (v) => emit('bandMode', v)
      )
    );
    advBody.appendChild(
      this._makeSelectRow(
        'ctrl-gran-sync',
        'Sync Transport',
        [
          ['free', 'Free (Density)'],
          ['sync', 'Tempo Sync'],
        ],
        mod.syncMode,
        (v) => emit('syncMode', v)
      )
    );
    advBody.appendChild(
      this._makeSelectRow(
        'ctrl-gran-sdiv',
        'Divisão Rítmica',
        MUSICAL_DIVISIONS.map((d) => [d, d]),
        mod.syncDivision,
        (v) => emit('syncDivision', v)
      )
    );
    advBody.appendChild(this.createSliderControl({ id: 'ctrl-gran-pjitter', label: 'Pos Jitter', min: 0, max: 1, step: 0.01, value: mod.positionJitter, format: (v) => `${Math.round(v * 100)}%`, onInput: (v) => emit('positionJitter', v) }));
    advBody.appendChild(this.createSliderControl({ id: 'ctrl-gran-pjit', label: 'Pitch Jitter', min: 0, max: 12, step: 0.25, value: mod.pitchJitter, format: (v) => `±${v.toFixed(2)} st`, onInput: (v) => emit('pitchJitter', v) }));
    advBody.appendChild(this.createSliderControl({ id: 'ctrl-gran-revprob', label: 'Reverse Prob', min: 0, max: 1, step: 0.01, value: mod.reverseProb, format: (v) => `${Math.round(v * 100)}%`, onInput: (v) => emit('reverseProb', v) }));
    advBody.appendChild(this.createSliderControl({ id: 'ctrl-gran-fmin', label: 'Freq Min', min: 40, max: 8000, step: 10, value: mod.freqMin, format: (v) => `${Math.round(v)} Hz`, onInput: (v) => emit('freqMin', v) }));
    advBody.appendChild(this.createSliderControl({ id: 'ctrl-gran-fmax', label: 'Freq Max', min: 200, max: 20000, step: 50, value: mod.freqMax, format: (v) => `${Math.round(v)} Hz`, onInput: (v) => emit('freqMax', v) }));
    advBody.appendChild(this.createSliderControl({ id: 'ctrl-gran-spread', label: 'Stereo Spread', min: 0, max: 1, step: 0.01, value: mod.spread, format: (v) => `${Math.round(v * 100)}%`, onInput: (v) => emit('spread', v) }));
    advBody.appendChild(this.createSliderControl({ id: 'ctrl-gran-gain', label: 'Grain Gain', min: 0.1, max: 2, step: 0.05, value: mod.grainGain, format: (v) => `${v.toFixed(2)}x`, onInput: (v) => emit('grainGain', v) }));
    adv.append(advSum, advBody);
    body.appendChild(adv);
  }

  _buildLooperControls(mod, body, emit) {
    const badge = document.createElement('div');
    badge.className = 'm7-status-strip';
    badge.dataset.role = 'looper-state-badge';
    badge.textContent = 'EMPTY · 0f';
    body.appendChild(badge);

    const progWrap = document.createElement('div');
    progWrap.className = 'm7-looper-progress';
    const progFill = document.createElement('div');
    progFill.className = 'm7-looper-fill';
    progFill.dataset.role = 'looper-progress-fill';
    progWrap.appendChild(progFill);
    body.appendChild(progWrap);

    const warn = document.createElement('div');
    warn.className = 'm7-warning-badge';
    warn.dataset.role = 'looper-cap-warn';
    warn.hidden = true;
    body.appendChild(warn);

    const cmdRow = document.createElement('div');
    cmdRow.className = 'control-btn-row';
    const sendCmd = (action) => {
      if (this.callbacks.onLooperCommand) this.callbacks.onLooperCommand(action);
    };
    const cmds = [
      ['REC', () => sendCmd('record')],
      ['PLAY', () => sendCmd('play')],
      ['STOP', () => sendCmd('stop')],
      ['OVD', () => sendCmd('overdub')],
      ['CLR', () => sendCmd('clear')],
      ['→ M1', () => { if (this.callbacks.onLooperCaptureMemory) this.callbacks.onLooperCaptureMemory('M1'); }],
    ];
    for (const [label, fn] of cmds) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-xs btn-ghost';
      btn.textContent = label;
      btn.addEventListener('click', fn);
      cmdRow.appendChild(btn);
    }
    body.appendChild(cmdRow);

    body.appendChild(this.createSliderControl({ id: 'ctrl-loop-mix', label: 'Mix', min: 0, max: 1, step: 0.01, value: mod.mix, format: (v) => `${Math.round(v * 100)}%`, onInput: (v) => emit('mix', v) }));
    body.appendChild(this.createSliderControl({ id: 'ctrl-loop-speed', label: 'Speed', min: 0.25, max: 2, step: 0.05, value: mod.speed, format: (v) => `${v.toFixed(2)}x`, onInput: (v) => emit('speed', v) }));
    body.appendChild(
      this._makeSelectRow(
        'ctrl-loop-dir',
        'Direção',
        [
          ['forward', 'Forward (Frente)'],
          ['reverse', 'Reverse (Reverso)'],
          ['pingPong', 'Ping-Pong'],
        ],
        mod.direction,
        (v) => emit('direction', v)
      )
    );
    body.appendChild(
      this._makeSelectRow(
        'ctrl-loop-lenmode',
        'Modo Duração',
        [
          ['free', 'Free (Manual)'],
          ['fixedSec', 'Segundos Fixos'],
          ['musical', 'Musical (BPM)'],
        ],
        mod.lengthMode,
        (v) => emit('lengthMode', v)
      )
    );
    body.appendChild(this.createSliderControl({ id: 'ctrl-loop-fixed', label: 'Duração Fixa', min: 0.25, max: 8, step: 0.05, value: mod.fixedLengthSec, format: (v) => `${v.toFixed(2)} s`, onInput: (v) => emit('fixedLengthSec', v) }));
    body.appendChild(
      this._makeSelectRow(
        'ctrl-loop-muslen',
        'Duração Musical',
        [
          ['1beat', '1 Beat'],
          ['2beats', '2 Beats'],
          ['1bar', '1 Compasso'],
          ['2bars', '2 Compassos'],
          ['4bars', '4 Compassos'],
        ],
        mod.musicalLength,
        (v) => emit('musicalLength', v)
      )
    );
    body.appendChild(
      this._makeSelectRow(
        'ctrl-loop-quantize',
        'Quantização',
        [
          ['immediate', 'Imediato'],
          ['subdivision', 'Subdivisão'],
          ['beat', 'Beat'],
          ['bar', 'Compasso (Bar)'],
        ],
        mod.quantize,
        (v) => emit('quantize', v)
      )
    );

    const adv = document.createElement('details');
    adv.className = 'm3-advanced';
    const advSum = document.createElement('summary');
    advSum.textContent = 'Duração, Overdub, Seam & Timeline';
    const advBody = document.createElement('div');
    advBody.className = 'm3-advanced-body';

    advBody.appendChild(
      this._makeSelectRow(
        'ctrl-loop-profile',
        'Capacidade Timeline',
        [
          ['compact', 'Compact (2s Mono)'],
          ['standard', 'Standard (4s Stereo)'],
          ['extended', 'Extended (8s Stereo)'],
        ],
        mod.capacityProfile,
        (v) => emit('capacityProfile', v)
      )
    );
    advBody.appendChild(
      this._makeSelectRow(
        'ctrl-loop-overdubmode',
        'Modo Overdub',
        [
          ['replace', 'Replace + Feedback'],
          ['magMix', 'Magnitude Blend'],
          ['energy', 'Energy (RMS Preserving)'],
          ['complex', 'Complex Summing'],
          ['max', 'Peak Max Hold'],
        ],
        mod.overdubMode,
        (v) => emit('overdubMode', v)
      )
    );
    advBody.appendChild(this.createSliderControl({ id: 'ctrl-loop-ogain', label: 'Overdub Gain', min: 0, max: 1, step: 0.01, value: mod.overdubGain, format: (v) => `${Math.round(v * 100)}%`, onInput: (v) => emit('overdubGain', v) }));
    advBody.appendChild(this.createSliderControl({ id: 'ctrl-loop-fb', label: 'Feedback', min: 0, max: 0.98, step: 0.01, value: mod.feedback, format: (v) => `${Math.round(v * 100)}%`, onInput: (v) => emit('feedback', v) }));
    advBody.appendChild(this.createSliderControl({ id: 'ctrl-loop-seam', label: 'Seam Crossfade', min: 0, max: 100, step: 1, value: mod.seamMs, format: (v) => `${Math.round(v)} ms`, onInput: (v) => emit('seamMs', v) }));
    advBody.appendChild(this.createSliderControl({ id: 'ctrl-loop-start', label: 'Loop Start', min: 0, max: 0.9, step: 0.01, value: mod.loopStart, format: (v) => `${Math.round(v * 100)}%`, onInput: (v) => emit('loopStart', v) }));
    advBody.appendChild(this.createSliderControl({ id: 'ctrl-loop-end', label: 'Loop End', min: 0.1, max: 1, step: 0.01, value: mod.loopEnd, format: (v) => `${Math.round(v * 100)}%`, onInput: (v) => emit('loopEnd', v) }));
    adv.append(advSum, advBody);
    body.appendChild(adv);
  }

  _buildSmearControls(mod, body, emit) {
    body.appendChild(this.createSliderControl({ id: 'ctrl-smear-amount', label: 'Smear Amount', min: 0, max: 1, step: 0.01, value: mod.amount, format: (v) => `${Math.round(v * 100)}%`, onInput: (v) => emit('amount', v) }));
    body.appendChild(this.createSliderControl({ id: 'ctrl-smear-fwidth', label: 'Freq Width', min: 0, max: 2, step: 0.02, value: mod.freqWidth, format: (v) => `${v.toFixed(2)} oct`, onInput: (v) => emit('freqWidth', v) }));
    body.appendChild(this.createSliderControl({ id: 'ctrl-smear-twidth', label: 'Time Width', min: 0, max: 1, step: 0.01, value: mod.timeWidth, format: (v) => `${Math.round(v * 100)}%`, onInput: (v) => emit('timeWidth', v) }));
    body.appendChild(
      this._makeSelectRow(
        'ctrl-smear-dir',
        'Direção Espectral',
        [
          ['symmetric', 'Simétrico'],
          ['upward', 'Ascendente (Upward)'],
          ['downward', 'Descendente (Downward)'],
          ['harmonic', 'Harmônico (2×/3×/0.5×)'],
        ],
        mod.direction,
        (v) => emit('direction', v)
      )
    );
    body.appendChild(
      this._makeSelectRow(
        'ctrl-smear-kernel',
        'Kernel O(K)',
        [
          ['box', 'Box (Prefix-Sum)'],
          ['triangle', 'Triangle (2-Pass)'],
          ['gaussian', 'Gaussian (IIR)'],
        ],
        mod.kernel,
        (v) => emit('kernel', v)
      )
    );
    body.appendChild(this.createSliderControl({ id: 'ctrl-smear-tprot', label: 'Transient Prot', min: 0, max: 1, step: 0.01, value: mod.transientProtection, format: (v) => `${Math.round(v * 100)}%`, onInput: (v) => emit('transientProtection', v) }));
    body.appendChild(this.createSliderControl({ id: 'ctrl-smear-mix', label: 'Mix', min: 0, max: 1, step: 0.01, value: mod.mix, format: (v) => `${Math.round(v * 100)}%`, onInput: (v) => emit('mix', v) }));

    const adv = document.createElement('details');
    adv.className = 'm3-advanced';
    const advSum = document.createElement('summary');
    advSum.textContent = 'Banda, Fase, Energia & Assimetria';
    const advBody = document.createElement('div');
    advBody.className = 'm3-advanced-body';
    advBody.appendChild(
      this._makeSelectRow(
        'ctrl-smear-phase',
        'Política de Fase',
        [
          ['coherentSpread', 'Coherent Spread'],
          ['preserve', 'Preserve Input'],
          ['diffuse', 'Diffuse'],
        ],
        mod.phaseMode,
        (v) => emit('phaseMode', v)
      )
    );
    advBody.appendChild(
      this._makeSelectRow(
        'ctrl-smear-energy',
        'Conservação',
        [
          ['energy', 'Energy (Parseval)'],
          ['magnitude', 'Magnitude'],
        ],
        mod.energyMode,
        (v) => emit('energyMode', v)
      )
    );
    advBody.appendChild(this.createSliderControl({ id: 'ctrl-smear-lwidth', label: 'Low Width', min: 0, max: 2, step: 0.05, value: mod.lowWidth, format: (v) => `${v.toFixed(2)}x`, onInput: (v) => emit('lowWidth', v) }));
    advBody.appendChild(this.createSliderControl({ id: 'ctrl-smear-hwidth', label: 'High Width', min: 0, max: 2, step: 0.05, value: mod.highWidth, format: (v) => `${v.toFixed(2)}x`, onInput: (v) => emit('highWidth', v) }));
    advBody.appendChild(this.createSliderControl({ id: 'ctrl-smear-fmin', label: 'Freq Min', min: 20, max: 8000, step: 10, value: mod.freqMin, format: (v) => `${Math.round(v)} Hz`, onInput: (v) => emit('freqMin', v) }));
    advBody.appendChild(this.createSliderControl({ id: 'ctrl-smear-fmax', label: 'Freq Max', min: 200, max: 20000, step: 50, value: mod.freqMax, format: (v) => `${Math.round(v)} Hz`, onInput: (v) => emit('freqMax', v) }));
    adv.append(advSum, advBody);
    body.appendChild(adv);
  }

  _buildScramblerControls(mod, body, emit) {
    const strip = document.createElement('div');
    strip.className = 'm7-perm-strip';
    strip.dataset.role = 'scrambler-perm-strip';
    for (let i = 0; i < 16; i++) {
      const bar = document.createElement('div');
      bar.className = 'm7-perm-bar';
      bar.style.height = `${Math.round(((i + 1) / 16) * 100)}%`;
      strip.appendChild(bar);
    }
    body.appendChild(strip);

    body.appendChild(
      this._makeSelectRow(
        'ctrl-scr-mode',
        'Modo de Permutação',
        [
          ['bandShuffle', 'Band Shuffle (Bijetivo)'],
          ['binShuffle', 'Bin Shuffle (Fino)'],
          ['blockReverse', 'Block Reverse (Inverter)'],
          ['pairSwap', 'Pair Swap (Troca Pares)'],
          ['rotate', 'Rotate (Cyclic)'],
          ['harmonicShuffle', 'Harmonic Shuffle'],
          ['kaleidoscope', 'Kaleidoscope'],
        ],
        mod.mode,
        (v) => emit('mode', v)
      )
    );
    body.appendChild(this.createSliderControl({ id: 'ctrl-scr-amount', label: 'Amount', min: 0, max: 1, step: 0.01, value: mod.amount, format: (v) => `${Math.round(v * 100)}%`, onInput: (v) => emit('amount', v) }));
    body.appendChild(this.createSliderControl({ id: 'ctrl-scr-gsize', label: 'Group Size', min: 1, max: 64, step: 1, value: mod.groupSize, format: (v) => `${Math.round(v)}`, onInput: (v) => emit('groupSize', Math.round(v)) }));
    body.appendChild(
      this._makeSelectRow(
        'ctrl-scr-grouping',
        'Agrupamento',
        [
          ['logBands', 'Log Bands (Musical)'],
          ['linearBins', 'Linear Bins'],
        ],
        mod.groupingMode,
        (v) => emit('groupingMode', v)
      )
    );
    body.appendChild(this.createSliderControl({ id: 'ctrl-scr-mix', label: 'Mix', min: 0, max: 1, step: 0.01, value: mod.mix, format: (v) => `${Math.round(v * 100)}%`, onInput: (v) => emit('mix', v) }));

    const reseedRow = document.createElement('div');
    reseedRow.className = 'control-btn-row';
    const reseedBtn = document.createElement('button');
    reseedBtn.type = 'button';
    reseedBtn.className = 'btn btn-xs btn-ghost';
    reseedBtn.textContent = 'Reseed Permutation';
    reseedBtn.addEventListener('click', () => { if (this.callbacks.onScramblerReseed) this.callbacks.onScramblerReseed(); });
    reseedRow.appendChild(reseedBtn);
    body.appendChild(reseedRow);

    const adv = document.createElement('details');
    adv.className = 'm3-advanced';
    const advSum = document.createElement('summary');
    advSum.textContent = 'Evolução Temporal, Banda & Fase';
    const advBody = document.createElement('div');
    advBody.className = 'm3-advanced-body';
    advBody.appendChild(
      this._makeSelectRow(
        'ctrl-scr-evol',
        'Evolução',
        [
          ['static', 'Static (Fixo)'],
          ['free', 'Free Rate (Hz)'],
          ['sync', 'Tempo Sync'],
          ['trigger', 'Trigger Only'],
        ],
        mod.evolution,
        (v) => emit('evolution', v)
      )
    );
    advBody.appendChild(this.createSliderControl({ id: 'ctrl-scr-rate', label: 'Evolution Rate', min: 0.05, max: 8, step: 0.05, value: mod.rate, format: (v) => `${v.toFixed(2)} Hz`, onInput: (v) => emit('rate', v) }));
    advBody.appendChild(
      this._makeSelectRow(
        'ctrl-scr-sdiv',
        'Sync Division',
        MUSICAL_DIVISIONS.map((d) => [d, d]),
        mod.syncDivision,
        (v) => emit('syncDivision', v)
      )
    );
    advBody.appendChild(this.createSliderControl({ id: 'ctrl-scr-trans', label: 'Transition', min: 0, max: 300, step: 5, value: mod.transitionMs, format: (v) => `${Math.round(v)} ms`, onInput: (v) => emit('transitionMs', v) }));
    advBody.appendChild(
      this._makeSelectRow(
        'ctrl-scr-phase',
        'Política de Fase',
        [
          ['propagate', 'Propagate (Coerente)'],
          ['transported', 'Transported Source'],
          ['destination', 'Preserve Destination'],
          ['diffuse', 'Diffuse'],
        ],
        mod.phaseMode,
        (v) => emit('phaseMode', v)
      )
    );
    advBody.appendChild(this.createSliderControl({ id: 'ctrl-scr-fmin', label: 'Freq Min', min: 20, max: 8000, step: 10, value: mod.freqMin, format: (v) => `${Math.round(v)} Hz`, onInput: (v) => emit('freqMin', v) }));
    advBody.appendChild(this.createSliderControl({ id: 'ctrl-scr-fmax', label: 'Freq Max', min: 200, max: 20000, step: 50, value: mod.freqMax, format: (v) => `${Math.round(v)} Hz`, onInput: (v) => emit('freqMax', v) }));
    adv.append(advSum, advBody);
    body.appendChild(adv);
  }

  _buildHarmonizerControls(mod, body, emit) {
    body.appendChild(
      this._makeSelectRow(
        'ctrl-harm-mode',
        'Modo',
        [
          ['fixed', 'Vozes Fixas (Semi/Fine)'],
          ['chordStack', 'Chord Stack (Preset)'],
        ],
        mod.mode,
        (v) => emit('mode', v)
      )
    );
    const chordRow = this._makeSelectRow(
      'ctrl-harm-chord',
      'Acorde',
      [
        ['octave', 'Octaves (+12/-12/+24)'],
        ['fifth', 'Fifth Power (+7/+12/-5)'],
        ['major', 'Major Triad'],
        ['minor', 'Minor Triad'],
        ['sus4', 'Sus4'],
        ['dom7', 'Dominant 7'],
        ['maj7', 'Major 7'],
        ['min7', 'Minor 7'],
      ],
      mod.chordPreset,
      (v) => emit('chordPreset', v)
    );
    chordRow.dataset.role = 'harm-chord-row';
    chordRow.style.display = mod.mode === 'chordStack' ? '' : 'none';
    body.appendChild(chordRow);

    const grid = document.createElement('div');
    grid.className = 'm7-voice-grid';
    for (let v = 1; v <= 4; v++) {
      const row = document.createElement('div');
      row.className = 'm7-voice-row';

      const cbLabel = document.createElement('label');
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.id = `ctrl-harm-v${v}-en`;
      cb.checked = Boolean(mod[`v${v}Enabled`]);
      cb.addEventListener('change', () => emit(`v${v}Enabled`, cb.checked));
      cbLabel.append(cb, ` V${v}`);

      const makeNum = (id, min, max, step, val, key, title) => {
        const inp = document.createElement('input');
        inp.type = 'number';
        inp.id = id;
        inp.min = String(min);
        inp.max = String(max);
        inp.step = String(step);
        inp.value = String(val);
        inp.title = title;
        inp.addEventListener('change', () => emit(key, Number(inp.value)));
        return inp;
      };

      row.append(
        cbLabel,
        makeNum(`ctrl-harm-v${v}-semi`, -24, 24, 1, mod[`v${v}Semitones`], `v${v}Semitones`, `Voz ${v} Semitons (-24..24)`),
        makeNum(`ctrl-harm-v${v}-fine`, -100, 100, 1, mod[`v${v}Fine`], `v${v}Fine`, `Voz ${v} Fine (cents)`),
        makeNum(`ctrl-harm-v${v}-gain`, 0, 1, 0.05, mod[`v${v}Gain`], `v${v}Gain`, `Voz ${v} Gain (0..1)`),
        makeNum(`ctrl-harm-v${v}-pan`, -1, 1, 0.05, mod[`v${v}Pan`], `v${v}Pan`, `Voz ${v} Pan (-1..1)`)
      );
      grid.appendChild(row);
    }
    body.appendChild(grid);

    body.appendChild(this.createSliderControl({ id: 'ctrl-harm-dry', label: 'Dry Level', min: 0, max: 2, step: 0.02, value: mod.dryLevel, format: (v) => `${Math.round(v * 100)}%`, onInput: (v) => emit('dryLevel', v) }));
    body.appendChild(this.createSliderControl({ id: 'ctrl-harm-mix', label: 'Mix', min: 0, max: 1, step: 0.01, value: mod.mix, format: (v) => `${Math.round(v * 100)}%`, onInput: (v) => emit('mix', v) }));

    const adv = document.createElement('details');
    adv.className = 'm3-advanced';
    const advSum = document.createElement('summary');
    advSum.textContent = 'Formantes, Phase Lock, Transientes & Glide';
    const advBody = document.createElement('div');
    advBody.className = 'm3-advanced-body';
    advBody.appendChild(
      this._makeSelectRow(
        'ctrl-harm-phaselock',
        'Phase Lock',
        [
          ['peak', 'Peak Locking (Claro)'],
          ['off', 'Off (Bin-by-bin)'],
        ],
        mod.phaseLock,
        (v) => emit('phaseLock', v)
      )
    );
    advBody.appendChild(
      this._makeSelectRow(
        'ctrl-harm-tmode',
        'Transientes',
        [
          ['dryBias', 'Dry Bias (Preservar Ataque)'],
          ['bypass', 'Bypass Wet em Ataque'],
          ['ignore', 'Ignore'],
        ],
        mod.transientMode,
        (v) => emit('transientMode', v)
      )
    );
    advBody.appendChild(this.createSliderControl({ id: 'ctrl-harm-tprot', label: 'Transient Prot', min: 0, max: 1, step: 0.01, value: mod.transientProtection, format: (v) => `${Math.round(v * 100)}%`, onInput: (v) => emit('transientProtection', v) }));
    advBody.appendChild(this.createSliderControl({ id: 'ctrl-harm-formant', label: 'Formant Pres.', min: 0, max: 1, step: 0.01, value: mod.formantPreserve, format: (v) => `${Math.round(v * 100)}%`, onInput: (v) => emit('formantPreserve', v) }));
    advBody.appendChild(this.createSliderControl({ id: 'ctrl-harm-glide', label: 'Pitch Glide', min: 0, max: 1000, step: 5, value: mod.glideMs, format: (v) => `${Math.round(v)} ms`, onInput: (v) => emit('glideMs', v) }));
    advBody.appendChild(
      this._makeSelectRow(
        'ctrl-harm-norm',
        'Normalização',
        [
          ['energy', 'Energy (RMS Constante)'],
          ['headroom', 'Headroom (Seguro)'],
          ['off', 'Off'],
        ],
        mod.normMode,
        (v) => emit('normMode', v)
      )
    );
    advBody.appendChild(
      this._makeSelectRow(
        'ctrl-harm-stereo',
        'Estéreo',
        [
          ['trueStereo', 'True Stereo (Pan Vozes)'],
          ['linked', 'Linked Analysis'],
        ],
        mod.stereoMode,
        (v) => emit('stereoMode', v)
      )
    );
    adv.append(advSum, advBody);
    body.appendChild(adv);
  }
}
