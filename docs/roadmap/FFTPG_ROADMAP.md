# FFTPG Roadmap — Spectral Lab

Este documento registra a evolução técnica do **Spectral Lab — FFT Playground** (`ovelhaaa/fftpg`), mantendo a separação rigorosa entre fechamento de confiabilidade (M1 / M1.1), modularização arquitetural / performance (M2) e extensões futuras.

## Estado das Milestones

| Milestone | Escopo Principal | Status |
| --- | --- | --- |
| **Pré-M1 Baseline** (`3c033944`) | Motor STFT Radix-2 em `AudioWorklet`, 11 módulos reordenáveis, 12 presets de fábrica, Sidechain B e Vocoder Synth polifônico. | Referência imutável de regressão (`dspCoreSha256: 0456502518ce9380`) |
| **M1 — DSP Reliability** (`b7441826`) | Scheduling STFT estéreo sincronizado, sidechain temporalmente consistente, Vocoder Stereo Linked, invalidação lógica por epochs no Delay, saturação radial C1, validação centralizada, suavização temporal, diagnósticos DSP, protocolo transacional e harness de regressão + Audition Lab. | Implementada; revisada tecnicamente com pendências de fechamento |
| **M1.1 — Reliability Closure & Regression Qualification** | Máquina de estados por relógio de amostras no AudioWorklet (`FADE_OUT -> APPLY -> WARM_UP -> FADE_IN`), modelo canônico de estado e ordenação causal na main thread, invalidação O(1) imediata do Delay em bypass curto, micro-fades anti-clique para presets/topologia, recuperação real e limitada de falhas do AudioWorklet, harness de regressão com proveniência e precisão Float32/PCM16, build multi-página com `dist/audition.html`, PRNGs independentes por módulo, CI + lockfile e documentação completa. | Concluída em código/testes/browser; aguardando qualificação auditiva humana final nos casos prioritários |
| **M2 — Modularização DSP & Performance (Planejada)** | Separação dos 11 módulos em unidades independentes testáveis, investigação/otimização dos cenários de estresse (11 módulos ativos em 48 kHz / 96 kHz), eventual aceleração SIMD/WASM após estabilização da arquitetura modular, e suporte formal a `SPILLOVER` se aprovado no design. | Não iniciada (fora de escopo da M1.1) |

## Princípios Invioláveis
1. **Zero alocações de heap** dentro de `processBlock()`, `processStereoStftFrame()` e `AudioWorkletProcessor.process()`.
2. **Preservação dos 11 módulos e 12 presets de fábrica** com retrocompatibilidade de JSON legado.
3. **Preservação da personalidade sonora criativa** (incluindo caráter glitch intencional de Phase Mangler, Random Freeze, Decimator e Warp raw).
4. **Qualificação honesta**: medições offline em Node.js não substituem profiling em thread real de `AudioWorklet`, e testes automatizados não substituem audição humana.
