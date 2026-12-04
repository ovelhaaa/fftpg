# Spectral Contrast (`id: 'contrast'`)

**Arquivo:** `src/dsp/modules/contrast.js`  
**Categoria:** `spectral-dynamics`  
**Dependência de Sidechain B:** Não (`usesSidechain: false`)  
**Complexidade:** `O(K)` por frame (referência local bidirecional sem $O(K \times \text{radius})$)

## 1. Motivação Musical

**Spectral Contrast** exagera ou comprime a distância relativa entre picos e vales do espectro em torno de um envelope espectral local $E[k]$, sem depender de sidechain. Permite realçar harmônicos, dessaturar espectros, revelar detalhes discretos ou escavar vales entre parciais.

## 2. Referência Espectral Local $O(K)$

Para manter consistência perceptual entre tamanhos de FFT (512 a 4096) e sample rates (44,1 a 96 kHz), a largura `width` é especificada em **oitavas** (`0.1..2.0 oct`). Na etapa `updateParameters`, pré-calcula-se o coeficiente exponencial por bin:
$$r[k] = \max\left(1.5,\; \frac{f_k (2^{w/2} - 1)}{\Delta f}\right), \qquad \alpha[k] = \exp(-1 / r[k])$$

Em tempo de processamento, uma suavização exponencial bidirecional de fase zero em frequência calcula $E[k] = \frac{1}{2}(E_{\text{fwd}}[k] + E_{\text{bwd}}[k])$ em $O(K)$ com zero alocações, opcionalmente suavizada no tempo via `response`.

## 3. Modos e Formulação Matemática

Seja $R[k] = \frac{A[k]}{\max(E[k], \epsilon_{\text{abs}})}$ a razão relativa ao envelope local e $c = \text{contrast} \in [0.1, 4.0]$:

| Modo | Formulação $T[k]$ | Comportamento Musical |
|---|---|---|
| `enhancePeaks` | $A[k] \cdot \min(G_{\max},\; R[k]^{\max(1,c)-1})$ | Expande picos harmônicos e aprofunda vales |
| `flatten` | $A[k] + \frac{A[k]}{A[k]+\epsilon}\big(\min(G_{\max}A[k], E[k]R[k]^{1/\max(1,c)}) - A[k]\big)$ | Comprime contraste aproximando bins do envelope local |
| `excavate` | $A[k]$ se $R \ge \theta$; $A[k]\,(R/\theta)^c$ caso contrário | Escava vales abaixo do limiar relativo $\theta$ |
| `revealDetails` | $A[k]\big(1 + \frac{A^2}{A^2+\epsilon^2}(\min(G_{\max}, (\theta/\max(R,\epsilon_r))^{0.5c}) - 1)\big)$ se $R < \theta$ | Eleva detalhes sutis com gate quadrático contra piso de ruído |
| `peakIsolation` | $A[k] \cdot \frac{\max(0, R-\theta)^c}{\max(0, R-\theta)^c + 0.5^c}$ | Extração suave e contínua (distinta do Top-N discreto do Tracer) |
| `spectralNegative` *(Exp.)* | $E[k] \cdot \min\big(G_{\max},\; (R + \epsilon_r)^{-0.5c}\big) \cdot \frac{E^2}{E^2+\epsilon^2}$ | Inversão regularizada de picos/vales em torno de $E[k]$ |

A saída aplica interpolação por `amount` modulada pela máscara de faixa de frequência $W_{\text{freq}}[k]$ e proteção radial C1.

## 4. Processamento Estéreo

- **Linked (`linked`):** calcula $M_{\text{link}}[k] = \sqrt{\frac{1}{2}(A_L[k]^2 + A_R[k]^2)}$, extrai uma única referência $E[k]$ e aplica o mesmo ganho $G[k]$ em L e R — preservando centro mono exato e eliminando deslocamentos involuntários de imagem estéreo.
- **Independent (`independent`):** calcula $E_L[k]$ e $E_R[k]$ separadamente para maior abertura experimental.

## 5. Estado, Memória e Portabilidade C/C++

- **Persistent:** `refL[K]`, `refR[K]` (`Float32Array`), escalares suavizados (`smoothedAmount`, `smoothedContrast`, `smoothedOutComp`).
- **Scratch (reutilizável):** `linkedMag[K]`, `refRaw[K]`, `fwdScratch[K]`, `gainBuf[K]`.
- **Coefficients:** `smoothAlpha[K]`, `freqMask[K]`.
- **Complexidade:** `O(K)`. Transcendentais: `pow` por bin (otimizável futuramente em C/C++ via `exp2f(gamma * log2f(r))` ou tabela LUT quando `contrast` for fixo) e `sqrt` em `linked`.
- **Limitações:** `spectralNegative` é explicitamente marcado como experimental e pode soar metálico/incomum em fontes percussivas ou ruidosas.
