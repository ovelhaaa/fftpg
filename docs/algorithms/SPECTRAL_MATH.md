# Spectral Math (`id: 'math'`)

**Arquivo:** `src/dsp/modules/math.js`  
**Categoria:** `spectral-algebra`  
**Dependência de Sidechain B:** Sim (compartilhado, somente leitura, 1 FFT/frame)  
**Complexidade:** `O(K)` por frame, onde `K = fftSize / 2 + 1`

## 1. Motivação Musical

Diferentemente de um mixer linear no domínio temporal, **Spectral Math** permite combinar, mascarar, subtrair, cruzar e excluir dois sinais bin a bin no domínio espectral (A stereo L/R + B sidechain mono). Exemplos musicais incluem:

- Usar uma voz ou sintetizador em B como máscara espectral dinâmica sobre uma guitarra/pad em A (`multiply`).
- Abrir espaços complementares removendo regiões ocupadas por B (`subtract`, `inverseMask`).
- Extrair apenas componentes harmônicos compartilhados (`min`, `geometricMean`).
- Realçar exclusões entre dois acordes (`difference`, `xor`).
- Produzir texturas metálicas e aneladas no domínio complexo (`complexMultiply`, `complexConjMultiply`).

## 2. Formulação Matemática

Seja $A_c[k] \ge 0$ a magnitude do canal $c \in \{L, R\}$ no bin $k$, $\phi_{A,c}[k]$ sua fase, $B[k] \ge 0$ a magnitude do sidechain B (somente leitura) e $\phi_B[k]$ sua fase.

### 2.1. Operações no Domínio de Magnitude (10 modos)

| Modo | Formulação $T[k]$ | Normalização Recomendada |
|---|---|---|
| `add` | $A[k] + B_{\text{eff}}[k]$ | `energyMatch`, `peakMatch`, `raw` |
| `subtract` | $\max(0,\; A[k] - B_{\text{eff}}[k])$ | `energyMatch`, `peakMatch` |
| `difference` | $|A[k] - B_{\text{eff}}[k]|$ | `energyMatch`, `peakMatch` |
| `multiply` | $A[k] \cdot B_{\text{mask}}[k]$ | `mask01`, `envelopeNorm` |
| `divide` | $A[k] \cdot \min\left(G_{\max},\; \frac{1}{\sqrt{B_{\text{mask}}[k]^2 + \epsilon^2}}\right)$ | `mask01`, `envelopeNorm` |
| `min` | $\min(A[k],\; B_{\text{eff}}[k])$ | `energyMatch`, `peakMatch` |
| `max` | $\max(A[k],\; B_{\text{eff}}[k])$ | `energyMatch`, `peakMatch` |
| `geometricMean` | $\sqrt{\max(0,\; A[k] \cdot B_{\text{eff}}[k])}$ | `energyMatch`, `peakMatch` |
| `xor` | $|A[k] - B_{\text{eff}}[k]| \cdot \left(1 - \frac{2 A[k] B_{\text{eff}}[k]}{A[k]^2 + B_{\text{eff}}[k]^2 + \varepsilon^2}\right)$ | `energyMatch`, `peakMatch` |
| `inverseMask` | $A[k] \cdot (1 - B_{\text{mask}}[k])$ | `mask01`, `envelopeNorm` |

Intensidade (`amount` $\in [0, 1]$) modulada pela máscara de frequência $W_{\text{freq}}[k] \in [0, 1]$:
$$\alpha[k] = \text{amount} \cdot W_{\text{freq}}[k], \qquad M_{\text{out}}[k] = (1 - \alpha[k])\,A[k] + \alpha[k]\,T[k]$$

### 2.2. Operações no Domínio Complexo (4 modos)

Sejam $Z_A[k] = A[k]e^{j\phi_A[k]}$ e $Z_B[k] = B_{\text{eff}}[k]e^{j\phi_B[k]}$:

- `complexAdd`: $Z_T[k] = Z_A[k] + Z_B[k]$
- `complexSubtract`: $Z_T[k] = Z_A[k] - Z_B[k]$
- `complexMultiply`: $|Z_T[k]| = A[k]\,B_{\text{mask}}[k]$, $\angle Z_T[k] = \text{wrap}(\phi_A[k] + \phi_B[k])$
- `complexConjMultiply`: $|Z_T[k]| = A[k]\,B_{\text{mask}}[k]$, $\angle Z_T[k] = \text{wrap}(\phi_A[k] - \phi_B[k])$

A interpolação de `amount` nos modos complexos ocorre diretamente no plano complexo:
$$Z_{\text{out}}[k] = (1 - \alpha[k])\,Z_A[k] + \alpha[k]\,Z_T[k]$$

DC ($k=0$) e Nyquist ($k=K-1$) têm suas fases projetadas no eixo real ($\{0, \pi\}$), preservando reconstrução real sem artefatos imaginários.

## 3. Normalização de B e Compensação de Saída

- `raw`: escala direta $g_B \cdot B[k]$ (ou normalizado pela escala de referência FFT em operações de máscara).
- `peakMatch`: alinha $\max_k B[k]$ ao pico estéreo de A (limitado por `maxGain`, nunca amplifica silêncio).
- `energyMatch`: alinha energia espectral unilateral de Parseval (DC=1, Nyquist=1, bins internos=2).
- `envelopeNorm`: normaliza B em relação ao seu próprio envelope logarítmico suavizado (`24` bandas).
- `mask01`: produz máscara $B_{\text{mask}}[k] \in [0, 1]$ invariante à escala absoluta da FFT.
- `outputComp` (opcional): compensação estéreo-linkada de energia na saída, limitada por `maxGain` e inativa em silêncio.

## 4. Políticas de Fase

- `phaseA`: preserva a fase original de A.
- `phaseB`: adota $\phi_B[k]$ quando $B[k] > \text{floor}_{\text{abs}}$.
- `phaseBlend`: interpolação angular circular pelo menor arco em torno de $\pm\pi$ (`wrapPhase(pB - pA)`).
- `complex`: fase resultante da álgebra complexa (obrigatória nos modos complexos).

> Nota: `phaseBlend` e `phaseB` podem introduzir artefatos de dispersão temporal ou timbre experimental em sinais com fases incoerentes.

## 5. Parâmetros

`bypass`, `operation`, `amount` (suavizado 18 ms), `bGain` (suavizado 18 ms), `normalization`, `phaseMode`, `floor` (`0.001..0.5`), `maxGain` (`1..16`), `response` (`0..0.5 s`), `freqMin` (`20..20000 Hz`), `freqMax` (`20..20000 Hz`), `outputComp`.

## 6. Estado, Memória e Lifecycle

- **Persistent:** `smoothedEnvB[K]` (`Float32Array`), escalares suavizados (`smoothedAmount`, `smoothedBGain`, `smoothedScaleB`, `smoothedOutComp`).
- **Scratch (reutilizável):** `bScaled[K]`, `bMask[K]`, `bEnvRaw[K]`, `bandScratchA/B[64]`, `complexPair[2]`.
- **Coefficients:** `freqMask[K]`, `envTable` (`binPos[K]`, `binToBand[K]`, `bandCounts[64]`).
- **Ausência de Sidechain B:** quando `!frame.sidechain.connected || !frame.sidechain.valid`, executa passthrough seguro de A. Quando B está conectado e silencioso, aplica a semântica matemática exata do modo selecionado.

## 7. Complexidade e Portabilidade C/C++ (CMSIS-DSP)

- **Complexidade:** `O(K)` (2 a 3 passagens lineares pelos bins). Transcendentais: `sqrt`, `cos`, `sin`, `atan2`, `hypot` apenas nos modos complexos ou `phaseBlend`.
- **Portabilidade:** zero alocações no hot path, zero dependências de DOM/Web Audio; mapeia diretamente para `arm_mult_f32`, `arm_add_f32`, `arm_sub_f32`, `arm_cmplx_mult_cmplx_f32` e `arm_sqrt_f32`.
- **Preparação para Spectral Memory Bank:** `processMath` lê exclusivamente `frame.sidechain.{mag, phase, connected, valid, silent}`, permitindo substituir a origem física de B por um slot de memória espectral sem alterar a lógica do módulo.
