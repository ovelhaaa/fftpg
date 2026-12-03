/**
 * Canonical Single-Source-of-Truth Data for the FFTPG User Guide (pt-BR)
 *
 * Strictly aligned with real DSP modules, verified STFT latency math (fftSize - 1 @ 48 kHz),
 * exact Rack control labels, and verified FACTORY_PRESETS IDs.
 */

export const STFT_LATENCY_TABLE_48KHZ = Object.freeze([
  { fftSize: 512, latencySamples: 511, latencyMs: '10.65 ms', binHz: '93.75 Hz', useCase: 'Equilíbrio ágil para ritmos, vocoder percussivo e delays curtos' },
  { fftSize: 1024, latencySamples: 1023, latencyMs: '21.31 ms', binHz: '46.88 Hz', useCase: 'Uso geral responsivo, boa definição nos graves sem arrastar ataques' },
  { fftSize: 2048, latencySamples: 2047, latencyMs: '42.65 ms', binHz: '23.44 Hz', useCase: 'Resolução cirúrgica padrão de estúdio para drones, pads, resonator e morph' },
  { fftSize: 4096, latencySamples: 4095, latencyMs: '85.31 ms', binHz: '11.72 Hz', useCase: 'Congelamentos densos e separação harmônica fina nos graves extremos' },
]);

export const MODULES_GUIDE = Object.freeze([
  {
    id: 'filter',
    name: 'Filtro Espectral',
    category: 'Dinâmica & Filtragem',
    summary: 'Banco cirúrgico de 64 bandas logarítmicas (20 Hz–20 kHz) desenhado diretamente no canvas.',
    controls: ['Desenhar no Canvas', 'Reset', 'Invert', 'Smooth'],
    whenToUse: 'Esculpir o espectro livremente, criar cortes extremos em entalhes ou inverter um timbre antes de modulações.',
    presetIds: ['harmonic-noise-choir'],
  },
  {
    id: 'quantizer',
    name: 'Spectral Quantizer',
    category: 'Pitch & Afinação',
    summary: 'Máscara espectral afinada: pondera as magnitudes por uma curva Gaussiana centrada nas notas da escala (atenua bins fora da escala sem deslocar frequências).',
    controls: ['Fundamental', 'Escala', 'Depth', 'Sharpness'],
    whenToUse: 'Filtrar ruído, voz ou texturas ricas para ressaltar apenas parciais pertencentes a uma tonalidade. Para deslocar frequências, use Pitch & Freq Shifter; para gerar modos ressonantes afinados, use Harmonic Resonator.',
    presetIds: ['shimmering-drone', 'liquid-mirror-arp'],
  },
  {
    id: 'blur',
    name: 'Blur & Freeze',
    category: 'Tempo & Memória',
    summary: 'Suaviza transições temporais do espectro com envelopes Attack/Release independentes e trava instantânea (Freeze).',
    controls: ['Attack', 'Release', 'Freeze', 'Phase Mode (random | propagate)'],
    whenToUse: 'Esticar acordes em camadas contínuas e eliminar ataques duros; use propagate para manter coerência melódica.',
    presetIds: ['shimmering-drone', 'additive-ghost'],
  },
  {
    id: 'delay',
    name: 'Spectral Delay',
    category: 'Tempo & Memória',
    summary: 'Linha de atraso espectral por banda (até 2,0 s) com curva livre desenhável ou sincronismo ao BPM.',
    controls: ['Feedback', 'Spread / Tilt', 'Mix', 'Free | Sync BPM', 'Divisão Musical', 'Desenhar'],
    whenToUse: 'Fazer graves repetirem diferente dos agudos (atraso dispersivo/laser) ou ecoar sílabas sincronizadas ao tempo.',
    presetIds: ['dispersive-laser-delay', 'm6-spectral-arpeggiator'],
  },
  {
    id: 'pitch',
    name: 'Pitch & Freq Shifter',
    category: 'Pitch & Afinação',
    summary: 'Combina transposição musical proporcional (semitons) e deslocamento linear em Hz com opção Phase Lock.',
    controls: ['Semitones', 'Freq Shift', 'Phase Lock'],
    whenToUse: 'Transpose mantém relações harmônicas (oitavas/quintas); Freq Shift cria timbres metálicos e sinos inarmônicos.',
    presetIds: ['tubular-bell-stretch', 'shimmering-drone'],
  },
  {
    id: 'tracer',
    name: 'Tracer (Top-N)',
    category: 'Dinâmica & Filtragem',
    summary: 'Isola apenas os N picos espectrais mais fortes por quadro (ou inverte para escutar somente os resíduos/fantasmas).',
    controls: ['Top-N Peaks', 'Contrast', 'Invert: Fantasmas'],
    whenToUse: 'Limpar acordes em síntese aditiva esparsa ou extrair a aura ruidosa/fantasma com Invert ligado.',
    presetIds: ['additive-ghost'],
  },
  {
    id: 'decimator',
    name: 'Gate & Decimator',
    category: 'Dinâmica & Filtragem',
    summary: 'Gate espectral por limiar de energia combinado com agrupamento de bins (Bin Group) e travamento de quadros (Frame Hold).',
    controls: ['Gate Threshold', 'Smooth', 'Bin Group', 'Frame Hold'],
    whenToUse: 'Criar efeitos lo-fi de codec quebrado, robotização staccato e limpeza agressiva de silêncio.',
    presetIds: ['broken-codec-lofi', 'glitch-frame-crusher'],
  },
  {
    id: 'phase',
    name: 'Phase Mangler',
    category: 'Espaço & Fase',
    summary: 'Altera aleatoriamente ou quantiza as fases dos bins espectrais, ou zera todas as fases (Zero Phase).',
    controls: ['Phase Jitter', 'Phase Crush', 'Zero Phase'],
    whenToUse: 'Difundir ataques em nuvem metálica difusa ou gerar sonoridade sintética travada em fase zero.',
    presetIds: ['harmonic-noise-choir', 'glitch-frame-crusher'],
  },
  {
    id: 'pan',
    name: 'Spectral Pan',
    category: 'Espaço & Fase',
    summary: 'Espacialização estéreo por frequência: distribui graves, médios e agudos em curva fixa, alternância L/R ou Drift sincronizado.',
    controls: ['Curva | Alternar | Drift', 'Width', 'Drift Rate', 'Drift Free | Sync BPM', 'Divisão Drift'],
    whenToUse: 'Abrir um instrumento mono em um prisma estéreo largo ou fazer bandas orbitarem no ritmo da música.',
    presetIds: ['stereo-bin-prism', 'm6-quadrature-pan-morph'],
  },
  {
    id: 'warp',
    name: 'Stretch & Warp',
    category: 'Pitch & Afinação',
    summary: 'Deforma o eixo de frequências em torno de um pivô (Stretch), ondulação (Wave) ou espelho espectral (Mirror).',
    controls: ['Stretch | Wave | Mirror', 'Amount', 'Pivot Hz', 'LFO Depth', 'Mix', 'Vocoder Sync'],
    whenToUse: 'Mudar a escala aparente de formantes/sinos sem soar como um pitch shifter comum.',
    presetIds: ['tubular-bell-stretch', 'm6-rhythmic-warp-steps'],
  },
  {
    id: 'vocoder',
    name: 'Vocoder / Cross-Synth',
    category: 'Cruzamento A×B',
    summary: 'Imprime o envelope formântico do modulador sobre o portador (Audio A x Sidechain B), com ajuste de formantes e sibilância.',
    controls: ['A/B Routing', 'Bandas (8–48)', 'Formant Shift', 'Release', 'Sibilance', 'Mix', 'Teclado Portador'],
    whenToUse: 'Voz modulando sintetizador interno, ou bateria imprimindo ritmo em pads sustentados.',
    presetIds: ['daft-colono-classic', 'robot-giant-formants'],
  },
  {
    id: 'math',
    name: 'Spectral Math',
    category: 'Cruzamento A×B',
    summary: 'Aritmética direta entre o espectro principal A e uma segunda fonte (Sidechain B, Memory Slot M1–M8 ou memSeq).',
    controls: ['Fonte Espectral (liveB / M1–M8 / memSeq)', 'Operação Espectral', 'Amount', 'B Gain', 'Normalização de B', 'Política de Fase'],
    whenToUse: 'Interseções harmônicas (Minimum/Multiply), subtração de timbre (Subtract) ou ring-modulação espectral em tempo real.',
    presetIds: ['harmonic-intersection', 'ghost-subtraction', 'm6-timbre-sequencer'],
  },
  {
    id: 'morph',
    name: 'Spectral Morph',
    category: 'Cruzamento A×B',
    summary: 'Interpola continuamente entre o sinal A e o alvo B (Sidechain B, M1–M8 ou memSeq) por envelope, detalhes, potência ou complexo.',
    controls: ['Fonte Alvo (liveB / M1–M8 / memSeq)', 'Modo de Morph', 'Morph (A → B)', 'Resolução do Envelope', 'Política de Fase', 'B Gain'],
    whenToUse: 'Fundir dois instrumentos em um híbrido contínuo controlado por LFO, Step Sequencer ou Macro.',
    presetIds: ['glass-to-choir', 'living-formants', 'm6-quadrature-pan-morph'],
  },
  {
    id: 'contrast',
    name: 'Spectral Contrast',
    category: 'Dinâmica & Filtragem',
    summary: 'Realça ou achata a diferença entre picos harmônicos e vales do piso espectral em uma faixa de frequência escolhida.',
    controls: ['Modo', 'Amount', 'Gamma', 'Width', 'Estéreo'],
    whenToUse: 'Fazer harmônicos saltarem na mix ou achatar picos para um zumbido denso e uniforme (flatten).',
    presetIds: ['harmonic-microscope', 'm6-breathing-contrast'],
  },
  {
    id: 'selectiveFreeze',
    name: 'Selective Freeze',
    category: 'Tempo & Memória',
    summary: 'Congela automaticamente apenas transientes, picos tonais ou uma banda específica, preservando o resto do áudio vivo.',
    controls: ['Modo Seleção', 'Capturar Snapshot', 'Hold Contínuo', 'Amount', 'Freq Min/Max', 'Threshold', 'Decay', 'Diffusion'],
    whenToUse: 'Sustentar notas do meio de um arranjo sem congelar os chimbal/agudos ao vivo.',
    presetIds: ['frozen-fundamentals', 'glass-sustain', 'm5-frozen-horizon'],
  },
  {
    id: 'bloom',
    name: 'Infinite Bloom',
    category: 'Ressonância & Espaço',
    summary: 'Acumulador espectral evolutivo capaz de florescer camadas harmônicas contínuas com controle estrito de estabilidade e energia.',
    controls: ['Modo', 'Hold', 'Limpar Cauda', 'Mix', 'Decay', 'Diffusion', 'Damping (HF)'],
    whenToUse: 'Paisagens sonoras cintilantes (shimmer) que crescem dinamicamente conforme você toca ou dispara triggers.',
    presetIds: ['infinite-cathedral', 'nebula-choir', 'm6-flux-driven-bloom'],
  },
  {
    id: 'resonator',
    name: 'Harmonic Resonator',
    category: 'Ressonância & Espaço',
    summary: 'Banco modal sintonizado em série harmônica, acordes, escalas, modos metálicos ou Memory Slots (incluindo memSeq).',
    controls: ['Modo de Afinação', 'Nota Fundamental', 'Acorde / Escala / Memory Slot (M1–M8 / memSeq)', 'Excitação', 'Mix', 'Decay (T60)', 'Resonance', 'Octave'],
    whenToUse: 'Fazer qualquer batida ou ruído soar como cordas simpáticas, sinos tubulares ou coros afinados.',
    presetIds: ['m5-sympathetic-strings', 'm5-glass-bells', 'm6-resonant-progression'],
  },
  {
    id: 'diffusionReverb',
    name: 'Spectral Diffusion Reverb',
    category: 'Ressonância & Espaço',
    summary: 'Reverb espectral com duas arquiteturas (Compact / Multi-Layer), largura Mid/Side pura, pré-delay e congelamento.',
    controls: ['Modo', 'Arquitetura', 'Freeze', 'Limpar Reverb', 'Mix', 'Decay (T60)', 'Size', 'Density', 'Diffusion', 'Damping (HF)'],
    whenToUse: 'Cauda ambiental transparente e ampla sem coloração metálica de delays curtos.',
    presetIds: ['m5-spectral-cathedral', 'm5-glass-atmosphere', 'm6-centroid-glass-cathedral'],
  },
  {
    id: 'feedbackMatrix',
    name: 'Spectral Feedback Matrix',
    category: 'Ressonância & Espaço',
    summary: 'Rede de realimentação espectral onde energia migra entre bins por intervalo musical, espelho ou rotação cíclica normalizada no tempo.',
    controls: ['Modo de Matriz', 'Modo Temporal', 'Política de Fase', 'Limpar Matriz', 'Mix', 'Feedback', 'Transfer', 'Interval'],
    whenToUse: 'Ecos que sobem ou descem em oitavas/quintas a cada ciclo de realimentação.',
    presetIds: ['m5-ascending-echoes', 'm5-mirror-cascade', 'm5-harmonic-cathedral'],
  },
]);

export const COMPARISONS_GUIDE = Object.freeze([
  {
    id: 'comp-morph-vocoder',
    title: 'Spectral Morph vs Vocoder / Cross-Synth',
    summary: 'Vocoder impõe apenas a forma do volume das bandas de B sobre o timbre A (fala robótica). Spectral Morph interpola de fato os dois timbres, podendo cruzar envelopes, detalhes finos ou fase.',
  },
  {
    id: 'comp-blur-bloom',
    title: 'Blur & Freeze vs Infinite Bloom',
    summary: 'Blur & Freeze suaviza ou congela o fluxo atual em um quadro contínuo. Infinite Bloom acumula novas notas por cima das antigas com realimentação difusa e decaimento harmônico.',
  },
  {
    id: 'comp-res-reverb',
    title: 'Harmonic Resonator vs Spectral Diffusion Reverb',
    summary: 'Resonator reforça alturas específicas (acordes, escalas, parciais) transformando som em instrumento afinado. Diffusion Reverb espalha a energia uniformemente no espaço sem impor alturas.',
  },
  {
    id: 'comp-reverb-fbm',
    title: 'Spectral Diffusion Reverb vs Spectral Feedback Matrix',
    summary: 'Diffusion Reverb cria um espaço acústico coeso. Feedback Matrix transporta energia de uma frequência para outra (oitavas, quintas, espelhamento) a cada realimentação.',
  },
  {
    id: 'comp-filter-tracer-decimator',
    title: 'Filtro vs Tracer (Top-N) vs Gate & Decimator',
    summary: 'Filtro corta regiões fixas de Hz. Tracer escolhe dinamicamente os N picos mais fortes. Decimator apaga bins silenciosos e quantiza resolução temporal/espectral.',
  },
  {
    id: 'comp-warp-pitch',
    title: 'Stretch & Warp vs Pitch & Freq Shifter',
    summary: 'Pitch Shifter translada todas as frequências juntas. Stretch & Warp ancora um pivô em Hz e dobra ou estica de forma não-linear ao redor dele.',
  },
  {
    id: 'comp-selfreeze-membank',
    title: 'Selective Freeze vs Memory Bank (M1–M8)',
    summary: 'Selective Freeze captura ao vivo apenas o que cumpre critérios (ex: picos ou banda) em buffer interno temporário. Memory Bank armazena até 8 retratos espectrais persistentes e exportáveis.',
  },
  {
    id: 'comp-phase-pan',
    title: 'Phase Mangler vs Spectral Pan',
    summary: 'Phase Mangler perturba fases individuais gerando difusão metálica ou caráter sintético sem mudar o panorama L/R. Spectral Pan posiciona cada banda explicitamente no campo estéreo.',
  },
]);

export const MUSICAL_INTENTS_GUIDE = Object.freeze([
  { intent: 'Criar um pad infinito a partir de notas curtas de guitarra ou piano', moduleIds: ['blur', 'bloom', 'diffusionReverb'], presetId: 'infinite-cathedral' },
  { intent: 'Transformar bateria ou ruído em acordes afinados vivos', moduleIds: ['resonator', 'quantizer'], presetId: 'm5-sympathetic-strings' },
  { intent: 'Dar movimento rítmico sincronizado ao BPM em qualquer parâmetro', moduleIds: ['delay', 'pan', 'morph'], presetId: 'm6-spectral-arpeggiator' },
  { intent: 'Fazer um instrumento falar com as formantes de uma voz (Cross-Synth)', moduleIds: ['vocoder', 'morph'], presetId: 'daft-colono-classic' },
  { intent: 'Extrair apenas os harmônicos principais e apagar ruído de fundo', moduleIds: ['tracer', 'decimator'], presetId: 'additive-ghost' },
  { intent: 'Escutar só o halo residual/fantasma de uma gravação', moduleIds: ['tracer', 'math'], presetId: 'ghost-subtraction' },
  { intent: 'Abrir um áudio mono em campo estéreo amplo por frequência', moduleIds: ['pan', 'diffusionReverb'], presetId: 'stereo-bin-prism' },
  { intent: 'Criar atrasos laser ou dispersivos por faixa de frequência', moduleIds: ['delay'], presetId: 'dispersive-laser-delay' },
  { intent: 'Fundir gradualmente 2 timbres diferentes ao girar um Macro', moduleIds: ['morph'], presetId: 'glass-to-choir' },
  { intent: 'Sequenciar 4 retratos espectrais M1–M4 no compasso da música', moduleIds: ['morph', 'math', 'resonator'], presetId: 'm6-timbre-sequencer' },
  { intent: 'Disparar congelamento espectral toda vez que entrar um ataque forte', moduleIds: ['selectiveFreeze', 'bloom'], presetId: 'm6-flux-driven-bloom' },
  { intent: 'Criar cascatas de ecos subindo uma oitava a cada repetição', moduleIds: ['feedbackMatrix'], presetId: 'm5-ascending-echoes' },
  { intent: 'Deixar um timbre com textura de cristal / vidro brilhante', moduleIds: ['resonator', 'diffusionReverb'], presetId: 'm6-centroid-glass-cathedral' },
  { intent: 'Controlar ao vivo múltiplos efeitos com apenas um fader ou controlador MIDI', moduleIds: ['filter', 'morph', 'diffusionReverb'], presetId: 'm6-breathing-contrast' },
]);

export const MODULATION_TUTORIALS = Object.freeze([
  {
    id: 'mod-tut-transport',
    title: '1. Global Transport & Tap Tempo',
    steps: [
      'A barra superior de Transport define o BPM (20–300), compasso e estado Play/Pause para todos os módulos sincronizados.',
      'Importante: Play/Pause do Transport move LFOs Sync, Sequencers e Delay/Pan Sync, mas NÃO interrompe a entrada de áudio ao vivo (Mic, Oscilador ou Arquivo).',
      'Clique repetidamente em Tap Tempo no pulso desejado para ajustar o BPM intuitivamente em ensaio ou palco.',
    ],
  },
  {
    id: 'mod-tut-lfo',
    title: '2. LFOs 1–4 (Free, Sync e One-Shot)',
    steps: [
      'Abra Modulation Lab → Fontes e ative o LFO 1. O gráfico SVG mostra a forma de onda em tempo real.',
      'Em Sync, o ciclo segue a divisão musical escolhida (ex: 1/4, 1/8d, 2/1). Em divisões muito rápidas, o motor protege o controle respeitando o limite Nyquist por frame STFT e exibe um alerta laranja sem distorcer o BPM.',
      'Em One-Shot, o LFO fica aguardando disparo manual ou Trigger, percorre 1 ciclo completo e para no estado Final (hold ou returnRest).',
    ],
  },
  {
    id: 'mod-tut-env-spectral',
    title: '3. Envelope Followers & Descritores Espectrais',
    steps: [
      'Env 1 e Env 2 seguem amplitude de A, B ou Saída com Attack/Release configuráveis.',
      'As 6 fontes espectrais analisam o espectro já calculado pela STFT (zero FFT extra): Band Low/Mid/High, Spectral Centroid (brilho), Spectral Flux (transientes) e Spectral Flatness (ruído vs tom).',
    ],
  },
  {
    id: 'mod-tut-matrix',
    title: '4. Modulation Matrix (+Mod Direto & Segurança)',
    steps: [
      'Clique em "+Mod" em qualquer controle compatível do Rack ou adicione uma rota na aba Matrix (máximo 32 rotas explícitas).',
      'O valor base do slider no Rack NUNCA se move sozinho: o marcador laranja sobre o trilho mostra o Valor Efetivo aplicado no DSP.',
      'Parâmetros marcados como [Qualificado] atualizam coeficientes em lote de forma transacional; parâmetros estruturais ficam protegidos fora da matriz contínua.',
    ],
  },
  {
    id: 'mod-tut-macros',
    title: '5. Performance Macros 1–4 (Unidades Físicas Reais)',
    steps: [
      'Clique em "Alvos" em qualquer Macro para mapear até 8 parâmetros simultaneamente.',
      'Os campos Mín e Máx convertem diretamente para as unidades reais do destino (Hz, ms, dB, semitons, %), evitando adivinhação.',
    ],
  },
  {
    id: 'mod-tut-sequencers',
    title: '6. Step Sequencers 1–2 & Spectral Memory Sequencer',
    steps: [
      'Nos Step Sequencers 1 e 2, clique e arraste verticalmente nas barras de 16 passos; configure Swing, Glide e Probabilidade.',
      'No Spectral Memory Sequencer, organize os slots M1–M8 em sequência e escolha o modo de transição (crossfade, magnitudeMorph, envelopeMorph, step, hold). Selecione "memSeq" no Morph, Math ou Resonator.',
    ],
  },
  {
    id: 'mod-tut-triggers-midi',
    title: '7. Triggers Musicais & MIDI Learn',
    steps: [
      'Na aba Triggers, conecte eventos (ex: spectralFluxThreshold ou clockDivision) a ações como selectiveFreezeCapture, bloomHold ou memoryCapture.',
      'Slots capturados manualmente por você são protegidos: Triggers só sobrescrevem um slot pessoal se você marcar explicitamente "Permitir sobrescrever slot pessoal".',
      'Na aba MIDI, clique em Conectar MIDI quando o navegador suportar Web MIDI, arme "MIDI Learn" para um alvo e mova o knob físico. Sem hardware ou em modo headless, o painel exibe aviso seguro sem erros.',
    ],
  },
]);

export const SOUND_RECIPES = Object.freeze([
  {
    id: 'recipe-arpeggiator',
    title: 'Receita 1 — Arpejador Espectral Sincronizado ao BPM',
    presetId: 'm6-spectral-arpeggiator',
    description: 'Step Sequencer modulando a posição de Morph entre memórias harmônicas com Delay rítmico em 1/8 pontuado.',
    tips: 'Altere o BPM na barra superior ou desenhe novos degraus em Modulation Lab → Sequencers → SEQ 1.',
  },
  {
    id: 'recipe-living-formants',
    title: 'Receita 2 — Formantes Vivas sobre Síntese Interna',
    presetId: 'living-formants',
    description: 'Cruza espectro A com memória vocálica usando Spectral Morph por envelope.',
    tips: 'Mova a posição Morph manualmente ou ligue LFO 1 lento em "morph.morph" pelo botão +Mod.',
  },
  {
    id: 'recipe-sympathetic',
    title: 'Receita 3 — Cordas Simpáticas & Catedral Espacial',
    presetId: 'm5-sympathetic-strings',
    description: 'Harmonic Resonator afina impulsos em uma escala ou acorde enquanto Diffusion Reverb abre a cauda.',
    tips: 'Altere Nota Fundamental (Root) e Acorde no card Resonator; experimente FFT 2048.',
  },
  {
    id: 'recipe-flux-bloom',
    title: 'Receita 4 — Florescimento por Ataques (Flux → Infinite Bloom)',
    presetId: 'm6-flux-driven-bloom',
    description: 'Cada transiente forte dispara captura e expansão harmônica controlada pelo Trigger Engine e Envelope Follower.',
    tips: 'Ajuste o Threshold de Flux na aba Triggers conforme a dinâmica da sua guitarra, voz ou arquivo.',
  },
]);

export const MEMORY_BANK_GUIDE = Object.freeze({
  overview: 'O Spectral Memory Bank possui 8 slots independentes (M1 a M8). Cada slot guarda um retrato espectral estacionário (magnitude e fase opcional L/R) utilizável em Math, Morph, Resonator e Memory Sequencer.',
  capturePoints: 'Você pode capturar da Entrada Principal A, Sidechain B ou Saída processada (Output) no modo instantâneo, média de magnitude, média de potência ou peak hold.',
  personalProtection: 'Slots capturados ou importados por você são marcados como pessoais. Ao carregar um Factory Preset que usa Factory Memory Assets, apenas slots vazios ou já de fábrica são substituídos; seus slots pessoais são sempre preservados.',
});
