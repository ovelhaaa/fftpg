# Guia de Testes — Harness de Regressão DSP & Proveniência

## 1. Visão Geral
O harness `scripts/render-regression.ts` renderiza offline os 24 casos determinísticos de regressão (1 neutro + 12 factory presets + 11 módulos isolados) e os 3 casos exclusivos de transição M1.1, gerando métricas objetivas, arquivos WAV 16-bit PCM (para escuta) e arquivos binários brutos Float32 estéreo (`.f32`, para comparação numérica sem quantização PCM16).

## 2. Comandos NPM
| Script | Ação |
| --- | --- |
| `npm run regression:baseline` | Extrai `src/dsp/dsp-core.js` do commit baseline (`3c033944b1860ac24b1ba3fbdebf0ee9a1b50a34`) via `git show`, renderiza os 24 casos em `.wav` + `.f32` e salva `regression/baseline-metrics.json`. Falha explicitamente se o commit git não estiver disponível (nunca mascara a working tree atual como baseline). |
| `npm run regression:current` | Renderiza os 24 casos atuais + 3 casos de transição M1.1 em `public/regression-audio/current/` e `public/regression-audio/transitions/`, gravando `regression/current-metrics.json`. |
| `npm run regression:compare` | Compara `baseline-metrics.json` vs `current-metrics.json`, valida integridade e gera `regression/comparison.json` + `public/regression-audio/comparison.json`. |
| `npm run regression:all` | Executa `baseline` → `current` → `compare` em sequência (requer clone git com o commit baseline). |

## 3. Garantias de Integridade (M1.1 Sec 8)
- **Zero falsos negativos por arquivo ausente**: se qualquer WAV de baseline ou current estiver ausente, o caso é marcado como `status: 'missing'`, todas as métricas de diff ficam `null` (nunca `0` e nunca classificado como `"Inalterado"`), e o script encerra com código de saída diferente de zero.
- **Zero truncamento silencioso**: comprimentos de frames, `sampleRate`, `durationSec`, `prngSeed` e configuração STFT (`fftSize`, `overlap`, `windowType`, `dryWet`) são validados estritamente — nunca usa `Math.min()` para esconder divergência.
- **Separação Float32 vs PCM16**:
  - Quando `.f32` existe em ambos os lados: `comparisonPrecision: "float32"` e ambos `float32Diff` e `delta` (WAV PCM16) são reportados separadamente.
  - Quando comparado ao artefato pré-M1 imutável sem `.f32`: `comparisonPrecision: "pcm16-fallback"` e `float32Diff: null` são exibidos explicitamente no JSON e na UI do Audition Lab.
- **Proveniência completa**: registra `dspCommit`, `dspCoreSha256`, `harnessSha256`, `fixtureVersion`, `prngSeed`, `sampleRate`, `durationSec`, `blockSize`, `nodeVersion`, `isDirtyWorkingTree` e `generatedAt`.
