# FFTPG — M8.1 Musical Audition & Creative Qualification Lab Report

> **Declaração Crítica**: Este relatório documenta a infraestrutura técnica, correções preliminares, metodologia de qualificação auditiva e resultados de verificação automatizada da milestone **M8.1**. **Nenhuma avaliação musical humana foi preenchida automaticamente**; todas as decisões estéticas permanecem `pending` no manifesto até a sessão humana no Creative Qualification Lab.

---

## 1. Resumo Executivo

- **Veredito Técnico**: **PASS WITH LIMITATIONS**
- **Objetivo entregue**: O laboratório de audição (`audition.html`) foi transformado no **Creative Qualification Lab**, mantendo integralmente o modo legado `M1–M7 — Regression & Demos`, preservando os **24 módulos espectrais**, os **95 factory presets**, a arquitetura 100% JavaScript puro (sem backend, sem WASM, sem CMSIS-DSP, sem Spectral Compiler).
- **Cobertura completa**: **33 casos** organizados em **8 rodadas**, cobrindo todos os **24 módulos**, comparações de **FFT (512–4096)**, **Overlap (2/4/8)**, comparação cruzada atmosférica (`Blur` vs `Smear` vs `Diffusion Reverb`) e **4 cadeias completas**.
- **Qualidade de código e build**: `npm run lint` (`0` erros), `npm test` (**168/168** aprovados), `npm run build` (**PASS**), `npm run render:m8-1` (**134 WAVs / 218.27 MB** em `69.95 s`), `npm run verify:m8-1` (**PASS**), E2E M8.1 (**15/15 fluxos** com `0` erros) e E2E M8.0 (**PASS** com `0` erros).

---

## 2. Commit de Referência

- **HEAD de partida (`origin/main`)**: `62deea3` (`Merge pull request #2 from ovelhaaa/m8-0-technical-closure`, contendo as correções do PR #2 e `.github/workflows/deploy-pages.yml`).
- **Branch de trabalho**: `m8-1-musical-audition-lab`, ramificada diretamente de `origin/main` (`62deea3`).
- **DSP Core SHA-256 (M8.1)**: `ae7fb37dafb8fdf9`.

---

## 3. Correções Preliminares

1. **Manifesto de candidatos (`src/audition/manifest-validator.js` & `regression/m8-1-audition-manifest.json`)**:
   - Corrigidos todos os parâmetros incompatíveis identificados na auditoria M8.0 contra os schemas reais (`MODULE_PARAM_SPECS` e estados persistentes):
     - `Granulator`: `phaseMode` corrigido para `'propagate' | 'source' | 'diffuse'`; `normStrategy` (`'energy' | 'legacy' | 'coherent'`) roteado via `internalPolicies.granulator`.
     - `Looper`: `pitchMode` corrigido para `'phasePropagate' | 'sourcePhase' | 'diffuse'`; adicionado `seamMode` (`'fixedDuration' | 'overlappingHeads' | 'legacy'`).
     - `Smear`: `phaseMode` corrigido para `'preserve' | 'coherentSpread' | 'diffuse'`; `energyPolicy` (`'bounded' | 'exact' | 'legacy'`) roteado via `internalPolicies.smear` e `energyMode: 'energy'`.
     - `Scrambler`: `phaseMode` corrigido para `'destination' | 'transported' | 'propagate' | 'diffuse'`; `mode` corrigido para `'harmonicShuffle'`.
     - `Harmonizer`: `phaseLock` corrigido para `'peak' | 'off'`.
   - Validador estrito rejeita módulos desconhecidos, parâmetros desconhecidos, tipos incorretos, enums inválidos, faixas fora do intervalo, eventos incompatíveis, assets ausentes e **candidatos distintos que produzam configuração efetiva idêntica** no `SpectralProcessor`.

---

## 4. Qualificação do Looper

### 4.1 Correção do Teste de Fidelidade 1× (`src/dsp/m8-0-looper-fidelity.test.ts`)

- **Bug corrigido no teste**: A versão anterior comparava `outL[playStart - loopSamples .. playEnd - loopSamples]` — região correspondente à passagem durante `RECORDING`, não à reprodução efetiva.
- **Nova qualificação (`measurePlaybackFidelity`)**:
  - Fase 1 grava exatamente `recSamples = Math.ceil((loopSec * sr) / hopSize) * hopSize` amostras até `looperState === PLAYING`.
  - Fase 2 alimenta entrada **estritamente silenciada (`0.0`)** durante toda a reprodução.
  - Compensa explicitamente a latência STFT (`fftSize - 1 = 1023` amostras a `N = 1024`) e exclui margens WOLA nas bordas (`2 * fftSize`).
  - Critérios verificados nas 5 fixtures (`binAlignedSine`, `multitone`, `whiteNoise`, `harmonicChords`, `musicalArpStrings`): `corr > 0.995`, `snrDb > 25 dB`, `rmsErr < 0.02`, `maxAbsErr < 0.08`, `|rmsDiffDb| < 0.25 dB`.
  - **4 controles negativos** aprovados comprovando falha quando: (1) Looper está parado (`STOPPED`), (2) saída é silêncio, (3) alinhamento está deslocado (`+600` amostras), ou (4) conteúdo reproduzido foi alterado (`-0.5×`).

### 4.2 Alternativas Corrigidas de Seam Crossfade (`src/dsp/modules/looper.js` & `src/dsp/m8-1-looper-seam.test.ts`)

- **Candidate A (`fixedDuration`, padrão)**: Preserva o comprimento musical exato (`effectiveLoopFrames === regLen`). Ao cruzar a fronteira do loop, captura o frame de saída em `seamTail*` (6 buffers contabilizados em `estimateLooperResources`) e realiza crossfade cossenoidal pós-wrap avançando na continuação da timeline ou propagando fase coerente via IF, eliminando o salto secundário pós-wrap.
- **Candidate B (`overlappingHeads`)**: Opera com duas cabeças de leitura coerentes (`playHead` e `overlapHead`) avançando em paralelo na janela de sobreposição; ao atingir o limite, promove `overlapHead` diretamente para `playHead` sem retrocesso. Documenta período efetivo reduzido (`effectiveLoopFrames = regLen - overlapFrameSpan`).
- **Legacy (`legacy`)**: Mantido apenas como referência histórica offline.
- **Qualificação (`src/dsp/m8-1-looper-seam.test.ts`)**: Verificado em `forward`, `reverse`, `pingPong`, velocidades fracionárias (`0.33x`, `0.5x`, `1.0x`, `1.5x`, `2.0x`), loops curtos (`0.25s`), loops sincronizados ao transport (`1beat @ 120 BPM`), e alterações ao vivo de `speed`, `loopStart` e `loopEnd`. Em loop primed de `440 Hz` com rampa `0.2 → 0.8`, `legacy` apresentou queda abaixo do piso (`0.1377`), enquanto `fixedDuration` (`minHopRms >= 0.1603`, `wrap >= 0.19`) e `overlappingHeads` (`minHopRms >= 0.1603`, `wrap >= 0.19`) eliminaram a descontinuidade.

---

## 5. Manifesto

- Arquivo fonte: `regression/m8-1-audition-manifest.json` (`schemaVersion: "m8-1-audition-v2"`, `manifestVersion: 2`).
- Arquivo gerado para deploy: `public/audition-m8-1/manifest.generated.json` com `effectiveParams`, `effectiveInternalPolicies`, `dspCoreSha256`, `sourceCommit`, hashes SHA-256 por WAV e métricas medidas.
- Validador: `src/audition/manifest-validator.js` (coberto por `src/audition/m8-1-manifest.test.ts`).

---

## 6. Casos de Avaliação

- **33 casos** (`26` Quick Audition de `8–10s` e `7` Deep Audition de `10–12s`), distribuídos nas **8 rodadas**:
  - `Rodada 1 — Pitch & Harmony` (3 casos): `pitch`, `harmonizer`, `harmonizer` Deep FFT `512/1024/2048/4096`.
  - `Rodada 2 — Harmonic Sculpting` (3 casos): `quantizer`, `resonator`, `contrast`.
  - `Rodada 3 — Sustain & Memory` (3 casos): `selectiveFreeze`, `bloom`, `tracer`.
  - `Rodada 4 — Spectral Time` (6 casos): `granulator` (normalização + fase/+12st + Deep Overlap `2/4/8`), `looper` (Seam Candidate A vs B vs Legacy + Deep Reverse `0.5x`/Ping-Pong), `delay`.
  - `Rodada 5 — Atmosphere` (4 casos): `blur`, `smear`, `diffusionReverb`, comparação cruzada `Blur vs Smear vs Reverb`.
  - `Rodada 6 — Timbre` (3 casos): `math`, `morph`, `vocoder` (com sidechain B).
  - `Rodada 7 — Experimental` (5 casos): `scrambler`, `warp`, `phase`, `decimator`, `feedbackMatrix`.
  - `Rodada 8 — Performance` (6 casos): `filter`, `pan`, e 4 cadeias completas (`Resonator→Bloom→Reverb`, `Harmonizer→Granulator→Bloom→Reverb`, `Looper→Morph(loopOut)→Smear`, `Scrambler→Smear→Delay`).

---

## 7. Cobertura dos 24 Efeitos

Todos os 24 IDs em `VALID_MODULE_IDS` possuem cobertura validada automaticamente por `validateAuditionManifest()`:
`filter`, `quantizer`, `blur`, `delay`, `pitch`, `tracer`, `decimator`, `phase`, `pan`, `warp`, `vocoder`, `math`, `morph`, `contrast`, `selectiveFreeze`, `bloom`, `resonator`, `diffusionReverb`, `feedbackMatrix`, `granulator`, `looper`, `smear`, `scrambler`, `harmonizer`.

---

## 8. Player

- Implementado em `src/audition/sync-player.js` (`SyncAuditionPlayer`):
  - `AudioContext` único com múltiplos `AudioBufferSourceNode`s iniciados sincronamente (`ctx.currentTime + 0.02`) e `GainNode`s individuais com microfade de `12 ms`.
  - Troca instantânea `[DRY] [A] [B] [C]` preservando posição, estado Play/Pause, Loop e região `[loopStartSec, loopEndSec]`, sem duplicidade de nós (`stopSourceNodes()` antes de criar novos nós).
  - Cache LRU limitado a `3` casos decodificados em memória; modo sequencial opcional; atalhos `Espaço`, `1..4`, `D`, `L`, `←/→` ignorados dentro de campos de entrada.

---

## 9. Alinhamento

- Política explícita por caso (`alignmentPolicy`):
  - `stftLatencyCompensated`: compensa `fftSize - 1` amostras apenas nos buffers wet ao comparar com `dry` (ex.: `pitch`, `harmonizer`, `quantizer`, `contrast`, `smear`, `scrambler`, `filter`, `pan`, `vocoder`).
  - `preserveCreativeDelay`: preserva atrasos criativos sem alinhamento automático por correlação (ex.: `granulator`, `delay`, `bloom`, `diffusionReverb`, `feedbackMatrix`).
  - `looperPlaybackWindow`: preserva a janela temporal intencional de gravação/reprodução do `Looper`.

---

## 10. Loudness Matching

- Implementado em `src/audition/loudness.js`:
  - Metodologia honesta identificada explicitamente como **`RMS Matching`** com gating de regiões ativas (exclui frames abaixo de `-60 dBFS` ou `-30 dB` do pico por janela de `50 ms`), **não rotulada como LUFS/BS.1770** (`truePeakComputed: false`).
  - Compensação aplicada somente na reprodução via `GainNode` (±12 dB máx.), preservando os WAVs originais.
  - Sem compressão ou limiting por candidato: se qualquer candidato compensado ultrapassar `-0.5 dBFS`, aplica atenuação comum idêntica em todas as faixas e exibe aviso de headroom (`headroomWarning`).

---

## 11. Blind Mode

- Implementado via `BlindSessionMapper` (`src/audition/evaluation-store.js`):
  - Embaralha deterministicamente os candidatos nos slots `A/B/C/...` por `(sessionSeed, caseId)` preservando a associação na sessão.
  - Oculta nomes dos algoritmos, descrições, métricas e parâmetros (além de ocultar espectro/espectrograma durante Blind Mode), oferecendo botão de revelação após o registro da preferência.
  - Exporta sempre o `preferredCandidateId` real (nunca apenas o rótulo cego), sem se apresentar como teste ABX formal.

---

## 12. Persistência

- `EvaluationStore` (`src/audition/evaluation-store.js`) persiste em `localStorage` sob schema `fftpg.musical-evaluation` (`version: 1`).
- Associa cada avaliação a `caseId`, `manifestVersion`, `dspCoreSha256`, `audioHashes`, `effectiveConfig`, `fixture` e `evaluatedAt`.
- Detecta avaliações antigas (`isEvaluationStale`) quando código DSP ou hash de áudio mudam, arquivando o histórico em `history[]` sem aprovar automaticamente novas revisões.
- Trata `QuotaExceededError` / indisponibilidade com fallback em memória e indicador explícito de status.

---

## 13. Importação / Exportação

- **Exportação JSON**: sessão completa ou filtrada por rodada (`exportJson({ roundId })`).
- **Exportação Markdown (P1)**: `exportMarkdownSummary()` gera tabela estruturada interpretável por humanos e agentes.
- **Importação JSON**: valida `schema` e `version`, executa merge por `(caseId, evaluatedAt)` sem duplicação e faz rollback completo preservando avaliações existentes em caso de erro.

---

## 14. Custom Audition

- Implementado em `src/audition/custom-audition.js`, `src/audition/offline-renderer.js` e `src/audition/offline-render-worker.js`:
  - Decodificação 100% local via `AudioContext.decodeAudioData` (WAV, FLAC, MP3, OGG e formatos suportados pelo navegador), sem envio para servidor.
  - Recorte de trecho (até `20 s`), seleção de caso/candidatos, entrada B opcional com aviso explícito de preparação para `Math`/`Morph`/`Vocoder`/`Looper`/`Selective Freeze`.
  - Web Worker dedicado reutilizando o mesmo `SpectralProcessor` modular da aplicação, com progresso real, seeds determinísticas e cancelamento efetivo (`worker.terminate()`).

---

## 15. Fontes e Licenças

- Todas as fontes embutidas no manifesto são **fixtures determinísticos sintéticos** gerados localmente por `src/dsp/fixtures.js` (`provenance: 'synthetic'`, `license: 'CC0 / generated'`), explicitamente identificados como sintéticos (nunca apresentados como gravações reais):
  - `synthGuitarArp`, `synthGuitarChord`, `synthGuitarLow`, `synthBassLine`, `synthSawPad`, `synthVocalVowels`, além dos fixtures M1–M7 (`harmonicChords`, `musicalArpStrings`, `organFormantChoir`, `percTextureCombo`).
- Gravações reais do usuário ficam estritamente locais via `Custom Audition` e nunca são empacotadas no build público.

---

## 16. Métricas

- `computeActiveAudioMetrics()` e `renderCaseCandidateOffline()` medem e expõem: `rmsDb`, `activeRmsDb`, `peakDb`, `crestFactorDb`, `clippingCount`, `stereoCorrelation`, `spectralCentroidHz`, `spectralFluxMean`, `latencySamples`, `latencyMs`, `hopSamples`, `framesPerSec`, `memoryAllocatedBytes`, `memoryProjectedBytes`, `meanProcessingMs`, `p95ProcessingMs`, `p99ProcessingMs`.
- `True Peak` é reportado explicitamente como `N/D` (não calculado).

---

## 17. Interface

- Layout off-white (`#f5f4f0`), cinza carvão (`#1e222a`) e accent laranja (`#f97316`) em modo `M8 — Creative Qualification`.
- Sub-abas `Progress`, `Quick Audition`, `Deep Audition` e `Custom Audio`.
- Integração com **Manual Contextual** (`src/docs/user-guide-data.js`) e **`Open in Playground`** (`localStorage` `fftpg-playground-handoff-v1` → `./index.html?handoff=m81` sem sobrescrever memórias pessoais).

---

## 18. Testes

| Comando | Escopo | Resultado |
|---|---|---|
| `npm run lint` | `tsc --noEmit` | **PASS** (0 erros) |
| `npm test` | 28 suítes (DSP M1–M8.0 + `m8-1-looper-seam`, `m8-1-manifest`, `m8-1-player-eval`, `m8-1-custom-render`) | **168 / 168 PASS** (0 falhas, 0 ignorados) |
| `npm run render:m8-1` | Validação estrita + geração de 134 WAVs | **PASS** (69.95 s) |
| `npm run verify:m8-1` | Verificação de formato PCM, SHA-256 dos WAVs, fingerprint de entrada e cobertura 24/8 | **PASS** |
| `npm run build` | Bundle Vite multipágina + Worklet + Worker | **PASS** (1.26 s) |

---

## 19. Resultados E2E

- **`scripts/test-m8-1-e2e.ts` (Chromium/Edge headless via CDP contra `vite preview`)**:
  - Verificados todos os **15 fluxos reais**: abertura do lab (33 casos), seleção de caso, decodificação dos 4 buffers (`Dry` + 3 candidatos), início de reprodução com avanço efetivo do playhead, troca sincronizada preservando posição (`A → B → Dry`), ativação de RMS Loudness Matching com trim em dB, registro de preferência + tag + nota, `Save & Next`, reload de página, recuperação de `localStorage`, exportação JSON v1, importação JSON (merge + rejeição segura de versão inválida), upload de WAV local no `Custom Audio`, renderização via Web Worker carregada no player e cancelamento em voo de renderização pesada.
  - **Resultado**: **PASS** (`0` console errors, `0` page exceptions).
- **`scripts/test-browser-e2e.ts` (regressão M8.0)**:
  - **Resultado**: **PASS** (Flows A–D + Audition Lab M6/M7 com `0` console errors e `0` page exceptions).

---

## 20. Regressão

- Preservados integralmente: 24 módulos (`VALID_MODULE_IDS.length === 24`), 95 presets de fábrica (round-trip IR validado em `spectral-ir.test.ts`), suítes M8.0 e correções do PR #2 (`engine-closure.test.ts`), AudioWorklet (`spectral-lab-worklet.js`), Memory Bank, Timeline, Modulation Lab e Resource Analyzer.

---

## 21. Tamanho dos Assets

- **`dist/audition-m8-1/`**: **135 arquivos** (134 WAVs PCM16 estéreo + `manifest.generated.json`), **`218.69 MB`**.
- **Tempo de renderização M8.1**: **`69.95 s`**.
- **`dist/` completo local** (incluindo diretórios locais acumulados de `regression-audio` e assets Vite): **385 arquivos**, **`515.04 MB`**.

---

## 22. GitHub Pages

- Atualizado `.github/workflows/deploy-pages.yml`:
  - `workflow_dispatch` padronizado para `default: 'main'` (preservando `source_ref` customizável e registrando o commit exato publicado).
  - Executa `npm run render:m8-1` antes de `npm run build`.
  - Valida explicitamente `dist/index.html`, `dist/audition.html`, `dist/assets/spectral-lab-worklet.js`, `dist/regression-audio/comparison.json`, `dist/audition-m8-1/manifest.generated.json`, caminhos relativos, cabeçalhos `RIFF/WAVE` de todos os WAVs e presença das 8 rodadas e 24 módulos.

---

## 23. Funcionalidades Pendentes

- **Avaliação auditiva humana**: pendente para os 33 casos (a ser conduzida pelo usuário em `audition.html`).
- **Itens P2 (opcionais, diferidos conforme priorização)**: `Live Audition` (entrada em tempo real via interface de áudio), metodologia formal ABX e relatórios estatísticos multi-sessão.
- **Deploy remoto e PR no GitHub**: `gh` CLI não está instalada neste host Windows; o push da branch foi realizado e a abertura do PR/execução da Action no GitHub ocorre via interface web do repositório.

---

## 24. Recomendações para M8.2

1. Realizar a sessão de audição humana nos 26 casos `Quick` (priorizando `Granulator`, `Looper Seam A vs B`, `Harmonizer`, `Smear` e `Diffusion Reverb`) e exportar o JSON de preferências.
2. Utilizar o resumo Markdown exportado para priorizar exclusivamente as hipóteses da Categoria 4 (`M8_MUSICAL_REFINEMENT_BACKLOG.md`) confirmadas pela escuta humana.
3. Manter a escolha padrão de `Looper seamMode` (`fixedDuration` vs `overlappingHeads`) e políticas de `Granulator`/`Smear` guiada pelas preferências exportadas.

---

## 25. Commit Final

- Branch: `m8-1-musical-audition-lab` (base `origin/main` `62deea3`).
- Commits estruturados da milestone:
  - `0911aec` — `fix: qualify actual looper playback fidelity`
  - `cdb880c` — `feat: add corrected looper seam candidates`
  - `e752304` — `fix: validate musical audition manifest against actual DSP schema`
  - `3982748` — `feat: add audition coverage for all 24 spectral modules`
  - `f1075ee` — `feat: implement synchronized audition player`
  - `a15a92d` — `feat: add loudness matching and blind comparisons`
  - `7beb5d7` — `feat: implement musical evaluation persistence and JSON import/export`
  - `83f3022` — `feat: implement custom audio audition rendering`
  - `4da257b` — `feat: integrate audition cases with playground and manual`
  - `b869f87` — `ci: build M8.1 audition assets for GitHub Pages`
  - `50086e6` — `test: qualify audition player and evaluation workflows`
  - *(Seguido pelo commit desta documentação)*

---

## 26. PR e CI

- Branch `m8-1-musical-audition-lab` publicada em `origin`.
- Como a CLI `gh` não está instalada neste ambiente, a criação do Pull Request contra `main` deve ser confirmada no GitHub (`https://github.com/ovelhaaa/fftpg/compare/main...m8-1-musical-audition-lab?expand=1`), onde os workflows `CI — Spectral Lab (FFTPG)` e `Deploy FFTPG to GitHub Pages` serão executados remotamente.
