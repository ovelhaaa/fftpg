# FFTPG — Preliminary Native Algorithm Inventory (Post-M8.0)

> Inventário preliminar dos **24 módulos espectrais** consolidados na M8.0 para orientar a futura camada nativa (WASM / C++ / CMSIS-DSP em estágio posterior — **NÃO implementada na M8.0**).
>
> **Nota de rigor científico**: Todas as contagens de bytes abaixo foram obtidas diretamente de `analyzeChainResources` em `48 kHz`, `fftSize = 2048`, `overlap = 4` (`K = 1025` bins). **Não há ciclos de CPU ARM ou consumo de Flash inventados** — medições de tempo da M8.0 referem-se exclusivamente ao runtime offline Node.js x64.

---

## 1. Infraestrutura Compartilhada (`48 kHz`, `N = 2048`, `Overlap = 4`, `K = 1025`)

- **Latência STFT**: `2047` amostras (`42.65 ms`), `hopSize = 512` (`10.67 ms` / `93.75 fps`), resolução de bin `23.4375 Hz`.
- **Buffers compartilhados totais (`totalSharedRuntimeBytes`)**: **`566.516 B` (~`0,54 MB`)**
  - `stftMainBytes` (anéis WOLA, janelas A/S, tabelas FFT, scratch FFT): `147.456 B`
  - `stftSidechainBytes` (anel B + FFT scratch): `32.768 B`
  - `frameContextBytes` (`mag`/`phase` L/R + sidechain): `24.600 B`
  - `sharedTablesBytes` (`expectedOmega` + `logBandMap`): `16.400 B`
  - `memBankTotalBytes` (8 slots `M1..M8` + scratch + envelope): `254.964 B`
  - `modulationRuntimeBytes` (fontes espectrais, `memSeq` scratch, matriz compilada): `28.828 B`
  - `temporalBusBuffersBytes` (`inputA` + `loopOut` causais): `32.800 B`
  - `visBytes` (apenas UI/runtime de visualização — dispensável em firmware headless): `28.700 B`

---

## 2. Inventário Completo dos 24 Módulos (`analyzeChainResources`)

| # | Módulo (`id`) | Persistente (B) | Scratch (B) | Coeficientes (B) | Total (B) | Classe / Perfil Nativo Preliminar |
|---:|:---|---:|---:|---:|---:|:---|
| 1 | `filter` | 4.100 | 0 | 4.100 | 8.200 | **A — FPU/SIMD leve (`O(K)`)**: ganho suavizado por bin. |
| 2 | `quantizer` | 0 | 0 | 4.100 | 4.100 | **A — FPU/SIMD leve (`O(K)`)**: máscara por escala musical. |
| 3 | `blur` | 41.004 | 0 | 8 | 41.012 | **A — FPU/SIMD (`O(K)`)**: AR envelope + propagação de fase. |
| 4 | `delay` | 3.117.520 | 0 | 4.100 | 3.121.620 | **C — RAM-bound (~3,0 MB)**: histórico circular 2s por bin (`SRAM/SDRAM`). |
| 5 | `pitch` | 16.400 | 25.625 | 0 | 42.025 | **B — FPU Moderado (`O(K)`)**: phase vocoder + peak phase lock. |
| 6 | `tracer` | 0 | 2.065 | 0 | 2.065 | **B — Controle/Ordenação (`O(K log N_top)`)**: extração dos Top-N picos. |
| 7 | `decimator` | 16.400 | 0 | 0 | 16.400 | **A — FPU leve (`O(K)`)**: frame hold + bin grouping + gate. |
| 8 | `phase` | 4 | 0 | 0 | 4 | **A — FPU leve (`O(K)`)**: PRNG + dispersão/quantização de fase. |
| 9 | `pan` | 8.204 | 0 | 8.200 | 16.404 | **A — FPU leve (`O(K)`)**: panorama igual-potência por banda/LFO. |
| 10 | `warp` | 16.404 | 20.500 | 0 | 36.904 | **B — FPU Moderado (`O(K)`)**: interpolação de bins + pivô. |
| 11 | `vocoder` | 264 | 24.856 | 12.556 | 37.676 | **B — FPU + LogBands (`O(K + B)`)**: envelope B sobre portadora A. |
| 12 | `math` | 4.100 | 12.820 | 12.556 | 29.476 | **A — FPU leve (`O(K)`)**: álgebra polar/complexa bin-a-bin. |
| 13 | `morph` | 12.300 | 16.920 | 12.556 | 41.776 | **B — FPU + LogBands (`O(K)`)**: interpolação linear/log/envelope/detalhe. |
| 14 | `contrast` | 8.200 | 16.400 | 8.200 | 32.800 | **A — FPU (`O(K)`)**: média móvel prefix-sum + realce local. |
| 15 | `selectiveFreeze` | 41.000 | 16.408 | 8.200 | 65.608 | **B — FPU (`O(K)`)**: captura seletiva com coerência off-bin. |
| 16 | `bloom` | 41.000 | 8.208 | 12.300 | 61.508 | **B — FPU (`O(K)`)**: acumulador infinito + difusão `O(K)` + damping. |
| 17 | `resonator` | 9.224 | 35.176 | 5.888 | 50.288 | **B — FPU (`O(M + K)`)**: até 64 modos ressonantes + decaimento. |
| 18 | `diffusionReverb` | 1.066.016 | 41.000 | 20.516 | 1.127.532 | **C — RAM-moderada (~1,08 MB)**: FDN espectral multi-camada + difusão `O(K)`. |
| 19 | `feedbackMatrix` | 16.400 | 16.408 | 20.500 | 53.308 | **B — FPU (`O(K)`)**: transporte cruzado entre bandas + saturação suave. |
| 20 | `granulator` | 4.757.504 | 49.200 | 0 | 4.806.704 | **C — RAM-bound + Multi-Voz (`O(V*K)`)**: Timeline `Compact/Std/Ext` (0,3–9,0 MB) + pool `4–8 + 2 release`. |
| 21 | `looper` | 9.326.400 | 73.800 | 0 | 9.400.200 | **C — RAM-heavy (`O(K)`)**: Timeline `Compact/Std/Ext` (1,2–17,8 MB) + overdub sequencial + seam. |
| 22 | `smear` | 213.200 | 69.748 | 0 | 282.948 | **B — FPU + Ring 8-taps (`O(K)`)**: prefix-sum kernel em freq + anel temporal causal. |
| 23 | `scrambler` | 24.664 | 19.472 | 0 | 44.136 | **B — Controle/Tabela + FPU (`O(K)`)**: permutação bijetiva + `mappingRng`/`phaseRng` isolados. |
| 24 | `harmonizer` | 131.200 | 33.584 | 0 | 164.784 | **B/D — FPU Alto (`O(V*K)`)**: análise única + ressíntese de 4 vozes + peak lock + formantes. |

---

## 3. Contratos Preliminares de Interface C/C++ (Sem Código WASM/CMSIS nesta M8.0)

Para transição limpa em milestones futuros sem reabrir decisões de DSP:

1. **Alocação zero no callback de áudio**: toda `Timeline`, pool de vozes e scratch do módulo deve ser pré-alocada no setup de perfil (ou fora da thread RT via arena/pool), preservando *Logical Clear* `O(N_frames)` no callback e `physicalReset()` em contexto não-RT.
2. **Contrato uniforme por módulo (`SpectralModuleHandle`)**:
   - `init(const StftConfig*, const ProfileConfig*, ArenaAllocator*)`
   - `process_frame(FrameContext* ctx, const ModuleParams* params)`
   - `on_discontinuity(DiscontinuityReason reason)` (invalida continuidade de fase/IF como na M8.0)
   - `apply_command(const ModuleCommand* cmd, AckResult* out_ack)` (`looper`, `granulator`, `scrambler`)
   - `release_resources()`
3. **Determinismo de PRNG**: sementes de estado `uint32_t` explícitas e isoladas (nunca `rand()` global). Ex.: `Scrambler` mantém `mappingRngState` separado de `phaseRngState`; `Granulator` mantém 6 streams independentes.
4. **Cadeias Prioritárias para Benchmarking Futuro**:
   - Cadeia 1: `Harmonizer -> Granulator -> Bloom -> Diffusion Reverb` (sinalizada na M8.0 em `N=2048` com `P95 = 3,35 ms` offline)
   - Cadeia 2: `Looper -> Morph (loopOut) -> Smear`
   - Cadeia 3: `Scrambler -> Smear -> Delay`
   - Cadeia 4: `Resonator -> Bloom -> Diffusion Reverb`
