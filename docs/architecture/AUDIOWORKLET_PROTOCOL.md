# Arquitetura — Protocolo Transacional Main Thread ↔ AudioWorklet

## 1. Modelo Canônico de Estado na Main Thread (`src/audio/engine.js`)
O `SpectralAudioEngine` mantém a fonte única de verdade da sessão:
- `requestedState`: snapshot completo e imutável do estado desejado pela UI/usuário (global STFT, `dryWet`, `chainOrder`, todos os 11 módulos).
- `effectiveState`: último estado confirmado pelo AudioWorklet.
- `stateRevision` / `effectiveRevision`: contadores monotônicos de revisão.
- `reconfigTxCounter` / `activeTxId`: identificadores monotônicos de transação.
- `pendingTransactions`: mapa `transactionId -> { revision, snapshot, applied, ready }`.

Nenhuma mutação posterior na UI pode corromper uma mensagem já enviada: toda mensagem transacional envia um clone imutável (`cloneState()`).

## 2. Ordenação Causal Semântica
Na M1.1 foi removida a heurística frágil de `setTimeout(11ms)` e `queuedReconfigBuilder`.
- **Antes de enviar `configure` ou `chainOrder` ou `resetState`**: `flushPendingParams()` descarrega imediatamente qualquer edição pendente de slider em `pendingParamUpdates`.
- **Antes de enviar `fullState`**: `_clearPendingParamQueue()` descarta atualizações obsoletas anteriores ao novo preset, pois o snapshot completo de `fullState` já representa o novo estado canônico.
- **Durante `FADE_OUT` no Worklet**: mensagens `param`, `batchParams`, `dryWet`, `chainOrder` e `configure` que chegam enquanto uma transição anterior ainda está em fade-out são enfileiradas em `postTransitionOps` e executadas **imediatamente após** a transição pendente aplicar sua configuração; um `fullState` mais recente substitui a transição pendente e limpa `postTransitionOps`.

## 3. Confirmação em Duas Fases (Applied vs Audio Ready)
O protocolo distingue claramente quando uma configuração foi aplicada no motor DSP e quando o áudio válido já atravessou o warm-up STFT:

| Mensagem Worklet → Main | Campos Principais | Semântica |
| --- | --- | --- |
| `configured` | `{ transactionId, status: 'applied', config, latencySamples, transitionType }` | Configuração/preset aplicada no `SpectralProcessor`; em mudanças STFT o áudio ainda está mudo em `WARM_UP`. |
| `audioReady` | `{ transactionId, status: 'ready', config, latencySamples, transitionType }` | `WARM_UP` concluído (`>= latencySamples` amostras processadas) e `FADE_IN` iniciado (áudio válido saindo). |
| `diagnostics` | `{ transactionId, diagnostics, transition }` | Snapshot sob demanda de diagnósticos DSP e estado atual da máquina de transição. |
| `spectrum` | `{ pre, post, peakIn, peakOut, peakSc }` | Telemetria visual ~30 Hz (zero alocações no caminho de áudio). |

### Regras de Descarte e Watchdog
- Mensagens com `transactionId < activeTxId` são **estritamente ignoradas** (proteção contra confirmações obsoletas fora de ordem).
- Um watchdog limitado (`transactionTimeoutMs`, padrão `2500 ms`) monitora a transação ativa e invoca `onTransactionTimeout` caso o worklet deixe de responder durante `RUNNING`/`RECOVERING`, sem travar a UI.

## 4. Ciclo de Vida do Motor & Recuperação Real de Falhas
Estados explícitos exportados em `ENGINE_STATES`:
- `IDLE` → `STARTING` → `RUNNING` → `STOPPING` → `IDLE`
- `FAILED` (em falha de `addModule`, criação de `AudioWorkletNode`, ou `onprocessorerror`)
- `RECOVERING` (durante substituição controlada do nó ou reconstrução completa do grafo)

### Política de Recuperação (`_handleWorkletFailure` / `recoverWorklet`)
1. Ao receber `onprocessorerror`, o nó quebrado é imediatamente silenciado, desconectado e seus handlers (`onmessage`, `onprocessorerror`) são limpos (`_detachAndDisposeWorkletNode()`).
2. O motor tenta **no máximo 1 recuperação automática** (`autoRecoveryAttempted`), evitando loops infinitos em caso de falha persistente.
3. Prefere substituição leve do `AudioWorkletNode` sobre o `AudioContext` saudável (preservando `MediaStream` / arquivos decodificados sem duplicação), com fallback para reconstrução completa do contexto.
4. O estado canônico completo (`requestedState`) é restaurado com `forceWarmup: true`.
5. Se ocorrer uma segunda falha, o motor permanece em `FAILED` e a UI exibe o botão explícito **Recuperar Motor DSP** para tentativa manual.
6. Corridas de `start()` / `stop()` usam `lifecycleGen` e `startInFlightGen` para cancelar inicializações obsoletas e fechar contextos abortados sem nós fantasmas.
