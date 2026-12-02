/**
 * Factory Presets (v2), Default State, Scale Metadata, Curve Helpers & JSON Import/Export Validator
 * Maintains full backwards compatibility with v1 (6-module) JSON presets.
 */

export const NUM_BANDS = 64;
export const MODULE_IDS = [
  'filter',
  'quantizer',
  'blur',
  'delay',
  'pitch',
  'tracer',
  'decimator',
  'phase',
  'pan',
  'warp',
  'vocoder',
];

export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export const QUANTIZER_SCALES = [
  { id: 'minorPentatonic', name: 'Pentatônica Menor', intervals: [0, 3, 5, 7, 10] },
  { id: 'majorPentatonic', name: 'Pentatônica Maior', intervals: [0, 2, 4, 7, 9] },
  { id: 'naturalMinor', name: 'Menor Natural', intervals: [0, 2, 3, 5, 7, 8, 10] },
  { id: 'major', name: 'Maior (Jônio)', intervals: [0, 2, 4, 5, 7, 9, 11] },
  { id: 'dorian', name: 'Dórico', intervals: [0, 2, 3, 5, 7, 9, 10] },
  { id: 'minor9', name: 'Acorde Menor 9 (m9)', intervals: [0, 2, 3, 7, 10] },
  { id: 'wholeTone', name: 'Tons Inteiros', intervals: [0, 2, 4, 6, 8, 10] },
  { id: 'fifthOctave', name: 'Quintas + Oitavas', intervals: [0, 7] },
];

const VALID_SCALE_IDS = QUANTIZER_SCALES.map((s) => s.id);
const VALID_PAN_MODES = ['curve', 'alternate', 'drift'];
const VALID_WARP_MODES = ['stretch', 'wave', 'mirror'];
const VALID_WARP_PHASE_MODES = ['vocoder', 'raw'];
const VALID_VOCODER_MODES = ['classic', 'raw', 'phaseSwap'];
const VALID_VOCODER_ROUTINGS = ['mainMod', 'sidechainMod'];
const VALID_VOCODER_BANDS = [8, 16, 24, 32, 48];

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
  return {
    version: 2,
    presetName: 'Neutro (Init)',
    global: {
      fftSize: 2048,
      overlap: 4,
      windowType: 'hann',
      dryWet: 1.0,
    },
    chainOrder: MODULE_IDS.slice(),
    modules: {
      filter: {
        bypass: false,
        curveDb: createFlatFilterCurve(0),
      },
      quantizer: {
        bypass: true,
        root: 0,
        scale: 'minor9',
        depth: 0.85,
        sharpness: 0.65,
      },
      blur: {
        bypass: true,
        attack: 0.05,
        release: 0.45,
        freeze: false,
        phaseMode: 'random',
      },
      delay: {
        bypass: true,
        curve: createFlatDelayCurve(0.25),
        feedback: 0.45,
        spread: 0.0,
        mix: 0.65,
      },
      pitch: {
        bypass: true,
        pitchSemitones: 0,
        freqShiftHz: 0,
        phaseLock: true,
      },
      tracer: {
        bypass: true,
        topN: 24,
        invert: false,
        contrast: 0.0,
      },
      decimator: {
        bypass: true,
        gateThresh: 0.0,
        gateSmooth: 0.5,
        binGroup: 1,
        frameHold: 1,
      },
      phase: {
        bypass: true,
        jitter: 0.0,
        crush: 0,
        zeroPhase: false,
      },
      pan: {
        bypass: true,
        mode: 'curve',
        width: 0.85,
        rate: 0.25,
        curvePan: createFlatPanCurve(0),
      },
      warp: {
        bypass: true,
        mode: 'stretch',
        amount: 0.0,
        pivotHz: 440,
        lfoRate: 0.0,
        mix: 1.0,
        phaseMode: 'vocoder',
      },
      vocoder: {
        bypass: true,
        mode: 'classic',
        routing: 'mainMod',
        bands: 24,
        formantShift: 0.0,
        release: 0.035,
        sibilance: 0.40,
        mix: 1.0,
      },
    },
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
  return JSON.parse(JSON.stringify(state));
}

export function serializePresetJson(state) {
  return JSON.stringify(state, null, 2);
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
  if (!parsed || typeof parsed !== 'object' || !parsed.modules || !parsed.global) {
    throw new Error('Formato incompatível: faltam blocos "global" ou "modules".');
  }

  const base = createDefaultState();

  const validFft = [512, 1024, 2048, 4096];
  const validOverlap = [2, 4, 8];
  const validWin = ['hann', 'blackman', 'rectangular'];

  base.presetName = typeof parsed.presetName === 'string' && parsed.presetName.trim()
    ? parsed.presetName.trim().slice(0, 64)
    : 'Preset Importado';

  if (validFft.includes(Number(parsed.global.fftSize))) {
    base.global.fftSize = Number(parsed.global.fftSize);
  }
  if (validOverlap.includes(Number(parsed.global.overlap))) {
    base.global.overlap = Number(parsed.global.overlap);
  }
  if (validWin.includes(parsed.global.windowType)) {
    base.global.windowType = parsed.global.windowType;
  }
  if (Number.isFinite(Number(parsed.global.dryWet))) {
    base.global.dryWet = Math.max(0, Math.min(1, Number(parsed.global.dryWet)));
  }

  // Backwards-compatible chainOrder: preserves existing order and appends missing v2 IDs
  if (Array.isArray(parsed.chainOrder)) {
    const clean = [];
    for (const id of parsed.chainOrder) {
      if (MODULE_IDS.includes(id) && !clean.includes(id)) {
        clean.push(id);
      }
    }
    for (const id of MODULE_IDS) {
      if (!clean.includes(id)) clean.push(id);
    }
    base.chainOrder = clean;
  }

  // Filter
  const pf = parsed.modules.filter;
  if (pf && typeof pf === 'object') {
    base.modules.filter.bypass = Boolean(pf.bypass);
    if (Array.isArray(pf.curveDb) && pf.curveDb.length === NUM_BANDS) {
      base.modules.filter.curveDb = pf.curveDb.map((v) =>
        Math.max(-60, Math.min(6, Number.isFinite(Number(v)) ? Number(v) : 0))
      );
    }
  }

  // Quantizer (optional in v1 JSON -> remains bypass: true with safe defaults)
  const pq = parsed.modules.quantizer;
  if (pq && typeof pq === 'object') {
    base.modules.quantizer.bypass = Boolean(pq.bypass);
    if (Number.isFinite(Number(pq.root))) {
      base.modules.quantizer.root = ((Math.round(Number(pq.root)) % 12) + 12) % 12;
    }
    if (VALID_SCALE_IDS.includes(pq.scale)) {
      base.modules.quantizer.scale = pq.scale;
    }
    if (Number.isFinite(Number(pq.depth))) {
      base.modules.quantizer.depth = Math.max(0, Math.min(1, Number(pq.depth)));
    }
    if (Number.isFinite(Number(pq.sharpness))) {
      base.modules.quantizer.sharpness = Math.max(0.1, Math.min(1.0, Number(pq.sharpness)));
    }
  }

  // Blur
  const pb = parsed.modules.blur;
  if (pb && typeof pb === 'object') {
    base.modules.blur.bypass = Boolean(pb.bypass);
    if (Number.isFinite(Number(pb.attack))) {
      base.modules.blur.attack = Math.max(0, Math.min(3, Number(pb.attack)));
    }
    if (Number.isFinite(Number(pb.release))) {
      base.modules.blur.release = Math.max(0, Math.min(3, Number(pb.release)));
    }
    base.modules.blur.freeze = Boolean(pb.freeze);
    base.modules.blur.phaseMode = pb.phaseMode === 'propagate' ? 'propagate' : 'random';
  }

  // Delay
  const pd = parsed.modules.delay;
  if (pd && typeof pd === 'object') {
    base.modules.delay.bypass = Boolean(pd.bypass);
    if (Array.isArray(pd.curve) && pd.curve.length === NUM_BANDS) {
      base.modules.delay.curve = pd.curve.map((v) =>
        Math.max(0, Math.min(1, Number.isFinite(Number(v)) ? Number(v) : 0.25))
      );
    }
    if (Number.isFinite(Number(pd.feedback))) {
      base.modules.delay.feedback = Math.max(0, Math.min(0.92, Number(pd.feedback)));
    }
    if (Number.isFinite(Number(pd.spread))) {
      base.modules.delay.spread = Math.max(-1, Math.min(1, Number(pd.spread)));
    }
    if (Number.isFinite(Number(pd.mix))) {
      base.modules.delay.mix = Math.max(0, Math.min(1, Number(pd.mix)));
    }
  }

  // Pitch
  const pp = parsed.modules.pitch;
  if (pp && typeof pp === 'object') {
    base.modules.pitch.bypass = Boolean(pp.bypass);
    if (Number.isFinite(Number(pp.pitchSemitones))) {
      base.modules.pitch.pitchSemitones = Math.max(-12, Math.min(12, Number(pp.pitchSemitones)));
    }
    if (Number.isFinite(Number(pp.freqShiftHz))) {
      base.modules.pitch.freqShiftHz = Math.max(-500, Math.min(500, Number(pp.freqShiftHz)));
    }
    base.modules.pitch.phaseLock = pp.phaseLock !== false;
  }

  // Tracer
  const pt = parsed.modules.tracer;
  if (pt && typeof pt === 'object') {
    base.modules.tracer.bypass = Boolean(pt.bypass);
    if (Number.isFinite(Number(pt.topN))) {
      base.modules.tracer.topN = Math.round(Math.max(1, Math.min(128, Number(pt.topN))));
    }
    base.modules.tracer.invert = Boolean(pt.invert);
    if (Number.isFinite(Number(pt.contrast))) {
      base.modules.tracer.contrast = Math.max(-1, Math.min(1, Number(pt.contrast)));
    }
  }

  // Decimator (optional in v1 JSON -> remains bypass: true)
  const pdec = parsed.modules.decimator;
  if (pdec && typeof pdec === 'object') {
    base.modules.decimator.bypass = Boolean(pdec.bypass);
    if (Number.isFinite(Number(pdec.gateThresh))) {
      base.modules.decimator.gateThresh = Math.max(0, Math.min(1, Number(pdec.gateThresh)));
    }
    if (Number.isFinite(Number(pdec.gateSmooth))) {
      base.modules.decimator.gateSmooth = Math.max(0, Math.min(1, Number(pdec.gateSmooth)));
    }
    if (Number.isFinite(Number(pdec.binGroup))) {
      base.modules.decimator.binGroup = Math.round(Math.max(1, Math.min(16, Number(pdec.binGroup))));
    }
    if (Number.isFinite(Number(pdec.frameHold))) {
      base.modules.decimator.frameHold = Math.round(Math.max(1, Math.min(32, Number(pdec.frameHold))));
    }
  }

  // Phase
  const ph = parsed.modules.phase;
  if (ph && typeof ph === 'object') {
    base.modules.phase.bypass = Boolean(ph.bypass);
    if (Number.isFinite(Number(ph.jitter))) {
      base.modules.phase.jitter = Math.max(0, Math.min(1, Number(ph.jitter)));
    }
    if (Number.isFinite(Number(ph.crush))) {
      base.modules.phase.crush = Math.round(Math.max(0, Math.min(16, Number(ph.crush))));
    }
    base.modules.phase.zeroPhase = Boolean(ph.zeroPhase);
  }

  // Pan (optional in v1 JSON -> remains bypass: true)
  const ppan = parsed.modules.pan;
  if (ppan && typeof ppan === 'object') {
    base.modules.pan.bypass = Boolean(ppan.bypass);
    if (VALID_PAN_MODES.includes(ppan.mode)) {
      base.modules.pan.mode = ppan.mode;
    }
    if (Number.isFinite(Number(ppan.width))) {
      base.modules.pan.width = Math.max(0, Math.min(1, Number(ppan.width)));
    }
    if (Number.isFinite(Number(ppan.rate))) {
      base.modules.pan.rate = Math.max(0.05, Math.min(2.0, Number(ppan.rate)));
    }
    if (Array.isArray(ppan.curvePan) && ppan.curvePan.length === NUM_BANDS) {
      base.modules.pan.curvePan = ppan.curvePan.map((v) =>
        Math.max(-1, Math.min(1, Number.isFinite(Number(v)) ? Number(v) : 0))
      );
    }
  }

  // Warp (optional in pre-warp JSON -> remains bypass: true with safe defaults)
  const pwarp = parsed.modules.warp;
  if (pwarp && typeof pwarp === 'object') {
    base.modules.warp.bypass = Boolean(pwarp.bypass);
    if (VALID_WARP_MODES.includes(pwarp.mode)) {
      base.modules.warp.mode = pwarp.mode;
    }
    if (Number.isFinite(Number(pwarp.amount))) {
      base.modules.warp.amount = Math.max(-1, Math.min(1, Number(pwarp.amount)));
    }
    if (Number.isFinite(Number(pwarp.pivotHz))) {
      base.modules.warp.pivotHz = Math.max(80, Math.min(4000, Number(pwarp.pivotHz)));
    }
    if (Number.isFinite(Number(pwarp.lfoRate))) {
      base.modules.warp.lfoRate = Math.max(0, Math.min(2, Number(pwarp.lfoRate)));
    }
    if (Number.isFinite(Number(pwarp.mix))) {
      base.modules.warp.mix = Math.max(0, Math.min(1, Number(pwarp.mix)));
    }
    if (VALID_WARP_PHASE_MODES.includes(pwarp.phaseMode)) {
      base.modules.warp.phaseMode = pwarp.phaseMode;
    }
  }

  // Vocoder (optional in pre-vocoder JSON -> remains bypass: true with safe defaults)
  const pvoc = parsed.modules.vocoder;
  if (pvoc && typeof pvoc === 'object') {
    base.modules.vocoder.bypass = Boolean(pvoc.bypass);
    if (VALID_VOCODER_MODES.includes(pvoc.mode)) {
      base.modules.vocoder.mode = pvoc.mode;
    }
    if (VALID_VOCODER_ROUTINGS.includes(pvoc.routing)) {
      base.modules.vocoder.routing = pvoc.routing;
    }
    if (VALID_VOCODER_BANDS.includes(Math.round(Number(pvoc.bands)))) {
      base.modules.vocoder.bands = Math.round(Number(pvoc.bands));
    }
    if (Number.isFinite(Number(pvoc.formantShift))) {
      base.modules.vocoder.formantShift = Math.max(-12, Math.min(12, Number(pvoc.formantShift)));
    }
    if (Number.isFinite(Number(pvoc.release))) {
      base.modules.vocoder.release = Math.max(0.005, Math.min(0.5, Number(pvoc.release)));
    }
    if (Number.isFinite(Number(pvoc.sibilance))) {
      base.modules.vocoder.sibilance = Math.max(0, Math.min(1, Number(pvoc.sibilance)));
    }
    if (Number.isFinite(Number(pvoc.mix))) {
      base.modules.vocoder.mix = Math.max(0, Math.min(1, Number(pvoc.mix)));
    }
  }

  return base;
}
