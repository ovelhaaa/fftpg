# FFTPG — Spectral Memory Bank Architecture

## 1. Visão Geral

O **Spectral Memory Bank** ([spectral-memory-bank.js](file:///c:/progs/fftpg/src/dsp/core/spectral-memory-bank.js)) é uma infraestrutura compartilhada de armazenamento espectral residente no `SpectralProcessor` ([spectral-processor.js](file:///c:/progs/fftpg/src/dsp/runtime/spectral-processor.js)). Ele permite capturar, armazenar, recuperar, importar e exportar estados espectrais (slots `M1..M8`) para consumo simultâneo e somente leitura por múltiplos módulos (como **Spectral Math**, **Spectral Morph** e **Selective Freeze**), eliminando a obrigatoriedade de um sidechain ao vivo.

## 2. Slots e Layout Pré-Alocado (Zero Hot-Path Allocations)

- **Número de slots configurável:** padrão `8` (`M1` a `M8`), configurável via `memorySlotCount` (1..16).
- **Buffers pré-alocados por slot** (alocados na construção e redimensionados apenas em `configure()`):
  - `magL`, `magR` (`Float32Array(numBins)`) — magnitude espectral por canal.
  - `phaseL`, `phaseR` (`Float32Array(numBins)`) — fase espectral (radianos).
  - `deltaPhaseL`, `deltaPhaseR` (`Float32Array(numBins)`) — avanço de fase por hop (para `coherentFreeze`).
  - `envL`, `envR` (`Float32Array(numBins)`) — envelope espectral suavizado.
  - `accumL`, `accumR` (`Float32Array(numBins)`) — buffers de acumulação temporal para captura multi-frame (commit atômico ao fim da captura).
  - `prevPhaseL`, `prevPhaseR` (`Float32Array(numBins)`) — fase do frame anterior para estimativa de frequência instantânea / avanço de fase coerente.
- **Imutabilidade durante a cadeia:** consumidores leem os slots via `SpectralSourceProvider` sem jamais mutar os buffers do banco.

## 3. Representações Suportadas

| Representação | Descrição | Fase Válida? | Uso Principal |
| :--- | :--- | :--- | :--- |
| `magnitude` | Magnitude espectral pura ($|X[k]|$) | Não | Máscaras, operações matemáticas de magnitude, interseções harmônicas |
| `envelope` | Envelope espectral suavizado (escala log/ERB-like) | Não | Transferência de formantes / timbre (Morph Envelope, filtro de caráter) |
| `complex` | Magnitude + fase capturada ($|X[k]|, \angle X[k]$) | Sim (mesma config STFT) | Soma/multiplicação complexa, transferência de fase |
| `coherentFreeze` | Magnitude + fase + avanço de fase por hop ($\Delta\phi[k]$) | Sim (mesma config STFT) | Selective Freeze coerente, drones sem batimento artificial |

## 4. Pontos de Captura (`capturePoint`)

O `SpectralProcessor` executa os hooks de captura em três pontos explícitos do ciclo de frame STFT:

1. **`inputA`** — imediatamente após a análise FFT/Polar de A-L e A-R (antes do primeiro módulo da cadeia).
2. **`inputB`** — imediatamente após a análise FFT/Polar do sidechain B (quando conectado; uma captura em `inputB` solicita análise de B mesmo se nenhum módulo estiver consumindo `liveB`).
3. **`output`** — imediatamente após o último módulo ativo da cadeia e antes da síntese IFFT. A captura concluída fica disponível a partir do **frame seguinte**, evitando dependência circular no mesmo frame.

## 5. Modos de Captura Temporal (`captureMode`)

| Modo | Formulação | Commit |
| :--- | :--- | :--- |
| `instant` | Captura direta do frame corrente (ou 2 frames consecutivos para `coherentFreeze` obter $\Delta\phi$) | Atômico imediato |
| `avgMag` | Média aritmética linear das magnitudes ao longo de $N$ frames ($\frac{1}{N}\sum |X_t[k]|$) | Atômico ao concluir |
| `avgPower` | Média RMS de potência ($\sqrt{\frac{1}{N}\sum |X_t[k]|^2}$) | Atômico ao concluir |
| `peak` | Retenção de pico por bin ($\max_t |X_t[k]|$) | Atômico ao concluir |

Durante uma captura multi-frame (`durationSec` configurável), os acumuladores privados `accumL/R` recebem os dados sem corromper o conteúdo previamente publicado do slot. Apenas ao atingir `targetFrames` (ou cancelamento/finalização explícita) o slot realiza commit atômico e incrementa seu `version`.

## 6. Modos de Canal (`channelMode`)

- `left`: copia L para L e R (`isStereo = false`).
- `right`: copia R para L e R (`isStereo = false`).
- `stereoMagMean`: média de magnitudes $\frac{|L|+|R|}{2}$ (`isStereo = false`).
- `stereoEnergyMean`: média energética RMS $\sqrt{\frac{|L|^2+|R|^2}{2}}$ (`isStereo = false`).
- `stereoIndependent`: preserva L e R independentemente (`isStereo = true`).

## 7. Reconfiguração de STFT (`reconfigure`)

Quando `fftSize`, `overlap`, `windowType` ou `sampleRate` mudam:

1. **Slots de magnitude / envelope:** remapeados fisicamente por frequência em Hz ($f_k = k \cdot f_s / N$) via interpolação linear entre a grade antiga e a nova grade de bins.
2. **Fase (`complex` / `coherentFreeze`):** invalidada de forma segura (`phaseValid = false`, `coherentValid = false`) sempre que a geometria STFT (`fftSize`, `overlap` ou `sampleRate`) muda, impedindo reconstrução de fase inválida ou artefatos de pitch/dispersão.

## 8. Serialização e Portabilidade (`fftpg.spectral-memory` v1)

O banco implementa `exportSlot(slotId)` e `importSlot(slotId, payload)` com schema versionado:

```json
{
  "schema": "fftpg.spectral-memory",
  "version": 1,
  "label": "Organ Envelope",
  "representation": "envelope",
  "channelMode": "stereoEnergyMean",
  "sampleRate": 48000,
  "fftSize": 2048,
  "overlap": 4,
  "windowType": "hann",
  "numBins": 1025,
  "isStereo": false,
  "phaseValid": false,
  "coherentValid": false,
  "magL": [ ... ],
  "envL": [ ... ]
}
```

Na importação:
- Valida schema, versão, finitude de todos os arrays e compatibilidade de tamanho.
- Se o asset importado tiver `fftSize` ou `sampleRate` diferente do motor atual, aplica automaticamente remapeamento físico por frequência em Hz (e invalida fase caso a geometria difira).

## 9. Política de Presets (`memoryPolicy`)

- `PRESERVE` (padrão): trocar de preset ou alterar parâmetros da cadeia **não apaga** memórias capturadas pelo usuário.
- `REPLACE`: limpa explicitamente o banco apenas quando solicitado por uma ação dedicada.
- Presets M4 de fábrica que referenciam slots (ex.: `M1`, `M2`, `M3`) preenchem apenas slots **vazios** com assets determinísticos de fábrica (`buildFactoryMemoryAsset`), preservando quaisquer capturas já existentes do usuário.
