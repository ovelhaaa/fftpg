# Harmonic Resonator (`resonator`)

## 1. Musical Objective

The **Harmonic Resonator** (`src/dsp/modules/resonator.js`) introduces tuned physical-frequency resonant modes excited by the input signal that continue evolving and decaying after excitation stops.

Unlike **Spectral Quantizer** (static gain sieve on existing bins), **Infinite Bloom** (O(K) spectral accumulator), or **Selective Freeze** (sustained snapshot), the Harmonic Resonator maintains independent complex modal resonators that establish their own tuned pitch structures—transforming percussion into chords, single notes into sympathetic strings, or impulses into metallic bells and Memory-derived timbral instruments.

## 2. Architectures Investigated & Selection

Two candidate architectures were analyzed:

| Criterion | Architecture A: Bin-Grid Complex Resonator | Architecture B: Sparse Modal Spectral Resonator (**Selected**) |
|---|---|---|
| Tuning accuracy (80–250 Hz, FFT 1024) | Quantized to 46.875 Hz grid (> 600 cents error) or suffers WOLA beating | Continuous physical frequency $f_i$; measured **< 5 cents** error across FFT 512–4096 |
| Closely spaced modes | Cannot hold two independent frequencies in one bin | Superposes arbitrary closely spaced modes independently |
| FFT-size independence | Strongly coupled to bin spacing | Fully decoupled from FFT size |
| Modal state memory (64 stereo modes) | $2 \times 2 \times K \times 4\text{ B} = 16{,}400\text{ B}$ (FFT 2048) | $2 \times 2 \times 64 \times 4\text{ B} = 1{,}024\text{ B}$ |
| Complexity | $O(K)$ | $O(K + 7M)$ ($M \le 64$) |
| Native C/C++ (CMSIS-DSP) portability | Simple per-bin loop | Fixed-size flat `float32_t` arrays, zero trig in hot path |

**Decision:** Architecture B (**Sparse Modal Spectral Resonator**) was selected as the primary architecture.

## 3. Mathematical Formulation

### 3.1 Modal State Recurrence

Each active mode $i \in \{0, \dots, M-1\}$ ($M \le 64$) at physical frequency $f_i$ (Hz) evolves per STFT hop $H$ per stereo channel $c \in \{L, R\}$ as:

$$z_{i,c}[m] = \rho_i e^{j \omega_i H} z_{i,c}[m-1] + u_{i,c}[m]$$

where:
- $\omega_i = \frac{2\pi f_i}{f_s}$ (rad/sample)
- $\rho_i = \exp\!\left(-\frac{\ln(1000) \cdot H}{f_s \cdot T_{60,i}}\right)$
- Precomputed rotation coefficients: $(\text{rotRe}_i, \text{rotIm}_i) = (\rho_i \cos(\omega_i H), \rho_i \sin(\omega_i H))$.

### 3.2 Off-Bin Window-Coherent Kernel

For fractional bin $k_i = f_i N / f_s$ and integer center $k_{0,i} = \text{round}(k_i)$, a 7-tap complex Fourier main-lobe kernel ($R = 3$) is precomputed for $d = k - k_i$:

$$W_i(d) = W_0(d) \cdot e^{-j\pi d}$$

where $W_0(d)$ is the exact zero-phase normalized DTFT of the active STFT analysis window (Hann, Hamming, or Blackman) with $W_0(0) = 1$. Resynthesis accumulates $\sum_i z_{i,c}[m] \, W_i(k - k_i)$ into the complex spectrum before WOLA IFFT, reconstructing continuous off-bin sinusoids without comb beating or pitch pulling.

### 3.3 Tuning Modes

1. **Harmonic Series:** $f_n = f_0 \cdot n \sqrt{\frac{1 + B n^2}{1 + B}}$ (stiff-string inharmonicity $B = 0.015 \cdot \text{inharmonicity}$).
2. **Chord Resonator:** $f_i = 440 \cdot 2^{(\text{midi}_i - 69)/12}$ over 11 chord types (`major`, `minor`, `sus2`, `sus4`, `major7`, `minor7`, `dominant7`, `major9`, `minor9`, `fifths`, `octaves`).
3. **Scale Resonator:** 8 musical scales spanning octaves from `root` + `octave`.
4. **Inharmonic Resonator (stylized metallic model):** $f_n = f_0 \cdot n^{1 + 0.65 \cdot \text{inharmonicity}}$.
5. **Memory Resonator:** Extracts top $M$ local spectral peaks from a Memory Bank slot (`M1`–`M8`) with parabolic sub-bin interpolation. Recomputed **only** when `memorySlot` or `slot.revision` changes.

### 3.4 Excitation Modes

- **Direct:** Complex matched-filter inner product $\langle X, W_i \rangle / \|W_i\|^2$.
- **Broadband:** Broadband RMS amplitude exciting all modes coherently along their current phase.
- **Transient:** Positive spectral flux $\sum_k \max(0, |X_k[m]| - |X_k[m-1]|)$.
- **Continuous:** Matched-filter excitation with smooth headroom tapering $(C - |z_i|)/C$.

## 4. Stability, Energy Bounds & Stereo

- **Per-mode soft saturation:** Smooth hyperbolic ceiling above `modeCap = 1.15 * fftRefScale`.
- **Global stereo-linked energy ceiling:** `limitStereoComplexEnergy` guarantees bounded output independent of the master limiter.
- **Stereo:** At `spread = 0`, L/R pan gains are identically `1.0`, preserving exact mono centering ($L \equiv R$). For `spread > 0`, alternating modes pan equal-power across stereo.

## 5. Resource Accounting & C/C++ Portability

- **Modal state only:** $2 \times 2 \times 64 \times 4 = 1{,}024\text{ B}$ (independent of FFT size).
- **Persistent total (FFT 2048):** $1{,}024\text{ B} + 2 \times 1025 \times 4\text{ B} = 9{,}224\text{ B}$ (includes `prevMag` for transient flux).
- **Coefficients:** $64 \times (9 + 14) \times 4 = 5{,}888\text{ B}$ (all rotations and 7-tap kernels precomputed).
- **Scratch (reusable in specialized export):** $8 \times K \times 4 + 520\text{ B}$.
- **CMSIS-DSP export strategy:** Compile with fixed `RESONATOR_ACTIVE_MODES` template constant; use `arm_cmplx_mult_cmplx_f32` for modal rotation and kernel accumulation; omit `prevMag` when `excitation != transient`.

## 6. Lifecycle & Limitations

- **Lifecycle:** `RESET` clears all modal states and `prevMag`; `PRESERVE` retains ringing modes; `clearResonatorMemory({ immediate: false })` applies a smooth ~20 ms musical fade-out.
- **Limitations:** Maximum 64 simultaneous modes; very dense low-frequency clusters below ~40 Hz at FFT 512 experience main-lobe overlap with DC (bin 0 is excluded from modal injection).
