# M3 — Creative Spectral Operations

**Milestone:** M3 (`m3-creative-spectral-operations`)  
**Base M2:** `82bfb5244cc2b1599ae93c1b500eb05912a96e6f`  
**Escopo:** Spectral Math, Spectral Morph, Spectral Contrast, Sidechain B Generalizado, Primitivas Espectrais Compartilhadas, 16 Novos Presets Criativos, Rack de 14 Módulos, Sobreposição Visual de B, Laboratório de Audição M3 e Caracterização de Desempenho.

## 1. Alterações Arquiteturais (Parte A)

1. **Generalização do Sidechain B Compartilhado (`src/dsp/runtime/spectral-processor.js`, `src/dsp/core/spectral-frame.js`, `src/dsp/runtime/diagnostics.js`):**
   - Removido o acoplamento exclusivo de `analyzeSidechainToPolar()` ao Vocoder.
   - `SpectralProcessor._updateExecutionDependencies()` pré-calcula `sidechainRequired` no plano de execução a partir dos módulos ativos (`requiresSidechain()` / `descriptor.usesSidechain`), atualizando em mudanças de `bypass`, parâmetros topológicos, `chainOrder` e `applyFullState`.
   - Executa **no máximo 1 FFT de B por frame STFT** independentemente de quantos módulos ativos consumam B (Vocoder, Math, Morph), e **0 FFTs de B** quando nenhum consumidor estiver ativo.
   - Diferenciação explícita em `frame.sidechain`: `required`, `connected`, `valid`, `silent`, `frameIndex`.
   - B é estritamente somente leitura entre módulos consumidores; estéreo segue `A-L + B -> Out L` e `A-R + B -> Out R`.
2. **Extensibilidade Incremental por Hooks (`src/dsp/runtime/spectral-processor.js`):**
   - Novos módulos utilizam hooks genéricos (`stepFrameSmoother`, `onParamChange`, `requiresSidechain`) sem exigir novas condicionais específicas no runtime central.
3. **Proveniência do Núcleo Modular (`scripts/render-regression.ts`):**
   - Identidade do DSP calculada sobre o manifesto ordenado deterministicamente de todos os arquivos `.js` sob `src/dsp/{dsp-core.js,core/*,modules/*,registry/*,runtime/*}`.
   - `loadDspBundleFromGitCommit` suporta tanto baselines monolíticas pré-M2 quanto baselines modulares M2+.

## 2. Primitivas Espectrais Compartilhadas (Parte E)

- `src/dsp/core/spectral-normalization.js`: pico, energia unilateral de Parseval (DC=1, Nyquist=1, bins internos=2), RMS, alinhamento de escala `raw`/`peakMatch`/`energyMatch`, máscara `[0, 1]`, compensação opcional de energia de saída limitada e proteção radial C1.
- `src/dsp/core/spectral-envelope.js`: extração de envelope em bandas logarítmicas $O(K)$ (sem FFT cepstral), referência espectral local exponencial bidirecional $O(K)$ escalada em oitavas entre FFTs 512..4096 e cálculo regularizado de residual.
- `src/dsp/core/spectral-interpolation.js`: interpolação linear, logarítmica (com endpoints exatos e zero vazamento de piso $\epsilon$), potência, complexa polar, blend angular circular em $\pm\pi$, blend de fase ponderado por energia e máscara suave de faixa de frequência (`buildFreqRangeMask`).

## 3. Módulos Implementados (Partes B, C, D)

- **Spectral Math (`src/dsp/modules/math.js`):** 10 operações de magnitude (`add`, `subtract`, `difference`, `multiply`, `divide`, `min`, `max`, `geometricMean`, `xor`, `inverseMask`) + 4 operações complexas (`complexAdd`, `complexSubtract`, `complexMultiply`, `complexConjMultiply`). Documentação matemática completa em `docs/algorithms/SPECTRAL_MATH.md`.
- **Spectral Morph (`src/dsp/modules/morph.js`):** 6 modos (`linear`, `log`, `power`, `complex`, `envelope`, `detail`), 5 políticas de fase (`phaseA`, `phaseB`, `circularBlend`, `energyWeighted`, `complex`), identidade exata em `morph = 0`. Documentação completa em `docs/algorithms/SPECTRAL_MORPH.md`.
- **Spectral Contrast (`src/dsp/modules/contrast.js`):** 6 modos (`enhancePeaks`, `flatten`, `excavate`, `revealDetails`, `peakIsolation`, `spectralNegative` [experimental]), estéreo `linked` e `independent`, independente de sidechain. Documentação completa em `docs/algorithms/SPECTRAL_CONTRAST.md`.

## 4. Contrato para Futuro Spectral Memory Bank (Sec 62)

Os módulos `math` e `morph` consomem exclusivamente a interface de leitura `frame.sidechain`:
```js
{
  required: boolean,
  connected: boolean,
  valid: boolean,
  silent: boolean,
  frameIndex: number,
  mag: Float32Array,   // read-only, length = numBins
  phase: Float32Array, // read-only, length = numBins
}
```
Na M4+, qualquer fonte espectral armazenada (Memory Slot, Captured Envelope ou Generated Mask) poderá popular um descritor compatível sem acoplar a matemática dos módulos à origem física do áudio.

## 5. Presets e Integração com Interface (Partes F e G)

- **Rack de 14 módulos:** `math`, `morph` e `contrast` adicionados ao `MODULE_REGISTRY`, `PARAM_SPECS`, `Spectral IR`, `Resource Analyzer` e `ModularRackUI` com controles contextuais, seção "Avançado" recolhível e badge discreto quando Sidechain B está desconectado.
- **Visualização de B:** sobreposição opcional (`Ver B`) no `SpectrumCanvas` reutilizando diretamente `frame.sidechain.mag` sem FFT adicional.
- **16 novos presets criativos:** 4 Spectral Math (`Harmonic Intersection`, `Ghost Subtraction`, `Spectral Ring`, `Negative Choir`), 4 Spectral Morph (`Glass to Choir`, `Hybrid Instrument`, `Living Formants`, `Impossible Instrument`), 4 Spectral Contrast (`Harmonic Microscope`, `Spectral Fog`, `Buried Details`, `Metallic Architecture`) e 4 cadeias combinadas (`Ghost Orchestra`, `Harmonic Apparition`, `Spectral Alchemy`, `Frozen Hybrid`), preservando intactos os 12 factory presets legados.
