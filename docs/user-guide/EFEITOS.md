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

---

## 8 Comparativos Práticos

1. **Spectral Morph vs Vocoder / Cross-Synth**: Vocoder aplica somente envelope de volume por banda de B sobre A; Morph interpola os espectros reais entre si.
2. **Blur & Freeze vs Infinite Bloom**: Blur congela o quadro atual; Infinite Bloom acumula novas camadas sobre as anteriores com decaimento difuso.
3. **Harmonic Resonator vs Spectral Diffusion Reverb**: Resonator impõe alturas e acordes afinados; Diffusion Reverb difunde energia no espaço sem criar notas.
4. **Spectral Diffusion Reverb vs Spectral Feedback Matrix**: Reverb espalha no tempo/espaço; Feedback Matrix transporta energia entre frequências a cada ciclo.
5. **Filtro vs Tracer vs Gate & Decimator**: Filtro usa bandas fixas; Tracer isola os N picos dinâmicos; Decimator apaga abaixo de um limiar e quantiza resolução.
6. **Stretch & Warp vs Pitch & Freq Shifter**: Pitch desloca linear/exponencialmente todo o espectro; Warp deforma ao redor de um pivô fixo.
7. **Selective Freeze vs Memory Bank (M1–M8)**: Selective Freeze sustenta capturas transitórias ao vivo; Memory Bank guarda 8 retratos nomeáveis e exportáveis.
8. **Phase Mangler vs Spectral Pan**: Phase Mangler altera fase mantendo posição panorâmica; Spectral Pan distribui L/R por frequência.

## 14 Intenções Musicais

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
