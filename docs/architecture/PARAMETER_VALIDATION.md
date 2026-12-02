# Arquitetura — Validação Centralizada de Parâmetros & Limites DSP

## 1. Contrato Único (`PARAM_SPECS`)
Todos os parâmetros globais e dos 11 módulos são validados em `src/dsp/dsp-core.js` através de `PARAM_SPECS`, garantindo coerência entre `SpectralProcessor`, `presets.js` e UI (`rack.js`):

- **Globais**:
  - `fftSize`: enum `[512, 1024, 2048, 4096]`
  - `overlap`: enum `[2, 4, 8]`
  - `windowType`: enum `['hann', 'blackman', 'rectangular']`
  - `dryWet`: número `[0, 1]`
- **Unificação crítica de segurança**:
  - `delay.feedback`: `[0, 0.92]` (unificado entre DSP, presets e slider da UI)
  - `delay.curve`: vetor de 64 bandas `[0, 1]` (mapeando `0..2.0 s`)
  - `filter.curveDb`: vetor de 64 bandas `[-60, +18]` dB
  - `pan.curvePan`: vetor de 64 bandas `[-1, +1]`

## 2. Regras de Validação em `setModuleParam()` e `applyFullState()`
1. **Rejeição de tipos inválidos e `NaN` / `±Infinity`**:
   - Números não finitos, booleanos não-booleanos, enums fora do domínio e arrays com comprimento ≠ 64 são rejeitados sem mutar o parâmetro e incrementam `diagnostics.invalidParamEvents`.
   - Números finitos fora do intervalo são clamped ao intervalo válido e também contabilizados em `diagnostics.invalidParamEvents`.
2. **Validação Atômica de Topo em `applyFullState()` (M1.1 Sec 11)**:
   - Antes de mutar qualquer campo, `applyFullState(state, options)` valida:
     - `state` deve ser um objeto não-nulo e não-array;
     - `options.statePolicy` (quando fornecido) deve pertencer a `STATE_POLICIES`;
     - `state.global`, `state.modules` e `state.chainOrder` (quando presentes) devem ter os tipos corretos (`object`, `object`, `Array`).
   - Se qualquer pré-condição falhar, retorna `false` com **zero mutação parcial**.
3. **Deduplicação e Integridade de `chainOrder`**:
   - `setChainOrder()` descarta IDs desconhecidos, remove duplicatas e anexa automaticamente qualquer módulo válido ausente, preservando sempre os 11 módulos em `chainOrder`.
4. **Sanitização de Entrada/Saída**:
   - Amostras `NaN`/`Infinity` na entrada ou sidechain são substituídas por `0` e contabilizadas em `diagnostics.nonFiniteInputSamples`.
   - Saturação radial espectral C1 (`softLimitMagnitude`) evita explosão em módulos de ganho/feedback (`delay`, `vocoder`, `blur`) preservando a fase e suavidade da derivada no joelho.
