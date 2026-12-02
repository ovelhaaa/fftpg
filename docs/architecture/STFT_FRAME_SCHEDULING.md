# Arquitetura — STFT Frame Scheduling & Transições por Relógio de Amostras

## 1. Scheduling STFT Estéreo Sincronizado (`src/dsp/dsp-core.js`)
O motor `SpectralProcessor` opera com um **único relógio de amostras e frames compartilhado** entre os canais L e R (`writePos`, `hopCounter`, `frameIndex`) e o barramento de sidechain (`scInputRing`, `scFrameIndex`).

- **Ring buffers alinhados ao tamanho da janela**: `ringSize = fftSize * 2` (potência de 2, máscara `ringMask = ringSize - 1`).
- **Latência determinística exata**: `latencySamples = fftSize - 1`. A linha de atraso seca (`dryDelayRing`) compensa exatamente `fftSize - 1` amostras para alinhamento de fase 1:1 entre Dry e Wet.
- **Normalização COLA dinâmica**: `olaNorm` é calculado analiticamente para cada combinação válida de `(fftSize ∈ {512, 1024, 2048, 4096} × overlap ∈ {2, 4, 8} × windowType ∈ {hann, blackman, rectangular})`, garantindo reconstrução neutra com erro máximo `< 1e-4` em todas as 36 combinações.
- **Invariância a render quantums**: `processBlock(inputChannels, outputChannels, sidechainChannels, startOffset, segLen)` aceita qualquer tamanho de bloco (incluindo quantums irregulares como 32, 37, 64, 128, 193, 256, 513) e segmentos parciais sem alocações de memória.

## 2. Sincronização do Sidechain B
O sidechain é escrito no `scInputRing` amostra a amostra em lockstep com L/R. Sempre que o hop STFT dispara (`hopCounter === hopSize`), a análise FFT do sidechain é executada **no mesmo `frameIndex`** (sob demanda quando `vocoder` está ativo), garantindo que múltiplos hops dentro de um único bloco ou reconexões de sidechain nunca fiquem dessincronizados.

## 3. Máquina de Estados de Transição no `AudioWorklet` (`src/dsp/worklet-loader.js`)
Na M1.1, a temporização de reconfiguração STFT foi removida de `setTimeout` na main thread e movida integralmente para o relógio de amostras do `SpectralLabWorkletProcessor`:

```text
RUNNING ──(configure / fullState / topology)──► FADE_OUT
   ▲                                                │ (fadeOutRemaining == 0)
   │                                                ▼
   │                                       APPLY_CONFIGURATION
   │                                                │
   │                                 ┌──(STFT mudou / forceWarmup)──► WARM_UP
   │                                 │                                  │ (warmupRemaining >= latencySamples)
   └────(fadeInRemaining == 0)──── FADE_IN ◄────────────────────────────┘
                                     ▲
                                     └──(mesmo STFT / topologia: 0 amostras de warm-up)
```

### Tempos nominais em milissegundos (convertidos por `sampleRate`)
- **Reconfiguração STFT**: `fadeOut = 10 ms`, `warmUp = engine.latencySamples (fftSize - 1)`, `fadeIn = 12 ms`.
- **Troca de preset no mesmo STFT**: `fadeOut = 6 ms`, `warmUp = 0`, `fadeIn = 8 ms`.
- **Trocas topológicas** (`bypass`, `chainOrder`, `vocoder.mode/routing`, `warp.mode`, `pan.mode`): `fadeOut = 4 ms`, `warmUp = 0`, `fadeIn = 5 ms`.
- **Edições contínuas de sliders**: **zero fade** (executadas diretamente com smoothing exponencial contínuo para preservar responsividade em tempo real).

### Garantias
1. **Zero alocações em `process()`**: fronteiras de transição dentro de um render quantum de 128 amostras são divididas via `(offset, segLen)` sobre os buffers existentes.
2. **Mudo estrito durante `WARM_UP`**: enquanto `warmupRemaining > 0`, o motor STFT processa e preenche os ring buffers, mas a saída é zerada exatamente em `0.0` até que `latencySamples` amostras válidas sejam processadas.
3. **Independência de wall-clock**: se o `AudioContext` for suspenso (`process()` parar de ser chamado), a máquina de estados pausa na amostra exata e retoma sem saltos ao resumir.
4. **Superseding determinístico**: reconfigurações que chegam durante `FADE_OUT`, `WARM_UP` ou `FADE_IN` substituem ou encadeiam causalmente a transição sem travar o worklet nem gerar cliques.
