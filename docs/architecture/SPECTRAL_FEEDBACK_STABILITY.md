# Spectral Feedback Stability & Energy Accounting Architecture

## 1. Canonical Mathematical Conventions (M5 Part E)

All M5 modules (`resonator`, `diffusionReverb`, `feedbackMatrix`) and hardened M4 modules (`bloom`, `selectiveFreeze`) adhere to unified conventions:

| Quantity | Symbol / Definition | Units |
|---|---|---|
| Real-signal FFT bins | $K = N/2 + 1$, $k \in \{0, \dots, K-1\}$ | index |
| Bin center frequency | $f_k = k \cdot f_s / N$ | Hz |
| Bin phase advance per hop | $\omega_k = 2\pi k H / N$ | rad/hop |
| Unilateral Parseval weights | $w_0 = 1,\; w_{1 \dots K-2} = 2,\; w_{K-1} = 1$ | dimensionless |
| Unilateral spectral energy | $E = \sum_{k=0}^{K-1} w_k |Z_k|^2$ | $\text{mag}^2$ |
| T60 amplitude decay per hop | $\rho = \exp(-\ln(1000) H / (f_s T_{60}))$ | ratio/hop |
| T60 energy decay per hop | $\rho^2 = \exp(-2\ln(1000) H / (f_s T_{60}))$ | ratio/hop |
| Coherent amplitude reference | $A_{\text{ref}} = \frac{1}{2} N \cdot \text{CG}$ | STFT mag |

## 2. Stability Proofs by Module

### 2.1 Conservative Unilateral Spectral Diffusion (`src/dsp/core/spectral-diffusion.js`)

For $d \in [0, 1]$:
- $E'[0] = (1 - d) E[0] + d E[1]$
- $E'[k] = (1 - d) E[k] + \frac{d}{2}(E[k-1] + E[k+1])$ for $1 \le k \le K-2$
- $E'[K-1] = (1 - d) E[K-1] + d E[K-2]$

**Theorem:** $\sum_{k=0}^{K-1} w_k E'[k] = \sum_{k=0}^{K-1} w_k E[k]$ identically, and constant spectra $E[k] = C$ are exact fixed points. For complex spectra, convexity of $|z|^2$ guarantees $\sum_k w_k |Z'_k|^2 \le \sum_k w_k |Z_k|^2$ ($\|D_{\text{complex}}\|_2 \le 1$).

### 2.2 Spectral Diffusion Reverb FDN

Each frame applies:
1. Per-layer decay $\rho_l[k] \in (0, 1)$ (or $1.0$ in `freeze` with zero input injection).
2. Unitary $4 \times 4$ mixing $U(\theta) = \cos\theta I + j\sin\theta H_4$ with $\|U(\theta)\|_2 = 1$ (and convex $M(d) = (1-d)I + d H_4$ with $\|M(d)\|_2 = 1$ at real endpoints DC/Nyquist).
3. Non-expansive complex diffusion $\|D_{\text{complex}}\|_2 \le 1$.

Therefore, the open-loop feedback operator $A = D_{\text{complex}} \cdot U(\theta) \cdot \text{diag}(\rho_l)$ satisfies $\|A\|_2 \le \max_{l,k} \rho_l[k] < 1$ whenever `freeze = false`, proving asymptotic decay to zero under silence and BIBO stability under bounded input.

### 2.3 Spectral Feedback Matrix

1. Weighted routing column sum $\sum_d w_d R[d, s] \le w_s \implies \|R\|_{1,w} \le 1$.
2. Retention $D[k] \le 0.96^2 = 0.9216 < 1$.
3. Conservative diffusion preserves unilateral energy.
4. Steady-state energy under bounded excitation $E_{\text{in}}$ satisfies $E[\infty] \le \frac{E_{\text{in}}}{1 - 0.9216}$, further bounded by explicit per-bin and stereo-linked `maxEnergy` ceilings.

### 2.4 Harmonic Resonator

Each isolated mode satisfies $|z_i[m]| \le \rho_i |z_i[m-1]| + |u_i[m]|$ with $\rho_i < 1$, plus smooth per-mode saturation and global `limitStereoComplexEnergy`.

## 3. Master-Limiter-Independent Qualification

Every regenerative module (Bloom, Resonator, Diffusion Reverb, Feedback Matrix) enforces its own internal energy ceiling so stability never depends on the master output soft-clipper. All prolonged stability tests (5 minutes / 300 seconds at 48 kHz) execute with `masterLimiterEnabled: false`.
