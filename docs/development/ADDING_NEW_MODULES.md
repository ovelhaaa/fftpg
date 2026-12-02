# Adding New Spectral Modules (Developer Guide)

This guide walks through creating and testing a new creative spectral DSP effect in FFTPG using the M2 modular architecture.

## Step 1 — Copy the Reference Template

Start from `src/dsp/modules/_template.js` and save your new module as `src/dsp/modules/<your-id>.js`.

```bash
cp src/dsp/modules/_template.js src/dsp/modules/my-effect.js
```

## Step 2 — Define the Parameter Schema

Add your module's parameter specification to `MODULE_PARAM_SPECS` and its ID to `VALID_MODULE_IDS` (and `STATEFUL_MODULE_IDS` if it maintains cross-frame state) in `src/dsp/registry/parameter-schema.js`.

For each parameter specify:
- `type` (`'boolean'`, `'enum'`, `'int'`, `'number'`, `'array'`)
- `min` / `max` or `values`
- `default`
- `unit`
- `mutability` (`REALTIME`, `TOPOLOGICAL`, `STRUCTURAL`)
- `isTopological` (`true` for `bypass` and mode/routing switches that should trigger an anti-click micro-fade)

## Step 3 — Implement the 7-Member Module Contract

In `src/dsp/modules/my-effect.js`:
1. **`descriptor`**: Metadata (`id`, `name`, `shortName`, `category`, `accentColor`, `inputs`, `outputs`, `domain`, `stereoMode`, `stateful`, `stochastic`, `usesSidechain`, `parameters: MODULE_PARAM_SPECS.<id>`).
2. **`prepare(config, shared, parameters)`**: Pre-allocate **all** TypedArrays once, strictly separated into `{ persistent, scratch, coefficients, meta }`.
3. **`reset(state, policy, shared, parameters)`**: Clear `persistent` temporal state when `policy !== STATE_POLICIES.PRESERVE`.
4. **`updateParameters(state, parameters, shared, context)`**: Recompute derived LUTs in `coefficients` at control rate.
5. **`process(frame, state, parameters, context)`**: Process `frame.magL`, `frame.phaseL`, `frame.magR`, `frame.phaseR` (and `frame.sidechain` if `usesSidechain: true`) in place with **zero heap allocations**.
6. **`processBypass(frame, state, parameters, context)`**: Perform any O(1) temporal state aging or flag resets while bypassed.
7. **`estimateResources(config, parameters)`**: Return exact analytical `persistentBytes`, `scratchBytes`, `coefficientBytes`, `totalBytes`, and `opsPerFrameEstimate: null`.

## Step 4 — Register in `MODULE_REGISTRY`

Import your module in `src/dsp/registry/module-registry.js` and append it to `ORDERED_MODULES`.

Because `SpectralProcessor`, `Spectral IR`, and `Resource Model` all read dynamically from `MODULE_REGISTRY` and `parameter-schema.js`, the engine, IR serializer/validator, and analytical resource estimator automatically pick up your module!

## Step 5 — Wire UI Metadata & Controls

1. Add display metadata (`name`, `shortName`, `accent`, `drawable`, `description`) to `MODULE_META` in `src/dsp/presets.js`.
2. Add the card control builder in `src/ui/rack.js`.

## Step 6 — Verify with Automated Tests

Write unit tests covering:
- Standalone `prepare` / `process` / `processBypass` / `reset` / `estimateResources` (zero `NaN`, zero allocations).
- Spectral IR round-trip (`stateToSpectralIR` → `serializeSpectralIR` → `deserializeSpectralIR` → `spectralIRToState`).
- Analytical memory accounting in `analyzeChainResources()`.
- Full `npm test`, `npm run lint`, and `npm run build`.
