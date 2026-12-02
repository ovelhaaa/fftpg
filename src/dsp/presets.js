/**
 * Factory Presets (v2), Default State, Scale Metadata, Curve Helpers & JSON Import/Export Validator
 * Maintains full backwards compatibility with v1 (6-module) JSON presets.
 */

import { NUM_BANDS, clamp } from './core/math.js';
import {
  VALID_MODULE_IDS,
  QUANTIZER_SCALES as SCHEMA_QUANTIZER_SCALES,
  GLOBAL_PARAM_SPECS,
  MODULE_PARAM_SPECS,
  createDefaultState as createSchemaDefaultState,
  normalizeChainOrder,
  validateParamValue,
  cloneState as schemaCloneState,
} from './registry/parameter-schema.js';

export { NUM_BANDS };
export const MODULE_IDS = VALID_MODULE_IDS.slice();

export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

const SCALE_DISPLAY_NAMES = Object.freeze({
  minorPentatonic: 'Pentatônica Menor',
  majorPentatonic: 'Pentatônica Maior',
  naturalMinor: 'Menor Natural',
  major: 'Maior (Jônio)',
  dorian: 'Dórico',
  minor9: 'Acorde Menor 9 (m9)',
  wholeTone: 'Tons Inteiros',
  fifthOctave: 'Quintas + Oitavas',
});

export const QUANTIZER_SCALES = Object.keys(SCHEMA_QUANTIZER_SCALES).map((id) => ({
  id,
  name: SCALE_DISPLAY_NAMES[id] || id,
  intervals: SCHEMA_QUANTIZER_SCALES[id].slice(),
}));

export const MODULE_META = {
  filter: {
    id: 'filter',
    name: 'Filtro Espectral',
    shortName: 'Filtro EQ',
    accent: '#10b981',
    drawable: true,
    description: 'Máscara logarítmica de 64 bandas (+6 dB a -∞)',
  },
  quantizer: {
    id: 'quantizer',
    name: 'Spectral Quantizer',
    shortName: 'Quantizer',
    accent: '#2dd4bf',
    drawable: false,
    description: 'Peneira harmônica Gaussiana alinhada a escalas musicais',
  },
  blur: {
    id: 'blur',
    name: 'Blur & Freeze',
    shortName: 'Blur / Freeze',
    accent: '#38bdf8',
    drawable: false,
    description: 'Envelope follower por bin e congelamento de frame',
  },
  delay: {
    id: 'delay',
    name: 'Spectral Delay',
    shortName: 'Delay Espectral',
    accent: '#a78bfa',
    drawable: true,
    description: 'Buffer circular por bin com curva desenhável até 2s',
  },
  pitch: {
    id: 'pitch',
    name: 'Pitch & Freq Shifter',
    shortName: 'Pitch / Freq',
    accent: '#f59e0b',
    drawable: false,
    description: 'Phase Vocoder harmônico e deslocamento linear em Hz',
  },
  tracer: {
    id: 'tracer',
    name: 'Tracer (Top-N)',
    shortName: 'Tracer Top-N',
    accent: '#fb7185',
    drawable: false,
    description: 'Mantém apenas os N bins mais intensos ou residuais',
  },
  decimator: {
    id: 'decimator',
    name: 'Gate & Decimator',
    shortName: 'Decimator',
    accent: '#f43f5e',
    drawable: false,
    description: 'Gate dinâmico por bin, agrupamento e sample & hold de frames',
  },
  phase: {
    id: 'phase',
    name: 'Phase Mangler',
    shortName: 'Phase Mangler',
    accent: '#fb923c',
    drawable: false,
    description: 'Ruído de fase, quantização em passos de π/n e fase zero',
  },
  pan: {
    id: 'pan',
    name: 'Spectral Pan',
    shortName: 'Spectral Pan',
    accent: '#e879f9',
    drawable: true,
    description: 'Espacialização estéreo equal-power por banda (Curva, Alternar ou Drift)',
  },
  warp: {
    id: 'warp',
    name: 'Stretch & Warp',
    shortName: 'Stretch / Warp',
    accent: '#84cc16',
    drawable: false,
    description: 'Deformação não-linear de frequências (Stretch, Wave e Mirror)',
  },
  vocoder: {
    id: 'vocoder',
    name: 'Vocoder / Cross-Synth',
    shortName: 'Vocoder',
    accent: '#facc15',
    drawable: false,
    description: 'Vocoder de formantes com sibilância e síntese cruzada A × B',
  },
};

export function createFlatFilterCurve(db = 0) {
  return Array.from({ length: NUM_BANDS }, () => db);
}

export function createFlatDelayCurve(val = 0.25) {
  return Array.from({ length: NUM_BANDS }, () => val);
}

export function createFlatPanCurve(val = 0) {
  return Array.from({ length: NUM_BANDS }, () => val);
}

export function smoothCurve(arr, minVal, maxVal) {
  const out = new Array(arr.length);
  for (let i = 0; i < arr.length; i++) {
    const prev = i > 0 ? arr[i - 1] : arr[i];
    const curr = arr[i];
    const next = i < arr.length - 1 ? arr[i + 1] : arr[i];
    const v = 0.25 * prev + 0.5 * curr + 0.25 * next;
    out[i] = Math.max(minVal, Math.min(maxVal, Number(v.toFixed(3))));
  }
  return out;
}

export function invertFilterCurve(arr) {
  return arr.map((db) => {
    const inverted = -60 - db;
    return Math.max(-60, Math.min(6, Number(inverted.toFixed(2))));
  });
}

export function createDefaultState() {
  const base = createSchemaDefaultState({ typedArrays: false });
  return {
    version: 2,
    presetName: 'Neutro (Init)',
    global: base.global,
    chainOrder: base.chainOrder,
    modules: base.modules,
  };
}

function makeBellCurve(centerBand, width, peakDb, floorDb) {
  return Array.from({ length: NUM_BANDS }, (_, i) => {
    const d = (i - centerBand) / width;
    const val = floorDb + (peakDb - floorDb) * Math.exp(-0.5 * d * d);
    return Number(Math.max(-60, Math.min(6, val)).toFixed(2));
  });
}

function makeCombFilterCurve() {
  return Array.from({ length: NUM_BANDS }, (_, i) => {
    const wave = Math.sin((i / NUM_BANDS) * Math.PI * 10);
    const val = wave > 0 ? 2.5 * wave : -42 * Math.abs(wave);
    return Number(Math.max(-60, Math.min(6, val)).toFixed(2));
  });
}

function makeDispersiveDelayCurve() {
  return Array.from({ length: NUM_BANDS }, (_, i) => {
    const t = i / (NUM_BANDS - 1);
    const val = 0.04 + 0.86 * Math.pow(t, 1.85);
    return Number(Math.max(0, Math.min(1, val)).toFixed(3));
  });
}

function makeShimmerFilterCurve() {
  return Array.from({ length: NUM_BANDS }, (_, i) => {
    const t = i / (NUM_BANDS - 1);
    if (t < 0.14) return Number((-38 * (1 - t / 0.14)).toFixed(2));
    if (t > 0.72) return Number((3.5 * Math.sin(((t - 0.72) / 0.28) * Math.PI)).toFixed(2));
    return Number((-2 + 3 * Math.sin(t * Math.PI)).toFixed(2));
  });
}

function makeWarmPrismFilterCurve() {
  return Array.from({ length: NUM_BANDS }, (_, i) => {
    const t = i / (NUM_BANDS - 1);
    if (t < 0.1) return Number((-24 * (1 - t / 0.1)).toFixed(2));
    const contour = 2.0 * Math.sin(t * Math.PI) - 1.5 * Math.pow(Math.max(0, t - 0.82) / 0.18, 2);
    return Number(Math.max(-60, Math.min(6, contour)).toFixed(2));
  });
}

function makeFanPanCurve() {
  return Array.from({ length: NUM_BANDS }, (_, i) => {
    const t = i / (NUM_BANDS - 1);
    return Number((-0.9 + 1.8 * t).toFixed(3));
  });
}

function makeVocoderPresenceCurve() {
  return Array.from({ length: NUM_BANDS }, (_, i) => {
    const t = i / (NUM_BANDS - 1);
    // Gentle high-pass below ~80 Hz + +2.5 dB vocal presence lift around 2-4 kHz
    if (t < 0.12) return Number((-18 * (1 - t / 0.12)).toFixed(2));
    const d = (t - 0.68) / 0.16;
    const lift = 2.6 * Math.exp(-0.5 * d * d);
    return Number(Math.max(-60, Math.min(6, lift)).toFixed(2));
  });
}

function buildPresetState(presetName, overrides) {
  const base = createDefaultState();
  base.presetName = presetName;
  if (overrides.global) {
    Object.assign(base.global, overrides.global);
  }
  if (overrides.chainOrder) {
    const clean = overrides.chainOrder.filter((id) => MODULE_IDS.includes(id));
    for (const id of MODULE_IDS) {
      if (!clean.includes(id)) clean.push(id);
    }
    base.chainOrder = clean;
  }
  if (overrides.modules) {
    for (const id of Object.keys(overrides.modules)) {
      if (base.modules[id]) {
        Object.assign(base.modules[id], overrides.modules[id]);
      }
    }
  }
  return base;
}

export const FACTORY_PRESETS = [
  {
    id: 'shimmering-drone',
    name: 'Shimmering Drone',
    description: 'Pad espectral etéreo com +7 st, blur longo e dispersão suave',
    state: buildPresetState('Shimmering Drone', {
      global: {
        fftSize: 2048,
        overlap: 4,
        windowType: 'hann',
        dryWet: 0.85,
      },
      chainOrder: ['filter', 'pitch', 'blur', 'delay', 'tracer', 'phase', 'quantizer', 'decimator', 'pan'],
      modules: {
        filter: {
          bypass: false,
          curveDb: makeShimmerFilterCurve(),
        },
        blur: {
          bypass: false,
          attack: 0.65,
          release: 2.1,
          freeze: false,
          phaseMode: 'random',
        },
        delay: {
          bypass: false,
          curve: Array.from({ length: NUM_BANDS }, (_, i) =>
            Number((0.18 + 0.45 * (i / (NUM_BANDS - 1))).toFixed(3))
          ),
          feedback: 0.58,
          spread: 0.35,
          mix: 0.5,
        },
        pitch: {
          bypass: false,
          pitchSemitones: 7,
          freqShiftHz: 4,
          phaseLock: true,
        },
        tracer: {
          bypass: true,
          topN: 40,
          invert: false,
          contrast: 0.2,
        },
        phase: {
          bypass: false,
          jitter: 0.18,
          crush: 0,
          zeroPhase: false,
        },
      },
    }),
  },
  {
    id: 'dispersive-laser-delay',
    name: 'Dispersive Laser Delay',
    description: 'Atraso dispersivo por banda com fase zero e caudas metálicas sci-fi',
    state: buildPresetState('Dispersive Laser Delay', {
      global: {
        fftSize: 2048,
        overlap: 4,
        windowType: 'blackman',
        dryWet: 0.9,
      },
      chainOrder: ['delay', 'filter', 'phase', 'pitch', 'blur', 'tracer', 'quantizer', 'decimator', 'pan'],
      modules: {
        filter: {
          bypass: false,
          curveDb: makeCombFilterCurve(),
        },
        blur: {
          bypass: true,
          attack: 0.02,
          release: 0.25,
          freeze: false,
          phaseMode: 'propagate',
        },
        delay: {
          bypass: false,
          curve: makeDispersiveDelayCurve(),
          feedback: 0.72,
          spread: 0.65,
          mix: 0.8,
        },
        pitch: {
          bypass: false,
          pitchSemitones: 0,
          freqShiftHz: -65,
          phaseLock: false,
        },
        tracer: {
          bypass: true,
          topN: 32,
          invert: false,
          contrast: 0.0,
        },
        phase: {
          bypass: false,
          jitter: 0.0,
          crush: 0,
          zeroPhase: true,
        },
      },
    }),
  },
  {
    id: 'additive-ghost',
    name: 'Additive Ghost',
    description: 'Extrai apenas os 10 parciais mais fortes com realce de contraste e blur',
    state: buildPresetState('Additive Ghost', {
      global: {
        fftSize: 4096,
        overlap: 4,
        windowType: 'hann',
        dryWet: 1.0,
      },
      chainOrder: ['tracer', 'blur', 'filter', 'pitch', 'delay', 'phase', 'quantizer', 'decimator', 'pan'],
      modules: {
        filter: {
          bypass: false,
          curveDb: makeBellCurve(34, 14, 4, -22),
        },
        blur: {
          bypass: false,
          attack: 0.14,
          release: 0.95,
          freeze: false,
          phaseMode: 'propagate',
        },
        delay: {
          bypass: true,
          curve: createFlatDelayCurve(0.35),
          feedback: 0.4,
          spread: -0.4,
          mix: 0.45,
        },
        pitch: {
          bypass: true,
          pitchSemitones: 12,
          freqShiftHz: 0,
          phaseLock: true,
        },
        tracer: {
          bypass: false,
          topN: 10,
          invert: false,
          contrast: 0.55,
        },
        phase: {
          bypass: true,
          jitter: 0.0,
          crush: 0,
          zeroPhase: false,
        },
      },
    }),
  },
  {
    id: 'broken-codec-lofi',
    name: 'Broken Codec Lo-Fi',
    description: 'Janela retangular, phase crush π/2, jitter e resíduos invertidos',
    state: buildPresetState('Broken Codec Lo-Fi', {
      global: {
        fftSize: 1024,
        overlap: 2,
        windowType: 'rectangular',
        dryWet: 1.0,
      },
      chainOrder: ['tracer', 'phase', 'pitch', 'filter', 'delay', 'blur', 'quantizer', 'decimator', 'pan'],
      modules: {
        filter: {
          bypass: false,
          curveDb: Array.from({ length: NUM_BANDS }, (_, i) =>
            i < 10 || i > 52 ? -60 : 1.5
          ),
        },
        blur: {
          bypass: true,
          attack: 0.01,
          release: 0.12,
          freeze: false,
          phaseMode: 'random',
        },
        delay: {
          bypass: true,
          curve: createFlatDelayCurve(0.15),
          feedback: 0.35,
          spread: -0.5,
          mix: 0.4,
        },
        pitch: {
          bypass: false,
          pitchSemitones: -3,
          freqShiftHz: 38,
          phaseLock: false,
        },
        tracer: {
          bypass: false,
          topN: 18,
          invert: false,
          contrast: -0.55,
        },
        phase: {
          bypass: false,
          jitter: 0.42,
          crush: 2,
          zeroPhase: false,
        },
      },
    }),
  },
  {
    id: 'harmonic-noise-choir',
    name: 'Harmonic Noise Choir',
    description: 'Quantizer em Cm9 cirúrgico + Blur longo + Spectral Pan em órbita Drift (ótimo em Pink Noise)',
    state: buildPresetState('Harmonic Noise Choir', {
      global: {
        fftSize: 4096,
        overlap: 4,
        windowType: 'hann',
        dryWet: 1.0,
      },
      chainOrder: ['quantizer', 'blur', 'pan', 'filter', 'delay', 'pitch', 'tracer', 'decimator', 'phase'],
      modules: {
        filter: {
          bypass: false,
          curveDb: makeBellCurve(32, 20, 3.0, -18),
        },
        quantizer: {
          bypass: false,
          root: 0, // C
          scale: 'minor9',
          depth: 0.96,
          sharpness: 0.88,
        },
        blur: {
          bypass: false,
          attack: 0.45,
          release: 2.1,
          freeze: false,
          phaseMode: 'random',
        },
        pan: {
          bypass: false,
          mode: 'drift',
          width: 0.88,
          rate: 0.22,
          curvePan: makeFanPanCurve(),
        },
      },
    }),
  },
  {
    id: 'stereo-bin-prism',
    name: 'Stereo Bin Prism',
    description: 'Spectral Pan alternando bins pares/ímpares em 100% + Spectral Delay suave + Filtro',
    state: buildPresetState('Stereo Bin Prism', {
      global: {
        fftSize: 2048,
        overlap: 4,
        windowType: 'hann',
        dryWet: 0.92,
      },
      chainOrder: ['filter', 'delay', 'pan', 'quantizer', 'blur', 'pitch', 'tracer', 'decimator', 'phase'],
      modules: {
        filter: {
          bypass: false,
          curveDb: makeWarmPrismFilterCurve(),
        },
        delay: {
          bypass: false,
          curve: Array.from({ length: NUM_BANDS }, (_, i) =>
            Number((0.08 + 0.34 * (i / (NUM_BANDS - 1))).toFixed(3))
          ),
          feedback: 0.44,
          spread: 0.25,
          mix: 0.45,
        },
        pan: {
          bypass: false,
          mode: 'alternate',
          width: 1.0,
          rate: 0.25,
          curvePan: createFlatPanCurve(0),
        },
      },
    }),
  },
  {
    id: 'glitch-frame-crusher',
    name: 'Glitch Frame Crusher',
    description: 'Gate & Decimator com sample & hold rítmico, pixelização de bins e Phase Mangler',
    state: buildPresetState('Glitch Frame Crusher', {
      global: {
        fftSize: 1024,
        overlap: 4,
        windowType: 'hann',
        dryWet: 1.0,
      },
      chainOrder: ['decimator', 'phase', 'filter', 'quantizer', 'blur', 'delay', 'pitch', 'tracer', 'pan'],
      modules: {
        filter: {
          bypass: false,
          curveDb: createFlatFilterCurve(0),
        },
        decimator: {
          bypass: false,
          gateThresh: 0.25,
          gateSmooth: 0.18,
          binGroup: 6,
          frameHold: 8,
        },
        phase: {
          bypass: false,
          jitter: 0.28,
          crush: 3,
          zeroPhase: false,
        },
      },
    }),
  },
  {
    id: 'tubular-bell-stretch',
    name: 'Tubular Bell Stretch',
    description: 'Stretch inarmônico em 330 Hz + Blur suave e Delay dispersivo para sinos tubulares',
    state: buildPresetState('Tubular Bell Stretch', {
      global: {
        fftSize: 2048,
        overlap: 4,
        windowType: 'hann',
        dryWet: 0.92,
      },
      chainOrder: ['warp', 'blur', 'delay', 'filter', 'quantizer', 'pitch', 'tracer', 'decimator', 'phase', 'pan'],
      modules: {
        filter: {
          bypass: false,
          curveDb: makeWarmPrismFilterCurve(),
        },
        warp: {
          bypass: false,
          mode: 'stretch',
          amount: 0.42,
          pivotHz: 330,
          lfoRate: 0.12,
          mix: 0.85,
          phaseMode: 'vocoder',
        },
        blur: {
          bypass: false,
          attack: 0.08,
          release: 0.85,
          freeze: false,
          phaseMode: 'propagate',
        },
        delay: {
          bypass: false,
          curve: Array.from({ length: NUM_BANDS }, (_, i) =>
            Number((0.12 + 0.36 * (i / (NUM_BANDS - 1))).toFixed(3))
          ),
          feedback: 0.44,
          spread: 0.25,
          mix: 0.38,
        },
      },
    }),
  },
  {
    id: 'liquid-mirror-arp',
    name: 'Liquid Mirror Arp',
    description: 'Espelhamento harmônico líquido em 660 Hz com LFO + Spectral Pan suave',
    state: buildPresetState('Liquid Mirror Arp', {
      global: {
        fftSize: 2048,
        overlap: 4,
        windowType: 'hann',
        dryWet: 0.95,
      },
      chainOrder: ['warp', 'pan', 'filter', 'quantizer', 'blur', 'delay', 'pitch', 'tracer', 'decimator', 'phase'],
      modules: {
        filter: {
          bypass: false,
          curveDb: createFlatFilterCurve(0),
        },
        warp: {
          bypass: false,
          mode: 'mirror',
          amount: 0.85,
          pivotHz: 660,
          lfoRate: 0.18,
          mix: 0.70,
          phaseMode: 'vocoder',
        },
        pan: {
          bypass: false,
          mode: 'drift',
          width: 0.65,
          rate: 0.2,
          curvePan: makeFanPanCurve(),
        },
      },
    }),
  },
  {
    id: 'daft-colono-classic',
    name: 'Daft Colono Classic',
    description: 'Vocoder clássico de 24 bandas em baixa latência (~21 ms) + realce vocal (use Mic/Gerador A + Synth B)',
    state: buildPresetState('Daft Colono Classic', {
      global: {
        fftSize: 1024,
        overlap: 4,
        windowType: 'hann',
        dryWet: 1.0,
      },
      chainOrder: ['vocoder', 'filter', 'pan', 'quantizer', 'blur', 'delay', 'pitch', 'tracer', 'decimator', 'phase', 'warp'],
      modules: {
        vocoder: {
          bypass: false,
          mode: 'classic',
          routing: 'mainMod',
          bands: 24,
          formantShift: 0.0,
          release: 0.035,
          sibilance: 0.45,
          mix: 1.0,
        },
        filter: {
          bypass: false,
          curveDb: makeVocoderPresenceCurve(),
        },
      },
    }),
  },
  {
    id: 'robot-giant-formants',
    name: 'Robot Giant Formants',
    description: 'Vocoder 32 bandas com formantes graves (-5.5 st), Blur suave e Pan estéreo',
    state: buildPresetState('Robot Giant Formants', {
      global: {
        fftSize: 1024,
        overlap: 4,
        windowType: 'hann',
        dryWet: 1.0,
      },
      chainOrder: ['vocoder', 'blur', 'pan', 'filter', 'quantizer', 'delay', 'pitch', 'tracer', 'decimator', 'phase', 'warp'],
      modules: {
        vocoder: {
          bypass: false,
          mode: 'classic',
          routing: 'mainMod',
          bands: 32,
          formantShift: -5.5,
          release: 0.07,
          sibilance: 0.30,
          mix: 1.0,
        },
        blur: {
          bypass: false,
          attack: 0.04,
          release: 0.28,
          freeze: false,
          phaseMode: 'propagate',
        },
        pan: {
          bypass: false,
          mode: 'drift',
          width: 0.55,
          rate: 0.18,
          curvePan: makeFanPanCurve(),
        },
        filter: {
          bypass: false,
          curveDb: makeVocoderPresenceCurve(),
        },
      },
    }),
  },
  {
    id: 'phase-swap-hybrid',
    name: 'Phase Swap Hybrid',
    description: 'Troca de fase espectral híbrida (Sidechain B modulando fase sobre magnitude da trilha A)',
    state: buildPresetState('Phase Swap Hybrid', {
      global: {
        fftSize: 2048,
        overlap: 4,
        windowType: 'hann',
        dryWet: 1.0,
      },
      chainOrder: ['vocoder', 'filter', 'quantizer', 'blur', 'delay', 'pitch', 'tracer', 'decimator', 'phase', 'pan', 'warp'],
      modules: {
        vocoder: {
          bypass: false,
          mode: 'phaseSwap',
          routing: 'sidechainMod',
          bands: 24,
          formantShift: 0.0,
          release: 0.035,
          sibilance: 0.40,
          mix: 0.85,
        },
        filter: {
          bypass: false,
          curveDb: createFlatFilterCurve(0),
        },
      },
    }),
  },
];

export function cloneState(state) {
  const cloned = schemaCloneState(state);
  if (state && typeof state === 'object' && state.version !== undefined) {
    cloned.version = state.version;
  }
  return cloned;
}

export function serializePresetJson(state) {
  return JSON.stringify(state, null, 2);
}

/**
 * Normalizes and migrates a parsed preset object (v1 6-module, 9-module,
 * 10-module, or v2 11-module) against the consolidated parameter schema.
 */
export function migrateLegacyPresetState(parsed) {
  if (!parsed || typeof parsed !== 'object' || !parsed.modules || !parsed.global) {
    throw new Error('Formato incompatível: faltam blocos "global" ou "modules".');
  }

  const base = createDefaultState();

  base.presetName =
    typeof parsed.presetName === 'string' && parsed.presetName.trim()
      ? parsed.presetName.trim().slice(0, 64)
      : 'Preset Importado';

  // Global parameters validated against GLOBAL_PARAM_SPECS
  const g = parsed.global;
  const fftNum = Number(g.fftSize);
  if (GLOBAL_PARAM_SPECS.fftSize.values.includes(fftNum)) {
    base.global.fftSize = fftNum;
  }
  const ovNum = Number(g.overlap);
  if (GLOBAL_PARAM_SPECS.overlap.values.includes(ovNum)) {
    base.global.overlap = ovNum;
  }
  if (GLOBAL_PARAM_SPECS.windowType.values.includes(g.windowType)) {
    base.global.windowType = g.windowType;
  }
  const dwNum = Number(g.dryWet);
  if (Number.isFinite(dwNum)) {
    base.global.dryWet = clamp(dwNum, GLOBAL_PARAM_SPECS.dryWet.min, GLOBAL_PARAM_SPECS.dryWet.max);
  }

  // Backwards-compatible chainOrder: preserves existing order and appends missing IDs
  if (Array.isArray(parsed.chainOrder)) {
    base.chainOrder = normalizeChainOrder(parsed.chainOrder).chainOrder;
  }

  // Module parameters validated against MODULE_PARAM_SPECS
  for (let m = 0; m < VALID_MODULE_IDS.length; m++) {
    const modId = VALID_MODULE_IDS[m];
    const srcMod = parsed.modules[modId];
    if (!srcMod || typeof srcMod !== 'object') continue;

    const specs = MODULE_PARAM_SPECS[modId];
    const keys = Object.keys(specs);
    for (let k = 0; k < keys.length; k++) {
      const key = keys[k];
      if (!Object.prototype.hasOwnProperty.call(srcMod, key)) continue;
      const spec = specs[key];
      const raw = srcMod[key];

      if (spec.type === 'boolean') {
        base.modules[modId][key] = key === 'phaseLock' ? raw !== false : Boolean(raw);
      } else if (spec.type === 'enum') {
        const coerced = typeof spec.values[0] === 'number' ? Math.round(Number(raw)) : raw;
        const check = validateParamValue(modId, key, coerced);
        if (check.valid) {
          base.modules[modId][key] = check.value;
        }
      } else if (spec.type === 'int' || spec.type === 'number') {
        const num = Number(raw);
        if (!Number.isFinite(num)) continue;
        // Preserve legacy modulo-12 wrapping for quantizer.root
        const adjusted = modId === 'quantizer' && key === 'root' ? ((Math.round(num) % 12) + 12) % 12 : num;
        const check = validateParamValue(modId, key, adjusted);
        if (check.valid) {
          base.modules[modId][key] = check.value;
        }
      } else if (spec.type === 'array') {
        if (Array.isArray(raw) && raw.length === spec.length) {
          base.modules[modId][key] = raw.map((v) => {
            const num = Number(v);
            return clamp(Number.isFinite(num) ? num : spec.default, spec.min, spec.max);
          });
        }
      }
    }
  }

  return base;
}

/**
 * Validates and normalizes an imported JSON preset string.
 * Fully backwards-compatible with v1 (6-module) presets: fills missing v2 modules
 * in bypass: true and appends their IDs to the end of chainOrder.
 */
export function parseAndValidatePresetJson(jsonText) {
  if (typeof jsonText !== 'string' || !jsonText.trim()) {
    throw new Error('Arquivo JSON vazio.');
  }
  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error('JSON inválido: verifique a sintaxe do arquivo.');
  }
  return migrateLegacyPresetState(parsed);
}
