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
  math: {
    id: 'math',
    name: 'Spectral Math',
    shortName: 'Spectral Math',
    accent: '#38bdf8',
    drawable: false,
    description: 'Álgebra espectral A/B em magnitude e domínio complexo (máscaras, interseção, subtração, XOR)',
  },
  morph: {
    id: 'morph',
    name: 'Spectral Morph',
    shortName: 'Spectral Morph',
    accent: '#c084fc',
    drawable: false,
    description: 'Hibridização e interpolação espectral A → B (Linear, Log, Power, Complex, Envelope e Detail)',
  },
  contrast: {
    id: 'contrast',
    name: 'Spectral Contrast',
    shortName: 'Contrast',
    accent: '#f472b6',
    drawable: false,
    description: 'Expansão/compressão relativa entre picos e vales espectrais em torno do envelope local',
  },
  selectiveFreeze: {
    id: 'selectiveFreeze',
    name: 'Selective Freeze',
    shortName: 'Sel. Freeze',
    accent: '#06b6d4',
    drawable: false,
    description: 'Congelamento espectral seletivo (banda, picos, textura ou inverso) com fase coerente ou difusa',
  },
  bloom: {
    id: 'bloom',
    name: 'Infinite Bloom',
    shortName: 'Inf. Bloom',
    accent: '#14b8a6',
    drawable: false,
    description: 'Acumulação espectral O(K) progressiva (Max, Energy, Soft, Harmonic) com difusão e damping T60',
  },
  resonator: {
    id: 'resonator',
    name: 'Harmonic Resonator',
    shortName: 'Resonator',
    accent: '#f97316',
    drawable: false,
    description: 'Banco modal esparso afinado (Harmônico, Acorde, Escala, Inarmônico e Memória) com ressíntese coerente fora do bin',
  },
  diffusionReverb: {
    id: 'diffusionReverb',
    name: 'Spectral Diffusion Reverb',
    shortName: 'Diff. Reverb',
    accent: '#6366f1',
    drawable: false,
    description: 'Reverberação espectral FDN Hadamard unitária de 4 camadas com dispersão temporal, difusão e damping T60',
  },
  feedbackMatrix: {
    id: 'feedbackMatrix',
    name: 'Spectral Feedback Matrix',
    shortName: 'Feedback Mtx',
    accent: '#ec4899',
    drawable: false,
    description: 'Roteamento regenerativo esparso entre regiões espectrais (Upward, Downward, Oitava, Mirror, Cyclic) com estabilidade provada',
  },
  granulator: {
    id: 'granulator',
    name: 'Spectral Granulator',
    shortName: 'Granulator',
    accent: '#f59e0b',
    drawable: false,
    description: 'Granulação temporal sobre Spectral Timeline com até 8 vozes, 6 envoltórias, pitch por grão e coerência de fase',
  },
  looper: {
    id: 'looper',
    name: 'Spectral Looper',
    shortName: 'Spec. Looper',
    accent: '#06b6d4',
    drawable: false,
    description: 'Looper espectral sincronizado com timeline independente, overdub limitado, reverso, ping-pong e saída loopOut',
  },
  smear: {
    id: 'smear',
    name: 'Spectral Smear',
    shortName: 'Smear',
    accent: '#38bdf8',
    drawable: false,
    description: 'Borramento espectro-temporal O(K) direcional com proteção de transientes por fluxo espectral',
  },
  scrambler: {
    id: 'scrambler',
    name: 'Spectral Scrambler',
    shortName: 'Scrambler',
    accent: '#ec4899',
    drawable: false,
    description: 'Permutações determinísticas bijetivas de bandas e bins com crossfade temporal e semente isolada',
  },
  harmonizer: {
    id: 'harmonizer',
    name: 'Spectral Harmonizer',
    shortName: 'Harmonizer',
    accent: '#a855f7',
    drawable: false,
    description: 'Harmonizador Phase Vocoder de análise única compartilhada e 4 vozes polifônicas com preservação de formantes',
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

function buildPresetState(presetNameOrObj, overridesArg) {
  const isObj = presetNameOrObj && typeof presetNameOrObj === 'object';
  const presetName = isObj ? presetNameOrObj.presetName : presetNameOrObj;
  const overrides = isObj ? presetNameOrObj : (overridesArg || {});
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
  if (overrides.modulation && typeof overrides.modulation === 'object') {
    base.modulation = JSON.parse(JSON.stringify(overrides.modulation));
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

  // --- M3 Creative Spectral Operations Presets (12 core + 4 combined) ---

  {
    id: 'harmonic-intersection',
    name: 'Harmonic Intersection',
    milestone: 'm3',
    recommendedSourceB: 'Acorde harmônico ou pad sustentado em B',
    description: 'Extração dos componentes harmônicos compartilhados entre A e B via média geométrica',
    state: buildPresetState('Harmonic Intersection', {
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      chainOrder: ['math', 'filter', 'quantizer', 'blur', 'delay', 'pitch', 'tracer', 'decimator', 'phase', 'pan', 'warp', 'vocoder', 'morph', 'contrast'],
      modules: {
        filter: { bypass: true, curveDb: createFlatFilterCurve(0) },
        math: {
          bypass: false,
          operation: 'geometricMean',
          amount: 1.0,
          bGain: 1.15,
          normalization: 'energyMatch',
          phaseMode: 'phaseA',
          floor: 0.03,
          maxGain: 4.0,
          response: 0.025,
          freqMin: 60,
          freqMax: 16000,
          outputComp: true,
        },
      },
    }),
  },
  {
    id: 'ghost-subtraction',
    name: 'Ghost Subtraction',
    milestone: 'm3',
    recommendedSourceB: 'Voz, synth ou percussão em B como máscara negativa',
    description: 'Remoção dinâmica de regiões espectrais comuns deixando a silhueta fantasma de A',
    state: buildPresetState('Ghost Subtraction', {
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      chainOrder: ['math', 'filter', 'quantizer', 'blur', 'delay', 'pitch', 'tracer', 'decimator', 'phase', 'pan', 'warp', 'vocoder', 'morph', 'contrast'],
      modules: {
        filter: { bypass: true, curveDb: createFlatFilterCurve(0) },
        math: {
          bypass: false,
          operation: 'subtract',
          amount: 0.92,
          bGain: 1.1,
          normalization: 'energyMatch',
          phaseMode: 'phaseA',
          floor: 0.04,
          maxGain: 4.0,
          response: 0.02,
          freqMin: 20,
          freqMax: 20000,
          outputComp: false,
        },
      },
    }),
  },
  {
    id: 'spectral-ring',
    name: 'Spectral Ring',
    milestone: 'm3',
    recommendedSourceB: 'Fonte tonal, sinos ou ruído colorido em B',
    description: 'Multiplicação espectral complexa A × B gerando texturas metálicas e aneladas',
    state: buildPresetState('Spectral Ring', {
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 0.9 },
      chainOrder: ['math', 'filter', 'quantizer', 'blur', 'delay', 'pitch', 'tracer', 'decimator', 'phase', 'pan', 'warp', 'vocoder', 'morph', 'contrast'],
      modules: {
        filter: { bypass: true, curveDb: createFlatFilterCurve(0) },
        math: {
          bypass: false,
          operation: 'complexMultiply',
          amount: 0.9,
          bGain: 1.4,
          normalization: 'mask01',
          phaseMode: 'complex',
          floor: 0.04,
          maxGain: 4.0,
          response: 0.015,
          freqMin: 80,
          freqMax: 18000,
          outputComp: true,
        },
      },
    }),
  },
  {
    id: 'negative-choir',
    name: 'Negative Choir',
    milestone: 'm3',
    recommendedSourceB: 'Voz, coro sintético ou textura harmônica em B',
    description: 'Máscara espectral inversa criando espaços complementares onde B silencia A',
    state: buildPresetState('Negative Choir', {
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      chainOrder: ['math', 'filter', 'quantizer', 'blur', 'delay', 'pitch', 'tracer', 'decimator', 'phase', 'pan', 'warp', 'vocoder', 'morph', 'contrast'],
      modules: {
        filter: { bypass: true, curveDb: createFlatFilterCurve(0) },
        math: {
          bypass: false,
          operation: 'inverseMask',
          amount: 0.95,
          bGain: 1.25,
          normalization: 'mask01',
          phaseMode: 'phaseA',
          floor: 0.03,
          maxGain: 4.0,
          response: 0.03,
          freqMin: 120,
          freqMax: 14000,
          outputComp: false,
        },
      },
    }),
  },
  {
    id: 'glass-to-choir',
    name: 'Glass to Choir',
    milestone: 'm3',
    recommendedSourceB: 'Voz ou synth vocal com formantes claros em B',
    description: 'Envelope Morph transferindo formantes vocais de B sobre parciais cristalinos de A',
    state: buildPresetState('Glass to Choir', {
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      chainOrder: ['morph', 'filter', 'quantizer', 'blur', 'delay', 'pitch', 'tracer', 'decimator', 'phase', 'pan', 'warp', 'vocoder', 'math', 'contrast'],
      modules: {
        filter: { bypass: true, curveDb: createFlatFilterCurve(0) },
        morph: {
          bypass: false,
          mode: 'envelope',
          morph: 0.78,
          bGain: 1.0,
          normalization: 'energyMatch',
          phaseMode: 'phaseA',
          envResolution: 24,
          envSmooth: 2,
          response: 0.03,
          maxGain: 4.0,
          freqMin: 80,
          freqMax: 16000,
          outputComp: true,
        },
      },
    }),
  },
  {
    id: 'hybrid-instrument',
    name: 'Hybrid Instrument',
    milestone: 'm3',
    recommendedSourceB: 'Segundo instrumento com espectro complementar em B',
    description: 'Morph logarítmico com fase ponderada por energia fundindo dois timbres distintos',
    state: buildPresetState('Hybrid Instrument', {
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      chainOrder: ['morph', 'filter', 'quantizer', 'blur', 'delay', 'pitch', 'tracer', 'decimator', 'phase', 'pan', 'warp', 'vocoder', 'math', 'contrast'],
      modules: {
        filter: { bypass: true, curveDb: createFlatFilterCurve(0) },
        morph: {
          bypass: false,
          mode: 'log',
          morph: 0.5,
          bGain: 1.0,
          normalization: 'energyMatch',
          phaseMode: 'energyWeighted',
          envResolution: 24,
          envSmooth: 2,
          response: 0.02,
          maxGain: 4.0,
          freqMin: 20,
          freqMax: 20000,
          outputComp: true,
        },
      },
    }),
  },
  {
    id: 'living-formants',
    name: 'Living Formants',
    milestone: 'm3',
    recommendedSourceB: 'Synth evolutivo ou voz modulada em B',
    description: 'Envelope Morph com resposta moderada combinado a Spectral Warp animado por LFO',
    state: buildPresetState('Living Formants', {
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      chainOrder: ['morph', 'warp', 'filter', 'quantizer', 'blur', 'delay', 'pitch', 'tracer', 'decimator', 'phase', 'pan', 'vocoder', 'math', 'contrast'],
      modules: {
        filter: { bypass: true, curveDb: createFlatFilterCurve(0) },
        morph: {
          bypass: false,
          mode: 'envelope',
          morph: 0.68,
          bGain: 1.05,
          normalization: 'energyMatch',
          phaseMode: 'phaseA',
          envResolution: 32,
          envSmooth: 2,
          response: 0.045,
          maxGain: 4.0,
          freqMin: 60,
          freqMax: 16000,
          outputComp: true,
        },
        warp: {
          bypass: false,
          mode: 'wave',
          amount: 0.28,
          pivotHz: 620,
          lfoRate: 0.22,
          mix: 0.75,
          phaseMode: 'vocoder',
        },
      },
    }),
  },
  {
    id: 'impossible-instrument',
    name: 'Impossible Instrument',
    milestone: 'm3',
    recommendedSourceB: 'Instrumento harmônico ou textura rica em parciais em B',
    description: 'Detail Morph preservando o envelope de A enquanto herda a microestrutura de B, com Pitch e Blur leves',
    state: buildPresetState('Impossible Instrument', {
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 0.92 },
      chainOrder: ['morph', 'pitch', 'blur', 'filter', 'quantizer', 'delay', 'tracer', 'decimator', 'phase', 'pan', 'warp', 'vocoder', 'math', 'contrast'],
      modules: {
        filter: { bypass: true, curveDb: createFlatFilterCurve(0) },
        morph: {
          bypass: false,
          mode: 'detail',
          morph: 0.72,
          bGain: 1.0,
          normalization: 'energyMatch',
          phaseMode: 'energyWeighted',
          envResolution: 16,
          envSmooth: 2,
          response: 0.03,
          maxGain: 3.5,
          freqMin: 60,
          freqMax: 18000,
          outputComp: true,
        },
        pitch: {
          bypass: false,
          pitchSemitones: 0,
          freqShiftHz: 6,
          phaseLock: true,
        },
        blur: {
          bypass: false,
          attack: 0.04,
          release: 0.28,
          freeze: false,
          phaseMode: 'propagate',
        },
      },
    }),
  },
  {
    id: 'harmonic-microscope',
    name: 'Harmonic Microscope',
    milestone: 'm3',
    description: 'Realce seletivo de harmônicos dominantes em relação ao envelope local (Enhance Peaks)',
    state: buildPresetState('Harmonic Microscope', {
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      chainOrder: ['contrast', 'filter', 'quantizer', 'blur', 'delay', 'pitch', 'tracer', 'decimator', 'phase', 'pan', 'warp', 'vocoder', 'math', 'morph'],
      modules: {
        filter: { bypass: true, curveDb: createFlatFilterCurve(0) },
        contrast: {
          bypass: false,
          mode: 'enhancePeaks',
          amount: 0.85,
          contrast: 2.1,
          width: 0.45,
          threshold: 1.0,
          floor: 0.02,
          maxGain: 4.0,
          response: 0.02,
          stereoMode: 'linked',
          freqMin: 40,
          freqMax: 18000,
          outputComp: true,
        },
      },
    }),
  },
  {
    id: 'spectral-fog',
    name: 'Spectral Fog',
    milestone: 'm3',
    description: 'Dessaturação espectral (Flatten) com Blur leve produzindo névoa harmônica difusa',
    state: buildPresetState('Spectral Fog', {
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 0.95 },
      chainOrder: ['contrast', 'blur', 'filter', 'quantizer', 'delay', 'pitch', 'tracer', 'decimator', 'phase', 'pan', 'warp', 'vocoder', 'math', 'morph'],
      modules: {
        filter: { bypass: true, curveDb: createFlatFilterCurve(0) },
        contrast: {
          bypass: false,
          mode: 'flatten',
          amount: 0.88,
          contrast: 2.6,
          width: 0.65,
          threshold: 1.0,
          floor: 0.03,
          maxGain: 3.0,
          response: 0.035,
          stereoMode: 'linked',
          freqMin: 60,
          freqMax: 16000,
          outputComp: true,
        },
        blur: {
          bypass: false,
          attack: 0.15,
          release: 0.65,
          freeze: false,
          phaseMode: 'random',
        },
      },
    }),
  },
  {
    id: 'buried-details',
    name: 'Buried Details',
    milestone: 'm3',
    description: 'Elevação controlada de componentes espectrais discretos (Reveal Details) com teto conservador',
    state: buildPresetState('Buried Details', {
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      chainOrder: ['contrast', 'filter', 'quantizer', 'blur', 'delay', 'pitch', 'tracer', 'decimator', 'phase', 'pan', 'warp', 'vocoder', 'math', 'morph'],
      modules: {
        filter: { bypass: true, curveDb: createFlatFilterCurve(0) },
        contrast: {
          bypass: false,
          mode: 'revealDetails',
          amount: 0.8,
          contrast: 1.9,
          width: 0.55,
          threshold: 1.05,
          floor: 0.04,
          maxGain: 2.8,
          response: 0.03,
          stereoMode: 'linked',
          freqMin: 80,
          freqMax: 16000,
          outputComp: true,
        },
      },
    }),
  },
  {
    id: 'metallic-architecture',
    name: 'Metallic Architecture',
    milestone: 'm3',
    description: 'Escavação espectral profunda (Excavate) com Phase Mangler moderado e Spectral Delay',
    state: buildPresetState('Metallic Architecture', {
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 0.9 },
      chainOrder: ['contrast', 'phase', 'delay', 'filter', 'quantizer', 'blur', 'pitch', 'tracer', 'decimator', 'pan', 'warp', 'vocoder', 'math', 'morph'],
      modules: {
        filter: { bypass: true, curveDb: createFlatFilterCurve(0) },
        contrast: {
          bypass: false,
          mode: 'excavate',
          amount: 0.9,
          contrast: 2.4,
          width: 0.4,
          threshold: 1.15,
          floor: 0.02,
          maxGain: 4.0,
          response: 0.015,
          stereoMode: 'linked',
          freqMin: 100,
          freqMax: 18000,
          outputComp: true,
        },
        phase: {
          bypass: false,
          jitter: 0.28,
          crush: 4,
          zeroPhase: false,
        },
        delay: {
          bypass: false,
          curve: Array.from({ length: NUM_BANDS }, (_, i) => Number((0.08 + 0.35 * (i / (NUM_BANDS - 1))).toFixed(3))),
          feedback: 0.48,
          spread: 0.25,
          mix: 0.42,
        },
      },
    }),
  },
  {
    id: 'ghost-orchestra',
    name: 'Ghost Orchestra',
    milestone: 'm3',
    recommendedSourceB: 'Strings, coro ou pad harmônico em B',
    description: 'Cadeia combinada Morph → Contrast → Blur para texturas orquestrais etéreas',
    state: buildPresetState('Ghost Orchestra', {
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 0.92 },
      chainOrder: ['morph', 'contrast', 'blur', 'filter', 'quantizer', 'delay', 'pitch', 'tracer', 'decimator', 'phase', 'pan', 'warp', 'vocoder', 'math'],
      modules: {
        filter: { bypass: true, curveDb: createFlatFilterCurve(0) },
        morph: {
          bypass: false,
          mode: 'envelope',
          morph: 0.65,
          bGain: 1.0,
          normalization: 'energyMatch',
          phaseMode: 'energyWeighted',
          envResolution: 24,
          envSmooth: 2,
          response: 0.035,
          maxGain: 4.0,
          freqMin: 60,
          freqMax: 16000,
          outputComp: true,
        },
        contrast: {
          bypass: false,
          mode: 'enhancePeaks',
          amount: 0.55,
          contrast: 1.6,
          width: 0.5,
          threshold: 1.0,
          floor: 0.02,
          maxGain: 3.5,
          response: 0.03,
          stereoMode: 'linked',
          freqMin: 60,
          freqMax: 16000,
          outputComp: true,
        },
        blur: {
          bypass: false,
          attack: 0.25,
          release: 1.2,
          freeze: false,
          phaseMode: 'propagate',
        },
      },
    }),
  },
  {
    id: 'harmonic-apparition',
    name: 'Harmonic Apparition',
    milestone: 'm3',
    recommendedSourceB: 'Textura harmônica ou arpejo em B',
    description: 'Cadeia Math (XOR) → Quantizer → Spectral Delay esculpindo aparições tonais',
    state: buildPresetState('Harmonic Apparition', {
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 0.9 },
      chainOrder: ['math', 'quantizer', 'delay', 'filter', 'blur', 'pitch', 'tracer', 'decimator', 'phase', 'pan', 'warp', 'vocoder', 'morph', 'contrast'],
      modules: {
        filter: { bypass: true, curveDb: createFlatFilterCurve(0) },
        math: {
          bypass: false,
          operation: 'xor',
          amount: 0.85,
          bGain: 1.0,
          normalization: 'energyMatch',
          phaseMode: 'phaseA',
          floor: 0.03,
          maxGain: 4.0,
          response: 0.02,
          freqMin: 80,
          freqMax: 16000,
          outputComp: true,
        },
        quantizer: {
          bypass: false,
          root: 0,
          scale: 'minor9',
          depth: 0.82,
          sharpness: 0.72,
        },
        delay: {
          bypass: false,
          curve: makeDispersiveDelayCurve(),
          feedback: 0.52,
          spread: 0.3,
          mix: 0.45,
        },
      },
    }),
  },
  {
    id: 'spectral-alchemy',
    name: 'Spectral Alchemy',
    milestone: 'm3',
    recommendedSourceB: 'Synth ou instrumento contrastante em B',
    description: 'Cadeia criativa completa Math → Morph → Contrast → Warp',
    state: buildPresetState('Spectral Alchemy', {
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 0.9 },
      chainOrder: ['math', 'morph', 'contrast', 'warp', 'filter', 'quantizer', 'blur', 'delay', 'pitch', 'tracer', 'decimator', 'phase', 'pan', 'vocoder'],
      modules: {
        filter: { bypass: true, curveDb: createFlatFilterCurve(0) },
        math: {
          bypass: false,
          operation: 'multiply',
          amount: 0.55,
          bGain: 1.2,
          normalization: 'mask01',
          phaseMode: 'phaseA',
          floor: 0.04,
          maxGain: 4.0,
          response: 0.02,
          freqMin: 60,
          freqMax: 18000,
          outputComp: true,
        },
        morph: {
          bypass: false,
          mode: 'power',
          morph: 0.45,
          bGain: 1.0,
          normalization: 'energyMatch',
          phaseMode: 'energyWeighted',
          envResolution: 24,
          envSmooth: 2,
          response: 0.025,
          maxGain: 4.0,
          freqMin: 60,
          freqMax: 18000,
          outputComp: true,
        },
        contrast: {
          bypass: false,
          mode: 'peakIsolation',
          amount: 0.45,
          contrast: 1.6,
          width: 0.5,
          threshold: 0.9,
          floor: 0.02,
          maxGain: 3.5,
          response: 0.02,
          stereoMode: 'linked',
          freqMin: 60,
          freqMax: 18000,
          outputComp: true,
        },
        warp: {
          bypass: false,
          mode: 'stretch',
          amount: 0.22,
          pivotHz: 440,
          lfoRate: 0.15,
          mix: 0.65,
          phaseMode: 'vocoder',
        },
      },
    }),
  },
  {
    id: 'frozen-hybrid',
    name: 'Frozen Hybrid',
    milestone: 'm3',
    recommendedSourceB: 'Pad ou fonte harmônica em B',
    description: 'Cadeia Morph → Blur/Freeze → Pitch (+5 st) criando drones híbridos suspensos',
    state: buildPresetState('Frozen Hybrid', {
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 0.88 },
      chainOrder: ['morph', 'blur', 'pitch', 'filter', 'quantizer', 'delay', 'tracer', 'decimator', 'phase', 'pan', 'warp', 'vocoder', 'math', 'contrast'],
      modules: {
        filter: { bypass: true, curveDb: createFlatFilterCurve(0) },
        morph: {
          bypass: false,
          mode: 'log',
          morph: 0.55,
          bGain: 1.0,
          normalization: 'energyMatch',
          phaseMode: 'phaseA',
          envResolution: 24,
          envSmooth: 2,
          response: 0.04,
          maxGain: 4.0,
          freqMin: 40,
          freqMax: 16000,
          outputComp: true,
        },
        blur: {
          bypass: false,
          attack: 0.45,
          release: 1.8,
          freeze: false,
          phaseMode: 'propagate',
        },
        pitch: {
          bypass: false,
          pitchSemitones: 5,
          freqShiftHz: 0,
          phaseLock: true,
        },
      },
    }),
  },

  // --- M4 Spectral Memory, Selective Freeze & Infinite Bloom Presets (12 core + 3 combined) ---

  {
    id: 'organ-imprint',
    name: 'Organ Imprint',
    milestone: 'm4',
    factoryMemorySlots: { M1: 'organEnvelope' },
    description: 'Envelope espectral de órgão armazenado em M1 imprimindo seu timbre sobre guitarra ou synth',
    state: buildPresetState('Organ Imprint', {
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      chainOrder: ['morph', 'filter', 'quantizer', 'blur', 'delay', 'pitch', 'tracer', 'decimator', 'phase', 'pan', 'warp', 'vocoder', 'math', 'contrast', 'selectiveFreeze', 'bloom'],
      modules: {
        filter: { bypass: true, curveDb: createFlatFilterCurve(0) },
        morph: {
          bypass: false,
          source: 'M1',
          mode: 'envelope',
          morph: 0.78,
          bGain: 1.0,
          normalization: 'energyMatch',
          phaseMode: 'phaseA',
          envResolution: 24,
          envSmooth: 2,
          response: 0.03,
          maxGain: 4.0,
          freqMin: 60,
          freqMax: 16000,
          outputComp: true,
        },
      },
    }),
  },
  {
    id: 'harmonic-ghost',
    name: 'Harmonic Ghost',
    milestone: 'm4',
    factoryMemorySlots: { M2: 'harmonicChordMask' },
    description: 'Memory Slot M2 como máscara de interseção harmônica (Geometric Mean) sem sidechain ao vivo',
    state: buildPresetState('Harmonic Ghost', {
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      chainOrder: ['math', 'filter', 'quantizer', 'blur', 'delay', 'pitch', 'tracer', 'decimator', 'phase', 'pan', 'warp', 'vocoder', 'morph', 'contrast', 'selectiveFreeze', 'bloom'],
      modules: {
        filter: { bypass: true, curveDb: createFlatFilterCurve(0) },
        math: {
          bypass: false,
          source: 'M2',
          operation: 'geometricMean',
          amount: 0.92,
          bGain: 1.15,
          normalization: 'energyMatch',
          phaseMode: 'phaseA',
          floor: 0.03,
          maxGain: 4.0,
          response: 0.025,
          freqMin: 60,
          freqMax: 16000,
          outputComp: true,
        },
      },
    }),
  },
  {
    id: 'negative-memory',
    name: 'Negative Memory',
    milestone: 'm4',
    factoryMemorySlots: { M2: 'harmonicChordMask' },
    description: 'Captura espectral em M2 aplicada com Inverse Mask para esculpir espaços complementares permanentes',
    state: buildPresetState('Negative Memory', {
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      chainOrder: ['math', 'filter', 'quantizer', 'blur', 'delay', 'pitch', 'tracer', 'decimator', 'phase', 'pan', 'warp', 'vocoder', 'morph', 'contrast', 'selectiveFreeze', 'bloom'],
      modules: {
        filter: { bypass: true, curveDb: createFlatFilterCurve(0) },
        math: {
          bypass: false,
          source: 'M2',
          operation: 'inverseMask',
          amount: 0.95,
          bGain: 1.25,
          normalization: 'mask01',
          phaseMode: 'phaseA',
          floor: 0.03,
          maxGain: 4.0,
          response: 0.025,
          freqMin: 80,
          freqMax: 16000,
          outputComp: false,
        },
      },
    }),
  },
  {
    id: 'memory-alchemy',
    name: 'Memory Alchemy',
    milestone: 'm4',
    factoryMemorySlots: { M1: 'organEnvelope', M3: 'vocalFormants' },
    description: 'Spectral Math consumindo M1 e Spectral Morph consumindo M3 simultaneamente (zero FFT de B)',
    state: buildPresetState('Memory Alchemy', {
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 0.95 },
      chainOrder: ['math', 'morph', 'filter', 'quantizer', 'blur', 'delay', 'pitch', 'tracer', 'decimator', 'phase', 'pan', 'warp', 'vocoder', 'contrast', 'selectiveFreeze', 'bloom'],
      modules: {
        filter: { bypass: true, curveDb: createFlatFilterCurve(0) },
        math: {
          bypass: false,
          source: 'M1',
          operation: 'multiply',
          amount: 0.65,
          bGain: 1.2,
          normalization: 'mask01',
          phaseMode: 'phaseA',
          floor: 0.04,
          maxGain: 4.0,
          response: 0.02,
          freqMin: 60,
          freqMax: 16000,
          outputComp: true,
        },
        morph: {
          bypass: false,
          source: 'M3',
          mode: 'envelope',
          morph: 0.6,
          bGain: 1.0,
          normalization: 'energyMatch',
          phaseMode: 'phaseA',
          envResolution: 24,
          envSmooth: 2,
          response: 0.03,
          maxGain: 4.0,
          freqMin: 80,
          freqMax: 14000,
          outputComp: true,
        },
      },
    }),
  },
  {
    id: 'frozen-fundamentals',
    name: 'Frozen Fundamentals',
    milestone: 'm4',
    description: 'Congelamento coerente de graves e fundamentais (40–420 Hz) enquanto médios e agudos seguem ao vivo',
    state: buildPresetState('Frozen Fundamentals', {
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      chainOrder: ['selectiveFreeze', 'filter', 'quantizer', 'blur', 'delay', 'pitch', 'tracer', 'decimator', 'phase', 'pan', 'warp', 'vocoder', 'math', 'morph', 'contrast', 'bloom'],
      modules: {
        filter: { bypass: true, curveDb: createFlatFilterCurve(0) },
        selectiveFreeze: {
          bypass: false,
          hold: true,
          amount: 0.9,
          selectMode: 'band',
          phaseMode: 'coherent',
          freqMin: 40,
          freqMax: 420,
          threshold: 1.2,
          attack: 0.08,
          release: 0.3,
          decay: 0.0,
          diffusion: 0.15,
          source: 'local',
        },
      },
    }),
  },
  {
    id: 'glass-sustain',
    name: 'Glass Sustain',
    milestone: 'm4',
    description: 'Congelamento coerente de regiões harmônicas médias e altas (600 Hz–8 kHz) com sustentação cristalina',
    state: buildPresetState('Glass Sustain', {
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 0.95 },
      chainOrder: ['selectiveFreeze', 'filter', 'quantizer', 'blur', 'delay', 'pitch', 'tracer', 'decimator', 'phase', 'pan', 'warp', 'vocoder', 'math', 'morph', 'contrast', 'bloom'],
      modules: {
        filter: { bypass: true, curveDb: createFlatFilterCurve(0) },
        selectiveFreeze: {
          bypass: false,
          hold: true,
          amount: 0.85,
          selectMode: 'band',
          phaseMode: 'coherent',
          freqMin: 600,
          freqMax: 8000,
          threshold: 1.2,
          attack: 0.1,
          release: 0.45,
          decay: 0.05,
          diffusion: 0.2,
          source: 'local',
        },
      },
    }),
  },
  {
    id: 'suspended-strings',
    name: 'Suspended Strings',
    milestone: 'm4',
    description: 'Selective Freeze difuso combinado com Blur criando camas atmosféricas suspensas',
    state: buildPresetState('Suspended Strings', {
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 0.92 },
      chainOrder: ['selectiveFreeze', 'blur', 'filter', 'quantizer', 'delay', 'pitch', 'tracer', 'decimator', 'phase', 'pan', 'warp', 'vocoder', 'math', 'morph', 'contrast', 'bloom'],
      modules: {
        filter: { bypass: true, curveDb: createFlatFilterCurve(0) },
        selectiveFreeze: {
          bypass: false,
          hold: true,
          amount: 0.82,
          selectMode: 'full',
          phaseMode: 'diffuse',
          freqMin: 80,
          freqMax: 14000,
          threshold: 1.2,
          attack: 0.25,
          release: 0.75,
          decay: 0.08,
          diffusion: 0.48,
          source: 'local',
        },
        blur: {
          bypass: false,
          attack: 0.2,
          release: 0.85,
          freeze: false,
          phaseMode: 'propagate',
        },
      },
    }),
  },
  {
    id: 'harmonic-fossil',
    name: 'Harmonic Fossil',
    milestone: 'm4',
    description: 'Peak Freeze capturando parciais dominantes seguido de Spectral Contrast e Pitch (+12 st)',
    state: buildPresetState('Harmonic Fossil', {
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 0.9 },
      chainOrder: ['selectiveFreeze', 'contrast', 'pitch', 'filter', 'quantizer', 'blur', 'delay', 'tracer', 'decimator', 'phase', 'pan', 'warp', 'vocoder', 'math', 'morph', 'bloom'],
      modules: {
        filter: { bypass: true, curveDb: createFlatFilterCurve(0) },
        selectiveFreeze: {
          bypass: false,
          hold: true,
          amount: 0.88,
          selectMode: 'peak',
          phaseMode: 'coherent',
          freqMin: 120,
          freqMax: 12000,
          threshold: 1.35,
          attack: 0.08,
          release: 0.35,
          decay: 0.04,
          diffusion: 0.2,
          source: 'local',
        },
        contrast: {
          bypass: false,
          mode: 'enhancePeaks',
          amount: 0.65,
          contrast: 1.85,
          width: 0.45,
          threshold: 1.0,
          floor: 0.02,
          maxGain: 3.5,
          response: 0.02,
          stereoMode: 'linked',
          freqMin: 80,
          freqMax: 16000,
          outputComp: true,
        },
        pitch: {
          bypass: false,
          pitchSemitones: 12,
          freqShiftHz: 0,
          phaseLock: true,
        },
      },
    }),
  },
  {
    id: 'infinite-cathedral',
    name: 'Infinite Cathedral',
    milestone: 'm4',
    description: 'Energy Bloom com acumulação progressiva, decaimento longo (14s), difusão e damping de agudos',
    state: buildPresetState('Infinite Cathedral', {
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 0.88 },
      chainOrder: ['bloom', 'filter', 'quantizer', 'blur', 'delay', 'pitch', 'tracer', 'decimator', 'phase', 'pan', 'warp', 'vocoder', 'math', 'morph', 'contrast', 'selectiveFreeze'],
      modules: {
        filter: { bypass: true, curveDb: createFlatFilterCurve(0) },
        bloom: {
          bypass: false,
          mode: 'energy',
          mix: 0.8,
          captureGain: 0.9,
          attack: 0.25,
          decay: 14.0,
          infinite: false,
          diffusion: 0.42,
          damping: 0.62,
          threshold: 0.02,
          maxEnergy: 1.25,
          phaseMode: 'diffuse',
          hold: false,
          root: 0,
          scale: 'minor9',
        },
      },
    }),
  },
  {
    id: 'harmonic-garden',
    name: 'Harmonic Garden',
    milestone: 'm4',
    description: 'Harmonic Bloom acumulando seletivamente componentes alinhados à escala Dórica em nuvem tonal',
    state: buildPresetState('Harmonic Garden', {
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 0.9 },
      chainOrder: ['bloom', 'filter', 'quantizer', 'blur', 'delay', 'pitch', 'tracer', 'decimator', 'phase', 'pan', 'warp', 'vocoder', 'math', 'morph', 'contrast', 'selectiveFreeze'],
      modules: {
        filter: { bypass: true, curveDb: createFlatFilterCurve(0) },
        bloom: {
          bypass: false,
          mode: 'harmonic',
          mix: 0.78,
          captureGain: 1.0,
          attack: 0.22,
          decay: 10.0,
          infinite: false,
          diffusion: 0.18,
          damping: 0.35,
          threshold: 0.015,
          maxEnergy: 1.3,
          phaseMode: 'propagated',
          hold: false,
          root: 0,
          scale: 'dorian',
        },
      },
    }),
  },
  {
    id: 'accumulated-chords',
    name: 'Accumulated Chords',
    milestone: 'm4',
    description: 'Max Bloom em modo Infinite construindo acordes sustentados a partir de notas sucessivas',
    state: buildPresetState('Accumulated Chords', {
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 0.85 },
      chainOrder: ['bloom', 'filter', 'quantizer', 'blur', 'delay', 'pitch', 'tracer', 'decimator', 'phase', 'pan', 'warp', 'vocoder', 'math', 'morph', 'contrast', 'selectiveFreeze'],
      modules: {
        filter: { bypass: true, curveDb: createFlatFilterCurve(0) },
        bloom: {
          bypass: false,
          mode: 'max',
          mix: 0.75,
          captureGain: 0.9,
          attack: 0.12,
          decay: 18.0,
          infinite: true,
          diffusion: 0.12,
          damping: 0.25,
          threshold: 0.03,
          maxEnergy: 1.2,
          phaseMode: 'propagated',
          hold: false,
          root: 0,
          scale: 'minor9',
        },
      },
    }),
  },
  {
    id: 'nebula-choir',
    name: 'Nebula Choir',
    milestone: 'm4',
    factoryMemorySlots: { M3: 'vocalFormants' },
    description: 'Energy Bloom + Envelope Morph (M3 vocal) + Spectral Pan Drift espacializando coro nebuloso',
    state: buildPresetState('Nebula Choir', {
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 0.9 },
      chainOrder: ['bloom', 'morph', 'pan', 'filter', 'quantizer', 'blur', 'delay', 'pitch', 'tracer', 'decimator', 'phase', 'warp', 'vocoder', 'math', 'contrast', 'selectiveFreeze'],
      modules: {
        filter: { bypass: true, curveDb: createFlatFilterCurve(0) },
        bloom: {
          bypass: false,
          mode: 'energy',
          mix: 0.75,
          captureGain: 0.95,
          attack: 0.3,
          decay: 12.0,
          infinite: false,
          diffusion: 0.38,
          damping: 0.5,
          threshold: 0.02,
          maxEnergy: 1.2,
          phaseMode: 'diffuse',
          hold: false,
          root: 0,
          scale: 'minor9',
        },
        morph: {
          bypass: false,
          source: 'M3',
          mode: 'envelope',
          morph: 0.65,
          bGain: 1.0,
          normalization: 'energyMatch',
          phaseMode: 'phaseA',
          envResolution: 24,
          envSmooth: 2,
          response: 0.035,
          maxGain: 4.0,
          freqMin: 100,
          freqMax: 12000,
          outputComp: true,
        },
        pan: {
          bypass: false,
          mode: 'drift',
          width: 0.85,
          rate: 0.22,
          curvePan: createFlatPanCurve(0),
        },
      },
    }),
  },
  {
    id: 'spectral-organ',
    name: 'Spectral Organ',
    milestone: 'm4',
    factoryMemorySlots: { M1: 'organEnvelope' },
    description: 'Cadeia combinada Memory Math (M1) → Selective Freeze → Bloom → Quantizer',
    state: buildPresetState('Spectral Organ', {
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 0.9 },
      chainOrder: ['math', 'selectiveFreeze', 'bloom', 'quantizer', 'filter', 'blur', 'delay', 'pitch', 'tracer', 'decimator', 'phase', 'pan', 'warp', 'vocoder', 'morph', 'contrast'],
      modules: {
        filter: { bypass: true, curveDb: createFlatFilterCurve(0) },
        math: {
          bypass: false,
          source: 'M1',
          operation: 'multiply',
          amount: 0.65,
          bGain: 1.2,
          normalization: 'mask01',
          phaseMode: 'phaseA',
          floor: 0.04,
          maxGain: 4.0,
          response: 0.02,
          freqMin: 60,
          freqMax: 16000,
          outputComp: true,
        },
        selectiveFreeze: {
          bypass: false,
          hold: true,
          amount: 0.45,
          selectMode: 'band',
          phaseMode: 'coherent',
          freqMin: 80,
          freqMax: 600,
          threshold: 1.2,
          attack: 0.1,
          release: 0.35,
          decay: 0.02,
          diffusion: 0.15,
          source: 'local',
        },
        bloom: {
          bypass: false,
          mode: 'soft',
          mix: 0.6,
          captureGain: 0.85,
          attack: 0.25,
          decay: 8.0,
          infinite: false,
          diffusion: 0.22,
          damping: 0.4,
          threshold: 0.02,
          maxEnergy: 1.2,
          phaseMode: 'propagated',
          hold: false,
          root: 0,
          scale: 'minor9',
        },
        quantizer: {
          bypass: false,
          root: 0,
          scale: 'minor9',
          depth: 0.72,
          sharpness: 0.65,
        },
      },
    }),
  },
  {
    id: 'frozen-architecture',
    name: 'Frozen Architecture',
    milestone: 'm4',
    description: 'Cadeia combinada Selective Freeze → Contrast → Warp → Spectral Delay',
    state: buildPresetState('Frozen Architecture', {
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 0.9 },
      chainOrder: ['selectiveFreeze', 'contrast', 'warp', 'delay', 'filter', 'quantizer', 'blur', 'pitch', 'tracer', 'decimator', 'phase', 'pan', 'vocoder', 'math', 'morph', 'bloom'],
      modules: {
        filter: { bypass: true, curveDb: createFlatFilterCurve(0) },
        selectiveFreeze: {
          bypass: false,
          hold: true,
          amount: 0.75,
          selectMode: 'peak',
          phaseMode: 'coherent',
          freqMin: 120,
          freqMax: 10000,
          threshold: 1.25,
          attack: 0.08,
          release: 0.3,
          decay: 0.03,
          diffusion: 0.2,
          source: 'local',
        },
        contrast: {
          bypass: false,
          mode: 'excavate',
          amount: 0.7,
          contrast: 2.0,
          width: 0.45,
          threshold: 1.1,
          floor: 0.02,
          maxGain: 3.5,
          response: 0.02,
          stereoMode: 'linked',
          freqMin: 80,
          freqMax: 16000,
          outputComp: true,
        },
        warp: {
          bypass: false,
          mode: 'stretch',
          amount: 0.2,
          pivotHz: 440,
          lfoRate: 0.14,
          mix: 0.65,
          phaseMode: 'vocoder',
        },
        delay: {
          bypass: false,
          curve: makeDispersiveDelayCurve(),
          feedback: 0.46,
          spread: 0.28,
          mix: 0.4,
        },
      },
    }),
  },
  {
    id: 'endless-apparition',
    name: 'Endless Apparition',
    milestone: 'm4',
    factoryMemorySlots: { M4: 'crystallineBell' },
    description: 'Cadeia combinada Bloom → Morph (M4 bell) → Pitch (+7 st) → Blur',
    state: buildPresetState('Endless Apparition', {
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 0.88 },
      chainOrder: ['bloom', 'morph', 'pitch', 'blur', 'filter', 'quantizer', 'delay', 'tracer', 'decimator', 'phase', 'pan', 'warp', 'vocoder', 'math', 'contrast', 'selectiveFreeze'],
      modules: {
        filter: { bypass: true, curveDb: createFlatFilterCurve(0) },
        bloom: {
          bypass: false,
          mode: 'energy',
          mix: 0.72,
          captureGain: 0.9,
          attack: 0.28,
          decay: 15.0,
          infinite: false,
          diffusion: 0.35,
          damping: 0.45,
          threshold: 0.02,
          maxEnergy: 1.2,
          phaseMode: 'diffuse',
          hold: false,
          root: 0,
          scale: 'minor9',
        },
        morph: {
          bypass: false,
          source: 'M4',
          mode: 'log',
          morph: 0.42,
          bGain: 1.0,
          normalization: 'energyMatch',
          phaseMode: 'phaseA',
          envResolution: 24,
          envSmooth: 2,
          response: 0.03,
          maxGain: 4.0,
          freqMin: 120,
          freqMax: 16000,
          outputComp: true,
        },
        pitch: {
          bypass: false,
          pitchSemitones: 7,
          freqShiftHz: 0,
          phaseLock: true,
        },
        blur: {
          bypass: false,
          attack: 0.2,
          release: 0.9,
          freeze: false,
          phaseMode: 'propagate',
        },
      },
    }),
  },

  // =========================================================================
  // M5 — Spectral Resonance & Space (18 Creative Presets)
  // =========================================================================

  // --- Harmonic Resonator ---
  {
    id: 'm5-sympathetic-strings',
    milestone: 'm5',
    name: 'M5: Sympathetic Strings',
    description: 'Ressonâncias harmônicas longas com excitação direta dinâmica e damping moderado (cordas simpáticas).',
    state: buildPresetState({
      presetName: 'M5: Sympathetic Strings',
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      modules: {
        resonator: {
          bypass: false,
          mode: 'harmonic',
          root: 9, // A
          octave: 2, // A2 = 110 Hz
          resonance: 0.85,
          decay: 4.5,
          excitation: 'direct',
          exciteGain: 1.25,
          width: 1.0,
          partials: 20,
          harmonicTilt: -0.25,
          damping: 0.35,
          inharmonicity: 0.08,
          spread: 0.35,
          mix: 0.65,
        },
      },
    }),
  },
  {
    id: 'm5-percussive-choir',
    milestone: 'm5',
    name: 'M5: Percussive Choir',
    description: 'Excitação por transientes alimentando um acorde Minor 9 sustentado com espacialização modal.',
    state: buildPresetState({
      presetName: 'M5: Percussive Choir',
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      modules: {
        resonator: {
          bypass: false,
          mode: 'chord',
          root: 2, // D
          octave: 3,
          chord: 'minor9',
          resonance: 0.88,
          decay: 3.6,
          excitation: 'transient',
          exciteGain: 1.5,
          width: 1.2,
          partials: 24,
          harmonicTilt: -0.15,
          damping: 0.4,
          inharmonicity: 0.0,
          spread: 0.65,
          mix: 0.72,
        },
      },
    }),
  },
  {
    id: 'm5-glass-bells',
    milestone: 'm5',
    name: 'M5: Glass Bells',
    description: 'Série inarmônica metálica/cristalina com decaimento diferenciado para sinos e placas.',
    state: buildPresetState({
      presetName: 'M5: Glass Bells',
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      modules: {
        resonator: {
          bypass: false,
          mode: 'inharmonic',
          root: 4, // E
          octave: 3,
          resonance: 0.9,
          decay: 5.2,
          excitation: 'broadband',
          exciteGain: 1.15,
          width: 1.0,
          partials: 18,
          harmonicTilt: 0.25,
          damping: 0.2,
          inharmonicity: 0.55,
          spread: 0.5,
          mix: 0.68,
        },
      },
    }),
  },
  {
    id: 'm5-cathedral-strings',
    milestone: 'm5',
    name: 'M5: Cathedral Strings',
    description: 'Ressonâncias de quintas e oitavas combinadas com Blur suave para texturas de cordas amplas.',
    state: buildPresetState({
      presetName: 'M5: Cathedral Strings',
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      chainOrder: [
        'resonator', 'blur', 'filter', 'quantizer', 'delay', 'pitch', 'tracer', 'decimator',
        'phase', 'pan', 'warp', 'vocoder', 'math', 'morph', 'contrast', 'selectiveFreeze',
        'bloom', 'diffusionReverb', 'feedbackMatrix',
      ],
      modules: {
        resonator: {
          bypass: false,
          mode: 'chord',
          root: 0, // C
          octave: 2,
          chord: 'fifths',
          resonance: 0.82,
          decay: 4.8,
          excitation: 'continuous',
          exciteGain: 1.1,
          width: 1.2,
          partials: 16,
          harmonicTilt: -0.2,
          damping: 0.42,
          spread: 0.55,
          mix: 0.65,
        },
        blur: {
          bypass: false,
          attack: 0.35,
          release: 0.85,
          freeze: false,
          phaseMode: 'propagate',
        },
      },
    }),
  },
  {
    id: 'm5-captured-instrument',
    milestone: 'm5',
    name: 'M5: Captured Instrument',
    description: 'Memory Resonator extraindo modos ressonantes sub-bin da assinatura espectral armazenada em M4.',
    factoryMemorySlots: { M4: 'crystallineBell' },
    state: buildPresetState({
      presetName: 'M5: Captured Instrument',
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      modules: {
        resonator: {
          bypass: false,
          mode: 'memory',
          memorySlot: 'M4',
          resonance: 0.85,
          decay: 3.8,
          excitation: 'broadband',
          exciteGain: 1.25,
          width: 1.0,
          partials: 20,
          harmonicTilt: 0.0,
          damping: 0.3,
          spread: 0.4,
          mix: 0.7,
        },
      },
    }),
  },

  // --- Spectral Diffusion Reverb ---
  {
    id: 'm5-spectral-cathedral',
    milestone: 'm5',
    name: 'M5: Spectral Cathedral',
    description: 'Cauda reverberante longa em FDN espectral de 4 camadas, difusão progressiva e espacialidade ampla.',
    state: buildPresetState({
      presetName: 'M5: Spectral Cathedral',
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      modules: {
        diffusionReverb: {
          bypass: false,
          mode: 'cloud',
          architecture: 'multiLayer',
          mix: 0.58,
          decay: 9.5,
          size: 0.9,
          density: 0.85,
          diffusion: 0.6,
          damping: 0.42,
          attack: 0.35,
          preDelay: 0.04,
          modulation: 0.32,
          width: 0.85,
          freeze: false,
        },
      },
    }),
  },
  {
    id: 'm5-glass-atmosphere',
    milestone: 'm5',
    name: 'M5: Glass Atmosphere',
    description: 'Dispersão brilhante com estruturas de fase organizadas e alta presença de componentes agudos.',
    state: buildPresetState({
      presetName: 'M5: Glass Atmosphere',
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      modules: {
        diffusionReverb: {
          bypass: false,
          mode: 'glass',
          architecture: 'multiLayer',
          mix: 0.55,
          decay: 6.5,
          size: 0.72,
          density: 0.75,
          diffusion: 0.38,
          damping: 0.15,
          attack: 0.25,
          preDelay: 0.025,
          modulation: 0.22,
          width: 0.78,
          freeze: false,
        },
      },
    }),
  },
  {
    id: 'm5-dark-nebula',
    milestone: 'm5',
    name: 'M5: Dark Nebula',
    description: 'Cauda escura, ataque suave e evolução lenta com damping pronunciado nos agudos.',
    state: buildPresetState({
      presetName: 'M5: Dark Nebula',
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      modules: {
        diffusionReverb: {
          bypass: false,
          mode: 'darkSpace',
          architecture: 'multiLayer',
          mix: 0.65,
          decay: 12.0,
          size: 0.95,
          density: 0.55,
          diffusion: 0.72,
          damping: 0.82,
          attack: 0.65,
          preDelay: 0.05,
          modulation: 0.4,
          width: 0.75,
          freeze: false,
        },
      },
    }),
  },
  {
    id: 'm5-spectral-chamber',
    milestone: 'm5',
    name: 'M5: Spectral Chamber',
    description: 'Decaimento curto e controlado com maior definição de ataques usando arquitetura compacta.',
    state: buildPresetState({
      presetName: 'M5: Spectral Chamber',
      global: { fftSize: 1024, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      modules: {
        diffusionReverb: {
          bypass: false,
          mode: 'harmonicSpace',
          architecture: 'compact',
          mix: 0.38,
          decay: 1.6,
          size: 0.35,
          density: 0.62,
          diffusion: 0.25,
          damping: 0.45,
          attack: 0.05,
          preDelay: 0.01,
          modulation: 0.12,
          width: 0.55,
          freeze: false,
        },
      },
    }),
  },
  {
    id: 'm5-frozen-horizon',
    milestone: 'm5',
    name: 'M5: Frozen Horizon',
    description: 'Difusão espectral atmosférica combinada com Infinite Bloom para paisagens contínuas.',
    state: buildPresetState({
      presetName: 'M5: Frozen Horizon',
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      chainOrder: [
        'bloom', 'diffusionReverb', 'filter', 'quantizer', 'blur', 'delay', 'pitch', 'tracer',
        'decimator', 'phase', 'pan', 'warp', 'vocoder', 'math', 'morph', 'contrast',
        'selectiveFreeze', 'resonator', 'feedbackMatrix',
      ],
      modules: {
        bloom: {
          bypass: false,
          mode: 'soft',
          mix: 0.55,
          captureGain: 0.8,
          attack: 0.35,
          decay: 10.0,
          infinite: false,
          diffusion: 0.3,
          damping: 0.5,
          threshold: 0.02,
          maxEnergy: 1.2,
          phaseMode: 'propagated',
          hold: false,
        },
        diffusionReverb: {
          bypass: false,
          mode: 'cloud',
          architecture: 'multiLayer',
          mix: 0.52,
          decay: 8.0,
          size: 0.85,
          density: 0.8,
          diffusion: 0.55,
          damping: 0.45,
          attack: 0.4,
          preDelay: 0.03,
          modulation: 0.3,
          width: 0.8,
          freeze: false,
        },
      },
    }),
  },

  // --- Spectral Feedback Matrix ---
  {
    id: 'm5-ascending-echoes',
    milestone: 'm5',
    name: 'M5: Ascending Echoes',
    description: 'Redistribuição progressiva de energia para oitavas superiores com realimentação controlada.',
    state: buildPresetState({
      presetName: 'M5: Ascending Echoes',
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      modules: {
        feedbackMatrix: {
          bypass: false,
          mode: 'octaveCascade',
          feedback: 0.82,
          transfer: 0.62,
          interval: 12,
          center: 1000,
          diffusion: 0.18,
          damping: 0.25,
          excitation: 0.9,
          maxEnergy: 1.4,
          phaseMode: 'propagate',
          memorySlot: 'none',
          mix: 0.58,
        },
      },
    }),
  },
  {
    id: 'm5-subharmonic-apparition',
    milestone: 'm5',
    name: 'M5: Subharmonic Apparition',
    description: 'Energia espectral migrando progressivamente para regiões graves sub-harmônicas.',
    state: buildPresetState({
      presetName: 'M5: Subharmonic Apparition',
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      modules: {
        feedbackMatrix: {
          bypass: false,
          mode: 'downward',
          feedback: 0.84,
          transfer: 0.58,
          interval: 12,
          center: 800,
          diffusion: 0.25,
          damping: 0.45,
          excitation: 0.95,
          maxEnergy: 1.4,
          phaseMode: 'propagate',
          memorySlot: 'none',
          mix: 0.62,
        },
      },
    }),
  },
  {
    id: 'm5-spectral-orbit',
    milestone: 'm5',
    name: 'M5: Spectral Orbit',
    description: 'Ciclos contínuos de realimentação alternando energia entre 16 bandas espectrais.',
    state: buildPresetState({
      presetName: 'M5: Spectral Orbit',
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      modules: {
        feedbackMatrix: {
          bypass: false,
          mode: 'cyclic',
          feedback: 0.85,
          transfer: 0.72,
          interval: 6,
          center: 1000,
          diffusion: 0.22,
          damping: 0.3,
          excitation: 0.85,
          maxEnergy: 1.5,
          phaseMode: 'diffuse',
          memorySlot: 'none',
          mix: 0.64,
        },
      },
    }),
  },
  {
    id: 'm5-mirror-cascade',
    milestone: 'm5',
    name: 'M5: Mirror Cascade',
    description: 'Redistribuição espelhada em torno de 1 kHz combinada com Stretch & Warp sutil.',
    state: buildPresetState({
      presetName: 'M5: Mirror Cascade',
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      chainOrder: [
        'feedbackMatrix', 'warp', 'filter', 'quantizer', 'blur', 'delay', 'pitch', 'tracer',
        'decimator', 'phase', 'pan', 'vocoder', 'math', 'morph', 'contrast', 'selectiveFreeze',
        'bloom', 'resonator', 'diffusionReverb',
      ],
      modules: {
        feedbackMatrix: {
          bypass: false,
          mode: 'mirror',
          feedback: 0.78,
          transfer: 0.65,
          interval: 7,
          center: 1000,
          diffusion: 0.28,
          damping: 0.38,
          excitation: 0.85,
          maxEnergy: 1.4,
          phaseMode: 'propagate',
          memorySlot: 'none',
          mix: 0.6,
        },
        warp: {
          bypass: false,
          mode: 'wave',
          amount: 0.22,
          pivotHz: 1000,
          lfoRate: 0.25,
          mix: 1.0,
          phaseMode: 'vocoder',
        },
      },
    }),
  },

  // --- Combined M5 Chains (Sec 60) ---
  {
    id: 'm5-harmonic-cathedral',
    milestone: 'm5',
    name: 'M5: Harmonic Cathedral',
    description: 'Harmonic Resonator → Infinite Bloom → Spectral Diffusion Reverb: guitarra e notas transformadas em paisagem afinada.',
    state: buildPresetState({
      presetName: 'M5: Harmonic Cathedral',
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      chainOrder: [
        'resonator', 'bloom', 'diffusionReverb', 'filter', 'quantizer', 'blur', 'delay', 'pitch',
        'tracer', 'decimator', 'phase', 'pan', 'warp', 'vocoder', 'math', 'morph', 'contrast',
        'selectiveFreeze', 'feedbackMatrix',
      ],
      modules: {
        resonator: {
          bypass: false,
          mode: 'chord',
          root: 9, // A
          octave: 2,
          chord: 'major9',
          resonance: 0.8,
          decay: 3.5,
          excitation: 'direct',
          exciteGain: 1.15,
          width: 1.2,
          partials: 18,
          harmonicTilt: -0.2,
          damping: 0.35,
          spread: 0.45,
          mix: 0.55,
        },
        bloom: {
          bypass: false,
          mode: 'energy',
          mix: 0.45,
          captureGain: 0.75,
          attack: 0.28,
          decay: 8.0,
          infinite: false,
          diffusion: 0.25,
          damping: 0.45,
          threshold: 0.02,
          maxEnergy: 1.2,
          phaseMode: 'propagated',
          hold: false,
        },
        diffusionReverb: {
          bypass: false,
          mode: 'cloud',
          architecture: 'multiLayer',
          mix: 0.52,
          decay: 9.0,
          size: 0.88,
          density: 0.82,
          diffusion: 0.5,
          damping: 0.4,
          attack: 0.3,
          preDelay: 0.035,
          modulation: 0.28,
          width: 0.82,
          freeze: false,
        },
      },
    }),
  },
  {
    id: 'm5-percussive-orchestra',
    milestone: 'm5',
    name: 'M5: Percussive Orchestra',
    description: 'Contrast → Harmonic Resonator → Spectral Pan → Diffusion Reverb: ataques percussivos em acordes espacializados.',
    state: buildPresetState({
      presetName: 'M5: Percussive Orchestra',
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      chainOrder: [
        'contrast', 'resonator', 'pan', 'diffusionReverb', 'filter', 'quantizer', 'blur', 'delay',
        'pitch', 'tracer', 'decimator', 'phase', 'warp', 'vocoder', 'math', 'morph',
        'selectiveFreeze', 'bloom', 'feedbackMatrix',
      ],
      modules: {
        contrast: {
          bypass: false,
          mode: 'enhancePeaks',
          amount: 0.55,
          contrast: 1.8,
          threshold: 1.1,
          width: 0.5,
          outputComp: true,
        },
        resonator: {
          bypass: false,
          mode: 'chord',
          root: 2, // D
          octave: 3,
          chord: 'minor7',
          resonance: 0.86,
          decay: 3.2,
          excitation: 'transient',
          exciteGain: 1.45,
          width: 1.0,
          partials: 20,
          harmonicTilt: -0.1,
          damping: 0.32,
          spread: 0.5,
          mix: 0.68,
        },
        pan: {
          bypass: false,
          mode: 'alternate',
          width: 0.75,
          rate: 0.2,
        },
        diffusionReverb: {
          bypass: false,
          mode: 'harmonicSpace',
          architecture: 'multiLayer',
          mix: 0.42,
          decay: 4.5,
          size: 0.68,
          density: 0.72,
          diffusion: 0.38,
          damping: 0.35,
          attack: 0.15,
          preDelay: 0.02,
          modulation: 0.2,
          width: 0.75,
          freeze: false,
        },
      },
    }),
  },
  {
    id: 'm5-spectral-regenerator',
    milestone: 'm5',
    name: 'M5: Spectral Regenerator',
    description: 'Feedback Matrix → Harmonic Resonator → Diffusion Reverb: redistribuição e ressonância regenerativa.',
    state: buildPresetState({
      presetName: 'M5: Spectral Regenerator',
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      chainOrder: [
        'feedbackMatrix', 'resonator', 'diffusionReverb', 'filter', 'quantizer', 'blur', 'delay',
        'pitch', 'tracer', 'decimator', 'phase', 'pan', 'warp', 'vocoder', 'math', 'morph',
        'contrast', 'selectiveFreeze', 'bloom',
      ],
      modules: {
        feedbackMatrix: {
          bypass: false,
          mode: 'harmonicCascade',
          feedback: 0.76,
          transfer: 0.55,
          interval: 7,
          center: 1000,
          diffusion: 0.22,
          damping: 0.35,
          excitation: 0.8,
          maxEnergy: 1.3,
          phaseMode: 'propagate',
          memorySlot: 'none',
          mix: 0.52,
        },
        resonator: {
          bypass: false,
          mode: 'scale',
          root: 9,
          octave: 2,
          scale: 'dorian',
          resonance: 0.75,
          decay: 3.0,
          excitation: 'direct',
          exciteGain: 1.05,
          width: 1.0,
          partials: 18,
          harmonicTilt: -0.15,
          damping: 0.38,
          spread: 0.45,
          mix: 0.55,
        },
        diffusionReverb: {
          bypass: false,
          mode: 'glass',
          architecture: 'multiLayer',
          mix: 0.46,
          decay: 5.5,
          size: 0.72,
          density: 0.75,
          diffusion: 0.45,
          damping: 0.3,
          attack: 0.2,
          preDelay: 0.025,
          modulation: 0.25,
          width: 0.75,
          freeze: false,
        },
      },
    }),
  },
  {
    id: 'm5-ghost-instrument',
    milestone: 'm5',
    name: 'M5: Ghost Instrument',
    description: 'Memory Morph (M1) → Harmonic Resonator → Selective Freeze: assinatura tímbrica armazenada em ressonâncias sustentadas.',
    factoryMemorySlots: { M1: 'organEnvelope' },
    state: buildPresetState({
      presetName: 'M5: Ghost Instrument',
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      chainOrder: [
        'morph', 'resonator', 'selectiveFreeze', 'filter', 'quantizer', 'blur', 'delay', 'pitch',
        'tracer', 'decimator', 'phase', 'pan', 'warp', 'vocoder', 'math', 'contrast', 'bloom',
        'diffusionReverb', 'feedbackMatrix',
      ],
      modules: {
        morph: {
          bypass: false,
          source: 'M1',
          mode: 'envelope',
          morph: 0.62,
          bGain: 1.0,
          normalization: 'energyMatch',
          phaseMode: 'phaseA',
          envResolution: 24,
          envSmooth: 2,
          response: 0.04,
          maxGain: 4.0,
          freqMin: 80,
          freqMax: 14000,
          outputComp: true,
        },
        resonator: {
          bypass: false,
          mode: 'harmonic',
          root: 0, // C
          octave: 2,
          resonance: 0.8,
          decay: 3.4,
          excitation: 'direct',
          exciteGain: 1.1,
          width: 1.0,
          partials: 16,
          harmonicTilt: -0.25,
          damping: 0.35,
          spread: 0.4,
          mix: 0.58,
        },
        selectiveFreeze: {
          bypass: false,
          hold: true,
          amount: 0.48,
          selectMode: 'peak',
          phaseMode: 'coherent',
          freqMin: 180,
          freqMax: 6000,
          threshold: 1.35,
          attack: 0.12,
          release: 0.4,
          decay: 0.15,
          diffusion: 0.25,
          source: 'local',
        },
      },
    }),
  },

  // =========================================================================
  // M6 — Modulation, Transport & Spectral Sequencing (8 Dynamic Presets)
  // =========================================================================

  {
    id: 'm6-spectral-arpeggiator',
    milestone: 'm6',
    name: 'M6: Spectral Arpeggiator',
    description: 'Memory Sequencer (M1→M2→M3→M4) em 1/8 direcionado ao Spectral Math + Delay sincronizado em 1/8d.',
    factoryMemorySlots: {
      M1: 'organEnvelope',
      M2: 'minor9Chord',
      M3: 'vocalFormants',
      M4: 'crystallineBell',
    },
    state: buildPresetState({
      presetName: 'M6: Spectral Arpeggiator',
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      modules: {
        filter: { bypass: true },
        math: {
          bypass: false,
          source: 'memSeq',
          operation: 'multiply',
          amount: 0.85,
          bGain: 1.2,
          normalization: 'mask01',
          outputComp: true,
        },
        delay: {
          bypass: false,
          syncMode: 'sync',
          syncDivision: '1/8d',
          feedback: 0.48,
          spread: 0.2,
          mix: 0.42,
        },
      },
      modulation: {
        transport: { bpm: 120, playing: true, timeSignatureNumerator: 4, timeSignatureDenominator: 4 },
        memorySequencer: {
          enabled: true,
          division: '1/8',
          length: 4,
          direction: 'forward',
          transitionMode: 'crossfade',
          crossfadeMs: 25,
          emptySlotPolicy: 'hold',
          steps: [
            { slotId: 'M1', enabled: true, probability: 1.0 },
            { slotId: 'M2', enabled: true, probability: 1.0 },
            { slotId: 'M3', enabled: true, probability: 1.0 },
            { slotId: 'M4', enabled: true, probability: 1.0 },
          ],
        },
      },
    }),
  },
  {
    id: 'm6-timbre-sequencer',
    milestone: 'm6',
    name: 'M6: Timbre Sequencer',
    description: 'Memory Sequencer alternando envelopes instrumentais (M1↔M3↔M4) no Envelope Morph com Pan sincronizado.',
    factoryMemorySlots: {
      M1: 'organEnvelope',
      M3: 'vocalFormants',
      M4: 'crystallineBell',
    },
    state: buildPresetState({
      presetName: 'M6: Timbre Sequencer',
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      modules: {
        filter: { bypass: true },
        morph: {
          bypass: false,
          source: 'memSeq',
          mode: 'envelope',
          morph: 0.72,
          outputComp: true,
        },
        pan: {
          bypass: false,
          mode: 'drift',
          syncMode: 'sync',
          syncDivision: '1/2',
          width: 0.8,
        },
      },
      modulation: {
        transport: { bpm: 112, playing: true, timeSignatureNumerator: 4, timeSignatureDenominator: 4 },
        memorySequencer: {
          enabled: true,
          division: '1/4',
          length: 3,
          direction: 'pingPong',
          transitionMode: 'envelopeMorph',
          crossfadeMs: 60,
          emptySlotPolicy: 'hold',
          steps: [
            { slotId: 'M1', enabled: true, probability: 1.0 },
            { slotId: 'M3', enabled: true, probability: 1.0 },
            { slotId: 'M4', enabled: true, probability: 1.0 },
          ],
        },
      },
    }),
  },
  {
    id: 'm6-resonant-progression',
    milestone: 'm6',
    name: 'M6: Resonant Progression',
    description: 'Memory Sequencer alimentando Memory Resonator + Macro Atmosphere controlando Reverb, Bloom e Contrast.',
    factoryMemorySlots: {
      M2: 'minor9Chord',
      M4: 'crystallineBell',
    },
    state: buildPresetState({
      presetName: 'M6: Resonant Progression',
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      modules: {
        filter: { bypass: true },
        resonator: {
          bypass: false,
          mode: 'memory',
          memorySlot: 'memSeq',
          resonance: 0.82,
          decay: 3.4,
          excitation: 'direct',
          exciteGain: 1.2,
          partials: 16,
          damping: 0.35,
          mix: 0.65,
        },
        diffusionReverb: {
          bypass: false,
          mode: 'cloud',
          architecture: 'multiLayer',
          mix: 0.45,
          decay: 6.5,
          size: 0.8,
          density: 0.75,
          width: 0.8,
        },
      },
      modulation: {
        transport: { bpm: 96, playing: true, timeSignatureNumerator: 4, timeSignatureDenominator: 4 },
        macros: [
          {
            id: 'macro1',
            name: 'Atmosphere',
            value: 0.5,
            defaultValue: 0.5,
            smoothingMs: 20,
            assignments: [
              { destinationId: 'diffusionReverb.mix', min: 0.2, max: 0.85, invert: false, curve: 'linear' },
              { destinationId: 'diffusionReverb.diffusion', min: 0.25, max: 0.85, invert: false, curve: 'linear' },
              { destinationId: 'resonator.damping', min: 0.15, max: 0.7, invert: true, curve: 'linear' },
            ],
          },
        ],
        memorySequencer: {
          enabled: true,
          division: '1bar',
          length: 2,
          direction: 'forward',
          transitionMode: 'step',
          emptySlotPolicy: 'hold',
          steps: [
            { slotId: 'M2', enabled: true, probability: 1.0 },
            { slotId: 'M4', enabled: true, probability: 1.0 },
          ],
        },
      },
    }),
  },
  {
    id: 'm6-breathing-contrast',
    milestone: 'm6',
    name: 'M6: Breathing Contrast',
    description: 'ENV 1 (Input A) modulando Spectral Contrast, Resonator Excitation e Reverb Mix em resposta à dinâmica.',
    state: buildPresetState({
      presetName: 'M6: Breathing Contrast',
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      modules: {
        filter: { bypass: true },
        contrast: {
          bypass: false,
          mode: 'enhancePeaks',
          amount: 0.25,
          contrast: 2.0,
          outputComp: true,
        },
        resonator: {
          bypass: false,
          mode: 'chord',
          root: 9,
          octave: 2,
          chord: 'minor9',
          exciteGain: 0.6,
          decay: 3.2,
          mix: 0.5,
        },
        diffusionReverb: {
          bypass: false,
          mode: 'glass',
          architecture: 'compact',
          mix: 0.25,
          decay: 5.0,
          width: 0.75,
        },
      },
      modulation: {
        transport: { bpm: 120, playing: true, timeSignatureNumerator: 4, timeSignatureDenominator: 4 },
        envelopes: [
          {
            id: 'env1',
            enabled: true,
            source: 'inputA',
            detector: 'rms',
            stereoMode: 'linkedRms',
            attackMs: 10,
            releaseMs: 180,
            sensitivity: 2.2,
            threshold: 0.01,
            hysteresis: 0.004,
            curve: 'logarithmic',
          },
        ],
        routes: [
          { id: 'r_env_con', enabled: true, sourceId: 'env1', destinationId: 'contrast.amount', depth: 0.65, curve: 'linear', polarity: 'unipolar', combineMode: 'additive' },
          { id: 'r_env_res', enabled: true, sourceId: 'env1', destinationId: 'resonator.exciteGain', depth: 0.55, curve: 'linear', polarity: 'unipolar', combineMode: 'additive' },
          { id: 'r_env_rev', enabled: true, sourceId: 'env1', destinationId: 'diffusionReverb.mix', depth: 0.45, curve: 'smoothstep', polarity: 'unipolar', combineMode: 'additive' },
        ],
      },
    }),
  },
  {
    id: 'm6-flux-driven-bloom',
    milestone: 'm6',
    name: 'M6: Flux-Driven Bloom',
    description: 'Spectral Flux modulando Feedback Matrix Transfer e disparando capturas automáticas no Selective Freeze.',
    state: buildPresetState({
      presetName: 'M6: Flux-Driven Bloom',
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      modules: {
        filter: { bypass: true },
        selectiveFreeze: {
          bypass: false,
          hold: true,
          amount: 0.5,
          selectMode: 'peak',
          phaseMode: 'coherent',
        },
        feedbackMatrix: {
          bypass: false,
          mode: 'octaveCascade',
          timeMode: 'timeNormalized',
          feedback: 0.8,
          transfer: 0.35,
          mix: 0.55,
        },
      },
      modulation: {
        transport: { bpm: 120, playing: true, timeSignatureNumerator: 4, timeSignatureDenominator: 4 },
        spectralSources: { source: 'inputA', fluxSensitivity: 3.0, smoothingMs: 12 },
        routes: [
          { id: 'r_flux_fb', enabled: true, sourceId: 'spectralFlux', destinationId: 'feedbackMatrix.transfer', depth: 0.55, curve: 'linear', polarity: 'unipolar', combineMode: 'additive' },
        ],
        triggers: [
          { id: 't_flux_frz', enabled: true, source: 'spectralFluxThreshold', destination: 'selectiveFreezeCapture', threshold: 0.35, hysteresis: 0.1, minRetriggerMs: 180, quantize: 'immediate' },
        ],
      },
    }),
  },
  {
    id: 'm6-rhythmic-warp-steps',
    milestone: 'm6',
    name: 'M6: Rhythmic Warp Steps',
    description: 'SEQ 1 (1/16 com swing) modulando Spectral Warp e SEQ 2 modulando Feedback Transfer em sincronia.',
    state: buildPresetState({
      presetName: 'M6: Rhythmic Warp Steps',
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      modules: {
        filter: { bypass: true },
        warp: {
          bypass: false,
          mode: 'wave',
          amount: 0.0,
          pivotHz: 500,
          mix: 0.85,
          phaseMode: 'vocoder',
        },
        feedbackMatrix: {
          bypass: false,
          mode: 'cyclic',
          timeMode: 'timeNormalized',
          feedback: 0.78,
          transfer: 0.25,
          mix: 0.5,
        },
      },
      modulation: {
        transport: { bpm: 128, playing: true, timeSignatureNumerator: 4, timeSignatureDenominator: 4 },
        stepSequencers: [
          {
            id: 'seq1',
            enabled: true,
            division: '1/16',
            length: 8,
            direction: 'forward',
            swing: 0.2,
            globalGlide: 0.15,
            steps: [
              { value: 0.1, enabled: true, probability: 1.0, glide: 0 },
              { value: 0.8, enabled: true, probability: 1.0, glide: 0 },
              { value: 0.35, enabled: true, probability: 0.9, glide: 0 },
              { value: 0.95, enabled: true, probability: 1.0, glide: 0.2 },
              { value: 0.2, enabled: true, probability: 1.0, glide: 0 },
              { value: 0.7, enabled: true, probability: 0.85, glide: 0 },
              { value: 0.5, enabled: true, probability: 1.0, glide: 0 },
              { value: 0.9, enabled: true, probability: 1.0, glide: 0.3 },
            ],
          },
          {
            id: 'seq2',
            enabled: true,
            division: '1/8',
            length: 4,
            direction: 'pingPong',
            swing: 0,
            globalGlide: 0.1,
            steps: [
              { value: 0.2, enabled: true, probability: 1.0, glide: 0 },
              { value: 0.75, enabled: true, probability: 1.0, glide: 0 },
              { value: 0.45, enabled: true, probability: 1.0, glide: 0 },
              { value: 0.9, enabled: true, probability: 1.0, glide: 0 },
            ],
          },
        ],
        routes: [
          { id: 'r_seq1_warp', enabled: true, sourceId: 'seq1', destinationId: 'warp.amount', depth: 0.7, curve: 'linear', polarity: 'unipolar', combineMode: 'absolute', min: 0.25, max: 0.85 },
          { id: 'r_seq2_fb', enabled: true, sourceId: 'seq2', destinationId: 'feedbackMatrix.transfer', depth: 0.8, curve: 'linear', polarity: 'unipolar', combineMode: 'absolute', min: 0.15, max: 0.9 },
        ],
      },
    }),
  },
  {
    id: 'm6-quadrature-pan-morph',
    milestone: 'm6',
    name: 'M6: Quadrature Pan & Morph',
    description: 'LFO 1 (0°) em Spectral Pan Width e LFO 2 (90°) em Morph, criando movimento espectral em quadratura.',
    factoryMemorySlots: { M3: 'vocalFormants' },
    state: buildPresetState({
      presetName: 'M6: Quadrature Pan & Morph',
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      modules: {
        filter: { bypass: true },
        morph: { bypass: false, source: 'M3', mode: 'envelope', morph: 0.5, outputComp: true },
        pan: { bypass: false, mode: 'alternate', width: 0.5 },
        delay: { bypass: false, syncMode: 'sync', syncDivision: '1/8t', feedback: 0.42, mix: 0.35 },
      },
      modulation: {
        transport: { bpm: 118, playing: true, timeSignatureNumerator: 4, timeSignatureDenominator: 4 },
        lfos: [
          { id: 'lfo1', enabled: true, waveform: 'sine', rateMode: 'sync', division: '1bar', phaseOffsetDeg: 0, depth: 1.0, polarity: 'bipolar' },
          { id: 'lfo2', enabled: true, waveform: 'sine', rateMode: 'sync', division: '1bar', phaseOffsetDeg: 90, depth: 1.0, polarity: 'bipolar' },
        ],
        routes: [
          { id: 'r_lfo1_pan', enabled: true, sourceId: 'lfo1', destinationId: 'pan.width', depth: 0.45, curve: 'linear', polarity: 'bipolar', combineMode: 'additive' },
          { id: 'r_lfo2_morph', enabled: true, sourceId: 'lfo2', destinationId: 'morph.morph', depth: 0.4, curve: 'linear', polarity: 'bipolar', combineMode: 'additive' },
        ],
      },
    }),
  },
  {
    id: 'm6-centroid-glass-cathedral',
    milestone: 'm6',
    name: 'M6: Centroid Glass Cathedral',
    description: 'Spectral Centroid e Band High modulam difusão e brilho do Diffusion Reverb em tempo real.',
    state: buildPresetState({
      presetName: 'M6: Centroid Glass Cathedral',
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      modules: {
        filter: { bypass: true },
        diffusionReverb: {
          bypass: false,
          mode: 'glass',
          architecture: 'multiLayer',
          mix: 0.52,
          decay: 8.0,
          size: 0.85,
          density: 0.72,
          diffusion: 0.35,
          damping: 0.3,
          width: 0.82,
        },
      },
      modulation: {
        transport: { bpm: 100, playing: true, timeSignatureNumerator: 4, timeSignatureDenominator: 4 },
        spectralSources: { source: 'inputA', bandMode: 'relative', centroidLogScale: true, smoothingMs: 25 },
        routes: [
          { id: 'r_cent_diff', enabled: true, sourceId: 'spectralCentroid', destinationId: 'diffusionReverb.diffusion', depth: 0.5, curve: 'smoothstep', polarity: 'unipolar', combineMode: 'additive' },
          { id: 'r_hi_dens', enabled: true, sourceId: 'bandHigh', destinationId: 'diffusionReverb.density', depth: 0.25, curve: 'linear', polarity: 'unipolar', combineMode: 'additive' },
        ],
      },
    }),
  },

  // --- 8 Additional M6.1 Presets (Total = 77) ---
  {
    id: 'm61-pulse-gate-shimmer',
    milestone: 'm6_1',
    name: 'M6.1: Pulse Gate Shimmer',
    description: 'LFO pulsante em 1/8 sincronizado modulando contraste e Delay 1/8d sobre cauda Infinite Bloom.',
    usageInstructions: 'Ajuste o BPM no Transport Global ou use Tap Tempo; ideal para guitarras limpas e arpejos.',
    recommendedStft: { fftSize: 1024, overlap: 4 },
    state: buildPresetState({
      presetName: 'M6.1: Pulse Gate Shimmer',
      global: { fftSize: 1024, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      modules: {
        filter: { bypass: true },
        contrast: { bypass: false, mode: 'enhancePeaks', amount: 0.45, contrast: 1.6 },
        delay: { bypass: false, syncMode: 'sync', syncDivision: '1/8d', feedback: 0.52, mix: 0.48 },
        bloom: { bypass: false, mode: 'harmonic', mix: 0.55, decay: 4.5, diffusion: 0.5, damping: 0.35 },
      },
      modulation: {
        transport: { bpm: 120, playing: true, timeSignatureNumerator: 4, timeSignatureDenominator: 4 },
        lfos: [
          { id: 'lfo1', enabled: true, waveform: 'pulse', pulseWidth: 0.35, rateMode: 'sync', division: '1/8', depth: 0.8, polarity: 'unipolar' },
        ],
        routes: [
          { id: 'r61_pulse_mix', enabled: true, sourceId: 'lfo1', destinationId: 'delay.mix', depth: 0.55, curve: 'linear', polarity: 'unipolar', combineMode: 'additive' },
          { id: 'r61_pulse_cont', enabled: true, sourceId: 'lfo1', destinationId: 'contrast.amount', depth: 0.4, curve: 'smoothstep', polarity: 'unipolar', combineMode: 'additive' },
        ],
      },
    }),
  },
  {
    id: 'm61-envelope-ducking-reverb',
    milestone: 'm6_1',
    name: 'M6.1: Envelope Ducking Reverb',
    description: 'Envelope Follower invertido abaixa o Mix do Spectral Reverb durante notas tocadas e abre na pausa.',
    usageInstructions: 'Toque frases espaçadas em voz, piano ou guitarra; regule Sensibilidade em Fontes → Env 1.',
    recommendedStft: { fftSize: 2048, overlap: 4 },
    state: buildPresetState({
      presetName: 'M6.1: Envelope Ducking Reverb',
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      modules: {
        filter: { bypass: true },
        diffusionReverb: { bypass: false, mode: 'cloud', architecture: 'multiLayer', mix: 0.72, decay: 7.5, size: 0.8, density: 0.78, diffusion: 0.6, damping: 0.35, width: 0.85 },
      },
      modulation: {
        transport: { bpm: 105, playing: true, timeSignatureNumerator: 4, timeSignatureDenominator: 4 },
        envelopes: [
          { id: 'env1', enabled: true, source: 'inputA', detector: 'rms', attackMs: 8, releaseMs: 280, sensitivity: 2.2, threshold: 0.02, curve: 'smoothstep', invert: true },
        ],
        routes: [
          { id: 'r61_duck_rev', enabled: true, sourceId: 'env1', destinationId: 'diffusionReverb.mix', depth: 0.65, curve: 'linear', polarity: 'unipolar', combineMode: 'absolute' },
        ],
      },
    }),
  },
  {
    id: 'm61-macro-morph-sculpture',
    milestone: 'm6_1',
    name: 'M6.1: Macro Morph Sculpture',
    description: 'Macro 1 esculpe simultaneamente posição Morph, brilho no Resonator e profundidade espacial do Reverb.',
    usageInstructions: 'Deslize o Macro 1 na barra superior de Performance Macros ou associe a um knob MIDI.',
    recommendedStft: { fftSize: 1024, overlap: 4 },
    factoryMemorySlots: { M1: 'vocalFormants', M2: 'minor9Chord' },
    state: buildPresetState({
      presetName: 'M6.1: Macro Morph Sculpture',
      global: { fftSize: 1024, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      modules: {
        filter: { bypass: true },
        morph: { bypass: false, source: 'M1', mode: 'envelope', morph: 0.35, outputComp: true },
        diffusionReverb: { bypass: false, mode: 'glass', architecture: 'compact', mix: 0.32, decay: 3.8, size: 0.55, diffusion: 0.45, damping: 0.3, width: 0.75 },
      },
      modulation: {
        transport: { bpm: 112, playing: true, timeSignatureNumerator: 4, timeSignatureDenominator: 4 },
        macros: [
          {
            id: 'macro1',
            name: 'Escultura',
            value: 0.35,
            defaultValue: 0.35,
            smoothingMs: 18,
            assignments: [
              { destinationId: 'morph.morph', min: 0.05, max: 0.95, invert: false, curve: 'smoothstep' },
              { destinationId: 'diffusionReverb.mix', min: 0.15, max: 0.78, invert: false, curve: 'linear' },
              { destinationId: 'diffusionReverb.diffusion', min: 0.25, max: 0.85, invert: false, curve: 'linear' },
            ],
          },
        ],
      },
    }),
  },
  {
    id: 'm61-memseq-morph-cadence',
    milestone: 'm6_1',
    name: 'M6.1: Memory Cadence Morph',
    description: 'Memory Sequencer alterna M1→M2→M3 com transições envelopeMorph suaves em compasso de 4/4.',
    usageInstructions: 'Experimente outros modos de transição na aba Sequencers (crossfade, magnitudeMorph, hold).',
    recommendedStft: { fftSize: 2048, overlap: 4 },
    factoryMemorySlots: { M1: 'organEnvelope', M2: 'minor9Chord', M3: 'crystallineBell' },
    state: buildPresetState({
      presetName: 'M6.1: Memory Cadence Morph',
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      modules: {
        filter: { bypass: true },
        morph: { bypass: false, source: 'memSeq', mode: 'envelope', morph: 0.72, outputComp: true },
        pan: { bypass: false, mode: 'drift', width: 0.68, syncMode: 'sync', syncDivision: '1/2' },
      },
      modulation: {
        transport: { bpm: 96, playing: true, timeSignatureNumerator: 4, timeSignatureDenominator: 4 },
        memorySequencer: {
          enabled: true,
          division: '1/2',
          length: 4,
          direction: 'forward',
          transitionMode: 'envelopeMorph',
          crossfadeMs: 120,
          emptySlotPolicy: 'hold',
          steps: [
            { slotId: 'M1', enabled: true, probability: 1 },
            { slotId: 'M2', enabled: true, probability: 1 },
            { slotId: 'M3', enabled: true, probability: 1 },
            { slotId: 'M2', enabled: true, probability: 1 },
          ],
        },
      },
    }),
  },
  {
    id: 'm61-oneshot-transient-bloom',
    milestone: 'm6_1',
    name: 'M6.1: One-Shot Transient Bloom',
    description: 'Ataques detectados por Spectral Flux disparam um LFO One-Shot que expande o Mix de Infinite Bloom.',
    usageInstructions: 'Ideal para bateria esparsa ou notas picadas; clique em "Disparar" ou envie áudio com transientes.',
    recommendedStft: { fftSize: 1024, overlap: 4 },
    state: buildPresetState({
      presetName: 'M6.1: One-Shot Transient Bloom',
      global: { fftSize: 1024, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      modules: {
        filter: { bypass: true },
        bloom: { bypass: false, mode: 'harmonic', mix: 0.35, decay: 5.5, diffusion: 0.65, damping: 0.4, attack: 0.04 },
      },
      modulation: {
        transport: { bpm: 120, playing: true, timeSignatureNumerator: 4, timeSignatureDenominator: 4 },
        spectralSources: { source: 'inputA', fluxSensitivity: 3.2, smoothingMs: 12 },
        lfos: [
          { id: 'lfo1', enabled: true, waveform: 'expFall', rateMode: 'oneShot', division: '1/2', depth: 1.0, polarity: 'unipolar', oneShotEndBehavior: 'returnRest' },
        ],
        routes: [
          { id: 'r61_os_mix', enabled: true, sourceId: 'lfo1', destinationId: 'bloom.mix', depth: 0.55, curve: 'linear', polarity: 'unipolar', combineMode: 'additive' },
        ],
        triggers: [
          { id: 't61_flux_os', enabled: true, source: 'spectralFluxThreshold', destination: 'lfo1Trigger', threshold: 0.35, hysteresis: 0.1, minRetriggerMs: 120, quantize: 'immediate' },
        ],
      },
    }),
  },
  {
    id: 'm61-swing-step-filter-arp',
    milestone: 'm6_1',
    name: 'M6.1: Swing Step Warp Arp',
    description: 'Step Sequencer 2 com Swing e Glide modula Warp + Quantizer em andamento sincopado.',
    usageInstructions: 'Desenhe novas alturas de passo na aba Sequencers → SEQ 2.',
    recommendedStft: { fftSize: 1024, overlap: 4 },
    state: buildPresetState({
      presetName: 'M6.1: Swing Step Warp Arp',
      global: { fftSize: 1024, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      modules: {
        filter: { bypass: true },
        quantizer: { bypass: false, root: 9, scale: 'minor9', depth: 0.85, sharpness: 0.7 },
        warp: { bypass: false, mode: 'wave', amount: 0.0, pivotHz: 520, lfoRate: 0, mix: 0.9 },
      },
      modulation: {
        transport: { bpm: 124, playing: true, timeSignatureNumerator: 4, timeSignatureDenominator: 4 },
        stepSequencers: [
          {},
          {
            id: 'seq2',
            enabled: true,
            division: '1/16',
            length: 8,
            direction: 'forward',
            swing: 0.35,
            globalGlide: 0.25,
            steps: [
              { value: 0.2, enabled: true, probability: 1, glide: 0 },
              { value: 0.65, enabled: true, probability: 1, glide: 0.2 },
              { value: 0.4, enabled: true, probability: 1, glide: 0 },
              { value: 0.9, enabled: true, probability: 1, glide: 0.3 },
              { value: 0.3, enabled: true, probability: 0.85, glide: 0 },
              { value: 0.75, enabled: true, probability: 1, glide: 0 },
              { value: 0.5, enabled: true, probability: 1, glide: 0.2 },
              { value: 0.95, enabled: true, probability: 1, glide: 0 },
            ],
          },
        ],
        routes: [
          { id: 'r61_seq2_warp', enabled: true, sourceId: 'seq2', destinationId: 'warp.amount', depth: 0.55, curve: 'linear', polarity: 'bipolar', combineMode: 'additive' },
        ],
      },
    }),
  },
  {
    id: 'm61-spectral-flatness-phase-cloud',
    milestone: 'm6_1',
    name: 'M6.1: Spectral Flatness Phase Cloud',
    description: 'Consoantes e trechos ruidosos (Spectral Flatness) espalham fase e largura estéreo no Phase Mangler e Pan.',
    usageInstructions: 'Cante, fale ou envie guitarra com palhetada forte: partes ruidosas abrem em nuvem estéreo.',
    recommendedStft: { fftSize: 2048, overlap: 4 },
    state: buildPresetState({
      presetName: 'M6.1: Spectral Flatness Phase Cloud',
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      modules: {
        filter: { bypass: true },
        phase: { bypass: false, jitter: 0.15, crush: 0, zeroPhase: false },
        pan: { bypass: false, mode: 'alternate', width: 0.35 },
        diffusionReverb: { bypass: false, mode: 'cloud', architecture: 'compact', mix: 0.45, decay: 4.0, size: 0.6, diffusion: 0.4, damping: 0.4, width: 0.8 },
      },
      modulation: {
        transport: { bpm: 100, playing: true, timeSignatureNumerator: 4, timeSignatureDenominator: 4 },
        spectralSources: { source: 'inputA', smoothingMs: 30 },
        routes: [
          { id: 'r61_flat_jit', enabled: true, sourceId: 'spectralFlatness', destinationId: 'phase.jitter', depth: 0.75, curve: 'smoothstep', polarity: 'unipolar', combineMode: 'additive' },
          { id: 'r61_flat_pan', enabled: true, sourceId: 'spectralFlatness', destinationId: 'pan.width', depth: 0.6, curve: 'linear', polarity: 'unipolar', combineMode: 'additive' },
        ],
      },
    }),
  },
  {
    id: 'm61-harmonic-midi-performance-rig',
    milestone: 'm6_1',
    name: 'M6.1: Live Macro Performance Rig',
    description: 'Rig de palco completo: Resonator em Minor 9 + Spectral Delay Sync + Diffusion Reverb mapeados nos Macros 1–3.',
    usageInstructions: 'Use FFT 1024/4x para resposta ágil ao vivo e controle Brilho (Macro 1), Espaço (Macro 2) e Eco (Macro 3).',
    recommendedStft: { fftSize: 1024, overlap: 4 },
    state: buildPresetState({
      presetName: 'M6.1: Live Macro Performance Rig',
      global: { fftSize: 1024, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      modules: {
        filter: { bypass: true },
        resonator: { bypass: false, mode: 'chord', root: 4, chord: 'minor9', excitation: 'continuous', mix: 0.45, decay: 2.2, resonance: 0.68, damping: 0.35, harmonicTilt: 0.1, spread: 0.65 },
        delay: { bypass: false, syncMode: 'sync', syncDivision: '1/4', feedback: 0.38, spread: 0.15, mix: 0.28 },
        diffusionReverb: { bypass: false, mode: 'harmonicSpace', architecture: 'compact', mix: 0.42, decay: 4.2, size: 0.65, diffusion: 0.62, damping: 0.4, width: 0.85 },
      },
      modulation: {
        transport: { bpm: 116, playing: true, timeSignatureNumerator: 4, timeSignatureDenominator: 4 },
        macros: [
          {
            id: 'macro1',
            name: 'Ressonar',
            value: 0.45,
            defaultValue: 0.45,
            smoothingMs: 15,
            assignments: [
              { destinationId: 'resonator.mix', min: 0, max: 0.9, invert: false, curve: 'linear' },
              { destinationId: 'resonator.resonance', min: 0.2, max: 0.92, invert: false, curve: 'linear' },
            ],
          },
          {
            id: 'macro2',
            name: 'Espaço',
            value: 0.42,
            defaultValue: 0.42,
            smoothingMs: 15,
            assignments: [
              { destinationId: 'diffusionReverb.mix', min: 0.05, max: 0.88, invert: false, curve: 'linear' },
              { destinationId: 'diffusionReverb.decay', min: 0.3, max: 0.85, invert: false, curve: 'linear' },
            ],
          },
          {
            id: 'macro3',
            name: 'Ecos',
            value: 0.28,
            defaultValue: 0.28,
            smoothingMs: 15,
            assignments: [
              { destinationId: 'delay.mix', min: 0, max: 0.78, invert: false, curve: 'linear' },
              { destinationId: 'delay.feedback', min: 0.1, max: 0.82, invert: false, curve: 'linear' },
            ],
          },
        ],
        midiBindings: [
          { id: 'midi_cc71_m1', channel: 0, messageType: 'cc', controller: 71, destination: 'macro1', mode: 'continuous', takeoverMode: 'pickup' },
          { id: 'midi_cc74_m2', channel: 0, messageType: 'cc', controller: 74, destination: 'macro2', mode: 'continuous', takeoverMode: 'pickup' },
        ],
      },
    }),
  },

  // --- M7 Creative Presets (78..95): Spectral Time & Transformation ---

  {
    id: 'm7-granular-cloud',
    milestone: 'm7',
    name: 'M7: Nuvem Granular Espectral',
    description: 'Nuvem densa de grãos espectrais difusos com jitter de posição e espalhamento estéreo.',
    usageInstructions: 'Toque acordes sustentados ou voz e ajuste Position (Idade) e Density no Granulator.',
    recommendedSource: 'Guitarra, sintetizador ou voz ao vivo',
    memoryNotes: 'Timeline Standard 2.0s Estéreo (~1.5 MB em FFT 2048).',
    recordingInstructions: 'Módulo captura continuamente em buffer circular sem precisar apertar REC.',
    bpm: 96,
    recommendedStft: { fftSize: 2048, overlap: 4 },
    state: buildPresetState({
      presetName: 'M7: Nuvem Granular Espectral',
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      modules: {
        granulator: { bypass: false, capacityProfile: 'standard', source: 'moduleInput', mix: 0.72, grainSizeMs: 240, density: 12, position: 0.25, positionJitter: 0.45, rate: 0.75, reverseProb: 0.35, pitchSemitones: 0, pitchJitter: 0.25, envelope: 'gaussian', phaseMode: 'diffuse', spread: 0.85, stereoMode: 'panPerGrain' },
        diffusionReverb: { bypass: false, mix: 0.35, decay: 3.6, diffusion: 0.7, damping: 0.35, width: 0.9 },
      },
    }),
  },
  {
    id: 'm7-crystalline-grains',
    milestone: 'm7',
    name: 'M7: Grãos Cristalinos (+12/+7)',
    description: 'Grãos agudos transpostos uma oitava acima com fase propagada coerente e brilho aéreo.',
    usageInstructions: 'Excelente sobre notas dedilhadas, piano ou pad harmônico.',
    recommendedSource: 'Piano, violão ou synth plucked',
    memoryNotes: 'Timeline Standard 2.0s Estéreo (magPhaseIf).',
    recordingInstructions: 'Use Hold History para congelar uma nuvem cintilante instantânea.',
    bpm: 105,
    recommendedStft: { fftSize: 2048, overlap: 4 },
    state: buildPresetState({
      presetName: 'M7: Grãos Cristalinos (+12/+7)',
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      modules: {
        granulator: { bypass: false, capacityProfile: 'standard', source: 'moduleInput', mix: 0.65, grainSizeMs: 160, density: 14, position: 0.15, positionJitter: 0.25, rate: 1.0, pitchSemitones: 12, pitchJitter: 0.5, envelope: 'hann', phaseMode: 'propagate', bandMode: 'band', freqMin: 300, freqMax: 14000, spread: 0.75 },
        resonator: { bypass: false, mode: 'chord', root: 0, chord: 'fifths', excitation: 'continuous', mix: 0.25, decay: 1.8, resonance: 0.45 },
      },
    }),
  },
  {
    id: 'm7-frozen-texture-scan',
    milestone: 'm7',
    name: 'M7: Varredura de Textura Congelada',
    description: 'Modo Scan contínuo sobre histórico espectral longo com grãos suaves e smear sutil.',
    usageInstructions: 'Ative Hold History após tocar uma frase para varrer a fotografia temporal livremente.',
    recommendedSource: 'Voz, cordas ou ruído texturizado',
    memoryNotes: 'Timeline Extended 4.0s Estéreo (8 vozes).',
    recordingInstructions: 'Clique em Hold History depois de alimentar o histórico por 2–4 segundos.',
    bpm: 84,
    recommendedStft: { fftSize: 2048, overlap: 4 },
    state: buildPresetState({
      presetName: 'M7: Varredura de Textura Congelada',
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      modules: {
        granulator: { bypass: false, capacityProfile: 'extended', source: 'moduleInput', mix: 0.8, grainSizeMs: 280, density: 10, position: 0.5, positionMode: 'scan', positionJitter: 0.15, rate: 0.5, envelope: 'trapezoid', phaseMode: 'propagate', spread: 0.7 },
        smear: { bypass: false, amount: 0.4, freqWidth: 0.22, timeWidth: 0.5, direction: 'symmetric', kernel: 'gaussian', phaseMode: 'coherentSpread', mix: 0.55 },
      },
    }),
  },
  {
    id: 'm7-rhythmic-grain-pulse',
    milestone: 'm7',
    name: 'M7: Pulso Granular Sincronizado',
    description: 'Disparo de grãos em colcheias (1/8) sincronizadas ao Global Transport com variação de banda aleatória.',
    usageInstructions: 'Inicie o Transport Global (Play) em 120 BPM para pulsação estrita em 1/8.',
    recommendedSource: 'Acorde sustentado ou drone contínuo',
    memoryNotes: 'Timeline Standard 2.0s.',
    recordingInstructions: 'Requer Transport em Play para o clock síncrono de disparo.',
    bpm: 120,
    recommendedStft: { fftSize: 1024, overlap: 4 },
    state: buildPresetState({
      presetName: 'M7: Pulso Granular Sincronizado',
      global: { fftSize: 1024, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      modules: {
        granulator: { bypass: false, capacityProfile: 'standard', source: 'moduleInput', mix: 0.78, grainSizeMs: 110, density: 8, syncMode: 'sync', syncDivision: '1/8', position: 0.12, positionJitter: 0.2, rate: 1.0, envelope: 'exp', phaseMode: 'propagate', bandMode: 'randomBand', freqMin: 180, freqMax: 10000, spread: 0.8, stereoMode: 'panPerGrain' },
      },
      modulation: {
        transport: { bpm: 120, playing: true, timeSignatureNumerator: 4, timeSignatureDenominator: 4 },
      },
    }),
  },
  {
    id: 'm7-spectral-tape-loop',
    milestone: 'm7',
    name: 'M7: Loop Espectral de Fita 1×',
    description: 'Looper espectral calibrado em 1× com crossfade suave nas emendas (seamMs = 24 ms).',
    usageInstructions: 'Clique em REC no card do Spectral Looper (quantizado no compasso ou imediato) e ouça o loop fiel em seguida.',
    recommendedSource: 'Frase melódica, guitarra ou loop rítmico',
    memoryNotes: 'Timeline Standard 4.0s Estéreo (~3 MB em FFT 2048).',
    recordingInstructions: 'Aperte REC; ao atingir 1 compasso a 120 BPM (2.0 s), entra automaticamente em PLAY.',
    bpm: 120,
    recommendedStft: { fftSize: 2048, overlap: 4 },
    state: buildPresetState({
      presetName: 'M7: Loop Espectral de Fita 1×',
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      modules: {
        looper: { bypass: false, capacityProfile: 'standard', lengthMode: 'musical', musicalLength: '1bar', quantize: 'immediate', speed: 1.0, direction: 'forward', seamMs: 24, overdubMode: 'replace', feedback: 0.9, mix: 0.85 },
      },
      modulation: {
        transport: { bpm: 120, playing: true, timeSignatureNumerator: 4, timeSignatureDenominator: 4 },
      },
    }),
  },
  {
    id: 'm7-halfspeed-ghost-loop',
    milestone: 'm7',
    name: 'M7: Loop Fantasma 0.5× Reverso',
    description: 'Reprodução reversa em meia velocidade com reverberação difusa para texturas cinematográficas.',
    usageInstructions: 'Grave um ciclo com REC e explore Loop Start/End após iniciar PLAY.',
    recommendedSource: 'Notas de guitarra, sinos ou voz',
    memoryNotes: 'Timeline Standard 4.0s Estéreo.',
    recordingInstructions: 'Aperte REC, aguarde o fim do ciclo (ou aperte PLAY) para ouvir a leitura reversa a 0.5x.',
    bpm: 92,
    recommendedStft: { fftSize: 2048, overlap: 4 },
    state: buildPresetState({
      presetName: 'M7: Loop Fantasma 0.5× Reverso',
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      modules: {
        looper: { bypass: false, capacityProfile: 'standard', lengthMode: 'fixedSec', fixedLengthSec: 2.0, quantize: 'immediate', speed: 0.5, direction: 'reverse', seamMs: 36, mix: 0.9 },
        diffusionReverb: { bypass: false, mix: 0.45, decay: 4.5, diffusion: 0.72, damping: 0.45, width: 0.9 },
      },
    }),
  },
  {
    id: 'm7-overdub-drone-looper',
    milestone: 'm7',
    name: 'M7: Drone Espectral em Overdub',
    description: 'Overdub em modo Energy Blend com feedback de 88% e Smear suave formando drones evolutivos.',
    usageInstructions: 'Grave uma base curta com REC e depois entre em OVD para empilhar camadas harmônicas sem estourar o ganho.',
    recommendedSource: 'Qualquer fonte melódica ou percussiva',
    memoryNotes: 'Timeline Extended 8.0s Estéreo.',
    recordingInstructions: 'Sequência sugerida: REC → (entra em PLAY) → OVD enquanto adiciona notas esparsas.',
    bpm: 100,
    recommendedStft: { fftSize: 2048, overlap: 4 },
    state: buildPresetState({
      presetName: 'M7: Drone Espectral em Overdub',
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      modules: {
        looper: { bypass: false, capacityProfile: 'extended', lengthMode: 'fixedSec', fixedLengthSec: 3.0, quantize: 'immediate', speed: 1.0, direction: 'pingPong', overdubMode: 'energy', overdubGain: 0.45, feedback: 0.88, seamMs: 30, mix: 0.9 },
        smear: { bypass: false, amount: 0.35, freqWidth: 0.25, timeWidth: 0.4, direction: 'symmetric', kernel: 'gaussian', mix: 0.5 },
      },
    }),
  },
  {
    id: 'm7-loop-into-granulator',
    milestone: 'm7',
    name: 'M7: Looper → Granulator (loopOut)',
    description: 'O Granulator lê o barramento loopOut emitido em tempo real pelo Spectral Looper e o fragmenta em oitava acima.',
    usageInstructions: 'Grave um loop no card Looper; assim que tocar, o Granulator passa a granular diretamente o conteúdo do loop.',
    recommendedSource: 'Loop rítmico, arpejo ou voz',
    memoryNotes: 'Duas Timelines independentes (Looper Standard + Granulator Standard).',
    recordingInstructions: 'Aperte REC no Looper primeiro; quando entrar em PLAY o Granulator recebe loopOut.',
    bpm: 112,
    recommendedStft: { fftSize: 2048, overlap: 4 },
    state: buildPresetState({
      presetName: 'M7: Looper → Granulator (loopOut)',
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      chainOrder: ['looper', 'granulator', 'diffusionReverb'],
      modules: {
        looper: { bypass: false, capacityProfile: 'standard', lengthMode: 'fixedSec', fixedLengthSec: 2.0, quantize: 'immediate', speed: 1.0, direction: 'forward', seamMs: 20, mix: 0.8 },
        granulator: { bypass: false, capacityProfile: 'standard', source: 'loopOut', mix: 0.65, grainSizeMs: 140, density: 11, position: 0.2, positionJitter: 0.3, rate: 1.0, pitchSemitones: 12, envelope: 'hann', phaseMode: 'propagate', spread: 0.8 },
        diffusionReverb: { bypass: false, mix: 0.28, decay: 2.8, diffusion: 0.65 },
      },
    }),
  },
  {
    id: 'm7-liquid-spectral-smear',
    milestone: 'm7',
    name: 'M7: Smear Espectral Líquido',
    description: 'Borramento O(K) Gaussiano no espectro e em 8 taps temporais com LFO modulando a largura espectral.',
    usageInstructions: 'Deslize Freq Width e Time Width para controlar a liquidez do timbre.',
    recommendedSource: 'Pads, voz, violoncelo ou sintetizadores ricos',
    memoryNotes: 'Sem Timeline (custo O(K) constante).',
    recordingInstructions: 'Processamento em tempo real contínuo.',
    bpm: 110,
    recommendedStft: { fftSize: 2048, overlap: 4 },
    state: buildPresetState({
      presetName: 'M7: Smear Espectral Líquido',
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      modules: {
        smear: { bypass: false, amount: 0.72, freqWidth: 0.55, timeWidth: 0.68, direction: 'symmetric', kernel: 'gaussian', transientProtection: 0.25, phaseMode: 'coherentSpread', energyMode: 'energy', mix: 0.85 },
      },
      modulation: {
        lfos: [
          { id: 'lfo1', enabled: true, waveform: 'sine', rateMode: 'free', rateHz: 0.28, depth: 1.0, bipolar: true },
        ],
        routes: [
          { id: 'route_smear_fw', enabled: true, sourceId: 'lfo1', destinationId: 'smear.freqWidth', polarity: 'bipolar', amount: 0.25, curve: 'linear' },
        ],
      },
    }),
  },
  {
    id: 'm7-transient-safe-smear',
    milestone: 'm7',
    name: 'M7: Smear com Proteção de Transientes',
    description: 'Borramento intenso na sustentação mantendo ataques nítidos via detector de Spectral Flux.',
    usageInstructions: 'Ideal em bateria, violão percutido ou piano rítmico.',
    recommendedSource: 'Bateria, percussão ou dedilhado com ataques claros',
    memoryNotes: 'Sem Timeline (O(K) embarcado-friendly).',
    recordingInstructions: 'Processamento em tempo real.',
    bpm: 118,
    recommendedStft: { fftSize: 1024, overlap: 4 },
    state: buildPresetState({
      presetName: 'M7: Smear com Proteção de Transientes',
      global: { fftSize: 1024, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      modules: {
        smear: { bypass: false, amount: 0.78, freqWidth: 0.48, timeWidth: 0.75, direction: 'symmetric', kernel: 'triangle', transientProtection: 0.92, phaseMode: 'coherentSpread', energyMode: 'energy', mix: 0.82 },
      },
    }),
  },
  {
    id: 'm7-harmonic-upward-smear',
    milestone: 'm7',
    name: 'M7: Smear Harmônico Ascendente',
    description: 'Direção harmônica propagando energia para 2× e 3× com leve brilho reverberado.',
    usageInstructions: 'Experimente em baixos ou notas graves para sintetizar aura harmônica superior.',
    recommendedSource: 'Baixo, cello ou sintetizador grave',
    memoryNotes: 'Sem Timeline.',
    recordingInstructions: 'Processamento em tempo real.',
    bpm: 100,
    recommendedStft: { fftSize: 2048, overlap: 4 },
    state: buildPresetState({
      presetName: 'M7: Smear Harmônico Ascendente',
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      modules: {
        smear: { bypass: false, amount: 0.68, freqWidth: 0.42, lowWidth: 0.6, highWidth: 1.5, timeWidth: 0.45, direction: 'harmonic', kernel: 'gaussian', transientProtection: 0.4, phaseMode: 'coherentSpread', mix: 0.8 },
        diffusionReverb: { bypass: false, mix: 0.28, decay: 2.5, diffusion: 0.6 },
      },
    }),
  },
  {
    id: 'm7-kaleidoscope-scramble',
    milestone: 'm7',
    name: 'M7: Caleidoscópio Espectral',
    description: 'Espelhamento simétrico em modo kaleidoscope com conservação explícita de energia em bandas logarítmicas.',
    usageInstructions: 'Mude Group Size e veja o mapa esparso se reorganizar instantaneamente.',
    recommendedSource: 'Sintetizador polifônico ou voz',
    memoryNotes: 'Mapa esparso O(K), PRNG isolado.',
    recordingInstructions: 'Processamento determinístico reproduzível por Seed.',
    bpm: 110,
    recommendedStft: { fftSize: 2048, overlap: 4 },
    state: buildPresetState({
      presetName: 'M7: Caleidoscópio Espectral',
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      modules: {
        scrambler: { bypass: false, mode: 'kaleidoscope', amount: 0.9, groupSize: 6, groupingMode: 'logBands', freqMin: 120, freqMax: 12000, seed: 2025, evolution: 'static', transitionMs: 60, phaseMode: 'propagate', mix: 0.78 },
      },
    }),
  },
  {
    id: 'm7-evolving-band-shuffle',
    milestone: 'm7',
    name: 'M7: Band Shuffle em Evolução Sincronizada',
    description: 'Permutações bijetivas de bandas logarítmicas sorteando novo mapa a cada 1/2 compasso com crossfade suave.',
    usageInstructions: 'Deixe o Transport em Play e ajuste Transition (ms) para suavizar ou endurecer as trocas.',
    recommendedSource: 'Drone contínuo, acordes ou pad',
    memoryNotes: 'Zero Timeline.',
    recordingInstructions: 'Requer Transport em Play para evolução síncrona.',
    bpm: 116,
    recommendedStft: { fftSize: 2048, overlap: 4 },
    state: buildPresetState({
      presetName: 'M7: Band Shuffle em Evolução Sincronizada',
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      modules: {
        scrambler: { bypass: false, mode: 'bandShuffle', amount: 1.0, groupSize: 5, groupingMode: 'logBands', freqMin: 90, freqMax: 11000, seed: 42, evolution: 'sync', syncDivision: '1/2', transitionMs: 120, phaseMode: 'propagate', mix: 0.85 },
        smear: { bypass: false, amount: 0.25, freqWidth: 0.15, timeWidth: 0.3, mix: 0.45 },
      },
      modulation: {
        transport: { bpm: 116, playing: true, timeSignatureNumerator: 4, timeSignatureDenominator: 4 },
      },
    }),
  },
  {
    id: 'm7-octave-swap-glitch',
    milestone: 'm7',
    name: 'M7: Octave Swap Rítmico',
    description: 'Troca bijetiva de oitavas adjacentes com Step Sequencer alternando Amount rítmico.',
    usageInstructions: 'Inicie o Transport para groove espectral alternando o registro das oitavas.',
    recommendedSource: 'Bateria eletrônica, baixo ou synth',
    memoryNotes: 'Zero Timeline.',
    recordingInstructions: 'Requer Transport em Play.',
    bpm: 124,
    recommendedStft: { fftSize: 1024, overlap: 4 },
    state: buildPresetState({
      presetName: 'M7: Octave Swap Rítmico',
      global: { fftSize: 1024, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      modules: {
        scrambler: { bypass: false, mode: 'harmonicShuffle', amount: 0.85, groupSize: 4, groupingMode: 'logBands', freqMin: 80, freqMax: 14000, evolution: 'static', transitionMs: 25, phaseMode: 'propagate', mix: 0.8 },
      },
      modulation: {
        transport: { bpm: 124, playing: true, timeSignatureNumerator: 4, timeSignatureDenominator: 4 },
        stepSequencers: [
          {
            id: 'seq1',
            enabled: true,
            length: 8,
            division: '1/8',
            glide: 0.1,
            steps: [
              { value: 0.9, probability: 1, enabled: true },
              { value: 0.2, probability: 1, enabled: true },
              { value: 0.85, probability: 1, enabled: true },
              { value: 0.0, probability: 1, enabled: true },
              { value: 1.0, probability: 1, enabled: true },
              { value: 0.3, probability: 1, enabled: true },
              { value: 0.75, probability: 1, enabled: true },
              { value: 0.1, probability: 1, enabled: true },
            ],
          },
        ],
        routes: [
          { id: 'route_scr_seq', enabled: true, sourceId: 'seq1', destinationId: 'scrambler.amount', polarity: 'unipolar', amount: 0.9, curve: 'linear' },
        ],
      },
    }),
  },
  {
    id: 'm7-fifth-octave-harmonizer',
    milestone: 'm7',
    name: 'M7: Harmonizer Quinta + Oitava',
    description: 'Duas vozes harmônicas limpas (+7 st e +12 st) em estéreo equilibrado sobre análise compartilhada.',
    usageInstructions: 'Toque melodias simples (guitarra ou voz) para obter harmonia paralela em quinta e oitava.',
    recommendedSource: 'Melodia monofônica (voz, guitarra, synth lead)',
    memoryNotes: 'Análise única por canal com Phase Lock de picos.',
    recordingInstructions: 'Processamento em tempo real.',
    bpm: 110,
    recommendedStft: { fftSize: 2048, overlap: 4 },
    state: buildPresetState({
      presetName: 'M7: Harmonizer Quinta + Oitava',
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      modules: {
        harmonizer: { bypass: false, mode: 'fixed', v1Enabled: true, v1Semitones: 7, v1Fine: 0, v1Gain: 0.75, v1Pan: -0.4, v2Enabled: true, v2Semitones: 12, v2Fine: 4, v2Gain: 0.55, v2Pan: 0.4, v3Enabled: false, v4Enabled: false, phaseLock: 'peak', transientMode: 'dryBias', transientProtection: 0.45, normMode: 'energy', dryLevel: 0.85, mix: 0.68 },
      },
    }),
  },
  {
    id: 'm7-major-chord-stack',
    milestone: 'm7',
    name: 'M7: Harmonizer Acorde Maior 4 Vozes',
    description: 'Empilhamento completo em tríade maior aberta (+4, +7, +12, -12 st) em modo Chord Stack.',
    usageInstructions: 'Escolha outro acorde em Acorde (Minor, Sus4, Dom7, Maj7) para re-harmonizar qualquer nota.',
    recommendedSource: 'Nota única, melodia lenta ou voz',
    memoryNotes: '4 vozes ativas com normalização RMS Energy.',
    recordingInstructions: 'Processamento em tempo real.',
    bpm: 98,
    recommendedStft: { fftSize: 2048, overlap: 4 },
    state: buildPresetState({
      presetName: 'M7: Harmonizer Acorde Maior 4 Vozes',
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      modules: {
        harmonizer: { bypass: false, mode: 'chordStack', chordPreset: 'major', v1Enabled: true, v1Gain: 0.75, v1Pan: -0.5, v2Enabled: true, v2Gain: 0.75, v2Pan: 0.5, v3Enabled: true, v3Gain: 0.55, v3Pan: -0.2, v4Enabled: true, v4Gain: 0.6, v4Pan: 0.2, phaseLock: 'peak', normMode: 'energy', glideMs: 25, dryLevel: 0.75, mix: 0.72 },
      },
    }),
  },
  {
    id: 'm7-formant-vocal-choir',
    milestone: 'm7',
    name: 'M7: Coro Vocal com Preservação de Formantes',
    description: 'Harmonizador a 4 vozes (-12, +4, +7, +12) mantendo o envelope de formantes fixo (85%) para evitar efeito esquilo.',
    usageInstructions: 'Ideal para voz cantada/falada ou instrumentos acústicos ricos em formantes.',
    recommendedSource: 'Voz humana ou sopro/cordas',
    memoryNotes: 'Envelope logarítmico compartilhado único por canal.',
    recordingInstructions: 'Processamento em tempo real.',
    bpm: 90,
    recommendedStft: { fftSize: 2048, overlap: 4 },
    state: buildPresetState({
      presetName: 'M7: Coro Vocal com Preservação de Formantes',
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      modules: {
        harmonizer: { bypass: false, mode: 'fixed', v1Enabled: true, v1Semitones: 4, v1Fine: -6, v1Gain: 0.72, v1Pan: -0.45, v2Enabled: true, v2Semitones: 7, v2Fine: 5, v2Gain: 0.7, v2Pan: 0.45, v3Enabled: true, v3Semitones: 12, v3Fine: 0, v3Gain: 0.45, v3Pan: -0.7, v4Enabled: true, v4Semitones: -12, v4Fine: 0, v4Gain: 0.55, v4Pan: 0.7, phaseLock: 'peak', formantPreserve: 0.85, transientMode: 'dryBias', glideMs: 35, normMode: 'energy', dryLevel: 0.8, mix: 0.72 },
        diffusionReverb: { bypass: false, mix: 0.26, decay: 2.8, diffusion: 0.68, damping: 0.42 },
      },
    }),
  },
  {
    id: 'm7-shimmer-harmonizer-chain',
    milestone: 'm7',
    name: 'M7: Cadeia Harmonizer → Smear → Reverb',
    description: 'Cadeia prioritária completa sem FFT intermediária: Harmonizer (+7/+12) → Smear líquido → Diffusion Reverb.',
    usageInstructions: 'Experimente notas curtas e deixe a cadeia construir um tapete celestial contínuo.',
    recommendedSource: 'Guitarra, piano ou synth',
    memoryNotes: 'Sem Timeline (apenas buffers O(K) e FDN).',
    recordingInstructions: 'Processamento em tempo real.',
    bpm: 94,
    recommendedStft: { fftSize: 2048, overlap: 4 },
    state: buildPresetState({
      presetName: 'M7: Cadeia Harmonizer → Smear → Reverb',
      global: { fftSize: 2048, overlap: 4, windowType: 'hann', dryWet: 1.0 },
      chainOrder: ['harmonizer', 'smear', 'diffusionReverb'],
      modules: {
        harmonizer: { bypass: false, mode: 'fixed', v1Enabled: true, v1Semitones: 7, v1Gain: 0.68, v1Pan: -0.4, v2Enabled: true, v2Semitones: 12, v2Gain: 0.65, v2Pan: 0.4, v3Enabled: false, v4Enabled: false, phaseLock: 'peak', normMode: 'energy', dryLevel: 0.8, mix: 0.62 },
        smear: { bypass: false, amount: 0.5, freqWidth: 0.3, timeWidth: 0.52, direction: 'upward', kernel: 'gaussian', transientProtection: 0.5, phaseMode: 'coherentSpread', mix: 0.68 },
        diffusionReverb: { bypass: false, mode: 'harmonicSpace', mix: 0.48, decay: 4.8, diffusion: 0.74, damping: 0.35, width: 0.92 },
      },
    }),
  },
];

/**
 * Deterministically generates factory Spectral Memory Assets (schema: fftpg.spectral-memory v1)
 * for M4 presets that reference memory slots, keeping factory assets separate from user captures.
 */
export function buildFactoryMemoryAsset(assetKind, fftSize = 2048, sampleRate = 48000) {
  const numBins = (fftSize >> 1) + 1;
  const binHz = sampleRate / fftSize;
  const refAmp = fftSize * 0.25;
  const mag = new Array(numBins).fill(0);

  let name = 'Factory Asset';
  let representation = 'magnitude';

  if (assetKind === 'organEnvelope') {
    name = 'Organ Envelope';
    representation = 'envelope';
    const peaks = [
      { f: 130.8, w: 60, a: 0.9 },
      { f: 261.6, w: 90, a: 1.0 },
      { f: 392.0, w: 120, a: 0.75 },
      { f: 523.3, w: 150, a: 0.85 },
      { f: 1046.5, w: 280, a: 0.55 },
      { f: 2093.0, w: 500, a: 0.35 },
    ];
    for (let k = 1; k < numBins; k++) {
      const f = k * binHz;
      let v = 0.02;
      for (let p = 0; p < peaks.length; p++) {
        const d = (f - peaks[p].f) / peaks[p].w;
        v += peaks[p].a * Math.exp(-0.5 * d * d);
      }
      mag[k] = Number((v * refAmp * 0.22).toFixed(6));
    }
  } else if (assetKind === 'minor9Chord') {
    name = 'Cm9 Harmonic Arpeggio';
    representation = 'magnitude';
    const notes = [130.81, 155.56, 196.0, 233.08, 293.66];
    for (let k = 1; k < numBins; k++) {
      const f = k * binHz;
      let v = 0.004;
      for (let n = 0; n < notes.length; n++) {
        for (let h = 1; h <= 5; h++) {
          const target = notes[n] * h;
          const bw = Math.max(10, target * 0.018);
          const d = (f - target) / bw;
          v += (1.0 / (h * 0.9)) * Math.exp(-0.5 * d * d);
        }
      }
      mag[k] = Number((v * refAmp * 0.23).toFixed(6));
    }
  } else if (assetKind === 'harmonicChordMask') {
    name = 'Cm9 Chord Mask';
    representation = 'magnitude';
    const notes = [130.81, 155.56, 196.0, 233.08, 293.66];
    for (let k = 1; k < numBins; k++) {
      const f = k * binHz;
      let v = 0.005;
      for (let n = 0; n < notes.length; n++) {
        for (let h = 1; h <= 6; h++) {
          const target = notes[n] * h;
          const bw = Math.max(12, target * 0.025);
          const d = (f - target) / bw;
          v += (1.0 / (h * 0.85)) * Math.exp(-0.5 * d * d);
        }
      }
      mag[k] = Number((v * refAmp * 0.25).toFixed(6));
    }
  } else if (assetKind === 'vocalFormants') {
    name = 'Choir Formants (Aah)';
    representation = 'envelope';
    const formants = [
      { f: 680, w: 140, a: 1.0 },
      { f: 1180, w: 190, a: 0.82 },
      { f: 2650, w: 320, a: 0.48 },
      { f: 3400, w: 420, a: 0.25 },
    ];
    for (let k = 1; k < numBins; k++) {
      const f = k * binHz;
      let v = 0.015;
      for (let p = 0; p < formants.length; p++) {
        const d = (f - formants[p].f) / formants[p].w;
        v += formants[p].a * Math.exp(-0.5 * d * d);
      }
      mag[k] = Number((v * refAmp * 0.22).toFixed(6));
    }
  } else {
    // 'crystallineBell'
    name = 'Crystalline Bell';
    representation = 'magnitude';
    const ratios = [1.0, 2.0, 2.756, 4.07, 5.404, 6.76, 8.93];
    const baseF = 440;
    for (let k = 1; k < numBins; k++) {
      const f = k * binHz;
      let v = 0.004;
      for (let r = 0; r < ratios.length; r++) {
        const target = baseF * ratios[r];
        const d = (f - target) / Math.max(18, target * 0.02);
        v += (1.0 / (1 + r * 0.45)) * Math.exp(-0.5 * d * d);
      }
      mag[k] = Number((v * refAmp * 0.24).toFixed(6));
    }
  }

  return {
    schema: 'fftpg.spectral-memory',
    version: 1,
    name,
    representation,
    fftSize,
    sampleRate,
    overlap: 4,
    window: 'hann',
    coherentGain: 0.5,
    channels: 1,
    normalization: 'stft-raw',
    data: { mag },
  };
}

export const LEGACY_M2_PRESET_IDS = Object.freeze(
  FACTORY_PRESETS.filter((p) => !p.milestone).map((p) => p.id)
);

export const M3_PRESET_IDS = Object.freeze(
  FACTORY_PRESETS.filter((p) => p.milestone === 'm3').map((p) => p.id)
);

export const M4_PRESET_IDS = Object.freeze(
  FACTORY_PRESETS.filter((p) => p.milestone === 'm4').map((p) => p.id)
);

export const M5_PRESET_IDS = Object.freeze(
  FACTORY_PRESETS.filter((p) => p.milestone === 'm5').map((p) => p.id)
);

export const M6_PRESET_IDS = Object.freeze(
  FACTORY_PRESETS.filter((p) => p.milestone === 'm6').map((p) => p.id)
);

export const M6_1_PRESET_IDS = Object.freeze(
  FACTORY_PRESETS.filter((p) => p.milestone === 'm6_1').map((p) => p.id)
);

export const M7_PRESET_IDS = Object.freeze(
  FACTORY_PRESETS.filter((p) => p.milestone === 'm7').map((p) => p.id)
);

export function cloneState(state) {
  const cloned = schemaCloneState(state);
  if (state?.auditionSettings && typeof state.auditionSettings === 'object') {
    cloned.auditionSettings = structuredClone(state.auditionSettings);
  }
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

  if (parsed.modulation && typeof parsed.modulation === 'object' && !Array.isArray(parsed.modulation)) {
    base.modulation = JSON.parse(JSON.stringify(parsed.modulation));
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
