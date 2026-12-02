# M3 Validation Report — Spectral Math, Morph & Contrast

**Classificação Técnica:** `PASS`  
**Aprovação Musical Humana:** `PENDENTE DE AUDIÇÃO HUMANA` (nunca auto-atribuída; 17 demonstrações de 8s prontas em `audition.html`)  
**Branch:** `m3-creative-spectral-operations`  
**Baseline M2 de referência:** `82bfb5244cc2b1599ae93c1b500eb05912a96e6f`

---

## 1. Resumo Executivo

A M3 expandiu o FFTPG de 11 para **14 módulos espectrais**, adicionando **Spectral Math**, **Spectral Morph** e **Spectral Contrast** sobre a arquitetura modular da M2, generalizando o processamento compartilhado do Sidechain B (exatamente 1 FFT por frame independentemente do número de consumidores ativos) e fortalecendo a proveniência do núcleo modular.

Todos os **76 testes automatizados** (69 legados/M2 + 7 suítes M3) passaram sem falhas, a regressão offline contra a baseline M2 (`82bfb52`) apresentou **`maxFloat32Diff = 0.000000`** nos 24 casos legados, o build de produção (`vite build`) concluiu com sucesso em 270 ms, e os benchmarks offline de 5 repetições registraram **0 Attention Flags** em todos os cenários testados.

## 2. Modos Implementados vs Adiados

- **Implementados (P0 + P1 + P2 completos):**
  - **Spectral Math (14 operações):** `add`, `subtract`, `difference`, `multiply`, `divide` (regularizado), `min`, `max`, `geometricMean`, `xor` (contínuo suave), `inverseMask`, `complexAdd`, `complexSubtract`, `complexMultiply`, `complexConjMultiply`.
  - **Spectral Morph (6 modos):** `linear`, `log`, `power`, `complex`, `envelope`, `detail` + 5 políticas de fase (`phaseA`, `phaseB`, `circularBlend`, `energyWeighted`, `complex`).
  - **Spectral Contrast (6 modos):** `enhancePeaks`, `flatten`, `excavate`, `revealDetails`, `peakIsolation`, `spectralNegative` *(marcado explicitamente como experimental)* + estéreo `linked` e `independent`.
  - **Infraestrutura compartilhada:** normalização unilateral de Parseval, máscara de faixa de frequência suave (`freqMin`/`freqMax`), compensação opcional de energia de saída (`outputComp`), sobreposição visual de Sidechain B (`Ver B`) sem FFT adicional, e 16 novos presets criativos.
- **Adiados (fora do escopo da M3 conforme diretriz):**
  - Divisão complexa (reservada até formulação musicalmente robusta), phase tracking / partial matching avançado, Spectral Memory Bank (contrato preparado via `frame.sidechain`), backend nativo C/C++ CMSIS-DSP / WASM.

## 3. Recursos de Memória por Módulo (`N = 2048`, `48 kHz`, `overlap = 4`)

| Módulo | Persistent | Scratch (reutilizável) | Coefficients | Total | Sidechain | Complexidade |
|---|---:|---:|---:|---:|---|---|
| `math` | 4.100 B (4,0 KB) | 12.820 B (12,5 KB) | 12.556 B (12,3 KB) | **29.476 B (28,8 KB)** | Sim (1x compartilhada) | `O(K)` |
| `morph` | 12.300 B (12,0 KB) | 16.920 B (16,5 KB) | 12.556 B (12,3 KB) | **41.776 B (40,8 KB)** | Sim (1x compartilhada) | `O(K)` |
| `contrast` | 8.200 B (8,0 KB) | 16.400 B (16,0 KB) | 8.200 B (8,0 KB) | **32.800 B (32,0 KB)** | Não | `O(K)` |
| **Runtime total (14 módulos)** | — | — | — | **3.677.054 B (3,51 MB)** | — | — |

> Nenhuma estimativa fabricada de ciclos ARM ou % de CPU real de MCU foi incluída (`opsPerFrameEstimate: null`).

## 4. Benchmarks Offline (Node.js V8, 5 repetições — `regression/benchmark-m3.json`)

> Nota: Benchmarks offline em Node.js servem como indicadores relativos reprodutíveis, não garantias absolutas de tempo real em AudioWorklet de navegador.

| Cenário | Mean ± SD (ms) | P95 (ms) | P99 (ms) | Orçamento | Budget% (Mean) | Mem (MB) |
|---|---:|---:|---:|---:|---:|---:|
| Neutral STFT (48 kHz, N=2048, ov=4) | 0,085 ± 0,001 | 0,329 | 0,350 | 2,667 ms | 3,2% | 3,51 |
| M3 Contrast: Enhance Peaks (Linked) | 0,101 ± 0,002 | 0,398 | 0,427 | 2,667 ms | 3,8% | 3,51 |
| M3 Contrast: Reveal Details (Linked) | 0,099 ± 0,002 | 0,389 | 0,409 | 2,667 ms | 3,7% | 3,51 |
| M3 Math: Magnitude (Geom. Mean + SC) | 0,113 ± 0,004 | 0,446 | 0,496 | 2,667 ms | 4,2% | 3,51 |
| M3 Math: Complex (Complex Mul + SC) | 0,116 ± 0,002 | 0,451 | 0,527 | 2,667 ms | 4,3% | 3,51 |
| M3 Morph: Linear (+ SC) | 0,120 ± 0,006 | 0,482 | 0,647 | 2,667 ms | 4,5% | 3,51 |
| M3 Morph: Logarithmic (+ SC) | 0,140 ± 0,005 | 0,549 | 0,614 | 2,667 ms | 5,2% | 3,51 |
| M3 Morph: Envelope (+ SC) | 0,126 ± 0,003 | 0,493 | 0,652 | 2,667 ms | 4,7% | 3,51 |
| M3 Morph: Detail (+ SC) | 0,120 ± 0,002 | 0,473 | 0,515 | 2,667 ms | 4,5% | 3,51 |
| M3 Combo: Math + Morph (1x SC FFT) | 0,134 ± 0,002 | 0,521 | 0,600 | 2,667 ms | 5,0% | 3,51 |
| M3 Combo: Math + Morph + Vocoder (1x SC) | 0,139 ± 0,002 | 0,543 | 0,669 | 2,667 ms | 5,2% | 3,51 |
| M3 Combo: Math + Morph + Contrast | 0,149 ± 0,001 | 0,583 | 0,733 | 2,667 ms | 5,6% | 3,51 |
| M3 Morph Envelope (N=512, ov=2, 48k) | 0,058 ± 0,001 | 0,117 | 0,145 | 2,667 ms | 2,2% | 1,62 |
| M3 Morph Envelope (N=4096, ov=4, 48k) | 0,129 ± 0,001 | 0,995 | 1,017 | 2,667 ms | 4,8% | 4,07 |
| M3 Contrast Enhance (N=2048, ov=8, 48k) | 0,200 ± 0,003 | 0,415 | 0,530 | 2,667 ms | 7,5% | 6,43 |
| M3 Morph Envelope (44,1 kHz / 96 kHz) | 0,125 / 0,124 | 0,487 / 0,484 | 0,534 / 0,512 | 2,902 / 1,333 ms | 4,3% / 9,3% | 3,27 / 6,43 |
| Stress: All 14 Modules (48 kHz) | 0,276 ± 0,006 | 1,095 | 1,294 | 2,667 ms | 10,3% | 3,51 |
| Stress: All 14 Modules (96 kHz) | 0,276 ± 0,010 | 1,081 | 1,255 | 1,333 ms | 20,7% | 6,43 |

**Decomposição de custo (48 kHz, N=2048, ov=4):**
- Infraestrutura STFT neutra: **0,085 ms**
- Custo incremental de Contrast (sem sidechain): **+0,014 a +0,016 ms**
- Custo de ativar 1º consumidor de Sidechain B (FFT B + Math): **+0,028 ms**
- Custo adicional de adicionar Morph quando B já está ativo: **+0,021 ms** (zero FFT extra)
- Custo adicional de adicionar Vocoder quando Math+Morph já estão ativos: **+0,005 ms**

## 5. Testes Automatizados e Regressão

- **`npm test`:** **76/76 aprovados** (0 falhas) — inclui `m2-equivalence.test.ts` (equivalência numérica exata contra snapshot pré-M2 em 36 configurações WOLA, 11 módulos legados e 12 presets legados), `m3-creative.test.ts` (primitivas, compartilhamento de sidechain, 14 operações de Math, 6 modos de Morph, 6 modos de Contrast, 16 presets M3, integração 14 módulos em 44,1/48/96 kHz com quantums irregulares), `spectral-ir.test.ts` (round-trip sem perdas em todos os 28 presets) e `resource-model.test.ts`.
- **Regressão M2 (`82bfb52`) vs M3 (`render-regression.ts --mode=all`):** `24/24` casos em precisão `float32`, **`maxFloat32Diff = 0.000000`**, `ok = true`.
- **Demonstrações M3 geradas:** `17` demos musicais de 8,0 s (`0` amostras NaN/Inf).

## 6. Instruções para Audição Humana

1. Execute `npm run audition` e acesse `/audition.html`.
2. Selecione o filtro **`M3 Criativos`** para auditar as 17 demonstrações musicais de 8 segundos (comparações diretas de Math, Morph com varredura contínua 0→1→0 e Contrast).
3. Utilize as teclas `1` (Dry A), `2` (Sidechain B isolado, quando aplicável) e `3` (Efeito M3 ativo), com `Igualar Loudness` opcional.
4. Registre o parecer manual em **Qualificação Musical (M3)** para cada modo.

## 7. Limitações e Recomendações para M4

- `phaseBlend`, `energyWeighted` e `spectralNegative` possuem caráter experimental e podem gerar dispersão temporal ou timbres metálicos em transientes agudos.
- Morph completo (`morph = 1`) em modos que convergem integralmente para B mono produz saída efetivamente mono por definição.
- **Próxima milestone (M4):** implementar **Spectral Memory Bank** (captura de espectros/envelopes em slots estáticos e dinâmicos) consumindo diretamente o contrato `frame.sidechain` já desacoplado na M3.
