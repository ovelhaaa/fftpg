# Os 19 Módulos Espectrais

Todos os nomes e controles abaixo correspondem exatamente aos cartões do **Rack Modular** da interface.

## Dinâmica & Filtragem
- **Filtro Espectral (`filter`)**: Banco cirúrgico de 64 bandas logarítmicas (20 Hz–20 kHz) desenhado no canvas (`Desenhar no Canvas`, `Reset`, `Invert`, `Smooth`).
- **Tracer (Top-N) (`tracer`)**: Isola os N picos espectrais mais fortes ou revela resíduos/fantasmas (`Top-N Peaks`, `Contrast`, `Invert: Fantasmas`).
- **Gate & Decimator (`decimator`)**: Gate por limiar + redução de resolução espectral e temporal (`Gate Threshold`, `Smooth`, `Bin Group`, `Frame Hold`).
- **Spectral Contrast (`contrast`)**: Realça picos harmônicos contra o piso espectral ou achata tudo em textura densa (`Modo`, `Amount`, `Gamma`, `Width`, `Estéreo`).

## Pitch, Afinação & Deformação
- **Spectral Quantizer (`quantizer`)**: Máscara espectral afinada — multiplica a magnitude de cada bin por uma curva Gaussiana centrada nas notas da escala, atenuando componentes fora da tonalidade sem deslocar frequências (`Fundamental`, `Escala`, `Depth`, `Sharpness`). Diferente de **Pitch & Freq Shifter** (que desloca frequências) e **Harmonic Resonator** (que gera modos ressonantes afinados).
- **Pitch & Freq Shifter (`pitch`)**: Transposição harmônica em semitons + deslocamento linear em Hz com Phase Vocoder (`Semitones`, `Freq Shift`, `Phase Lock`).
- **Stretch & Warp (`warp`)**: Estica, ondula ou espelha frequências em torno de `Pivot Hz` (`Stretch | Wave | Mirror`, `Amount`, `Pivot Hz`, `LFO Depth`, `Mix`, `Vocoder Sync`).

## Tempo, Congelamento & Memória
- **Blur & Freeze (`blur`)**: Suavização temporal Attack/Release com trava de fase aleatória ou propagada (`Attack`, `Release`, `Freeze`, `Phase Mode`).
- **Spectral Delay (`delay`)**: Atraso espectral de até 2,0 s por banda (`Feedback`, `Spread / Tilt`, `Mix`, `Free | Sync BPM`, `Divisão Musical`, `Desenhar`).
- **Selective Freeze (`selectiveFreeze`)**: Congela transientes, picos tonais ou bandas mantendo o restante vivo (`Modo Seleção`, `Capturar Snapshot`, `Hold Contínuo`, `Amount`, `Freq Min/Max`, `Threshold`, `Decay`, `Diffusion`).

## Espaço & Fase
- **Phase Mangler (`phase`)**: Perturbação estocástica, quantização ou zeragem total de fase (`Phase Jitter`, `Phase Crush`, `Zero Phase`).
- **Spectral Pan (`pan`)**: Panorama estéreo por banda (`Curva | Alternar | Drift`, `Width`, `Drift Rate`, `Drift Free | Sync BPM`, `Divisão Drift`).

## Cruzamento Espectral A × B
- **Vocoder / Cross-Synth (`vocoder`)**: Impõe o envelope formântico do modulador sobre o portador com teclado e MIDI integrados (`A/B Routing`, `Bandas`, `Formant Shift`, `Release`, `Sibilance`, `Mix`).
- **Spectral Math (`math`)**: Operações aritméticas e complexas entre A e B / Memória / `memSeq` (`Fonte Espectral`, `Operação Espectral`, `Amount`, `B Gain`, `Normalização de B`, `Política de Fase`).
- **Spectral Morph (`morph`)**: Interpolação contínua entre A e B / Memória / `memSeq` (`Fonte Alvo`, `Modo de Morph`, `Morph (A → B)`, `Resolução do Envelope`, `Política de Fase`, `B Gain`).

## Ressonância & Espaço Generativo
- **Infinite Bloom (`bloom`)**: Acumulador harmônico contínuo (`Modo`, `Hold`, `Limpar Cauda`, `Mix`, `Decay`, `Diffusion`, `Damping (HF)`).
- **Harmonic Resonator (`resonator`)**: Banco modal por série harmônica, acorde, escala, modos inarmônicos ou slot (`Modo de Afinação`, `Nota Fundamental`, `Acorde / Escala / Memory Slot`, `Excitação`, `Mix`, `Decay (T60)`, `Resonance`, `Octave`).
- **Spectral Diffusion Reverb (`diffusionReverb`)**: Reverb espectral Compact/MultiLayer (`Modo`, `Arquitetura`, `Freeze`, `Limpar Reverb`, `Mix`, `Decay (T60)`, `Size`, `Density`, `Diffusion`, `Damping (HF)`).
- **Spectral Feedback Matrix (`feedbackMatrix`)**: Matriz de realimentação com migração tonal entre bins normalizada no tempo (`Modo de Matriz`, `Modo Temporal`, `Política de Fase`, `Limpar Matriz`, `Mix`, `Feedback`, `Transfer`, `Interval`).

## Tempo & Transformação Espectral (M7 — Consolidado M8.0)
- **Spectral Granulator (`granulator`)**: Granulação temporal sobre Spectral Timeline própria (`0` bytes até primeira ativação; retida sob política *Bypass Suspend* após alocação). Até 8 vozes simultâneas + pool de 2 vozes de *release* suave, 6 PRNGs isolados, planejamento de trajetória sem freeze silencioso em underrun e *downmix* mono RMS automático no perfil `Compact` (preservando áudio exclusivo do canal R). Transposição de pitch é mais fiel até ±12 st (extremos até +24 st deslocam harmônicos sem envoltória de formantes).
  - *Configuração inicial recomendada*: Profile `Standard` (2s, 4,47 MB timeline), `Grain Size` 120 ms, `Density` 8 g/s, `Envelope` Hann, `Phase Mode` Phase Locked, `Norm Strategy` Energy, `Mix` 50%.
- **Spectral Looper (`looper`)**: Looper espectral sincronizado com Timeline independente, velocidade `0.25x–2.0x`, `Forward` / `Reverse` / `Ping-Pong` (com reflexão exata de *overshoot*), *Seam Crossfade* direcional, *Overdub* limitado indexado por sequência lógica (com recálculo de IF e proteção em velocidades fracionárias) e saída causal `loopOut` (invalidada automaticamente em `STOP`/`CLR`/bypass/reordenação).
  - *Configuração inicial recomendada*: Profile `Standard` (4s, 8,86 MB timeline), `Speed` 1.00x, `Direção` Forward, `Modo Duração` Musical 1 comp., `Quantização` Beat, `Overdub Mode` Mag Mix (`Feedback` 0.85, `Ovd Gain` 0.55), `Seam Crossfade` 35 ms, `Mix` 100%.
- **Spectral Smear (`smear`)**: Borramento O(K) em frequência (`Box`, `Triangle`, `Gaussian` com transição contínua C0 próximo de `Freq Width = 0`) e tempo (`Time Width`, ring causal de 8 taps), assimetria direcional, conservação global de energia por banda (`Energy Mode`), aquecimento seguro em `Coherent Spread` e proteção de transientes por Spectral Flux.
  - *Configuração inicial recomendada*: `Kernel` Gaussian, `Direção` Symmetric, `Smear Amount` 55%, `Freq Width` 0.35, `Time Width` 0.25, `Transient Prot` 0.60, `Phase Mode` Coherent Spread, `Energy` Energy (Bounded), `Mix` 75%.
- **Spectral Scrambler (`scrambler`)**: Permutação bijetiva determinística (cobrindo toda a banda em `linearBins` inclusive em FFT 4096) com PRNG de mapeamento isolado do RNG de fase, evolução temporal coalescida e crossfade protegido contra interrupção precoce. Phase Modes: `Bin Lock`, `Continuous`, `Diffuse`.
  - *Configuração inicial recomendada*: `Modo` Band Shuffle, `Agrupamento` Log Bands, `Group Size` 12, `Amount` 70%, `Evolução` Sync (`1/4`), `Transition` 45 ms, `Phase Mode` Bin Lock, `Mix` 80%.
- **Spectral Harmonizer (`harmonizer`)**: Harmonizador Phase Vocoder de análise única compartilhada por canal e até 4 vozes (`Vozes Fixas` por intervalo cromático em semitons + cents — não diatônico adaptativo — ou `Chord Stack`). Conta com `Peak Phase Locking` com resolução de colisão por pico dominante, fast-path idêntico em `0 st`, `Formant Preserve` com guarda de silêncio e pan funcional nos modos `Linked` e `True Stereo`. Em registros graves (< 150 Hz), prefira `FFT Size >= 2048`.
  - *Configuração inicial recomendada*: `Modo` Vozes Fixas (`V1 +7 st Gain 0.70 Pan -0.35`; `V2 +12 st Gain 0.55 Pan +0.35`), `Dry Level` 0.85, `Phase Lock` Peak Lock, `Formant Pres.` 0.75, `Pitch Glide` 25 ms, `Mix` 80%.

### Tabela de Memória da Spectral Timeline (`48 kHz`, `N = 2048`, `Overlap = 4x`, `K = 1025` bins)

| Módulo / Perfil | Duração / Canais | Representação | Frames | Timeline Bytes (MB) |
| :--- | :--- | :--- | :--- | :--- |
| `Granulator Compact` | 0,5 s / 1 ch (downmix RMS L+R) | `magnitude` | 47 | 217.676 B (~0,21 MB) |
| `Granulator Standard` | 2,0 s / 2 ch estéreo | `magPhaseIf` | 188 | 4.691.904 B (~4,47 MB) |
| `Granulator Extended` | 4,0 s / 2 ch estéreo | `magPhaseIf` | 375 | 9.293.600 B (~8,86 MB) |
| `Looper Compact` | 1,0 s / 1 ch mono | `magPhaseIf` | 94 | 1.189.752 B (~1,13 MB) |
| `Looper Standard` | 4,0 s / 2 ch estéreo | `magPhaseIf` | 375 | 9.293.600 B (~8,86 MB) |
| `Looper Extended` | 8,0 s / 2 ch estéreo | `magPhaseIf` | 750 | 18.521.600 B (~17,66 MB) |

> **Hold History & Bypass Suspend**: `Hold History` pausa a gravação na Timeline sem zerar o histórico e invalida a continuidade de diferença de fase ao retomar para não gerar desvios artificiais de IF. Sob *Bypass Suspend*, desligar o módulo mantém a Timeline já alocada retida até troca de perfil ou reset explícito (`Clear` lógico invalida os índices em O(1)/O(frames) sem bloquear o callback de áudio zerando megabytes).

---

## Comparativos Práticos

1. **Spectral Morph vs Vocoder / Cross-Synth**: Vocoder aplica somente envelope de volume por banda de B sobre A; Morph interpola os espectros reais entre si.
2. **Blur & Freeze vs Infinite Bloom**: Blur congela o quadro atual; Infinite Bloom acumula novas camadas sobre as anteriores com decaimento difuso.
3. **Harmonic Resonator vs Spectral Diffusion Reverb**: Resonator impõe alturas e acordes afinados; Diffusion Reverb difunde energia no espaço sem criar notas.
4. **Spectral Diffusion Reverb vs Spectral Feedback Matrix**: Reverb espalha no tempo/espaço; Feedback Matrix transporta energia entre frequências a cada ciclo.
5. **Filtro vs Tracer vs Gate & Decimator**: Filtro usa bandas fixas; Tracer isola os N picos dinâmicos; Decimator apaga abaixo de um limiar e quantiza resolução.
6. **Stretch & Warp vs Pitch & Freq Shifter**: Pitch desloca linear/exponencialmente todo o espectro; Warp deforma ao redor de um pivô fixo.
7. **Selective Freeze vs Memory Bank (M1–M8)**: Selective Freeze sustenta capturas transitórias ao vivo; Memory Bank guarda 8 retratos nomeáveis e exportáveis.
8. **Phase Mangler vs Spectral Pan**: Phase Mangler altera fase mantendo posição panorâmica; Spectral Pan distribui L/R por frequência.
9. **Granulator vs Delay vs Freeze vs Infinite Bloom**: Granulator sorteia micro-janelas móveis com pitch e envoltória próprios sem realimentação infinita.
10. **Spectral Looper vs Audio Looper**: Armazena quadros STFT (~2,20 MB/s estéreo em FFT 2048/4x `magPhaseIf`) permitindo velocidade/reverso sem FFT adicional via `loopOut`.
11. **Spectral Smear vs Blur vs Diffusion Reverb**: Smear borra diretamente frequência × tempo O(K) protegendo ataques por Spectral Flux.
12. **Harmonizer vs Pitch Shifter vs Quantizer vs Resonator**: Quantizer é máscara afinada; Pitch desloca 1 voz; Resonator cria modos ressonantes; Harmonizer sintetiza 4 vozes em paralelo com análise compartilhada.

## Intenções Musicais (M2–M7)

- Pad infinito a partir de notas curtas → `blur` + `bloom` + `diffusionReverb` (Preset: `infinite-cathedral`)
- Bateria/ruído transformados em acordes → `resonator` + `quantizer` (Preset: `m5-sympathetic-strings`)
- Movimento rítmico ao BPM → `delay` + `pan` + `morph` (Preset: `m6-spectral-arpeggiator`)
- Efeito robótico cruzando voz e synth → `vocoder` + `morph` (Preset: `daft-colono-classic`)
- Isolar apenas harmônicos principais → `tracer` + `decimator` (Preset: `additive-ghost`)
- Ouvir apenas o halo fantasma residual → `tracer` + `math` (Preset: `ghost-subtraction`)
- Abrir sinal mono em prisma estéreo → `pan` + `diffusionReverb` (Preset: `stereo-bin-prism`)
- Delays laser dispersivos por frequência → `delay` (Preset: `dispersive-laser-delay`)
- Fundir 2 timbres com um controle → `morph` (Preset: `glass-to-choir`)
- Sequenciar retratos M1–M4 ao compasso → `morph` / `math` / `resonator` com `memSeq` (Preset: `m6-timbre-sequencer`)
- Congelar somente ataques fortes automaticamente → `selectiveFreeze` + `bloom` (Preset: `m6-flux-driven-bloom`)
- Ecos subindo oitava a oitava → `feedbackMatrix` (Preset: `m5-ascending-echoes`)
- Textura cristalina / vidro brilhante → `resonator` + `diffusionReverb` (Preset: `m6-centroid-glass-cathedral`)
- Controlar vários efeitos em 1 knob → Macros 1–4 + `filter` / `morph` (Preset: `m6-breathing-contrast`)
- Nuvem granular estéreo → `granulator` + `diffusionReverb` (Preset: `m7-granular-cloud`)
- Loop espectral 0.5× reverso → `looper` (Preset: `m7-halfspeed-ghost-loop`)
- Cadeia Looper → Granulator sem FFT extra (`loopOut`) → `looper` + `granulator` (Preset: `m7-loop-into-granulator`)
- Smear líquido mantendo batidas limpas → `smear` (Preset: `m7-transient-safe-smear`)
- Bandas caleidoscópicas síncronas → `scrambler` (Preset: `m7-evolving-band-shuffle`)
- Harmonia vocal 4 vozes com formantes → `harmonizer` (Preset: `m7-formant-vocal-choir`)
