# FFTPG — Infinite Bloom Algorithm

Implementação: [bloom.js](file:///c:/progs/fftpg/src/dsp/modules/bloom.js)

## 1. Objetivo Musical

O **Infinite Bloom** é um acumulador espectral estável capaz de construir acordes sustentados, drones harmônicos e nuvens difusas a partir de notas sucessivas, incluindo modo `infinite` (T60 infinito) com **garantia matemática de estabilidade interna** — mesmo com o `masterLimiterEnabled = false`.

## 2. Decaimento Exato Baseado em T60 e Damping de Frequência

Dado o tamanho do hop $H$ e a taxa de amostragem $f_s$, o tempo por frame é $\Delta t = H / f_s$. Para um tempo de reverberação $T_{60}$ (segundos) em que a amplitude cai 60 dB ($10^{-3}$):

$$g_{\text{base}} = 10^{-3 \Delta t / T_{60}} = \exp\left(-\frac{3 \ln(10)\, \Delta t}{T_{60}}\right)$$

Em modo `infinite = true`, $g_{\text{base}} = 1.0$. O parâmetro `damping` $\in [0, 1]$ aplica atenuação progressiva nas frequências altas (proporcional a $(k / (K-1))^2$), modelando absorção acústica natural de agudos mesmo em caudas muito longas.

## 3. Quatro Modos de Acumulação (`mode`)

Seja $B_c[k]$ o acumulador de magnitude do canal $c$ (após decaimento e difusão) e $I_c[k] = g_{\text{cap}} \cdot \max(0, |A_c[k]| - \theta)$ a energia injetada acima do `threshold`:

1. **`max` (Peak Hold Bloom):**
   $$B_c[k] \leftarrow \max\big(B_c[k],\, I_c[k]\big)$$
   Cada nova nota ocupa seus próprios bins sem somar infinitamente sobre notas anteriores — ideal para empilhar acordes limpos.

2. **`energy` (Saturating Energy Accumulation):**
   $$B_c[k] \leftarrow \sqrt{B_c[k]^2 + I_c[k]^2}$$
   seguido de compressão suave assintótica por bin:
   $$B_c[k] \leftarrow \frac{B_{\max} \cdot B_c[k]}{B_{\max} + B_c[k]}$$
   Soma energia de forma musical e converge assintoticamente para um teto finito $B_{\max}$, nunca divergindo em modo infinito.

3. **`soft` (Asymptotic Exponential Lerp):**
   $$B_c[k] \leftarrow B_c[k] + \alpha \cdot \max\big(0,\, I_c[k] - B_c[k]\big)$$
   Convergência suave sem saltos abruptos de ataque, preservando o contorno espectral das entradas.

4. **`harmonic` (Scale-Filtered Harmonic Bloom):**
   Multiplica a injeção $I_c[k]$ por uma máscara tonal pré-calculada $W_{\text{scale}}[k] \in [0, 1]$ (baseada em `scale` e `root`), acumulando seletivamente apenas parciais pertencentes à escala musical escolhida.

## 4. Difusão Espectral Conservativa em $O(K)$

Quando `diffusion > 0`, a energia acumulada é espalhada entre bins vizinhos usando um kernel simétrico tridiagonal **independente de ordem** (leitura de `bloomMag` e escrita em buffer scratch pré-alocado `diffScratch`):

$$B'_c[k] = (1 - 2\beta) B_c[k] + \beta B_c[k-1] + \beta B_c[k+1], \qquad \beta = 0.22 \cdot \text{diffusion} \in [0, 0.22]$$

Com condições de contorno reflexivas em $k = 0$ e $k = K-1$:
- **Complexidade:** $O(K)$ estrito (zero laços aninhados).
- **Conservação:** $\sum_k B'_c[k] = \sum_k B_c[k]$ (nunca cria energia artificial).
- **Estabilidade numérica:** $1 - 2\beta \ge 0.56 > 0$ (esquema estritamente dissipativo/positivo).

## 5. Proteção de Energia Interna (Teto Global + Por Bin)

Independentemente de `masterLimiterEnabled`, o Bloom impõe duas barreiras determinísticas após a acumulação:

1. **Teto por bin ($B_{\text{binMax}}$):** limita magnitudes individuais para evitar explosão de um único bin tonal.
2. **Teto global RMS espectral ($E_{\text{cap}}$):** calcula a energia total $E = \sum_k (B_L[k]^2 + B_R[k]^2)$; se $E > E_{\text{cap}}$, aplica um fator de escala uniforme $\sqrt{E_{\text{cap}} / E}$ em L e R simultaneamente (preservando equilíbrio estéreo e timbre sem distorção dura).

## 6. Síntese de Fase (`phaseMode`)

- `coherent`: avança a fase acumulada usando a frequência nominal de bin + deriva rastreada.
- `diffuse`: aplica perturbação angular determinística via PRNG sincronizado, produzindo uma nuvem reverberante densa sem periodicidade metálica.
- `live`: acopla a fase de entrada A à magnitude do Bloom.

## 7. Comando `clearMemory()` e Lifecycle

- `clearBloomMemory()` zera imediatamente `bloomMagL/R` e reseta o estado de difusão/fase em $O(K)$, sem afetar o `SpectralMemoryBank`.
- Em `reset()` ou transição de bypass, o acumulador é limpo de forma determinística para evitar retorno de caudas residuais.
