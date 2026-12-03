# Spectral Diffusion Reverb (`diffusionReverb`)

## 1. Musical Objective

The **Spectral Diffusion Reverb** (`src/dsp/modules/diffusion-reverb.js`) creates diffuse, temporally evolving reverberant spaces directly in the STFT domain—without running an extra time-domain reverb after IFFT and without duplicating Infinite Bloom's peak/envelope accumulation.

## 2. Architecture

Both candidate architectures are supported inside one unified pre-allocated core:

1. **Multi-Layer FDN (`architecture: 'multiLayer'`, default):** 4 coupled complex spectral delay layers with coprime frame delays $[2, 3, 5, 7]$ scaled by `size` (plus a 16-frame pre-delay ring).
2. **Compact (`architecture: 'compact'`):** Uses 1-frame delay per layer ($O(K)$ state, 65.6 KiB for 4 stereo complex layers at FFT 2048), ideal for low-memory embedded targets.

### Signal Flow per STFT Frame

```text
Input Polar → Cartesian → Pre-Delay Ring
  → Read 4 Delayed Layers → Delay-Compensated T60 Decay & Phase Dispersion
  → Unitary 4×4 Hadamard Mixing U(θ)
  → Inject Pre-Delayed Input (±0.5 per layer)
  → Order-Independent Non-Expansive Spectral Diffusion (||D||₂ ≤ 1)
  → Write to Ring Slice → Global Energy Bound
  → Attack Tail Smoothing → Orthogonal Stereo Width → Wet/Dry Polar Blend
```

## 3. Mathematical Formulation & Stability

### 3.1 Exact Unitary Layer Mixing

Let $H_4$ be the normalized $4\times 4$ Hadamard matrix ($H_4^T = H_4$, $H_4^2 = I$). Controlled by `density` $\in [0, 1]$ with $\theta = \frac{\pi}{2} \cdot \text{density}$:

- **Interior complex bins ($1 \le k \le K-2$):**
  $$U(\theta) = \cos(\theta) I + j \sin(\theta) H_4$$
  Because $U(\theta)^H U(\theta) = (\cos^2\theta + \sin^2\theta) I = I$, $\|U(\theta)\|_2 = 1$ **identically** for every `density` $\in [0, 1]$.
- **Purely real endpoints (DC $k=0$, Nyquist $k=K-1$):**
  $$M(d) = (1 - d) I + d H_4$$
  Eigenvalues are $\{1, 1 - 2d\}$, so $\|M(d)\|_2 = 1$ with zero amplification.

### 3.2 Delay-Compensated Frequency-Dependent T60

Each layer $l$ with integer frame delay $d_l$ applies:

$$\rho_{l}[k] = \left(\rho_{\text{hop}}[k]\right)^{d_l}, \quad \rho_{\text{hop}}[k] = \exp\!\left(-\frac{\ln(1000) H}{f_s \cdot T_{60}(f_k)}\right)$$

so the nominal T60 decay rate remains consistent across `size` settings and `compact` vs `multiLayer` architectures.

### 3.3 Non-Expansive Spectral Diffusion

Applied via `diffuseComplexNonExpansive` (`src/dsp/core/spectral-diffusion.js`) using a 3-point stencil with balanced DC/Nyquist boundary weights. By convexity of $|z|^2$, unilateral energy is strictly non-increasing ($\|D\|_2 \le 1$).

### 3.4 Phase Dispersion & Modes

- **`cloud`**: Smooth bounded random walk + slow LFO modulation for lush atmospheric tails.
- **`glass`**: Frequency-dependent dispersive rotation + bright high-frequency retention.
- **`darkSpace`**: Strong high-frequency damping + extended bass retention.
- **`harmonicSpace`**: Minimal phase jitter preserving harmonic clarity.

### 3.5 Stereo & Controls Distinction

- **`size`**: Scales coprime layer delays (temporal spacing / room scale).
- **`density`**: Controls unitary mixing angle $\theta$ between parallel tails and full $H_4$ scattering.
- **`diffusion`**: Controls cross-bin spectral energy bleed rate per hop.
- **`width`**: At `width = 0`, L and R share the exact PRNG stream and orthogonal mid-blend, yielding exact mono centering ($L \equiv R$). For `width > 0`, deterministic L/R phase decorrelation and independent FDN paths widen the stereo field without crossfeed gain.

## 4. Resource Accounting & C/C++ Portability

At FFT 2048 ($K = 1025$, F32 = 4 B):
- **4-layer 8-frame stereo rings:** $2 \times 4 \times 8 \times 2 \times 1025 \times 4 = 524{,}800\text{ B}$.
- **16-frame stereo pre-delay ring:** $2 \times 16 \times 2 \times 1025 \times 4 = 262{,}400\text{ B}$.
- **Compact specialized state (1 frame/layer, no pre-delay):** $4 \times 16{,}400 = 65{,}600\text{ B}$.
- **Scratch (reusable):** $10 K \times 4 + 64 = 41{,}064\text{ B}$.
- **CMSIS-DSP export:** Compile with `REVERB_RING_FRAMES = 1` for `compact` presets (eliminating 7/8 of ring RAM) and omit pre-delay ring when `preDelay == 0`.
