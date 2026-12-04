# Arquitetura — Protocolo Transacional Main Thread ↔ AudioWorklet (M1.1 + M2)

## 1. Runtime AudioWorklet Modular em ES Modules (M2)

Na M2 foi eliminada a geração de código via `createDspBundle.toString()` + `Blob URL`. O AudioWorklet agora executa módulos ES reais:

- `src/audio/worklet/protocol.js`: constantes de mensagens, estados de transição (`WORKLET_TRANSITION_STATES`), tempos em ms (`WORKLET_TIMING_MS`) e helpers control-rate (`cloneControlValue`, `snapshotParamsOnly`, `buildAppliedPayload`).
- `src/audio/worklet/transitions.js`: `WorkletTransitionController` — máquina de estados controlada por amostras (`RUNNING -> FADE_OUT -> APPLY_CONFIGURATION -> WARM_UP -> FADE_IN -> RUNNING`) usando `isTopologicalParameter()` de `src/dsp/registry/parameter-schema.js`.
- `src/audio/worklet/processor.js`: entrypoint ES real que importa diretamente `SpectralProcessor` e `WorkletTransitionController`, auto-registrando `'spectral-lab-processor'` no navegador e exportando `createSpectralLabWorkletProcessorClass` para testes determinísticos em Node.js (zero `eval`/`new Function`).
- `src/dsp/worklet-loader.js`: resolve `src/audio/worklet/processor.js` em Vite Dev e `./spectral-lab-worklet.js` (bundle ESM autocontido emitido em `dist/assets/` pelo plugin `bundle-modular-audioworklet` no `vite.config.ts`) em produção (`base: './'`).

## 2. Modelo Canônico de Estado e Sincronização 3-Way (M2.0 Sec 5 & Sec 8)

O `SpectralAudioEngine` mantém a fonte única de verdade da sessão:
- `requestedState`: snapshot completo e imutável do estado desejado pela UI/usuário.
- `effectiveState`: último estado confirmado pelo AudioWorklet, atualizado tanto em `configured` quanto em `stateAck` control-rate.
- `stateRevision` / `effectiveRevision`: contadores monotônicos de revisão.
- **Validação estrita antes de mutação**: `configureStft()` valida `(fftSize, overlap, windowType)` via `validateStftConfig()` de `parameter-schema.js` **antes** de mutar `requestedState` ou incrementar `stateRevision`. Entradas inválidas disparam `onInvalidConfig` e retornam `false` sem poluir o estado canônico.

## 3. Ordenação Causal Única & Preservação de `WARM_UP` (M2.0 Sec 6 & Sec 7)

- **Fila causal única (`pendingOps`)**: durante `FADE_OUT`, todas as operações (`configure`, `chainOrder`, `param`, `batchParams`, `dryWet`, `resetState`) são preservadas em ordem estrita de chegada na mesma fila causal; um `configure` posterior nunca descarta `chainOrder`, `bypass`, `mode` ou `param` pendentes. Um `fullState` mais recente substitui a fila anterior.
- **Preservação de `WARM_UP`**: se um `fullState` same-STFT ou troca topológica chegar enquanto o motor ainda está em `WARM_UP` (ex.: após FFT `1024 -> 4096`), `warmupRemaining` é **preservado integralmente** e `audioReady` é adiado até o término real do warm-up.

## 4. Confirmações Distintas do Protocolo

| Mensagem Worklet → Main | Campos Principais | Semântica |
| --- | --- | --- |
| `configured` | `{ transactionId, revision, status: 'applied', config, latencySamples, transitionType, applied }` | Configuração/preset aplicada estruturalmente no `SpectralProcessor` (com snapshot/deltas sanitizados em `applied`); em mudanças STFT o áudio ainda permanece mudo em `WARM_UP`. |
| `audioReady` | `{ transactionId, revision, status: 'ready', config, latencySamples, warmupSamples, fadeInSamples, transitionType }` | `WARM_UP` concluído (`>= latencySamples` amostras processadas) e saída válida iniciando `FADE_IN`. |
| `transitionComplete` | `{ transactionId, revision, status: 'settled', config, latencySamples, transitionType }` | Rampa de `FADE_IN` concluída e ganho de transição estabilizado em `1.0` (`RUNNING`). |
| `stateAck` | `{ revision, applied }` | Confirmação control-rate para mutações não transacionais (`param`, `batchParams`, `dryWet`, `chainOrder`) mantendo `effectiveState` e `effectiveRevision` sincronizados com valores sanitizados/clampados pelo DSP. |
| `diagnostics` | `{ transactionId, diagnostics }` | Snapshot sob demanda de contadores diagnósticos do DSP. |
| `spectrum` | `{ pre, post, fftSize, sampleRate, peakIn, peakOut, peakSc }` | Telemetria visual ~30 Hz (zero alocações no caminho de áudio). |

## 5. Ciclo de Vida do Motor & Recuperação Real de Falhas

Estados explícitos em `ENGINE_STATES`: `IDLE`, `STARTING`, `RUNNING`, `STOPPING`, `FAILED`, `RECOVERING`.
- `onprocessorerror` desconecta e descarta o nó quebrado imediatamente (`_detachAndDisposeWorkletNode()`), executa **no máximo 1 tentativa automática** (`autoRecoveryAttempted`), prefere substituição leve do `AudioWorkletNode` preservando `MediaStream`/buffers decodificados, restaura `requestedState` com `forceWarmup: true` e oferece botão manual **Recuperar Motor DSP** em caso de falha persistente.

## 6. Modulação, Causalidade de `modulationAck` e Compilação em Staging (M6.1/M7)

- **Separação solicitado vs aplicado**: `SpectralAudioEngine` mantém `modulationRevision` (última intenção enviada) e `effectiveModulationRevision` (última revisão aplicada e confirmada pelo worklet). Ambas permanecem monotônicas entre recalls e reinicializações/recuperações.
- **Descarte de ACKs antigos e tratamento de rejeições**: `handleWorkletModulationAck()` descarta ACKs fora de ordem (`revision > 0 && revision < effectiveModulationRevision`), marca `isLatestRequested` comparando com `modulationRevision` e expõe `ok`/`status`/`error`. A UI (`src/main.js`) só sincroniza controles interativos quando `isLatestRequested === true`, evitando reversão de sliders durante arrastes rápidos, e exibe aviso sem corromper o estado aplicado em caso de `rejected`.
- **Operações no AudioWorklet durante mudanças de configuração de modulação**:
  - Ao receber `setModulationState`, `fullState` ou mutações control-rate de Macros, o worklet importa configurações, valida limites de capacidade (`32` rotas, `64` entradas compiladas, `16` mod-of-mod, `32` destinos), executa `stageCompileIfDirty()` e `compile()` fora do laço de amostras e restaura destinos removidos via `restoreDroppedDestinations()`.
  - Caso rotas sejam modificadas manualmente sem staging prévio, `processStereoStftFrame()` executa apenas a troca de plano preparada (`_stagedPlan`) ou recompila de forma delimitada aos limites de capacidade, mantendo zero alocações no estado estacionário por frame.
