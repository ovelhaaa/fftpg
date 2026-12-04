# Modulação, Transport Global, Sequencers, Triggers e MIDI

Toda modulação do **FFT Playground** roda em áudio determinístico dentro do motor AudioWorklet/DSP, com **zero timers de interface**.

## 1. Global Transport & Tap Tempo
- Barra superior dedicada com `Play / Pause`, `Stop`, `Reset`, campo direto de **BPM (20–300)**, **Tap Tempo**, Fórmula de Compasso (`4/4`, `3/4`, `6/8`, `5/4`, `7/8`) e LEDs sincronizados por telemetria real do DSP.
- O Transport controla o tempo musical (LFOs Sync, Delay Sync, Pan Drift Sync, Step Sequencers, Spectral Memory Sequencer e Trigger Quantize) sem interromper o áudio ao vivo (`Mic`, `Oscilador`, `Arquivo`).

## 2. LFOs 1–4 (Free, Sync e One-Shot)
- Disponíveis em **Modulation Lab → Fontes**.
- Modos de taxa: `free` (Hz contínuo), `sync` (divisões musicais) e `oneShot` (disparo único com comportamento final `hold` ou `returnRest`).
- Segurança Nyquist: quando uma divisão muito rápida ultrapassa o limite seguro pela taxa de quadros da STFT, o LFO reduz suavemente a frequência efetiva e exibe um aviso laranja na interface sem alterar o BPM global.

## 3. Envelope Followers 1–2 & Spectral Sources
- **Env 1 e Env 2** seguem `inputA`, `inputB`, `output`, `aL` ou `aR` com detector `peak`, `rms` ou `spectralEnergy`.
- **6 Descritores Espectrais** (`bandLow`, `bandMid`, `bandHigh`, `spectralCentroid`, `spectralFlux`, `spectralFlatness`) reaproveitam a STFT já calculada — **0 FFTs redundantes**.

## 4. Modulation Matrix & Overlay no Rack
- Capacidade: até **32 rotas explícitas** (além de rotas entre moduladores até LFO `depth` / `rateHz`).
- Nos controles do Rack, o botão **`+Mod`** abre diretamente a Matrix para o destino. O controle deslizante base nunca se mexe sozinho; um **marcador laranja** mostra em tempo real o **Valor Efetivo** aplicado no DSP.
- Ao remover ou desativar rotas, o motor restaura exatamente o valor base e recalcula os coeficientes derivados.

## 5. Performance Macros 1–4
- Cada Macro permite editar o nome, controlar até **8 destinos simultâneos** (máximo 32 atribuições totais) e configurar **Mín/Máx diretamente em unidades físicas reais** (`Hz`, `ms`, `dB`, `semitones`, `%`), além de curva e inversão.

## 6. Step Sequencers 1–2 & Spectral Memory Sequencer
- **SEQ 1 e SEQ 2**: Grade gráfica clicável/arrastável de até 16 passos com Swing livre de deriva, Glide, Probabilidade e Política de Skip (`hold`, `zero`, `skip`).
- **Spectral Memory Sequencer (`memSeq`)**: Alterna entre os slots `M1..M8` em 5 modos de transição distintos (`step`, `crossfade`, `magnitudeMorph`, `envelopeMorph`, `hold`).

## 7. Triggers Musicais, Comandos M7 & Web MIDI
- Até **16 rotas de Trigger** conectando eventos musicais (`spectralFluxThreshold`, `clockDivision`, `env1Threshold`, `manual`, `midiNoteOn`, etc.) a ações de legado (`selectiveFreezeCapture`, `bloomHold`, `memoryCapture`, `lfo1Trigger..lfo4Trigger`) e às ações temporais da M7 (`granulatorSpawn`, `granulatorHold`, `granulatorClear`, `looperRecord`, `looperPlay`, `looperStop`, `looperOverdub`, `looperClear`, `looperReverse`, `looperRestart`, `looperCaptureMemory`, `scramblerReseed`).
- Slots capturados manualmente por você são protegidos: Triggers só sobrescrevem um slot pessoal se você marcar explicitamente "Permitir sobrescrever slot pessoal".
- **MIDI Learn**: Suporta modos `continuous`, `momentary`, `toggle` e `trigger`, com `absolute` ou `pickup`. Em navegadores sem suporte à Web MIDI API ou sem permissão, um banner informativo substitui os controles MIDI sem gerar erros.

## 8. Memória da Spectral Timeline vs PCM
- Ao contrário de delays ou gravadores em PCM (amostras no tempo), a **Spectral Timeline** armazena frames no domínio da frequência (`Mag + Phase + Ω`, ~2,20 MB/s estéreo a FFT 2048/4x em 48 kHz).
- Para manter o consumo previsível, `granulator` e `looper` usam alocação preguiçosa (0 MB em Bypass) e oferecem 3 perfis explícitos de capacidade (`compact`, `standard`, `extended`), reportados em tempo real pelo **Resource Analyzer**.
