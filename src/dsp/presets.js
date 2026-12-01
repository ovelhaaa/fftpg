/**
 * Factory Presets, Default State, Curve Helpers & JSON Import/Export Validator
 */

export const NUM_BANDS = 64;
export const MODULE_IDS = ['filter', 'blur', 'delay', 'pitch', 'tracer', 'phase'];

export const MODULE_META = {
  filter: {
    id: 'filter',
    name: 'Filtro Espectral',
    shortName: 'Filtro EQ',
    accent: '#10b981',
    drawable: true,
    description: 'Máscara logarítmica de 64 bandas (+6 dB a -∞)',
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
  phase: {
    id: 'phase',
    name: 'Phase Mangler',
    shortName: 'Phase Mangler',
    accent: '#fb923c',
    drawable: false,
    description: 'Ruído de fase, quantização em passos de π/n e fase zero',
  },
};

export function createFlatFilterCurve(db = 0) {
  return Array.from({ length: NUM_BANDS }, () => db);
}

export function createFlatDelayCurve(val = 0.25) {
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
    version: 1,
    presetName: 'Neutro (Init)',
    global: {
      fftSize: 2048,
      overlap: 4,
      windowType: 'hann',
      dryWet: 1.0,
    },
    chainOrder: ['filter', 'blur', 'delay', 'pitch', 'tracer', 'phase'],
    modules: {
      filter: {
        bypass: false,
        curveDb: createFlatFilterCurve(0),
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
      phase: {
        bypass: true,
        jitter: 0.0,
        crush: 0,
        zeroPhase: false,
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
    // Exponential dispersive curve: fast bass, dramatic swirling highs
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

export const FACTORY_PRESETS = [
  {
    id: 'shimmering-drone',
    name: 'Shimmering Drone',
    description: 'Pad espectral etéreo com +7 st, blur longo e dispersão suave',
    state: {
      version: 1,
      presetName: 'Shimmering Drone',
      global: {
        fftSize: 2048,
        overlap: 4,
        windowType: 'hann',
        dryWet: 0.85,
      },
      chainOrder: ['filter', 'pitch', 'blur', 'delay', 'tracer', 'phase'],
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
    },
  },
  {
    id: 'dispersive-laser-delay',
    name: 'Dispersive Laser Delay',
    description: 'Atraso dispersivo por banda com fase zero e caudas metálicas sci-fi',
    state: {
      version: 1,
      presetName: 'Dispersive Laser Delay',
      global: {
        fftSize: 2048,
        overlap: 4,
        windowType: 'blackman',
        dryWet: 0.9,
      },
      chainOrder: ['delay', 'filter', 'phase', 'pitch', 'blur', 'tracer'],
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
    },
  },
  {
    id: 'additive-ghost',
    name: 'Additive Ghost',
    description: 'Extrai apenas os 10 parciais mais fortes com realce de contraste e blur',
    state: {
      version: 1,
      presetName: 'Additive Ghost',
      global: {
        fftSize: 4096,
        overlap: 4,
        windowType: 'hann',
        dryWet: 1.0,
      },
      chainOrder: ['tracer', 'blur', 'filter', 'pitch', 'delay', 'phase'],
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
    },
  },
  {
    id: 'broken-codec-lofi',
    name: 'Broken Codec Lo-Fi',
    description: 'Janela retangular, phase crush π/2, jitter e resíduos invertidos',
    state: {
      version: 1,
      presetName: 'Broken Codec Lo-Fi',
      global: {
        fftSize: 1024,
        overlap: 2,
        windowType: 'rectangular',
        dryWet: 1.0,
      },
      chainOrder: ['tracer', 'phase', 'pitch', 'filter', 'delay', 'blur'],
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
    },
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
 * Throws a clear error if invalid so the UI can show feedback safely.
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

  if (Array.isArray(parsed.chainOrder)) {
    const clean = parsed.chainOrder.filter((id) => MODULE_IDS.includes(id));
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

  return base;
}
