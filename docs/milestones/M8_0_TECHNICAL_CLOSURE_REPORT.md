# FFTPG — M8.0 Technical Closure & DSP Integrity Report

> **Declaração Crítica**: Este relatório certifica exclusivamente a **integridade técnica, estabilidade numérica, invariantes de memória, contratos de ciclo de vida e verificação automatizada** alcançados na milestone **M8.0**. A **qualidade estética/musical subjetiva** permanece **pendente de audição humana sistemática na M8.1** (`regression/m8-1-audition-manifest.json`). Nenhum ciclo de CPU ARM ou consumo de Flash embarcado foi simulado ou inventado.

---

## 1. Sumário Executivo & Veredito Técnico

- **Veredito Global M8.0**: **PASS WITH LIMITATIONS** (Aprovação Técnica Completa; Limitações Arquiteturais Documentadas; Audição Musical Pendente M8.1).
- **Branch**: `m8-0-technical-closure` (ramificada de `m7-spectral-time-transformation` / `9d3dc45918598e6a538fa66e9572c6eaa7a7e3b7`).
- **Módulos preservados**: todos os **24 módulos espectrais** existentes (`VALID_MODULE_IDS.length === 24`), **sem adição de novos módulos de efeitos** e **sem FFTs/IFFTs intermediárias na cadeia**.
- **Factory Presets preservados**: todos os **95 presets de fábrica** validados via round-trip de Spectral IR.
- **Portabilidade / Runtime**: JavaScript puro preservado integralmente (sem WASM, sem CMSIS-DSP e sem Spectral Compiler nesta milestone).

---

## 2. Estado Inicial do Repositório, Git, PR #1 & CI

- **Referência auditada M7**: commit `9d3dc45` (`docs: document M7 validation and limitations`).
- **Referência M6.1 corrigida**: commit `c05c6b6`.
- **`main` local**: commit `82bfb52` (`feat(dsp): migrate to M2 modular AudioWorklet architecture`).
- **Workflow CI local**: arquivo `.github/workflows/ci.yml` presente no repositório.
- **Status remoto / PR #1**: a CLI `gh` (`GitHub CLI`) **não está instalada** neste host Windows (`NO_GH_CLI`), portanto a consulta remota direta ao PR #1 e às execuções remotas do GitHub Actions não pôde ser realizada localmente; toda validação reportada refere-se às execuções locais reproduzíveis em árvore limpa nesta sessão.

---

## 3. Baseline Limpo Pré-M8 (`bf723f4`)

- Gerado antes das correções M8.0 a partir de árvore limpa em `9d3dc45`:
  - **Manifesto preservado**: `regression/m7-clean-baseline-metrics.json` (`isDirtyWorkingTree: false`, `dspCoreSha256: 4783cb6fda42531c`, `harnessSha256: 529639698244ec69`, `fixtureVersion: fftpg-fixtures-v1`, `nodeVersion: v24.11.1`, `prngSeed: 1597463007`).
  - **Áudios preservados** em diretórios ignorados pelo Git: `public/regression-audio/m7-clean/` e `public/regression-audio/m7-clean-creative/`.
  - **Benchmark limpo pré-M8**: `regression/benchmark-m7-clean.json` (`runs=5`, `dspCoreSha256: e04ba066569d6857`).
  - **Manifesto histórico**: `regression/baseline-metrics.json` preservado intacto.

---

## 4. `SpectralTimeline`: Indexação Lógica vs Física (`88ce16b`)

- **Bug corrigido**: consumidores externos (`Looper`) calculavam `Math.floor(p.playHead)` diretamente sobre arrays físicos mesmo quando `clear()` preservava `frameSeq` (`writePos = frameSeq % maxFrames !== 0`).
- **Solução**: encapsulamento via `updateFrameBySeq(sequence, updateData, expectedOmega)` em `src/dsp/core/spectral-timeline.js`:
  - Valida faixa lógica e slot ring (`slotSeq[slot] === idxSeq`).
  - Rejeita frames já sobrescritos ou fora de sequência.
  - Atualiza `mag`, `phase`, opcionalmente `if`, `revision`, e preserva invariantes do ring.
  - Auditados e removidos acessos diretos de escrita fora da API da Timeline.

---

## 5. `SpectralTimeline`: Importação Atômica, Round-Trip & Validação

- **`importAsset()` endurecido** (`src/dsp/core/spectral-timeline.js`):
  - Limite máximo de payload JSON (`MAX_TIMELINE_ASSET_BYTES`) para evitar bloqueio/DoS no parse.
  - Validação de `frameCount`, dimensões `numBins`, `sampleRate`, `fftSize`, `overlap`, `hopSize`, `windowType`, valores finitos, overflow `Float32`, faixas de fase e limites físicos de IF (`IF_BOUND = Math.PI * hopSize + TWO_PI + 1e-4`).
  - **Rejeição estrita por padrão** para divergências de representação (`magnitude`, `complex`, `magPhaseIf`) ou canais (`1` vs `2`), preservando dados existentes, `revision`, `validFrames` e metadados bit-a-bit em falhas. Conversões ocorrem somente mediante flags explícitas (`allowRepresentationConversion`, `allowChannelConversion`, `allowSyntheticPhase`).
- **Round-trip verificado**: `Mono` / `Estéreo independente`, `Magnitude` / `Complex` / `MagPhaseIF`, histórico parcial e histórico circular após wrap (`src/dsp/m8-0-timeline-integrity.test.ts`).

---

## 6. `SpectralTimeline`: Frequência Instantânea, Confiabilidade & Clear Eficiente

- **Confiabilidade de IF**: introduzido `IF_RELIABLE_MAG_THRESH = 1e-6` e armazenamento de `prevMagL`/`prevMagR` (contabilizados em `estimateBytes()`) em `SpectralTimeline`. Em ataques após silêncio ou bins silenciosos, IF recebe o fallback determinístico `expectedOmega[k]` em vez de diferença de fase aleatória.
- **Unidades & DC/Nyquist**: documentado e centralizado em `src/dsp/core/math.js` (`radPerHopToRadPerSample`, `radPerSampleToRadPerHop`, `resolveValidIf`, `enforceRealBinPhase`), mantendo **Timeline em `rad/hop`** e **Memory Bank em `rad/sample`**.
- **Descontinuidades**: `invalidatePhaseContinuity()` chamado em `Hold/Resume`, reconexão/desconexão de `Input B`, mudança de fonte, `Stop`/`Clear`/`Restart` do Looper e recalibração STFT.
- **Logical Clear vs Physical Reset**:
  - `clear()` realiza invalidação lógica (`valid = false`, `validFrames = 0`, `slotSeq.fill(-1)`, incremento de `clearEpoch` e `revision`) em **`0.0018–0.0022 ms`** médios nos perfis `Compact`/`Standard`/`Extended`, sem zerar megabytes no thread de áudio.
  - `physicalReset()` zera explicitamente todos os buffers (`0.0488 ms` Compact, `0.4197 ms` Standard, `1.0948 ms` Extended).

---

## 7. `Spectral Looper`: Overdub por Sequência & Consistência de IF (`9ba29dd`)

- Overdub refatorado para usar `tl.readFrameBySeq()` + `applyOverdubToSeq()` + `tl.updateFrameBySeq(..., { recomputeIf: true })`.
- Recalcula a IF tanto do frame modificado (`seq`) quanto do frame seguinte (`seq + 1`), eliminando drift entre `Magnitude`, `Phase` e `IF` em reproduções `0.5x`, `2.0x` e `Reverse`.
- Velocidades fracionárias protegidas por guarda `lastOverdubSeq`, impedindo re-injeção múltipla sobre o mesmo frame lógico durante desacelerações.

---

## 8. `Spectral Looper`: Overdub Limitado & Seam Crossfade Direcional

- **Bounded Overdub sem dependência do master limiter**: corrigido erro de `magMix` (que acumulava até ~50x sem teto) e chamadas a `clampSafeMagnitude` sem `(knee, ceiling)`. Aplicada injeção escalada limitada, `softLimitMagnitude` proporcional a `fftSize * coherentGain * 0.5` e teto RMS Parseval verificados ao longo de **300 ciclos contínuos** com `masterLimiterEnabled = false` (`src/dsp/m8-0-looper-fidelity.test.ts`).
- **Seam Crossfade**: corrigido clamp físico (`oldest` vs índice relativo `maxRelIdx`) que anulava a costura após qualquer `clear()` + regravação. Implementada costura direcional para `forward`, `reverse` e `pingPong` com loop de reflexão preservando *overshoot* exato.
- **Correções adicionais**: `resolveValidIf` (tratando IF `0` como válida), transição suave `phasePolicyBlend`, `enforceRealBinPhase` em DC/Nyquist, alias `'restart'` → `'retrigger'`, checagem antecipada de capacidade em gravação quantizada e separação `contentRevision` vs `outputRevision`.

---

## 9. `Spectral Granulator`: PRNGs, Planejamento de Trajetória & Voice Stealing (`6e61376`)

- **6 PRNGs isolados**: `rngPos`, `rngPitch`, `rngDir`, `rngPan`, `rngBand` e `rngPhase` impedem acoplamento entre fase difusa e distribuição espacial/pitch.
- **Trajetória & Warm-up**: gate explícito de warm-up (`validFrames < 2`) que não consome `spawnPhase`; planejamento explícito (*Safe Spawn* / *Shorten Grain* / *Skip Grain*) contabilizando `underrunCount`, `overwrittenDropCount` e `shortenedGrainCount` sem mascarar underrun com freeze.
- **Voice Stealing suave**: pool de liberação `GRANULATOR_RELEASE_POOL_SIZE = 2` com fade cossenoidal de 3 frames.
- **Downmix Compact & Normalização**: perfil `Compact` (1 canal) aplica downmix RMS L+R preservando sinal exclusivo em R; adicionada estratégia `normStrategy` (`'energy' | 'legacy' | 'coherent'`).

---

## 10. `Spectral Smear`: Continuidade C0, Energia & Histórico Complexo (`7d2752e`)

- Transição contínua C0 próxima de `freqWidth -> 0` (`0 < radFloat < 1`) com peso quadrático em modo de energia para rampa linear de `sqrt(E)`.
- Conservação global de energia dentro de `[startBin, endBin]` em `energyMode` (`energyPolicy: 'bounded' | 'exact' | 'legacy'`), mantendo bins fora da banda e DC/Nyquist intactos.
- Rastreamento de warm-up `complexValidTaps` na entrada em `coherentSpread` e acumuladores de fase independentes por canal para bins silenciosos recém-energizados.

---

## 11. `Spectral Scrambler`: Isolamento PRNG, Cobertura Total & Crossfades (`f012fe0`)

- Separação estrita entre `mappingRng` (com getter/setter compatível `rngState`) e `phaseRng`: mapas sorteados permanecem idênticos independentemente de `phaseMode` (`binLock`, `continuous`, `diffuse`).
- `linearBins` com `minGSize = Math.ceil(activeCount / SCRAMBLER_MAX_GROUPS)` assegura cobertura de toda a banda ativa mesmo acima de 256 grupos (`FFT 4096`), preservando bijetividade estrita.
- Proteção contra crossfade interrompido (`transitionAlpha < 0.5` retém `prevMap`) e coalescência de ticks síncronos via `pendingEvolutionMap` / `coalescedSyncTicks`.

---

## 12. `Spectral Harmonizer`: Ciclo de Voz, Colisão de Picos & Panning (`7119620`)

- Invalidação de `voice.initialized = false` quando `baseGain <= 1e-6` ou `stereoMode` altera, evitando retorno com fase obsoleta.
- Resolução de colisão em `peakLock` por pico dominante (`dstPeakMag`, `dstPeakSrc`) em complexidade `O(numPeaks)`, protegendo transposição polifônica descendente.
- Fast-path idêntico para `|currentSemitones| < 1e-4`, preservação de formantes limitada com guarda de silêncio (`peakMag > 1e-7`, 0 absoluto após drenagem WOLA), suporte a `v1Pan..v4Pan` no modo `linked` e `enforceRealBinPhase`.

---

## 13. Runtime `SpectralProcessor`, `loopOut`, `ResourceModel` & Worklet ACKs (`65894c4`)

- **Invalidação causal de `loopOut`**: `_invalidatePrevLoopOut()` executada em `resetModuleState('looper')`, `setChainOrder` (movimentação do Looper), `looper.bypass = true` e `sendLooperCommand('stop' | 'clear')`.
- **Contagem real de memória (`ResourceModel`)**: aceita `options.moduleStates` / `options.processor` e reporta explicitamente `allocatedBytes`, `activeBytes`, `retainedBytes` (sob *Bypass Suspend*), `occupiedBytes`, `projectedBytes`, `specializedBytes` e `allocatedCount`, batendo com a contagem real de TypedArrays em runtime (`src/dsp/m8-0-resource-lifecycle.test.ts`).
- **AudioWorklet ACKs**: `src/audio/worklet/transitions.js` emite `MODULATION_ACK` com `revision`, `ok`, `status` e `reason` para `looperCommand`, `looperCaptureMemory`, `looperImportAsset` e operações/rejeições de `granulatorSpawn`, `granulatorClear` e `scramblerReseed`.

---

## 14. Suítes de Testes Automatizados (`95e46a0` & gate final)

- **8 novas suítes M8.0** adicionadas em `src/dsp/m8-0-*.test.ts` e registradas no script `"test"` de `package.json`.
- **Resultado do gate final pós-última edição (`task-586`)**:
  - `npm test`: **148 / 148 aprovados**, `0` falhas, `0` cancelados, `0` ignorados (`58.58 s`).
  - `npm run lint` (`tsc --noEmit`): **PASS (`0` erros)**.
  - `npm run build` (`vite build`): **PASS (`1.11 s`)**.

---

## 15. Regressão M8.0 vs Baseline Limpo M7 & Histórico

Executado `npm run regression:current` (commit `95e46a0`, `dspCoreSha256: ae0ffafc03697648`) e comparado contra:
1. `regression/m7-clean-baseline-metrics.json` → `regression/m8-0-vs-m7-comparison.json` (**`ok=true`**, `0` erros de compatibilidade).
2. `regression/baseline-metrics.json` → `regression/comparison.json` (**`ok=true`**).

### Classificação dos Resultados (`m7-clean` → `m8-0`)

| Grupo | Qtd | Diffs (`> 1e-6`) | Classificação |
| :--- | ---: | ---: | :--- |
| Casos legados (`cases`, `float32`) | 24 | **0** | Equivalente Numérico / Zero Regressão |
| Casos de transição (`transitionCases`) | 3 | **0** | Equivalente Numérico / Zero Regressão |
| Casos criativos M3–M6 (`m3`–`m6`) | 48 | **0** | Equivalente Numérico / Zero Regressão |
| Casos temporais M7 (`m7TemporalCases`) | 10 | 10 (`nanOrInfCount = 0`) | **Correção Esperada (M8.0)** |

### Deltas observados nos 10 casos M7 (`currentMetrics` vs `m7-clean-baseline-metrics.json`)

- `m7-01-granulator-cloud`: `-27.50` → `-26.59 dB` (`+0.91 dB`), peak `0.2479` → `0.2726` (normalização Energy + release pool).
- `m7-02-granulator-sync-hold`: `-32.24` → `-21.78 dB` (`+10.46 dB`), peak `0.1819` → `0.4886` (correção de warm-up + planejamento de trajetória sem clamping em silêncio + normalização Energy).
- `m7-03-looper-tape-1x`: `-21.41` → `-23.10 dB` (`-1.69 dB`), peak `0.4222` inalterado (seam crossfade e limites de loop corrigidos).
- `m7-04-looper-reverse-half`: `-25.40` → `-24.88 dB` (`+0.52 dB`), peak `0.2687` inalterado (seam reverso + IF recalculada).
- `m7-05-smear-transient-safe`: `-21.63` → `-20.72 dB` (`+0.91 dB`), peak `0.6665` → `0.6514` (conservação de energia limitada).
- `m7-06-scrambler-evolving`: `-20.31` → `-20.31 dB` (`0.000 dB`), peak `0.9629` → `0.9625`.
- `m7-07-harmonizer-chord-formant`: `-18.04` → `-18.29 dB` (`-0.25 dB`), peak `0.7148` → `0.7013`.
- `m7-08-chain-looper-granulator`: `-28.75` → `-26.77 dB` (`+1.98 dB`), peak `0.2160` → `0.2991`.
- `m7-09-chain-harmonizer-smear-reverb`: `-24.68` → `-24.78 dB` (`-0.10 dB`).
- `m7-10-chain-scrambler-smear-resonator`: `-29.11` → `-29.12 dB` (`-0.01 dB`).

---

## 16. Benchmarks Antes vs Depois & Cadeias Prioritárias (`benchmark-m8-0.json`)

Ambiente: Node.js `v24.11.1` offline (`win32/x64`, `runs=5`, budget de bloco 128 amostras @ 48 kHz = `2.6667 ms`). **Indicadores offline relativos; não garantem tempo real do AudioWorklet no navegador.**

| Cenário (`48 kHz`, `N=2048`, `ov=4`) | M7 Limpo Mean / P95 (ms) | M8.0 Mean ± SD / P95 (ms) | Budget Mean | Memória (MB) |
| :--- | ---: | ---: | ---: | ---: |
| Neutral Chain | 0.1870 / 0.7276 | 0.186±0.003 / 0.726 | 7.0% | 5.58 |
| Granulator Standard | 0.3547 / 1.4205 | 0.353±0.003 / 1.411 | 13.2% | 10.16 |
| Looper Standard Playing | — | 0.320±0.018 / 1.283 | 12.0% | 14.55 |
| Smear Gaussian | 0.3255 / 1.2837 | 0.321±0.003 / 1.288 | 12.0% | 5.58 |
| Scrambler BandShuffle | 0.2022 / 0.7835 | 0.202±0.003 / 0.795 | 7.6% | 5.58 |
| Harmonizer 4v + Formants | 0.4476 / 1.8049 | 0.455±0.005 / 1.844 | 17.1% | 5.58 |
| Priority Chain 1 (`N=1024`): Harm→Gran→Bloom→Rev | — | 0.864±0.070 / 2.319 | 32.4% | 8.76 |
| Priority Chain 1 (`N=2048`): Harm→Gran→Bloom→Rev | — | 0.823±0.025 / 3.351* | 30.9% | 10.16 |
| Priority Chain 2 (`N=1024` / `2048`): Loop→Morph→Smear | — | 0.479 / 0.489 (P95 0.99 / 1.96) | 17.9% / 18.3% | 13.16 / 14.55 |
| Priority Chain 3 (`N=1024` / `2048`): Scram→Smear→Delay | — | 0.435 / 0.435 (P95 0.95 / 1.73) | 16.3% / 16.3% | 4.27 / 5.58 |
| Priority Chain 4 (`N=1024` / `2048`): Res→Bloom→Rev | — | 0.485 / 0.496 (P95 1.00 / 1.99) | 18.2% / 18.6% | 4.27 / 5.58 |
| Stress: All 24 Modules Active | 1.5636 / 6.2385 | 1.551±0.008 / 6.253* | 58.2% | 7.12 |

`M2 Attention Flags = 7` (versus `10` em `benchmark-m7-clean.json` — incluídas cadeias P95/P99 em rajadas de hop em `N=2048` e stress tests com todos os 19/24 módulos ativos).

---

## 17. Benchmarks de Operações Críticas (`criticalOperations` em `benchmark-m8-0.json`)

| Operação | Mean (ms) | P95 (ms) | Max (ms) | Observação |
| :--- | ---: | ---: | ---: | :--- |
| Logical Clear (`Compact` / `Standard` / `Extended`) | 0.0018 / 0.0021 / 0.0022 | 0.0042 / 0.0024 / 0.0023 | 0.0062 / 0.0032 / 0.0028 | Constante O(frames) |
| Physical Reset (`Compact` / `Standard` / `Extended`) | 0.0488 / 0.4197 / 1.0948 | 0.0608 / 0.4365 / 1.5243 | 0.0608 / 0.4365 / 1.5243 | Até ~500× mais lento em Extended (18.52 MB) |
| Timeline `importAsset()` (`magPhaseIf` estéreo) | 3.3190 | 6.4740 | 7.4359 | Executar fora do callback RT |
| `profileChange` (troca de perfil Looper) | 1.2105 | 4.0678 | 4.0678 | Realoca buffers |
| `looperOverdubBlock` | 0.5052 | 2.6913 | 2.7106 | Inclui recálculo IF |
| `looperWrapSeam` | 0.3709 | 1.5980 | 1.6063 | Costura direcional |
| `granulatorSpawn` / `granulatorVoiceStealing` | 0.8001 / 0.6392 | 3.2905 / 2.6795 | 4.4484 / 3.3973 | Pool de release 2 vozes |
| `scramblerReseed` | 0.2382 | 0.8594 | 0.8652 | PRNG isolado |
| `harmonizerVoiceActivation` / `phaseModeChange` | 0.7172 / 0.6747 | 2.7178 / 3.3882 | 2.7566 / 3.7219 | Sem realocação |
| `fullPresetRecall` | 3.0855 | 3.3119 | 3.3119 | Convergência completa |

---

## 18. Verificação End-to-End no Navegador (`scripts/test-browser-e2e.ts`)

- Executado após `npm run build` contra `vite preview` em Chromium/Edge headless via CDP (`task-586`):
  - **Flows A–D**: 24 cards montados, AudioWorklet rodando (`running`), Transport/Tap/BPM/Macros/5 abas do Modulation Lab, LFO `delay.mix` base-vs-effective, Memory Bank `M1/M2` → `memSeq`, MIDI fallback headless, Manual contextual + deep-link `?`, Recall `m61-pulse-gate-shimmer`.
  - **Flow F expandido (5 módulos M7)**:
    - `Looper`: recall `m7-spectral-tape-loop`, `REC` → `PLAY` a `0.5x` → `OVERDUBBING` → `CLR` → `EMPTY` (`recordedFrames === 0`).
    - `Granulator`: ativação, `occupiedFrames >= 2`, `activeVoices >= 1`, `Hold History` → `holdHistory === true`, troca para perfil `compact`.
    - `Harmonizer`: ativação, `v2Enabled = true`, ajuste `v1Semitones = 7`, `v1Gain = 0.65`, `v1Pan = -0.5`.
    - `Scrambler`: ajuste de `amount` + `evolution = 'free'`, clique em `Reseed Permutation` incrementando `mapGeneration`.
    - `Smear`: `freqWidth`, `direction = 'upward'`, `phaseMode = 'coherentSpread'`, adição + remoção de rota LFO `smear.amount`.
  - **Audition Lab**: `audition.html` filtra 10 demos M6 e 10 demos M7.
  - **Erros**: **0 console errors**, **0 page exceptions**.

---

## 19. Perfil de Memória da Timeline & `ResourceModel`

Valores exatos em `48 kHz`, `N = 2048`, `Overlap = 4` (`K = 1025` bins, `93.75 fps`, incluindo `prevMag`):
- **`Granulator Compact`**: 0.5s mono `magnitude` (`47` frames) → Timeline `217.676 B` (~0.21 MB), Total `316.076 B`.
- **`Granulator Standard`**: 2.0s estéreo `magPhaseIf` (`188` frames) → Timeline `4.691.904 B` (~4.47 MB), Total `4.806.704 B`.
- **`Granulator Extended`**: 4.0s estéreo `magPhaseIf` (`375` frames) → Timeline `9.293.600 B` (~8.86 MB), Total `9.424.800 B`.
- **`Looper Compact`**: 1.0s mono `magPhaseIf` (`94` frames) → Timeline `1.189.752 B` (~1.13 MB), Total `1.296.352 B`.
- **`Looper Standard`**: 4.0s estéreo `magPhaseIf` (`375` frames) → Timeline `9.293.600 B` (~8.86 MB), Total `9.400.200 B`.
- **`Looper Extended`**: 8.0s estéreo `magPhaseIf` (`750` frames) → Timeline `18.521.600 B` (~17.66 MB), Total `18.628.200 B`.

---

## 20. Política de Memória, Lazy Allocation & Bypass Suspend

- Timelines iniciam com `0 B` alocados até primeira ativação do módulo.
- Ao ativar e depois acionar `bypass = true`, aplica-se **Bypass Suspend**: os buffers já alocados permanecem retidos (`retainedBytes`) para evitar realocações/GC audíveis em automações rápidas, sendo zerados logicamente via `clear()` ou liberados por `releaseModuleResources()` / troca de perfil.

---

## 21. Manual Contextual & Documentação do Usuário

Atualizados em sincronia com a implementação real M8.0:
- `src/docs/user-guide-data.js` (renderizado em tempo real no drawer da aplicação).
- `docs/user-guide/EFEITOS.md`.
- Documentados: comportamento `Reverse`, limites de transposição e *downmix* RMS mono em `Granulator Compact`, tabela real de memória dos 6 perfis, `Hold History`, *Bypass Suspend*, overdub limitado + `Seam Crossfade`, `Smear Time Width` + conservação de energia, `Scrambler Phase Modes`, `Harmonizer` em intervalos fixos cromáticos (não diatônico) com limite de resolução em graves, e **Configuração inicial recomendada** para cada um dos 5 módulos M7.

---

## 22. Documentação Canônica de Fase & Inventário Nativo

- Criado `docs/architecture/PHASE_CONVENTIONS.md` (convenções `Radix2FFT`, WOLA `im[0]=im[N/2]=0`, `enforceRealBinPhase`, diferenciação `rad/hop` vs `rad/sample` e helpers `math.js`).
- Criado `docs/architecture/NATIVE_ALGORITHM_INVENTORY.md` com o inventário analítico completo dos **24 módulos**, separando bytes persistentes/scratch/coeficientes e contratos C/C++ preliminares, sem métricas inventadas de hardware embarcado.

---

## 23. Diferenciação Rigorosa das 4 Categorias (Bugs vs Arquitetura vs Estética vs Backlog)

Registrada em `docs/milestones/M8_MUSICAL_REFINEMENT_BACKLOG.md`:
1. **Bugs objetivos**: corrigidos e cobertos por testes automatizados M8.0.
2. **Limitações arquiteturais**: acoplamento tempo-frequência do STFT único, grade de 1 hop em efeitos temporais, ausência de FFTs intermediárias, orçamento de RAM de Timelines extensas.
3. **Decisões estéticas**: normalização padrão do Granulator, modo padrão de overdub/seam do Looper, trade-off `coherentSpread` vs `preserveInput` no Smear, suavidade de formantes e fase no Harmonizer/Scrambler.
4. **Possíveis aprimoramentos musicais (`M8.1`/`M8.2`)**: modo diatônico inteligente, formantes por grão no Granulator, sub-interpolação cúbica no Looper, transientes multibanda no Smear e ancoragem de graves no Scrambler.

---

## 24. Manifesto de Audição Humana M8.1 (`m8-1-audition-manifest.json`)

- Criado `regression/m8-1-audition-manifest.json` com 6 matrizes comparativas candidatas cobrindo `Granulator`, `Looper`, `Smear`, `Scrambler` e `Harmonizer`.
- Status explícito registrado no manifesto: **`humanEvaluation.status = "pending"`**.

---

## 25. Conformidade com Restrições Estratégicas

- Novos módulos de efeitos adicionados: **0** (preservados exatos **24**).
- Presets de fábrica preservados: **95 / 95** válidos no Spectral IR.
- Linguagem: **100% JavaScript / TypeScript (harness e testes)** — zero WASM, zero CMSIS-DSP, zero Spectral Compiler.
- FFTs/IFFTs intermediárias na cadeia: **0**.
- Master Limiter como muleta de estabilidade: **NÃO utilizado** (testes de 300 ciclos de overdub e estabilidade prolongada executados com `masterLimiterEnabled: false`).

---

## 26. Status Técnico por Subsistema M8.0

| Subsistema | Status Técnico | Observação Principal |
| :--- | :--- | :--- |
| `SpectralTimeline` | **PASS** | `updateFrameBySeq`, IF confiável, importação atômica, logical clear O(frames). |
| `Spectral Looper` | **PASS WITH LIMITATIONS** | Overdub por sequência, IF consistente e seam ok; overdub em velocidades fracionárias guardado contra re-injeção múltipla; `Extended` consome ~17.77 MB. |
| `Spectral Granulator` | **PASS WITH LIMITATIONS** | 6 PRNGs, warm-up, release pool 2 vozes, downmix Compact ok; extremos `>+12 st` deslocam timbre sem formante por grão. |
| `Spectral Smear` | **PASS** | Continuidade C0, conservação de energia limitada, warm-up `coherentSpread`. |
| `Spectral Scrambler` | **PASS** | PRNG de mapa isolado do de fase, `linearBins` integral em FFT 4096, coalescência sync. |
| `Spectral Harmonizer` | **PASS WITH LIMITATIONS** | Colisão de picos corrigida, 0 st idêntico, pan em `linked` ok; opera em intervalos cromáticos fixos / chord stack (sem rastreamento diatônico) e graves exigem `N >= 2048`. |
| `ResourceModel` & `Worklet ACKs` | **PASS** | Contagem fiel retida/alocada/ocupada/projetada + `MODULATION_ACK` causais. |

---

## 27. Limitações Conhecidas & Itens Não Verificados Localmente

1. **Avaliação auditiva humana**: não executada (escopo reservado à M8.1).
2. **PR #1 & CI remoto GitHub Actions**: `gh` CLI indisponível neste host; validação executada integralmente de forma local (`lint`, `test`, `build`, `benchmark`, `regression`, `browser E2E`).
3. **Execução real-time WASM/ARM**: fora de escopo nesta milestone; benchmarks refletem apenas Node.js x64 offline (`benchmark-m8-0.json`) e Chromium/Edge Worklet local (`test-browser-e2e.ts`).
4. **Picos P95/P99 em rajadas de hop (`N=2048`)**: 7 cenários pesados permanecem sinalizados em `m2AttentionFlags` offline como insumo para futura otimização nativa.

---

## 28. Registro Completo de Commits na Branch `m8-0-technical-closure`

- `bf723f4` — `test: establish clean M7 reference baseline`
- `88ce16b` — `fix: harden SpectralTimeline logical updates, IF reliability, clear, and import`
- `9ba29dd` — `fix: harden Spectral Looper overdub, IF consistency, seams, and lifecycle`
- `6e61376` — `fix: harden Spectral Granulator trajectory, voice stealing, PRNGs, and lifecycle`
- `7d2752e` — `fix: correct Spectral Smear energy conservation, width continuity, and phase history`
- `f012fe0` — `fix: isolate Scrambler PRNGs, ensure full band coverage, and harden transitions`
- `7119620` — `fix: harden Harmonizer voice lifecycle, peak collisions, and zero-interval path`
- `65894c4` — `fix: harden loopOut lifecycle, trigger wiring, ACKs, and real memory accounting`
- `95e46a0` — `test: add comprehensive M8.0 DSP integrity, fidelity, and lifecycle suites`
- `a7ef075` — `perf: benchmark M8.0 stability and expand browser E2E coverage`
- *(Commit de fechamento documental M8.0 + fix de tipagem em `benchmark-dsp.ts` aplicado em seguida)*

---

## 29. Arquivos Chave Criados / Atualizados

- **Núcleo & Módulos**: `src/dsp/core/{math.js,spectral-timeline.js}`, `src/dsp/modules/{looper,granulator,smear,scrambler,harmonizer}.js`, `src/dsp/runtime/spectral-processor.js`, `src/dsp/resources/resource-model.js`, `src/audio/worklet/transitions.js`.
- **Testes M8.0**: `src/dsp/m8-0-{timeline-integrity,looper-fidelity,granulator-lifecycle,smear-energy,scrambler-mapping,harmonizer-quality,resource-lifecycle,m7-integration}.test.ts`, `package.json`.
- **Regressão & Benchmarks**: `scripts/{benchmark-dsp,test-browser-e2e}.ts`, `regression/{m7-clean-baseline-metrics,benchmark-m7-clean,current-metrics,m8-0-vs-m7-comparison,comparison,benchmark-m8-0,m8-1-audition-manifest}.json`.
- **Documentação**: `src/docs/user-guide-data.js`, `docs/user-guide/EFEITOS.md`, `docs/architecture/{PHASE_CONVENTIONS,NATIVE_ALGORITHM_INVENTORY}.md`, `docs/milestones/{M8_MUSICAL_REFINEMENT_BACKLOG,M8_0_TECHNICAL_CLOSURE_REPORT}.md`.

---

## 30. Recomendações de Entrada para a M8.1

1. Iniciar sessão humana no **Audition Lab** (`audition.html` + candidatos de `regression/m8-1-audition-manifest.json`), preenchendo `humanEvaluation` para `Granulator`, `Looper`, `Smear`, `Scrambler` e `Harmonizer`.
2. Usar os artefatos M8.0 (`m8-0-vs-m7-comparison.json`, `benchmark-m8-0.json`) como referência confiável e livre de bugs estruturais durante comparações A/B musicais.
3. Priorizar decisões estéticas (Categoria 3 do backlog) antes de abrir novas frentes de código da Categoria 4 (`M8.2`).
