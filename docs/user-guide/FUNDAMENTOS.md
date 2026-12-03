# Fundamentos de Processamento Espectral STFT

O **FFT Playground** divide o sinal estéreo contínuo em janelas sobrepostas (*Short-Time Fourier Transform* — arquitetura **WOLA** em `src/dsp/core/stft.js`), aplica até **19 módulos espectrais** encadeados na ordem escolhida pelo usuário e reconstrói o sinal de saída sem descontinuidades graças à normalização **COLA** e compensação exata do sinal seco (*Dry*).

## Tabela de Latência Algorítmica e Resolução a 48 kHz

No código do motor (`src/dsp/core/stft.js`), a latência algorítmica fixa do par análise/síntese é sempre **`fftSize - 1` amostras**. Alterar o fator de **Overlap** (`4x` ou `8x`) não altera a latência algorítmica, mas altera o tamanho do salto (*hop size = fftSize / overlap*), a taxa de quadros por segundo e o consumo de CPU.

| FFT Size | Latência (Amostras) | Latência @ 48 kHz | Resolução por Bin | Uso Recomendado |
| :--- | :--- | :--- | :--- | :--- |
| `256` | `255` | `5.31 ms` | `187.5 Hz` | Baixíssima latência, transientes rápidos e efeito robótico bruto |
| `512` | `511` | `10.65 ms` | `93.75 Hz` | Equilíbrio ágil para ritmos, vocoder percussivo e delays curtos |
| `1024` | `1023` | `21.31 ms` | `46.88 Hz` | Uso geral responsivo, boa definição nos graves sem arrastar ataques |
| `2048` | `2047` | `42.65 ms` | `23.44 Hz` | Resolução cirúrgica padrão de estúdio para drones, pads, resonator e morph |
| `4096` | `4095` | `85.31 ms` | `11.72 Hz` | Congelamentos densos e separação harmônica fina nos graves extremos |

## Janelas (Hann, Hamming, Blackman)

- **Hann**: Equilíbrio neutro entre resolução em frequência e rejeição de vazamento espectral.
- **Hamming**: Lóbulo central estreito; bom para preservar ataques percussivos.
- **Blackman**: Máxima rejeição de vazamento lateral; indicada para *Tracer*, *Contrast* e *Harmonic Resonator* em notas sustentadas.
