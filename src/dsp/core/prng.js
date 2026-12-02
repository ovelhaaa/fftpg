/**
 * Deterministic Per-Module PRNG Primitives (xorshift32)
 * Guarantees identical audio output across block sizes and keeps each stochastic module
 * isolated from other modules' random streams (M1.1 Sec 10).
 * Strict zero heap allocations in hot-path next() calls.
 */

export const DEFAULT_RNG_SEEDS = Object.freeze({
  shared: 0x13579bdf,
  blur: 0x13579bdf,
  phase: 0x2468ace1,
  vocoder: 0x9e3779b9,
});

export function stepXorshift32(state) {
  let x = state | 0;
  x ^= x << 13;
  x ^= x >>> 17;
  x ^= x << 5;
  return x;
}

export function u32ToUnitFloat(x) {
  return (x >>> 0) / 4294967296;
}

export function createPrngState(seed = DEFAULT_RNG_SEEDS.shared) {
  const initialSeed = seed | 0 || DEFAULT_RNG_SEEDS.shared;
  return {
    initialSeed,
    state: initialSeed,
  };
}

export function nextPrngFloat(prng) {
  const x = stepXorshift32(prng.state);
  prng.state = x;
  return (x >>> 0) / 4294967296;
}

export function resetPrngState(prng) {
  prng.state = prng.initialSeed;
}
