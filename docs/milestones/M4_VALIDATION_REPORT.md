# FFTPG — M4 Validation Report

## 1. Identificação e Proveniência

- **Milestone:** M4 — Spectral Memory, Selective Freeze & Infinite Bloom
- **Repositório:** `ovelhaaa/fftpg`
- **Branch:** `m4-spectral-memory-freeze-bloom` (derivada de M3 `55c4b5fafe1c04caf994ff299d7e897fe7dafc95`)
- **Baseline de regressão:** M3 (`55c4b5fafe1c04caf994ff299d7e897fe7dafc95`, `dspCoreSha256 = f66ea61205f6a4ac`)
- **Status técnico:** **PASS** (100% dos testes, lint, build, regressão e benchmarks aprovados)
- **Aprovação musical subjetiva:** **PENDENTE DE AUDIÇÃO HUMANA** (demos renderizados no Laboratório de Audição `audition.html`)

---

## 2. Verificação Automatizada (Lint, Testes e Build)

| Verificação | Comando | Resultado | Detalhes |
| :--- | :--- | :--- | :--- |
| TypeScript Lint | `npm run lint` (`tsc --noEmit`) | **PASS** | 0 erros |
| Suíte de Testes | `npm test` | **PASS** | **83/83** testes aprovados (`dsp.test.ts`, `m2-modules.test.ts`, `m3-creative.test.ts`, `m4-memory-freeze-bloom.test.ts`, `spectral-ir.test.ts`, `resource-model.test.ts`, `regression-harness.test.ts`) |
| Build de Produção | `npm run build` | **PASS** | 49 módulos compilados; bundle worklet `dist/assets/spectral-lab-worklet.js` (183.80 kB) + `dist/index.html` + `dist/audition.html` |

### Destaques da Suíte `m4-memory-freeze-bloom.test.ts`
- **Correções M3:** `inverseMask` sob normalização `raw` com B de alta amplitude e B Gain máximo mantém magnitudes estritamente não-negativas ($[0, 1]$); continuidade de fase próxima de `amount = 0` / `morph = 0`; `outputComp` restrita à banda `[freqMin, freqMax]`; lifecycles separados (`hasEnvHistory`, `hasScaleHistory`, `hasCompHistory`).
- **Spectral Memory Bank:** captura `instant`, `avgMag`, `avgPower`, `peak`; pontos `inputA`, `inputB`, `output` (sem dependência circular no mesmo frame); 5 modos de canal; commit atômico; export/import JSON `fftpg.spectral-memory` v1 com validação estrita; remapeamento físico em Hz e invalidação segura de fase em reconfiguração STFT.
- **Spectral Source Provider:** Math e Morph consumindo `M1..M8` com **0 execuções de FFT do sidechain B**; consumo simultâneo de múltiplos slots independentes; fallback seguro de fase quando a memória não tem fase válida.
- **Selective Freeze:** `full`, `band`, `peak`, `texture`, `inverse`; fase `coherent` (rastreamento de frequência instantânea em componente off-bin) vs `diffuse` vs `live`; identidade em `amount = 0`; sustentação limpa após silêncio na entrada.
- **Infinite Bloom:** modos `max`, `energy`, `soft`, `harmonic`; difusão conservativa $O(K)$; damping de agudos em $T_{60}$; **teste de estabilidade de 30 segundos em modo infinito com `masterLimiterEnabled = false`** (sem NaN/Inf, energia limitada pelo teto interno); `clearBloomMemory()` zera imediatamente o acumulador.

---

## 3. Regressão Numérica M3 × M4 (`regression/comparison.json`)

Comando executado:
```bash
npx tsx scripts/render-regression.ts --mode=all --baseline-commit=55c4b5fafe1c04caf994ff299d7e897fe7dafc95
```

- **Casos legados comparados:** 24/24 (`precision = float32`, `ok = true`)
- **`maxFloat32Diff` máximo nos 24 casos:** **`0`** (equivalência numérica bit-a-bit preservada)
- **Casos de transição M1.1:** 3/3 renderizados
- **Demonstrações criativas M3:** 17/17 renderizadas
- **Demonstrações M4 (12.0 s, 48 kHz, N=2048, ov=4):** 9/9 renderizadas com 0 NaN/Inf e picos saudáveis:

| ID do Caso M4 | RMS (dBFS) | Peak (linear) |
| :--- | :---: | :---: |
| `m4-bloom-accumulated-chord` | -15.18 | 0.7988 |
| `m4-bloom-energy-cathedral` | -21.73 | 0.4591 |
| `m4-bloom-soft-harmonic` | -29.93 | 0.1778 |
| `m4-freeze-coherent-sustain` | -22.97 | 0.3279 |
| `m4-freeze-band-fundamentals` | -21.54 | 0.3742 |
| `m4-freeze-diffuse-vs-peak` | -23.46 | 0.4371 |
| `m4-memory-organ-imprint` | -19.56 | 0.6384 |
| `m4-memory-dual-slots` | -25.15 | 0.8461 |
| `m4-memory-live-capture-recycle` | -23.17 | 0.4222 |

---

## 4. Contabilidade Analítica de Memória (`ResourceAnalyzer`)

Para `N = 2048`, `overlap = 4`, `48 kHz`, 16 módulos, 8 slots de memória (`M1..M8`):

- **Memória total alocada no runtime (`runtimeAllocatedBytes`):** `3,954,586 bytes` (~3.77 MB, validado contra `estimateTypedArrayBytes(engine)` em `resource-model.test.ts`).
- **Spectral Memory Bank (8 slots):**
  - `allocatedBytes`: `166,816 bytes` (~162.9 KB)
  - `perSlotAllocatedBytes`: `16,656 bytes` (~16.3 KB por slot)
  - `captureScratchBytes`: `25,112 bytes` (~24.5 KB compartilhados para acumulação/remapeamento)
  - `activeAllocatedBytes`: contabilizado dinamicamente conforme slots ocupados (`0` quando vazio)

---

## 5. Benchmarks Offline Node.js (5 Execuções — `regression/benchmark-m4.json`)

> [!NOTE]
> Medições executadas offline em Node.js (`v24.x`, V8 main thread, `blockSize = 128`, `runs = 5`, `sha256 = c8696f0ba8c1f6d2`). Servem como indicadores reprodutíveis de desempenho relativo entre milestones — **não** representam medições de CPU real em `AudioWorklet` de navegador nem ciclos de hardware ARM/MCU.

| Cenário | Mean ± SD (ms) | P95 (ms) | P99 (ms) | Budget% (Mean) | Mem (MB) |
| :--- | :---: | :---: | :---: | :---: | :---: |
| Neutral Chain (48 kHz, N=2048, ov=4) | 0.088 ± 0.001 | 0.344 | 0.399 | 3.3% | 3.77 |
| M4 Memory Bank: All 8 Slots Populated (Neutral) | 0.087 ± 0.001 | 0.340 | 0.365 | 3.3% | 3.77 |
| M3 Math: Magnitude (+ Live SC B) | 0.116 ± 0.003 | 0.467 | 0.500 | 4.3% | 3.77 |
| **M4 Math: Memory M1 (0x Live SC FFT)** | **0.093 ± 0.004** | **0.377** | **0.397** | **3.5%** | **3.77** |
| M3 Morph: Envelope (+ Live SC B) | 0.138 ± 0.013 | 0.528 | 0.831 | 5.2% | 3.77 |
| **M4 Morph: Envelope Memory M1 (0x Live SC FFT)** | **0.103 ± 0.004** | **0.414** | **0.450** | **3.9%** | **3.77** |
| M4 Selective Freeze: Coherent (Full) | 0.140 ± 0.006 | 0.550 | 0.607 | 5.2% | 3.77 |
| M4 Selective Freeze: Diffuse (Peak) | 0.102 ± 0.002 | 0.398 | 0.437 | 3.8% | 3.77 |
| M4 Bloom: Max Infinite (No Diffusion) | 0.144 ± 0.003 | 0.577 | 0.638 | 5.4% | 3.77 |
| M4 Bloom: Energy (No Diffusion) | 0.146 ± 0.003 | 0.582 | 0.651 | 5.5% | 3.77 |
| M4 Bloom: Energy + O(K) Diffusion + Damping | 0.148 ± 0.003 | 0.592 | 0.667 | 5.6% | 3.77 |
| M4 Combo: Bloom + Math(M1) + Morph(M2) | 0.167 ± 0.003 | 0.674 | 0.720 | 6.3% | 3.77 |
| M4 Bloom Energy+Diff (48k, N=512, ov=2) | 0.069 ± 0.003 | 0.141 | 0.173 | 2.6% | 1.69 |
| M4 Bloom Energy+Diff (48k, N=1024, ov=4) | 0.141 ± 0.001 | 0.290 | 0.319 | 5.3% | 3.36 |
| M4 Bloom Energy+Diff (48k, N=4096, ov=4) | 0.150 ± 0.001 | 1.195 | 1.224 | 5.6% | 4.59 |
| M4 Bloom Energy+Diff (48k, N=2048, ov=8) | 0.294 ± 0.001 | 0.604 | 0.635 | 11.0% | 6.70 |
| M4 Bloom Energy+Diff (44.1k, N=2048, ov=4) | 0.149 ± 0.002 | 0.596 | 0.619 | 5.1% | 3.54 |
| M4 Bloom Energy+Diff (96k, N=2048, ov=4) | 0.146 ± 0.001 | 0.588 | 0.607 | 10.9% | 6.70 |
| Stress: All 16 Modules Active (48 kHz, N=2048, ov=4) | 0.351 ± 0.005 | 1.400 | 1.632 | 13.2% | 3.77 |
| Stress: All 16 Modules Active (96 kHz, N=2048, ov=4) | 0.344 ± 0.012 | 1.349 | 1.460 | 25.8% | 6.70 |

- **Worklet Transition Overhead:** `steady = 0.0913 ms`, `transitionMean = 0.1248 ms`, `transitionMax = 1.9319 ms`.
- **Attention Flags:** `1` (`Stress: All 16 Modules Active @ 96 kHz`, onde `P95 = 1.349 ms` excede marginalmente o budget de `1.3333 ms` por bloco de 128 amostras a 96 kHz). Todos os cenários a 44.1 kHz e 48 kHz permaneceram confortavelmente abaixo do budget em Mean, P95 e P99.

---

## 6. Conclusão

A M4 está **tecnicamente validada** para revisão humana e audição no Laboratório de Audição (`audition.html`). Nenhuma aprovação musical subjetiva foi emitida automaticamente; o PR permanece aberto sem merge automático até revisão humana.
