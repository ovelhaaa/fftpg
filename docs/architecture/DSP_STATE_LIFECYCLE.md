# Arquitetura — DSP State Lifecycle & Memória Temporal

## 1. Políticas de Estado (`STATE_POLICIES`)
O motor `src/dsp/dsp-core.js` exporta explicitamente:
- `IMPLEMENTED_STATE_POLICIES = ['RESET', 'PRESERVE']`
- `RESERVED_STATE_POLICIES = ['SPILLOVER']`

`SPILLOVER` é **explicitamente reservada / não implementada na M1.1**. Caso seja solicitada em `resetModuleState()`, `resetAllModuleStates()` ou `applyFullState()`, o motor incrementa `diagnostics.invalidParamEvents` e aplica o fallback seguro `RESET`.

## 2. Invalidação Lógica O(1) do Spectral Delay
Cada canal mantém `delayEpoch` (inteiro `uint32`) e um vetor `delaySlotEpoch` por slot do buffer circular de delay.
- Ao executar `resetModuleState('delay', 'RESET')`, o motor apenas incrementa `ch.delayEpoch` (tratando wrap-around em `0` com `delaySlotEpoch.fill(0)` e `delayEpoch = 1`) — **custo O(1), zero alocações e zero limpeza pesada de megabytes no thread de áudio**.
- **Fechamento M1.1 (Bypass Curto)**: quando `setModuleParam('delay', 'bypass', true)` transita de `false -> true`, o motor dispara imediatamente `resetModuleState('delay', 'RESET')`.
  - Mesmo um bypass ultracurto (1 frame / 5 ms / 10 ms / 50 ms / 100 ms) com feedback alto (`0.85`–`0.92`) e curvas não uniformes (50 ms–2 s) **nunca vaza ecos pré-bypass** ao religar.
  - A curva `delay.curve`, `feedback`, `spread` e `mix` são preservados intactos.

## 3. Demais Módulos com Estado Temporal
- **Blur & Freeze (`blur`)**: reseta envelopes, buffers congelados, fases anteriores (`hasPrevBlurPhase = false`), `freezeMix` e reinicia seu PRNG dedicado `rngBlur`.
- **Pitch & Freq Shifter (`pitch`)**: reseta `prevInPhase`, `synthPhase`, `hasPrevPitchPhase = false` e smoothers de pitch/freqShift.
- **Stretch & Warp (`warp`)**: reseta `warpLfoPhase`, `warpPrevInPhase`, `warpSynthPhase`, `hasPrevWarpPhase = false` e `smoothedWarpAmount`.
- **Gate & Decimator (`decimator`)**: reseta `decimatorHoldMag`, `decimatorGateEnv` e `decimatorCounter`.
- **Spectral Pan (`pan`)**: reseta `panDriftPhase` e alinha `panSmoothedAngle` à curva/modo atual.
- **Vocoder (`vocoder`)**: reseta `vocBandRaw`, `vocBandEnv`, `vocSibGain`, `smoothedVocoderMix` e `rngVocoder` em `resetModuleState('vocoder')`, em `bypass: false -> true`, e **também** ao alterar `routing`, `mode` ou `bands`.
- **Phase Mangler (`phase`)**: reinicia seu PRNG dedicado `rngPhase`.

## 4. Reordenação de Cadeia (`setChainOrder`)
Quando a ordem dos 11 módulos muda, o motor identifica quais módulos com estado temporal tiveram mudança em seus predecessores efetivos e aplica `resetModuleState(id, 'RESET')` conservadoramente sobre eles, preservando os módulos cujas entradas não mudaram.

## 5. Streams PRNG Independentes por Módulo (M1.1 Sec 10)
Para evitar acoplamento oculto entre módulos estocásticos, cada módulo usa seu próprio gerador xorshift32 determinístico:
- `rngBlur` (`0x1b873593`) — Blur Random Freeze
- `rngPhase` (`0x243f6a88`) — Phase Mangler Jitter
- `rngVocoder` (`0x9e3779b9`) — Vocoder Sibilance

Todos avançam em lockstep por frame STFT estéreo (preservando entradas mono como estritamente mono `L === R` e garantindo invariância total ao tamanho de bloco). Alterar ou desativar um módulo estocástico nunca perturba a sequência pseudoaleatória dos demais.

## 6. Reset de Transporte e Telemetria (`resetTransportState`)
Em `stop()` e reinicializações de transporte, `resetTransportState()` zera ring buffers de entrada/saída/dry/sidechain, acumuladores de visualização (`visPre`, `visPost`, `visPreAccum`, `visPostAccum`), medidores de pico (`peakIn`, `peakOut`, `peakSc`), relógios de LFO, todos os PRNGs e todos os estados de módulos.
