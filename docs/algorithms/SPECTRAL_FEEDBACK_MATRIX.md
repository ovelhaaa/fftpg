# Spectral Feedback Matrix (`feedbackMatrix`)

## 1. Musical Objective

The **Spectral Feedback Matrix** (`src/dsp/modules/feedback-matrix.js`) enables controlled regenerative energy transfer across frequency regions over time—allowing bass energy to cascade into upper harmonics, highs to fold into subharmonics, bands to orbit cyclically, or spectra to mirror across a center frequency.

## 2. Sparse Structured Representation

A dense $K \times K$ matrix at FFT 2048 ($K = 1025$) would require $> 4.2\text{ MiB}$ of coefficients alone and $O(K^2)$ MACs per frame. Instead, `feedbackMatrix` uses a **sparse 2-tap fractional physical-frequency routing table**:

- Memory: $2 K$ `Int32` indices (`dstLo`, `dstHi`) + $2 K$ `Float32` weights (`dstWLo`, `dstWHi`) = $16 K$ bytes ($16.4\text{ KiB}$ at FFT 2048).
- Complexity: $O(K)$ per channel per frame (2 sparse scatter writes per active bin).

## 3. Mathematical Formulation & Stability Guarantee

Let $E_c[m] \in \mathbb{R}_{\ge 0}^K$ be the per-bin spectral energy state for channel $c$ at frame $m$, with unilateral Parseval weights $w = [1, 2, \dots, 2, 1]$.

$$E_c[m+1] = \mathcal{C}\!\left(\mathcal{D}_{\text{diff}}\!\left(R \cdot (D \cdot E_c[m])\right) + G \cdot |X_c[m]|^2\right)$$

where:
1. **Retention $D$:** $D[k] = \text{feedback}^2 \cdot \text{binDamp}[k]$, with $\text{feedback} \le 0.96$ (`FEEDBACK_MATRIX_MAX_FEEDBACK`) and $\text{binDamp}[k] \in (0.55, 1.0]$. Hence $\max_k D[k] \le 0.9216 < 1$.
2. **Routing $R$:** For every interior source bin $k \in [1, K-2]$, fraction $(1 - t)$ stays at $k$ and fraction $t$ scatters to `dstLo[k]` and `dstHi[k]` with weights $(1 - \text{frac}, \text{frac})$. Out-of-band destinations ($< 1$ or $> K-2$) dissipate cleanly.
   - Weighted column sum: $\sum_d w[d] R[d, k] \le w[k]$ for all $k$ $\implies \|R\|_{1,w} \le 1$.
   - Optional Memory Slot mask multiplies $t$ by $m[k] \in [0, 1]$, strictly preserving $\|R\|_{1,w} \le 1$.
3. **Diffusion $\mathcal{D}_{\text{diff}}$:** Exact unilateral-energy-conserving stencil (`diffuseScalarConservative`), preserving $\sum_k w[k] E[k]$.
4. **Double-buffered 1-frame separation:** Strictly reads `stateEnergy` and writes `nextEnergy` scratch, ensuring complete order independence and zero instantaneous algebraic loops.
5. **Ceiling $\mathcal{C}$:** Per-bin soft saturation + stereo-linked unilateral energy ceiling (`maxEnergy`), guaranteeing boundedness independent of the master limiter.

## 4. Routing Operators (7 Modes)

| Mode | Physical Frequency Mapping $f_{\text{dst}}(f_s)$ | Musical Character |
|---|---|---|
| `upward` | $f_s \cdot 2^{|\text{interval}|/12}$ | Shimmering ascending spectral trails |
| `downward` | $f_s / 2^{|\text{interval}|/12}$ | Subharmonic ghostly apparitions |
| `octaveCascade` | $2 f_s$ (or $0.5 f_s$ if interval $< 0$) | Clean multi-octave cascades |
| `harmonicCascade` | $f_s \cdot 2^{\text{interval}/12}$ (default fifth/octave) | Harmonic overtone ladders |
| `mirror` | $f_{\text{center}}^2 / f_s$ | Log-frequency reflection around `center` Hz |
| `cyclic` | 16-band log-frequency cyclic permutation | Orbiting spectral energy across bands |
| `diffuse` | Identity + strong conservative diffusion | Neighboring spectral smearing |

## 5. Phase Policies

- **`propagate` (default):** Each destination bin advances at its own physical center frequency $\omega_k$, blending smoothly toward incoming excitation phase. Prevents pitch distortion or cancellation on frequency-shifted energy.
- **`preserve`:** Locks wet phase to incoming live bin phase.
- **`diffuse`:** Adds synchronized bounded PRNG phase diffusion (preserving mono centering).

## 6. Resource Accounting & C/C++ Portability

At FFT 2048 ($K = 1025$):
- **Persistent:** $4 K \times 4 = 16{,}400\text{ B}$ (`stateEnergy`, `statePhase` L/R).
- **Coefficients:** $5 K \times 4 = 20{,}500\text{ B}$ (`dstLo`, `dstHi`, `dstWLo`, `dstWHi`, `binDamp`).
- **Scratch (reusable):** $4 K \times 4 + 8 = 16{,}408\text{ B}$.
- **CMSIS-DSP export:** Fixed sparse scatter loop with zero divisions in the hot path; routing table can reside in Flash (`const`) for fixed-mode presets.
