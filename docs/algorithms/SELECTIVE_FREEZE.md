# FFTPG — Selective Freeze Algorithm

Implementação: [selective-freeze.js](file:///c:/progs/fftpg/src/dsp/modules/selective-freeze.js)

## 1. Objetivo Musical

O **Selective Freeze** congela seletivamente subconjuntos do espectro — bandas de frequência, picos harmônicos, fundo/textura ou seu inverso — mantendo o restante do sinal ao vivo, com evolução de fase coerente (sem batimentos metálicos artificiais) ou difusa controlada.

## 2. Seleção Seletiva de Bins ($m[k] \in [0, 1]$)

Em cada frame, calcula-se uma máscara contínua suavizada $m[k] \in [0, 1]$ (com largura de transição controlada por `slope` e suavização temporal anti-zíper) indicando quanto do bin $k$ utiliza o espectro congelado $F[k]$ versus o espectro ao vivo $A[k]$:

1. **`full`**: $m[k] = 1$ para todos os bins.
2. **`band`**: janela suave em frequência $[f_{\min}, f_{\max}]$ (Hz) com transição cossenoidal nas bordas conforme `slope`.
3. **`peak`**: compara $|A[k]|$ contra o envelope local suavizado $E[k]$:
   $$r[k] = \frac{|A[k]|}{E[k] + \varepsilon}, \qquad m[k] = \text{smoothstep}(\theta, \theta + \Delta, r[k])$$
   Congela parciais tonais/picos proeminentes enquanto transientes e ruído permanecem ao vivo.
4. **`texture`**: complemento suave de `peak` ($1 - m_{\text{peak}}[k]$), congelando o leito espectral/ruído enquanto picos melódicos continuam móveis.
5. **`inverse`**: inverte a seleção de banda ($1 - m_{\text{band}}[k]$), congelando graves e agudos enquanto o registro médio permanece ao vivo.

## 3. Evolução de Magnitude e Decaimento

Quando `hold = true` e o snapshot está capturado:
- A magnitude congelada $F_c[k]$ pode permanecer estática (`decay = 0`) ou decair exponencialmente por frame:
  $$F_c[k] \leftarrow F_c[k] \cdot \exp\left(-\frac{H}{f_s \cdot \tau_{\text{decay}}}\right)$$
  com proteção de piso para evitar denormais.
- Quando `captureMode` é disparado (`triggerCapture()`) ou `source` aponta para um slot do **Spectral Memory Bank** (`M1..M8`), o módulo atualiza sua referência de forma contínua (crossfade suave via `amount` e suavização de máscara).

## 4. Políticas de Fase (`phaseMode`)

### 4.1 `live`
Mantém a fase instantânea do sinal de entrada A ($\phi_{\text{out}}[k] = \phi_A[k]$). Útil para sobrepor a amplitude congelada sobre a articulação temporal ao vivo.

### 4.2 `coherent` (Phase Vocoder Instantaneous Frequency Tracking)
Para evitar artefatos de frame-rate ("buzz" na frequência de hop $f_s / H$) em componentes off-bin, o momento da captura registra o avanço de fase por hop de cada bin a partir de dois frames consecutivos:

$$\Delta\phi_{\text{nom}}[k] = \frac{2\pi k H}{N}$$
$$\Delta\phi_{\text{inst}}[k] = \Delta\phi_{\text{nom}}[k] + \text{wrap}\big(\phi_{t}[k] - \phi_{t-1}[k] - \Delta\phi_{\text{nom}}[k]\big)$$

Nos frames congelados subsequentes, a fase sintetizada avança continuamente:
$$\phi_{\text{syn}}[k] \leftarrow \text{wrap}\big(\phi_{\text{syn}}[k] + \Delta\phi_{\text{inst}}[k]\big)$$

Os bins DC ($k = 0$) e Nyquist ($k = N/2$) têm fase travada em $0$ ou $\pi$ para garantir saída puramente real.

### 4.3 `diffuse`
Adiciona deriva angular determinística controlada por `diffusion` usando um PRNG Xorshift32 sincronizado entre L e R (ou com abertura estéreo controlada), transformando o freeze em uma nuvem espacial suave sem repetição periódica.

## 5. Combinador Final e Estabilidade

Para cada canal $c \in \{L, R\}$ e bin $k$:
$$w[k] = \text{amount} \cdot m[k]$$
$$|Y_c[k]| = (1 - w[k]) \cdot |A_c[k]| + w[k] \cdot F_c[k]$$
$$\phi_{Y,c}[k] = \text{interpCircular}\big(\phi_{A,c}[k], \phi_{\text{target},c}[k], w[k]\big)$$

Quando `amount = 0`, $w[k] = 0$ e a saída é exatamente idêntica a $A$ (magnitude e fase). Todos os buffers são pré-alocados e zerados em `reset()` / `onBypassTransition()`.
