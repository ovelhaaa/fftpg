# FFTPG — M8 Musical Refinement Backlog (Pós-M8.0)

> Este documento separa rigorosamente **bugs objetivos corrigidos na M8.0**, **limitações arquiteturais inerentes ao domínio STFT**, **decisões estéticas em aberto** e **aprimoramentos musicais candidatos para M8.1 e M8.2**. Nenhuma melhoria estética foi assumida como aprovada sem audição humana.

---

## Categoria 1 — Bugs Objetivos Resolvidos na M8.0

Os itens abaixo tinham defeitos verificáveis (corrupção de memória, violação de invariantes, instabilidade numérica sem limiter, dessincronia de lifecycle ou quebra de contrato de fase):

1. **`SpectralTimeline`**:
   - Descasamento entre índice físico (`Math.floor(playHead)`) e `frameSeq % maxFrames` após `clear()`, wrap ou importação → resolvido com `updateFrameBySeq()`.
   - Estimação de frequência instantânea (`ifL/ifR`) considerando fase aleatória/silêncio como válida e ignorando saltos temporais → resolvido com limiar de magnitude, `invalidatePhaseContinuity()` e fallback para `expectedOmega[k]`.
   - `clear()` zerando buffers de múltiplos megabytes no callback de áudio → separado em `clear()` lógico O(1)/O(N_frames) com `clearEpoch` vs `physicalReset()` explícito.
   - `importAsset()` permitindo incompatibilidades de canal/representação silenciosas e sem limite de tamanho → validação atômica com políticas explícitas de conversão/rejeição.
2. **`Spectral Looper`**:
   - Overdub sobrescrevendo slots físicos errados após `clear()`/wrap e corrompendo `ifL/ifR` dos frames modificados e subsequentes (`seq + 1`).
   - Crescimento ilimitado em `magMix` (~50x de ganho em regime) e `clampSafeMagnitude` sem argumentos → substituído por injeção limitada, `softLimitMagnitude` relativo ao pico teórico STFT e teto RMS Parseval.
   - Seam crossfade clampado por índice relativo vs absoluto (`oldest`), erro de overshoot em Ping-Pong, comando `looperRestart` (`'restart'` vs `'retrigger'`), `wL || expectedOmega[k]` tratando `0` como falsy.
3. **`Spectral Granulator`**:
   - PRNG único acoplando jitters de posição/pitch à fase difusa (`6` streams independentes na M8.0).
   - Clamping silencioso em underrun congelando grãos no frame mais recente e consumo de fase de spawn durante warm-up (`< 2` frames).
   - Perda de sinal R-only no perfil `Compact` (1 canal) → downmix RMS L+R.
   - Roubo abrupto de voz sem fade-out (`GRANULATOR_RELEASE_POOL_SIZE = 2`).
4. **`Spectral Smear` & `Spectral Scrambler` & `Spectral Harmonizer`**:
   - Descontinuidade de raio mínimo em `Smear` (`freqWidth -> 0`) e perda/ganho descontrolado de energia em kernels assimétricos; uso de histórico `coherentSpread` não aquecido.
   - `Scrambler` compartilhando RNG entre permutação e fase, truncando bandas lineares acima de `256` grupos (`FFT 4096`), e sobrescrevendo `prevMap` em transições interrompidas.
   - `Harmonizer` retendo `synthPhase` antiga com ganho `0`, colisão destrutiva de picos em transposição descendente, ausência de fast-path para `0 st`, `formantPreserve` em silêncio e pan inoperante em modo `linked`.
5. **Lifecycle & Telemetria**:
   - `_prevLoopOutDesc` mantendo frame antigo em `stop`, `clear`, `bypass` ou reordenação de cadeia.
   - `ResourceModel` inferindo memória por `bypass` em vez de Timelines efetivamente alocadas/retidas.
   - `transitions.js` sem `MODULATION_ACK` explícito em comandos do Looper e rejeições.

---

## Categoria 2 — Limitações Inerentes à Arquitetura

Características estruturais do pipeline **single-STFT + O(K) JavaScript AudioWorklet** que **não devem** ser mascaradas por gambiarras:

1. **Resolução tempo-frequência acoplada ao `fftSize` global**: Em `N = 2048` (`48 kHz`), `hop = 512` (~10.67 ms) e resolução de bin ~23.4 Hz limita transposição e separação harmônica de fundamentais graves (`< 120 Hz`), enquanto `N = 512` favorece resposta percussiva com menor definição harmônica.
2. **Efeitos temporais no domínio de frames (`Granulator` / `Looper` / `Smear`)**: Granular ou alterar velocidade no domínio STFT preserva o envelope espectral bin-a-bin, mas impõe grade temporal mínima de 1 hop (~5–21 ms) para transientes muito rápidos.
3. **Sem FFTs/IFFTs intermediárias na cadeia**: Preservar formantes no `Harmonizer` ou `Smear` usa envelope espectral estimado diretamente dos bins (`O(K)`), evitando o custo computacional e latência de cadeias multi-STFT.
4. **Capacidade e GC do AudioWorklet em JS**: Timelines `Extended` (2ch `magPhaseIf`) consomem dezenas de MB de TypedArrays; trocas frequentes de perfil alocam novos buffers sob regras de GC do navegador, motivando alocação sob demanda e perfil `Compact` para sistemas restritos.

---

## Categoria 3 — Decisões Estéticas (Candidatas à Audição Humana M8.1)

Parâmetros cuja resposta objetiva foi estabilizada na M8.0, mas cujo balanço musical ótimo depende de avaliação auditiva humana (ver [m8-1-audition-manifest.json](file:///C:/progs/fftpg/regression/m8-1-audition-manifest.json)):

1. **Granulator**: Estratégia de normalização padrão (`energy` vs `coherent` vs `legacy`) e suavidade da envoltória de roubo de voz em densidades extremas.
2. **Looper**: Modo de overdub padrão (`magMix` vs `complex` vs `energy`) e comprimento ideal de `Seam Crossfade` para material percussivo vs sustentado em `0.5x` e `reverse`.
3. **Smear**: Balanço entre `coherentSpread` (preservação harmônica com risco de phaser suave) e `preserveInput` / `diffuse` em combinações com `Time Width`.
4. **Scrambler**: Preferência estética entre `binLock`, `continuous` e `diffuse` nos presets de factory (`m7-kaleidoscope-scramble`, `m7-evolving-band-shuffle`).
5. **Harmonizer**: Intensidade ideal do smoothing de envoltória em `formantPreserve` entre vozes cantadas, metais e sintetizadores polifônicos.

---

## Categoria 4 — Possíveis Aprimoramentos Musicais (Backlog M8.1 / M8.2)

Ideias ainda não qualificadas — só devem avançar após confirmação em sessão de audição na M8.1:

| ID | Módulo | Proposta | Risco / Custo | Alvo |
| :--- | :--- | :--- | :--- | :--- |
| M8-RES-01 | Harmonizer | Modo diatônico inteligente (quantização de intervalos da escala sobre harmonia detectada ou selecionada), além de intervalos fixos / chord stack. | Médio (semântico + UI) | M8.2 |
| M8-RES-02 | Granulator | Preservação opcional de envelope espectral por grão para transposição > +12 st sem timbre "esquilo" (*chipmunk*). | Médio (`O(K)` por voz) | M8.1/M8.2 |
| M8-RES-03 | Looper | Opção de sub-interpolação cúbica de magnitude e alinhamento adaptativo de fase em transições `speed` contínuas. | Baixo/Médio | M8.1 |
| M8-RES-04 | Smear | Detector multibanda de transientes (graves vs agudos separados) para proteção seletiva de caixa/chimbau mantendo pad grave borrado. | Baixo (`O(K)`) | M8.2 |
| M8-RES-05 | Scrambler | Modo de permutação com ancoragem de fundamentais graves (`lowPreserveHz`) antes do embaralhamento. | Baixo | M8.2 |
| M8-RES-06 | Sistema / Nativos (M2+) | Investigar mitigação de picos P95/P99 em `N=2048` nas cadeias M8 sinalizadas (`Harmonizer->Granulator->Bloom->Reverb`) na futura camada nativa/WASM. | Arquitetural | Pós-M8 |
