# Spectral Module Template (`src/dsp/modules/_template.js`)

`src/dsp/modules/_template.js` is an executable, unit-tested reference implementation of the M2 Spectral Module Contract.

## Important Boundary

- `_template.js` is **intentionally NOT registered** in `MODULE_REGISTRY`, `VALID_MODULE_IDS`, or the main UI rack.
- Automated tests (`src/dsp/m2-modules.test.ts`) verify both:
  1. `_template.js` fully satisfies the 7-member module contract (`descriptor`, `prepare`, `reset`, `updateParameters`, `process`, `processBypass`, `estimateResources`) and runs cleanly on a real `SpectralFrameContext`.
  2. `_template.js` never appears in `MODULE_REGISTRY.listIds()`, `VALID_MODULE_IDS`, or `MODULE_IDS`.

## Checklist When Cloning `_template.js`

- [ ] Replace `templateDescriptor.id` with a unique kebab/camel ID registered in `parameter-schema.js`.
- [ ] Partition all pre-allocated buffers strictly into `state.persistent`, `state.scratch`, and `state.coefficients`.
- [ ] Verify **zero heap allocations** inside `process()` and `processBypass()`.
- [ ] If stochastic, use `createPrngState` / `nextPrngFloat` from `src/dsp/core/prng.js` stored in `state.persistent.rngState` (never `Math.random()`).
- [ ] Guard all magnitudes against `NaN`/`Infinity` and apply `softLimitMagnitude()` when feedback or resonance can exceed unity.
- [ ] Keep `opsPerFrameEstimate: null` inside `estimateResources()` (never invent cycle counts or CPU percentages).
- [ ] Register in `src/dsp/registry/module-registry.js` and add card controls in `src/ui/rack.js`.
