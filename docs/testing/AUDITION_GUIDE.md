# Guia de Audição Humana A/B — Audition Lab (M1.1)

## 1. Como Abrir
- **Desenvolvimento local**: `npm run audition` (ou `npm run dev` e abra `http://localhost:3000/audition.html`, ou clique no link discreto **Audition Lab** no cabeçalho do Spectral Lab).
- **Build de produção**: `npm run build && npm run preview` e abra `http://localhost:4173/audition.html` (todos os caminhos são relativos `./`, compatíveis com subpaths como GitHub Pages).

## 2. Ferramentas de Escuta A/B
- **Alternância instantânea sem clique (12 ms crossfade)**:
  - Tecla `1`: **Original Dry**
  - Tecla `2`: **Baseline Pré-M1** (desabilitado nos 3 casos de transição exclusivos da M1.1)
  - Tecla `3`: **Atual M1.1**
  - `Espaço`: Play / Stop · `L`: Loop On/Off
- **Assistentes exclusivos de escuta (não alteram WAVs nem métricas)**:
  - **Compensar Latência**: desloca o ponto de leitura dos buffers Wet em `latencySamples / sampleRate` para alinhamento temporal direto com o Dry.
  - **Igualar Loudness**: iguala o ganho RMS entre Dry, Baseline e Atual (limitado a `±12 dB`) para avaliação justa de timbre sem viés de volume.
- **Downloads diretos**: links para baixar os arquivos `.wav` (Dry, Pré-M1 e Atual) para inspeção em DAW ou espectrograma externo.

## 3. Os 10 Casos Prioritários para Qualificação Humana
Use o filtro **Prioritários (10)** no Audition Lab para revisar em ordem:
1. `preset-liquid-mirror-arp` — Warp + Pan Drift sincronizados L/R.
2. `preset-broken-codec-lofi` — Estéreo sincronizado + PRNG independente.
3. `preset-shimmering-drone` — Pitch + Delay contínuos em lockstep estéreo.
4. `preset-tubular-bell-stretch` — Warp LFO sincronizado + correção cold-start de fase.
5. `mod-pitch` — Pitch Shifter (+7 st, phaseLock) com cold-start corrigido.
6. `mod-warp` — Stretch & Warp com LFO compartilhado L/R.
7. `mod-vocoder-stereo` — Correção crítica: modulador R-only mudo no baseline, funcional na M1/M1.1.
8. `mod-pan` — Spectral Pan em lockstep estéreo e suavização por constante de tempo.
9. `mod-blur` — Blur & Freeze com cold-start consistente.
10. `mod-delay` — Spectral Delay com limiter radial C1 e invalidação de epoch.

Revise também a aba **Transições** (`transition-stft-512-to-4096`, `transition-delay-short-bypass`, `transition-preset-recall-same-stft`) para audição direta das transições da M1.1.

## 4. Taxonomia Manual de Avaliação Humana (6 Opções)
A ferramenta **nunca preenche automaticamente** uma preferência perceptual. Para cada caso ouvido, selecione manualmente uma das 6 opções e registre notas:
1. `Não avaliado` (padrão)
2. `Baseline preferida`
3. `Versão atual preferida`
4. `Equivalentes`
5. `Diferença interessante, mas não necessariamente melhor`
6. `Regressão perceptual`

Ao concluir, clique em **Exportar Revisão JSON** para arquivar o parecer auditivo junto à proveniência dos artefatos.
