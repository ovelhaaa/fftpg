# Receitas Sonoras & Presets Validados

Todas as receitas abaixo apontam para IDs reais presentes em `FACTORY_PRESETS` e podem ser carregadas com 1 clique pelo Manual Contextual dentro do app (preservando seus slots pessoais no Memory Bank).

## Receita 1 — Arpejador Espectral Sincronizado ao BPM (`m6-spectral-arpeggiator`)
- **Cadeia & Modulação**: `Spectral Morph` cruzando com memória harmônica enquanto `Step Sequencer 1` modula `morph.morph` em colcheias (`1/8`) e `Spectral Delay` sincronizado em `1/8d` cria contraponto rítmico.
- **Experimente**: Alterar o BPM na barra superior ou desenhar novos degraus nas barras de 16 passos na aba *Sequencers*.

## Receita 2 — Formantes Vivas sobre Síntese Interna (`living-formants`)
- **Cadeia & Modulação**: `Spectral Morph` em modo `envelope` aplicando formantes memorizadas sobre o oscilador/sinal principal.
- **Experimente**: Clicar em `+Mod` no controle `Morph (A → B)` e conectar um LFO 1 senoidal lento em modo `bipolar`.

## Receita 3 — Cordas Simpáticas & Catedral Espacial (`m5-sympathetic-strings`)
- **Cadeia & Modulação**: `Harmonic Resonator` afinado em acorde ou escala alimentando `Spectral Diffusion Reverb`.
- **Experimente**: Trocar a `Nota Fundamental` e testar sinais percussivos ou microfone.

## Receita 4 — Florescimento por Ataques (`m6-flux-driven-bloom`)
- **Cadeia & Modulação**: `Spectral Flux` detecta novos transientes e o *Trigger Engine* aciona captura/expansão harmônica no `Selective Freeze` / `Infinite Bloom`.
- **Experimente**: Ajustar `Threshold` na aba *Triggers* conforme a dinâmica do seu instrumento.

## Receita 5 — Looper Espectral alimentando Granulator via `loopOut` (`m7-loop-into-granulator`)
- **Cadeia**: `Spectral Looper` → `Spectral Granulator` (fonte = `loopOut`) → `Spectral Diffusion Reverb`.
- **Experimente**: Grave 2 segundos apertando `REC` no Looper; ao iniciar `PLAY`, ajuste `Position (Idade)` e `Pitch Shift = +12 st` no Granulator.

## Receita 6 — Harmonizer 4 Vozes + Smear Líquido + Reverb (`m7-shimmer-harmonizer-chain`)
- **Cadeia**: `Spectral Harmonizer` (+7 / +12 st, análise única compartilhada) → `Spectral Smear` (direção `upward`, proteção de transientes) → `Spectral Diffusion Reverb`.
- **Experimente**: Ativar `V3`/`V4` e testar `Formant Pres.` em sinais vocais (`m7-formant-vocal-choir`).
