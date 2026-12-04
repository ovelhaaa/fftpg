# FFTPG — Phase & Instantaneous Frequency Conventions (M8.0)

> Especificação canônica das convenções de fase, representação cartesiana/polar, frequência instantânea e validação de bins reais no núcleo DSP do FFTPG (`src/dsp/core/`).

---

## 1. Convenções de FFT & Síntese STFT (`fft.js`, `stft.js`)

- **Forward FFT (`Radix2FFT.forward`)**: utiliza sinal negativo no expoente da DFT (`cos(theta) - j * sin(theta)`, via `sinTable` subtraída).
- **Inverse IFFT (`Radix2FFT.inverse`)**: utiliza sinal positivo (`+j * sin(theta)`) e escalonamento `1 / fftSize`.
- **Reconstrução WOLA (`stft.js`)**:
  - Cada janela STFT aplica `winA` na análise e `winS` na síntese (normalização COLA exata validada nas 36 combinações `FFT x Overlap x Window`).
  - Na síntese polar → cartesiana para cada bin `k ∈ [0, K - 1]` (`K = fftSize / 2 + 1`):
    - Para bins internos `0 < k < K - 1`: `re[k] = mag * cos(phase)`, `im[k] = mag * sin(phase)` e simetria hermitiana `re[N - k] = re[k]`, `im[N - k] = -im[k]`.
    - **Bins reais (`k = 0` DC e `k = N/2` Nyquist)**: a parte imaginária é sempre `0`.

## 2. Regra Canônica para DC & Nyquist (`enforceRealBinPhase`)

Em sinais reais, `X[0]` e `X[N/2]` possuem parte imaginária estritamente nula. Por isso, apenas as fases `0` (valor real não-negativo) e `Math.PI` (valor real negativo) são fisicamente válidas após qualquer transformação ou soma espectral.

- Função canônica em [math.js](file:///C:/progs/fftpg/src/dsp/core/math.js):
  ```javascript
  export function enforceRealBinPhase(phase) {
    if (!Number.isFinite(phase)) return 0;
    return Math.cos(phase) < 0 ? Math.PI : 0;
  }
  ```
- Deve ser aplicada aos bins `k = 0` e `k = numBins - 1` sempre que módulos sintetizarem ou combinarem fases arbitrárias (`SpectralTimeline`, `Looper`, `Granulator`, `Smear`, `Scrambler`, `Harmonizer`, etc.), prevenindo vazamento de parte imaginária espúria ou deriva numérica na WOLA.

## 3. Wrapping e Avanço Nominal de Fase

- **Intervalo canônico de fase**: `(-π, π]` via `wrapPhase(p)` (`math.js`).
- **Avanço nominal esperado por hop (`expectedOmega[k]`)** ([spectral-frame.js](file:///C:/progs/fftpg/src/dsp/core/spectral-frame.js)):
  ```text
  expectedOmega[k] = (2 * Math.PI * k * hopSize) / fftSize   [radianos / hop]
  ```

## 4. Unidades de Frequência Instantânea (IF) entre Subsistemas

**ATENÇÃO CRÍTICA PARA INTEGRAÇÃO E PORTABILIDADE NATIVA:** os dois sistemas de armazenamento espectral utilizam **unidades diferentes** de frequência instantânea:

| Subsistema | Unidade Armazenada | Faixa Física Esperada (Bins Reais `0..N/2`) | Limite de Validação | Origem |
| :--- | :--- | :--- | :--- | :--- |
| **`SpectralTimeline`** (`ifL` / `ifR`) | **Radianos por hop** (`rad/hop`) | `[0, π * hopSize]` | `±(π * hopSize + 2π + ε)` | `spectral-timeline.js` |
| **`SpectralMemoryBank`** (`omega`) | **Radianos por amostra** (`rad/sample`) | `[0, π]` | `[-π, +π]` | `spectral-memory-bank.js` |

### Helpers Centralizados de Conversão (`src/dsp/core/math.js`)

Nunca realize fatores de divisão/multiplicação implícitos fora destes helpers:

- `radPerHopToRadPerSample(omegaHop, hopSize)` → retorna `omegaHop / hopSize`.
- `radPerSampleToRadPerHop(omegaSample, hopSize)` → retorna `omegaSample * hopSize`.
- `resolveValidIf(val, fallback = 0)` → preserva `0` como frequência instantânea válida (DC estático / fase estacionária), retornando `fallback` apenas quando `val === null || val === undefined || !Number.isFinite(val)`.
  > **Anti-padrão proibido**: `wL || expectedOmega[k]` — trata `0` rad/hop como falso e corrompe componentes DC / bins estáticos.

## 5. Política de Confiabilidade e Descontinuidade de Estimação de IF

Na `SpectralTimeline` (`representation = 'magPhaseIf'`):

1. **Limiar de energia (`IF_RELIABLE_MAG_THRESH = 1e-6`)**: quando `mag_curr[k] <= 1e-6` ou `mag_prev[k] <= 1e-6`, a diferença de fase medida contém apenas ruído numérico ou silêncio; o bin recebe o fallback determinístico `expectedOmega[k]`.
2. **Invalidação de continuidade (`invalidatePhaseContinuity()`)**: limpa `hasPrevPhase = false`, `lastWrittenSeq = -1` e `prevMagL/R` sem descartar os frames já gravados. Deve ocorrer em:
   - Retomada após `Hold History`.
   - Conexão, desconexão ou troca de fonte (`inputA` ↔ `inputB` ↔ `loopOut`).
   - `Stop`, `Clear`, `Restart/Retrigger` do `Looper`.
   - Recall incompatível ou salto temporal.
3. **Atualização pós-Overdub (`recomputeIfForSeq`)**: qualquer mutação em frame `seq` recalcula a IF de `seq` e de `seq + 1` (quando válidos) respeitando o limiar de confiabilidade.
