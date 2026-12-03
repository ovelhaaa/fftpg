# FFTPG Strategic Roadmap — Spectral Lab (M1 → M11)

Este documento registra a evolução estratégica do **Spectral Lab — FFT Playground** (`ovelhaaa/fftpg`), mantendo **JavaScript como a plataforma criativa primária** enquanto prepara a arquitetura modular e a Spectral IR para um futuro **Spectral Compiler** em C/C++ (CMSIS-DSP, agnóstico de hardware).

## Histórico e Marcos Estratégicos

| Milestone | Nome | Escopo Principal | Status |
| --- | --- | --- | --- |
| **Pré-M1** (`3c033944`) | Baseline Original | Motor STFT Radix-2 em `AudioWorklet`, 11 módulos reordenáveis, 12 presets de fábrica, Sidechain B e Vocoder Synth polifônico. | Referência imutável (`dspCoreSha256: 0456502518ce9380`) |
| **M1** (`b7441826`) | DSP Reliability | Scheduling STFT estéreo sincronizado, sidechain consistente, Vocoder Stereo Linked, epochs no Delay, saturação C1, validação, smoothing, diagnósticos e Audition Lab. | Concluída |
| **M1.1** (`45e623bf`) | Reliability Closure | Máquina de estados por relógio de amostras no AudioWorklet, ordenação causal na main thread, invalidação O(1) do Delay em bypass curto, recuperação limitada de worklet, PRNGs independentes, build multi-página (`dist/audition.html`) e benchmarks repetidos. | Concluída |
| **M2** (`82bfb524`) | Modular Creative DSP Foundation | Fechamento M2.0 (`stateAck`, `transitionComplete`, preservação de `WARM_UP`, fila causal única, validação STFT estrita), modularização do núcleo DSP e dos 11 módulos, `SpectralFrameContext`, `MODULE_REGISTRY` + `parameter-schema.js`, **Spectral IR** (`schemaVersion: 1`) + migrações, **Resource Model** analítico, AudioWorklet modular em ES modules e 69 testes aprovados. | Concluída |
| **M3** (`55c4b5fa`) | Creative Spectral Operations | Sidechain B generalizado (1 FFT/frame compartilhada), **Spectral Math** (14 operações), **Spectral Morph** (6 modos), **Spectral Contrast** (6 modos), primitivas compartilhadas de normalização/envelope/interpolação, 16 presets M3 (total 28), 17 demos no Audition Lab e 76 testes aprovados. | Concluída |
| **M4** (Atual) | **Spectral Memory, Selective Freeze & Infinite Bloom** | Fechamento de inconsistências M3 (`inverseMask` [0,1], continuidade de fase/envelope, `outputComp` mascarada, lifecycles separados), **Spectral Memory Bank** compartilhado (`M1..M8`, 4 representações, 4 modos de captura, 3 pontos de captura, JSON v1, remapeamento STFT), **Spectral Source Provider** zero-alloc (`liveB` / `M1..M8`, 0 FFT de B com memória), **Selective Freeze** coerente/difuso, **Infinite Bloom** estável com difusão $O(K)$ e teto energético interno (sem depender de limiter), 16 módulos, Resource Model expandido, 15 presets M4 + 4 factory assets (total 43), painel de memória + overlay no canvas, 9 demos M4 de 12s e 83 testes aprovados. | **Concluída tecnicamente (revisão auditiva humana e PR pendentes)** |
| **M5** | Graph Routing & Parallel Spectral Splits | Evolução da cadeia serial para grafos espectrais (splits paralelos, crossover por bandas, feedback controlado entre módulos e memórias) com validação topológica acíclica/segura na IR. | Planejada |
| **M6** | Spectral Diagnostics, Profiling & Offline Render | Exportação WAV offline determinística direto na UI, inspeção por módulo, comparação A/B integrada de Spectral IR e telemetria real de AudioWorklet. | Planejada |
| **M7** | Preset & IR Ecosystem | Import/export nativo de Spectral IR (`.spectral-ir.json`), snapshots A/B/C/D, histórico undo/redo e banco expandido de presets criativos. | Planejada |
| **M8** | Representation Optimization & Performance | Otimização de cadeias pesadas (48/96 kHz), fusão de estágios cartesianos/polares guiada por `preferredRepresentation` e avaliação opcional de aceleração WASM/SIMD preservando referência JS. | Planejada |
| **M9** | Spectral Compiler — Core & IR Lowering | Compilador agnóstico de hardware consumindo Spectral IR validada: alocação estática de `persistent`/`scratch`/`coefficients`, pool compartilhado de scratch e validação contra referência numérica JS. | Planejada |
| **M10** | Spectral Compiler — C/C++ & CMSIS-DSP Backend | Emissão de código C/C++ portátil usando primitivas CMSIS-DSP (`arm_rfft_fast_f32`, vetores float32) sem acoplamento a placas, MCUs ou periféricos (I2S/DMA/GPIO). | Planejada |
| **M11** | Compiler Verification & Golden Parity Suite | Suíte automatizada de paridade numérica entre execução JS e código C/C++ compilado (host x86/ARM) sobre os 11+ módulos e presets de fábrica. | Planejada |

## Princípios Invioláveis
1. **Zero alocações de heap** dentro de `processBlock()`, `processStereoStftFrame()` e `AudioWorkletProcessor.process()`.
2. **JavaScript como laboratório criativo**: toda nova ideia nasce e é validada primeiro em ES modules puros no playground.
3. **Separação limpa**: a Spectral IR e o Resource Model nunca contêm estado temporal interno nem acoplamento a hardware/MCU.
4. **Qualificação honesta**: nunca fabricar ciclos ARM, % de CPU, diffs de WAV ausentes ou aprovações humanas.
