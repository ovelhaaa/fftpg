# FFTPG — Spectral Source Provider Architecture

## 1. Motivação

Antes da M4, módulos binários (**Spectral Math** e **Spectral Morph**) dependiam exclusivamente do sidechain B ao vivo (`liveB`). O **Spectral Source Provider** ([spectral-source-provider.js](file:///c:/progs/fftpg/src/dsp/core/spectral-source-provider.js)) introduz uma abstração de custo zero (zero alocações por frame) que unifica o acesso a qualquer fonte espectral secundária:

- `liveB` — espectro do sidechain B ao vivo (sincronizado ao frame de A).
- `M1` .. `M8` — slots do **Spectral Memory Bank**.

## 2. Contrato de Descritor (Zero Allocation)

Cada módulo consumidor mantém um objeto descritor pré-alocado (`createSpectralSourceDescriptor()`), preenchido in-place a cada frame por `resolveSpectralSource(ctx, sourceId, outDesc)`:

```javascript
{
  sourceId: 'liveB' | 'M1'..'M8',
  kind: 'liveSidechain' | 'memorySlot' | 'none',
  available: boolean,       // fonte conectada ou slot ocupado
  valid: boolean,           // frame espectral pronto e finito
  silent: boolean,          // sinal válido, porém silencioso
  isStereo: boolean,        // true se R difere de L (memória estéreo independente)
  representation: 'complex' | 'magnitude' | 'envelope' | 'coherentFreeze',
  phaseValid: boolean,      // true se phaseL/phaseR podem ser consumidos
  coherentValid: boolean,   // true se deltaPhaseL/R são válidos
  magL: Float32Array | null,
  magR: Float32Array | null,
  phaseL: Float32Array | null,
  phaseR: Float32Array | null,
  envL: Float32Array | null,
  envR: Float32Array | null,
  deltaPhaseL: Float32Array | null,
  deltaPhaseR: Float32Array | null,
  version: number,          // monotonically increasing version para invalidação de cache
}
```

## 3. Semântica de Dependência de Sidechain B

O plano de execução no `SpectralProcessor` consulta `requiresSidechain(moduleParams)` para cada módulo ativo:

- `math`: retorna `true` **somente se** `!bypass && source === 'liveB'`.
- `morph`: retorna `true` **somente se** `!bypass && source === 'liveB'`.
- `vocoder`: retorna `true` se `!bypass`.
- `memoryBank`: solicita análise de B se houver captura pendente/ativa em `capturePoint === 'inputB'`.

**Resultado:** quando `math` e/ou `morph` usam `M1..M8` (e o Vocoder está em bypass), o runtime executa **0 FFTs de Sidechain B**, economizando 1 FFT completa por frame e permitindo efeitos binários complexos em pipelines sem sidechain ao vivo.

## 4. Matriz de Compatibilidade: Fonte × Representação × Política de Fase

| Representação da Fonte | Operações de Magnitude (Math/Morph) | Envelope / Detail Morph | Phase B / Energy-Weighted / Complex |
| :--- | :--- | :--- | :--- |
| `liveB` (complexo ao vivo) | Suportado | Suportado | Suportado |
| `M1..M8` (`complex`, mesma STFT) | Suportado | Suportado | Suportado |
| `M1..M8` (`coherentFreeze`, mesma STFT) | Suportado | Suportado | Suportado |
| `M1..M8` (`magnitude`) | Suportado | Suportado | Fallback determinístico seguro para `phaseA` (`isSourcePhaseCompatible === false`) |
| `M1..M8` (`envelope`) | Suportado (usa `envL/R` ou `magL/R`) | Suportado (usa envelope direto) | Fallback determinístico seguro para `phaseA` |
| `M1..M8` (slot vazio / não capturado) | Bypass suave / identidade (sem NaN, sem clique) | Identidade | Identidade |

## 5. Tratamento Estéreo

- Para fontes mono (`liveB` ou memórias `left`/`right`/`stereoMagMean`/`stereoEnergyMean`), `magR === magL` e `phaseR === phaseL`, mantendo o modelo `A-L + Source → Out-L`, `A-R + Source → Out-R` sem colapsar o estéreo de A.
- Para memórias `stereoIndependent`, `magL`/`magR` (e `phaseL`/`phaseR` se válidos) são aplicados respectivamente aos canais L e R de A, preservando a imagem espacial capturada.
