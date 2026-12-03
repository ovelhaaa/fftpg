# Spectral Memory Bank (Slots M1–M8)

O **Spectral Memory Bank** oferece 8 slots independentes (**M1** a **M8**) para capturar, armazenar, inspecionar, sequenciar e exportar retratos espectrais completos.

## Pontos e Modos de Captura
- **Pontos**: `Entrada A`, `Sidechain B` ou `Saída Processada (Output)`.
- **Modos**:
  - `instant`: captura imediata do quadro atual.
  - `avgMag`: média das magnitudes durante o tempo de janela configurável.
  - `avgPower`: média quadrática (RMS espectral).
  - `peakHold`: retém os picos máximos observados no intervalo.
- **Representações**: Apenas Magnitude (reconstrução compatível com fase viva) ou Complexo L/R completo.

## Integração com Módulos e Sequencer
- **Spectral Math (`math`)**, **Spectral Morph (`morph`)** e **Harmonic Resonator (`resonator`)** aceitam diretamente `M1..M8` ou **`memSeq`** (saída do *Spectral Memory Sequencer*).
- Quando uma cadeia usa apenas slots de memória em vez de `liveB`, o motor evita executar uma FFT redundante de Sidechain B.

## Proteção de Slots Pessoais
- Todo slot capturado por você ou importado como asset do usuário fica marcado como **pessoal**.
- Ao carregar Factory Presets que utilizam memórias de fábrica, apenas slots vazios ou de fábrica são sobrescritos.
- Rotas do **Trigger Engine** direcionadas a `memoryCapture` também respeitam essa proteção, só podendo sobrescrever um slot pessoal se a caixa **"Permitir sobrescrever slot pessoal"** for marcada explicitamente pelo usuário.
