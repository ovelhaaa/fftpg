# FFTPG — M4: Spectral Memory, Selective Freeze & Infinite Bloom

## 1. Resumo da Milestone

- **Branch:** `m4-spectral-memory-freeze-bloom` (derivada da M3 `55c4b5fafe1c04caf994ff299d7e897fe7dafc95`)
- **Escopo entregue:**
  1. **Parte A — Fechamento de inconsistências da M3:**
     - `inverseMask` estritamente limitado ao intervalo $[0, 1]$ em todas as normalizações (inclusive `raw`), sem magnitudes negativas.
     - Continuidade de fase em `phaseB` e `complex` próxima de `amount = 0` / `morph = 0`, além de proteção contra salto de magnitude em `envelope` / `detail` em `morph = 0`.
     - Compensação de energia (`outputComp`) mascarada estritamente pela banda `[freqMin, freqMax]` via `computeMaskedStereoSpectralEnergy()`.
     - Separação explícita dos ciclos de vida (`hasEnvHistory`, `hasScaleHistory`, `hasCompHistory`, `lastSourceValid`) em `math`, `morph` e `contrast`.
  2. **Partes B & C — Spectral Memory Bank Compartilhado:**
     - [spectral-memory-bank.js](file:///c:/progs/fftpg/src/dsp/core/spectral-memory-bank.js) com 8 slots padrão (`M1..M8`, configurável), 4 representações (`magnitude`, `envelope`, `complex`, `coherentFreeze`), 3 pontos de captura (`inputA`, `inputB`, `output`), 4 modos temporais (`instant`, `avgMag`, `avgPower`, `peak`), 5 modos de canal (`left`, `right`, `stereoMagMean`, `stereoEnergyMean`, `stereoIndependent`), commits atômicos, serialização JSON versionada (`fftpg.spectral-memory` v1) e remapeamento físico por frequência em Hz na reconfiguração STFT.
  3. **Parte D — Spectral Source Provider:**
     - [spectral-source-provider.js](file:///c:/progs/fftpg/src/dsp/core/spectral-source-provider.js) com descritores pré-alocados (zero alocações por frame), integrando `liveB` e `M1..M8` em `math` e `morph`.
     - Zero análise FFT de Sidechain B quando todos os consumidores ativos utilizam memórias.
  4. **Parte E — Selective Freeze:**
     - [selective-freeze.js](file:///c:/progs/fftpg/src/dsp/modules/selective-freeze.js) com 5 modos de seleção (`full`, `band`, `peak`, `texture`, `inverse`), 3 políticas de fase (`live`, `coherent`, `diffuse`), captura local ou vinculada a slot `M1..M8`, e decaimento opcional.
  5. **Parte F — Infinite Bloom:**
     - [bloom.js](file:///c:/progs/fftpg/src/dsp/modules/bloom.js) com 4 modos de acumulação (`max`, `energy`, `soft`, `harmonic`), decaimento exato por $T_{60}$ com damping em altas frequências, difusão conservativa $O(K)$ independente de ordem e teto energético interno (por bin + global) garantindo estabilidade absoluta em modo infinito mesmo com `masterLimiterEnabled = false`.
  6. **Partes G, H, I, J — Runtime de 16 Módulos, Resource Analyzer, Presets e UI:**
     - 16 módulos no `ModuleRegistry`, `ParameterSchema`, `SpectralIR` e `SpectralProcessor`.
     - `ResourceAnalyzer` ([resource-model.js](file:///c:/progs/fftpg/src/dsp/resources/resource-model.js)) contabilizando exatamente buffers alocados, ocupados e especializados do Memory Bank.
     - 15 novos presets criativos M4 + 4 geradores determinísticos de assets de memória de fábrica (`organEnvelope`, `harmonicChordMask`, `vocalFormants`, `crystallineBell`), totalizando 43 presets de fábrica.
     - Painel **Spectral Memory Bank (`M1..M8`)** na UI, seletores de `Source` em Math e Morph, cards completos de Selective Freeze e Infinite Bloom no rack, e overlay opcional do espectro da memória selecionada no `SpectrumCanvas`.
  7. **Partes K, L, M — Qualificação, Laboratório de Audição e Benchmarks:**
     - Suíte [m4-memory-freeze-bloom.test.ts](file:///c:/progs/fftpg/src/dsp/m4-memory-freeze-bloom.test.ts) cobrindo correções M3, Memory Bank, Source Provider, Selective Freeze, Infinite Bloom (30s infinito sem limiter), Resource Model e equivalência M2/M3.
     - 9 demonstrações musicais M4 de 12 segundos no Laboratório de Audição (`audition.html`).
     - Benchmarks de 5 execuções salvos em [benchmark-m4.json](file:///c:/progs/fftpg/regression/benchmark-m4.json).

## 2. Documentos Relacionados

- [SPECTRAL_MEMORY_BANK.md](file:///c:/progs/fftpg/docs/architecture/SPECTRAL_MEMORY_BANK.md)
- [SPECTRAL_SOURCE_PROVIDER.md](file:///c:/progs/fftpg/docs/architecture/SPECTRAL_SOURCE_PROVIDER.md)
- [SELECTIVE_FREEZE.md](file:///c:/progs/fftpg/docs/algorithms/SELECTIVE_FREEZE.md)
- [INFINITE_BLOOM.md](file:///c:/progs/fftpg/docs/algorithms/INFINITE_BLOOM.md)
- [M4_VALIDATION_REPORT.md](file:///c:/progs/fftpg/docs/milestones/M4_VALIDATION_REPORT.md)
