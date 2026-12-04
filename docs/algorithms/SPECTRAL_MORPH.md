# Spectral Morph (`id: 'morph'`)

**Arquivo:** `src/dsp/modules/morph.js`  
**Categoria:** `spectral-morphing`  
**Dependência de Sidechain B:** Sim (compartilhado, somente leitura, 1 FFT/frame)  
**Complexidade:** `O(K)` por frame (sem FFTs cepstrais adicionais)

## 1. Motivação Musical

**Spectral Morph** transforma gradualmente características espectrais de A em B, possibilitando hibridização tímbrica, transferência de formantes/envelopes e interpolação entre estados harmônicos distintos, indo além da mistura linear convencional.

## 2. Modos e Formulação Matemática

Seja $m[k] = \text{morph} \cdot W_{\text{freq}}[k] \in [0, 1]$, onde $W_{\text{freq}}[k]$ é a máscara suave de faixa de frequência.

1. **Linear Magnitude (`linear`):**
   $$M_{\text{out}}[k] = (1 - m[k])\,A[k] + m[k]\,B_{\text{eff}}[k]$$
2. **Logarithmic Magnitude (`log`):**
   $$M_{\text{out}}[k] = \exp\Big((1 - m[k])\ln\max(A[k],\epsilon) + m[k]\ln\max(B_{\text{eff}}[k],\epsilon)\Big)$$
   Com tratamento explícito dos endpoints ($m=0 \Rightarrow A$, $m=1 \Rightarrow B_{\text{eff}}$) e supressão do piso $\epsilon$ quando ambos os bins estão silenciosos (zero ruído artificial).
3. **Power Morph (`power`):**
   $$M_{\text{out}}[k] = \sqrt{(1 - m[k])\,A[k]^2 + m[k]\,B_{\text{eff}}[k]^2}$$
4. **Complex Morph (`complex`):**
   $$Z_{\text{out}}[k] = (1 - m[k])\,Z_A[k] + m[k]\,Z_B[k]$$
   Referência espectral equivalente à mistura linear temporal dos sinais analisados (cancelamentos de fase são legítimos).
5. **Envelope Morph (`envelope`):**
   Decompõe $A[k] = E_A[k]\,R_A[k]$ e $B_{\text{eff}}[k] = E_B[k]\,R_B[k]$ usando envelope RMS em bandas logarítmicas (`8..48` bandas) com suavização binomial (`0..6` passes) e suavização temporal (`response`):
   $$E_{\text{out}}[k] = (1 - m[k])\,E_A[k] + m[k]\,E_B[k], \qquad M_{\text{out}}[k] = \min\Big(G_{\max}\max(A[k], E_B[k]),\; E_{\text{out}}[k]\,R_A[k]\Big)$$
   Transfere o contorno tímbrico/formantes de B preservando a estrutura espectral fina de A.
6. **Detail Morph (`detail`):**
   Preserva o envelope de A e interpola os residuais regularizados $R_A[k], R_B[k] \in [0, G_{\max}]$:
   $$R_{\text{out}}[k] = (1 - m[k])\,R_A[k] + m[k]\,R_B[k], \qquad M_{\text{out}}[k] = E_A[k] \cdot \min(G_{\max}, R_{\text{out}}[k])$$
   Bins onde $E_A[k] \le \epsilon$ permanecem silenciosos.

## 3. Semântica dos Endpoints

- **Morph = 0:** identidade exata de A (retorno imediato), independentemente de normalização ou política de fase.
- **Morph = 1:** `linear`/`log`/`power` $\rightarrow B_{\text{eff}}$; `complex` $\rightarrow Z_B$; `envelope` $\rightarrow E_B \cdot R_A$; `detail` $\rightarrow E_A \cdot R_B$.
- Como B é mono, morph completo (`morph = 1`) em modos que convergem integralmente para B produz saída efetivamente mono por definição, sem perda estéreo involuntária.

## 4. Políticas de Fase

- `phaseA`: mantém fase de A.
- `phaseB`: adota fase de B quando $B_{\text{eff}}[k] > \epsilon$.
- `circularBlend`: interpolação angular pelo menor arco via `wrapPhase(pB - pA)`.
- `energyWeighted` (experimental): soma vetorial de fasores unitários ponderados por $(1-m)A[k]$ e $m B_{\text{eff}}[k]$:
  $$z[k] = (1-m)A[k]e^{j\phi_A[k]} + m B_{\text{eff}}[k]e^{j\phi_B[k]}, \qquad \phi_{\text{out}}[k] = \operatorname{atan2}(\Im z, \Re z)$$
  Evita que a fase indefinida de uma fonte silenciosa domine o resultado.
- `complex`: utilizado pelo modo `complex`.

## 5. Estado, Memória e Portabilidade C/C++

- **Persistent:** `envAL[K]`, `envAR[K]`, `envB[K]` (`Float32Array`), escalares suavizados.
- **Scratch (reutilizável):** `bScaled[K]`, `envRaw[K]`, `resA[K]`, `resB[K]`, `bandScratchA/B[64]`, `complexPair[2]`.
- **Coefficients:** `freqMask[K]`, `envTable` (`binPos[K]`, `binToBand[K]`, `bandCounts[64]`).
- **Complexidade:** `O(K)` com zero FFTs adicionais. Transcendentais: `log`/`exp` apenas em `log`, `sqrt` em `power`/envelopes, `cos`/`sin`/`atan2` apenas em `complex`/`energyWeighted`.
- **Limitações:** não implementa tracking de parciais nem preservação garantida de pitch sob envelopes extremos; preparado para fontes futuras do **Spectral Memory Bank** via contrato `frame.sidechain`.
