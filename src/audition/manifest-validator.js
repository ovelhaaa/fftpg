/**
 * Strict Validator & Effective Configuration Resolver for M8.1 Musical Audition Manifests.
 *
 * Enforces every constraint from M8.1 Part A Sec 4 & Part B Sec 9:
 * - Rejects unknown modules, unknown parameters, invalid types, out-of-range values, invalid enums
 * - Never silently falls back to default values on invalid input
 * - Validates fixtures, sidechains, STFT configs, temporal events, explicit seeds, unique IDs
 * - Resolves effective DSP parameters applied by SpectralProcessor and detects duplicate candidates
 */

import { MODULE_REGISTRY } from '../dsp/registry/module-registry.js';
import { GLOBAL_PARAM_SPECS, MODULE_PARAM_SPECS, VALID_MODULE_IDS } from '../dsp/registry/parameter-schema.js';
import { ALL_AUDITION_FIXTURE_IDS } from '../dsp/fixtures.js';
import { SpectralProcessor } from '../dsp/runtime/spectral-processor.js';

export const VALID_ROUND_IDS = Object.freeze([
  'round-1-pitch-harmony',
  'round-2-harmonic-sculpting',
  'round-3-sustain-memory',
  'round-4-spectral-time',
  'round-5-atmosphere',
  'round-6-timbre',
  'round-7-experimental',
  'round-8-performance',
]);

export const VALID_ALIGNMENT_POLICIES = Object.freeze([
  'stftLatencyCompensated',
  'preserveCreativeDelay',
  'looperPlaybackWindow',
]);

export const VALID_STFT_PROFILES = Object.freeze([
  'lowLatency',
  'balanced',
  'studioExperimental',
]);

export const VALID_AUDITION_MODES = Object.freeze(['quick', 'deep']);

export const VALID_EVENT_TYPES = Object.freeze([
  'looperCommand',
  'memoryCapture',
  'paramChange',
  'scramblerReseed',
  'granulatorHold',
  'selectiveFreezeCapture',
]);

export const VALID_LOOPER_COMMANDS = Object.freeze([
  'arm',
  'record',
  'stopRecord',
  'play',
  'pause',
  'stop',
  'overdub',
  'clear',
  'retrigger',
]);

export const VALID_MEMORY_SLOTS = Object.freeze(['M1', 'M2', 'M3', 'M4', 'M5', 'M6', 'M7', 'M8']);

export const INTERNAL_AUDITION_POLICIES = Object.freeze({
  granulator: Object.freeze({
    normStrategy: Object.freeze(['energy', 'legacy', 'coherent']),
  }),
  smear: Object.freeze({
    energyPolicy: Object.freeze(['bounded', 'exact', 'legacy']),
  }),
});

const hasOwn = Object.prototype.hasOwnProperty;

export function isSafePathComponent(id) {
  return typeof id === 'string' && /^[A-Za-z0-9._-]+$/.test(id) && id !== '.' && id !== '..';
}

function validateParamValue(moduleId, key, value, spec) {
  if (!spec) {
    return `Unknown parameter "${moduleId}.${key}"`;
  }
  switch (spec.type) {
    case 'boolean':
      if (typeof value !== 'boolean') {
        return `Parameter "${moduleId}.${key}" must be boolean, got ${typeof value}`;
      }
      return null;
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        return `Parameter "${moduleId}.${key}" must be a finite number, got ${String(value)}`;
      }
      if (value < spec.min || value > spec.max) {
        return `Parameter "${moduleId}.${key}"=${value} out of range [${spec.min}, ${spec.max}]`;
      }
      return null;
    case 'int':
      if (typeof value !== 'number' || !Number.isInteger(value)) {
        return `Parameter "${moduleId}.${key}" must be an integer, got ${String(value)}`;
      }
      if (value < spec.min || value > spec.max) {
        return `Parameter "${moduleId}.${key}"=${value} out of range [${spec.min}, ${spec.max}]`;
      }
      return null;
    case 'enum':
      if (!spec.values.includes(value)) {
        return `Parameter "${moduleId}.${key}"="${String(value)}" invalid; allowed: [${spec.values.join(', ')}]`;
      }
      return null;
    case 'array':
      if (!Array.isArray(value) || value.length !== spec.length) {
        return `Parameter "${moduleId}.${key}" must be array of length ${spec.length}`;
      }
      for (let i = 0; i < value.length; i++) {
        const el = value[i];
        if (typeof el !== 'number' || !Number.isFinite(el) || el < spec.min || el > spec.max) {
          return `Parameter "${moduleId}.${key}[${i}]"=${String(el)} out of range [${spec.min}, ${spec.max}]`;
        }
      }
      return null;
    default:
      return `Unsupported parameter spec type "${spec.type}" for "${moduleId}.${key}"`;
  }
}

export function validateStftConfig(stft, label = 'stft') {
  const errors = [];
  if (!stft || typeof stft !== 'object') {
    return [`Missing ${label} object`];
  }
  if (!GLOBAL_PARAM_SPECS.fftSize.values.includes(stft.fftSize)) {
    errors.push(`${label}.fftSize=${String(stft.fftSize)} invalid; allowed: [${GLOBAL_PARAM_SPECS.fftSize.values.join(', ')}]`);
  }
  if (!GLOBAL_PARAM_SPECS.overlap.values.includes(stft.overlap)) {
    errors.push(`${label}.overlap=${String(stft.overlap)} invalid; allowed: [${GLOBAL_PARAM_SPECS.overlap.values.join(', ')}]`);
  }
  const win = stft.windowType === undefined ? 'hann' : stft.windowType;
  if (!GLOBAL_PARAM_SPECS.windowType.values.includes(win)) {
    errors.push(`${label}.windowType="${String(win)}" invalid; allowed: [${GLOBAL_PARAM_SPECS.windowType.values.join(', ')}]`);
  }
  if (typeof stft.sampleRate !== 'number' || !Number.isInteger(stft.sampleRate) || stft.sampleRate < 8000 || stft.sampleRate > 192000) {
    errors.push(`${label}.sampleRate=${String(stft.sampleRate)} invalid (expected integer 8000..192000)`);
  }
  return errors;
}

function validateEventsList(events, durationSec, contextLabel) {
  const errors = [];
  if (events === undefined) return errors;
  if (!Array.isArray(events)) {
    return [`${contextLabel}.events must be an array`];
  }
  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    if (!ev || typeof ev !== 'object') {
      errors.push(`${contextLabel}.events[${i}] must be an object`);
      continue;
    }
    if (!VALID_EVENT_TYPES.includes(ev.type)) {
      errors.push(`${contextLabel}.events[${i}].type="${String(ev.type)}" unsupported`);
      continue;
    }
    if (typeof ev.timeSec !== 'number' || !Number.isFinite(ev.timeSec) || ev.timeSec < 0 || ev.timeSec > durationSec) {
      errors.push(`${contextLabel}.events[${i}].timeSec=${String(ev.timeSec)} out of [0, ${durationSec}]`);
    }
    if (ev.type === 'looperCommand') {
      if (!VALID_LOOPER_COMMANDS.includes(ev.command)) {
        errors.push(`${contextLabel}.events[${i}].command="${String(ev.command)}" invalid`);
      }
    } else if (ev.type === 'memoryCapture') {
      if (!VALID_MEMORY_SLOTS.includes(ev.slotId)) {
        errors.push(`${contextLabel}.events[${i}].slotId="${String(ev.slotId)}" invalid`);
      }
      if (ev.source !== undefined && !['inputA', 'inputB', 'output'].includes(ev.source)) {
        errors.push(`${contextLabel}.events[${i}].source="${String(ev.source)}" invalid`);
      }
    } else if (ev.type === 'paramChange') {
      if (!MODULE_REGISTRY.has(ev.moduleId)) {
        errors.push(`${contextLabel}.events[${i}].moduleId="${String(ev.moduleId)}" unknown`);
      } else {
        const spec = MODULE_PARAM_SPECS[ev.moduleId]?.[ev.key];
        const err = validateParamValue(ev.moduleId, ev.key, ev.value, spec);
        if (err) errors.push(`${contextLabel}.events[${i}]: ${err}`);
      }
    } else if (ev.type === 'granulatorHold') {
      if (typeof ev.hold !== 'boolean') {
        errors.push(`${contextLabel}.events[${i}].hold must be boolean`);
      }
    }
  }
  return errors;
}

/**
 * Normalizes a candidate's module map and validates every parameter strictly.
 */
export function resolveCandidateModuleOverrides(caseObj, cand) {
  const errors = [];
  const overrides = {};
  const activeModuleIds = Array.isArray(caseObj.chain) && caseObj.chain.length > 0
    ? caseObj.chain
    : [caseObj.module];

  if (cand.modules !== undefined) {
    if (!cand.modules || typeof cand.modules !== 'object' || Array.isArray(cand.modules)) {
      errors.push(`Candidate "${cand.id}" modules must be a plain object`);
    } else {
      for (const [modId, params] of Object.entries(cand.modules)) {
        if (!MODULE_REGISTRY.has(modId)) {
          errors.push(`Unknown module "${modId}" in candidate "${cand.id}"`);
          continue;
        }
        if (!params || typeof params !== 'object' || Array.isArray(params)) {
          errors.push(`Candidate "${cand.id}" modules.${modId} must be an object`);
          continue;
        }
        overrides[modId] = { ...params };
      }
    }
  }

  if (cand.params !== undefined) {
    if (!cand.params || typeof cand.params !== 'object' || Array.isArray(cand.params)) {
      errors.push(`Candidate "${cand.id}" params must be a plain object`);
    } else if (Array.isArray(caseObj.chain) && caseObj.chain.length > 1) {
      errors.push(`Multi-module chain case "${caseObj.caseId}" candidate "${cand.id}" must use "modules" map instead of flat "params"`);
    } else {
      const targetMod = caseObj.module;
      overrides[targetMod] = { ...(overrides[targetMod] || {}), ...cand.params };
    }
  }

  for (const modId of activeModuleIds) {
    if (!overrides[modId]) overrides[modId] = {};
    if (overrides[modId].bypass === undefined) {
      overrides[modId].bypass = false;
    }
  }

  for (const [modId, modParams] of Object.entries(overrides)) {
    const specs = MODULE_PARAM_SPECS[modId];
    if (!specs) {
      errors.push(`No parameter schema for module "${modId}"`);
      continue;
    }
    for (const [key, val] of Object.entries(modParams)) {
      const err = validateParamValue(modId, key, val, specs[key]);
      if (err) errors.push(`${caseObj.caseId}/${cand.id}: ${err}`);
    }
  }

  // Validate internal audition policies (e.g., granulator.normStrategy, smear.energyPolicy)
  const internalPolicies = {};
  if (cand.internalPolicies !== undefined) {
    if (!cand.internalPolicies || typeof cand.internalPolicies !== 'object' || Array.isArray(cand.internalPolicies)) {
      errors.push(`${caseObj.caseId}/${cand.id}: internalPolicies must be an object`);
    } else {
      for (const [modId, polObj] of Object.entries(cand.internalPolicies)) {
        const modPolSpecs = hasOwn.call(INTERNAL_AUDITION_POLICIES, modId) ? INTERNAL_AUDITION_POLICIES[modId] : null;
        if (!modPolSpecs) {
          errors.push(`${caseObj.caseId}/${cand.id}: module "${modId}" has no supported internalPolicies`);
          continue;
        }
        if (!polObj || typeof polObj !== 'object' || Array.isArray(polObj)) {
          errors.push(`${caseObj.caseId}/${cand.id}: internalPolicies.${modId} must be an object`);
          continue;
        }
        internalPolicies[modId] = {};
        for (const [pk, pv] of Object.entries(polObj)) {
          const allowed = hasOwn.call(modPolSpecs, pk) ? modPolSpecs[pk] : null;
          if (!allowed) {
            errors.push(`${caseObj.caseId}/${cand.id}: unknown internal policy "${modId}.${pk}"`);
          } else if (!allowed.includes(pv)) {
            errors.push(`${caseObj.caseId}/${cand.id}: invalid internal policy "${modId}.${pk}"="${String(pv)}"; allowed: [${allowed.join(', ')}]`);
          } else {
            internalPolicies[modId][pk] = pv;
          }
        }
      }
    }
  }

  return { errors, overrides, internalPolicies, activeModuleIds };
}

/**
 * Applies candidate configuration to a real SpectralProcessor instance and extracts
 * the actual effective parameters & policies applied by the DSP runtime.
 */
export function resolveEffectiveDspConfig(caseObj, cand) {
  const stft = { ...caseObj.stft, ...(cand.stft || {}) };
  const proc = new SpectralProcessor(stft.sampleRate, {
    fftSize: stft.fftSize,
    overlap: stft.overlap,
    windowType: stft.windowType ?? 'hann',
    masterLimiterEnabled: false,
    paramSmoothingEnabled: false,
  });

  // Bypass all modules cleanly first so only declared modules are active
  for (const modId of VALID_MODULE_IDS) {
    proc.setModuleParam(modId, 'bypass', true);
  }

  if (Array.isArray(caseObj.chain) && caseObj.chain.length > 0) {
    // Place chain modules at the front in declared order, preserving all 24 modules in chainOrder
    const rest = VALID_MODULE_IDS.filter((id) => !caseObj.chain.includes(id));
    proc.setChainOrder([...caseObj.chain, ...rest]);
  }

  const { overrides, internalPolicies, activeModuleIds } = resolveCandidateModuleOverrides(caseObj, cand);
  const resolvedSeed = (Number.isInteger(cand.seed ?? caseObj.seed) && (cand.seed ?? caseObj.seed) > 0)
    ? ((cand.seed ?? caseObj.seed) >>> 0)
    : 1337;
  const fallbackParamSeed = (resolvedSeed % 65534) + 1;
  proc.setModuleParam('scrambler', 'seed', fallbackParamSeed);
  proc.setModuleParam('granulator', 'seed', fallbackParamSeed);

  for (const [modId, modParams] of Object.entries(overrides)) {
    for (const [key, val] of Object.entries(modParams)) {
      const ok = proc.setModuleParam(modId, key, val);
      if (!ok) {
        throw new Error(`SpectralProcessor rejected parameter "${modId}.${key}"=${JSON.stringify(val)}`);
      }
    }
  }

  // Apply internal audition policies to persistent module state
  for (const [modId, polObj] of Object.entries(internalPolicies)) {
    const modState = proc.moduleStates[modId];
    if (!modState || !modState.persistent) {
      throw new Error(`Missing runtime persistent state for internalPolicies.${modId}`);
    }
    for (const [pk, pv] of Object.entries(polObj)) {
      modState.persistent[pk] = pv;
    }
  }

  const appliedModules = {};
  const appliedPolicies = {};
  for (const modId of new Set([...activeModuleIds, ...Object.keys(overrides)])) {
    appliedModules[modId] = structuredClone(proc.effectiveParams[modId]);
    if (proc.moduleStates[modId]?.persistent) {
      const pol = {};
      if (modId === 'granulator' && 'normStrategy' in proc.moduleStates[modId].persistent) {
        pol.normStrategy = proc.moduleStates[modId].persistent.normStrategy;
      }
      if (modId === 'smear' && 'energyPolicy' in proc.moduleStates[modId].persistent) {
        pol.energyPolicy = proc.moduleStates[modId].persistent.energyPolicy;
      }
      if (Object.keys(pol).length > 0) appliedPolicies[modId] = pol;
    }
  }

  return {
    stft: {
      sampleRate: proc.sampleRate,
      fftSize: proc.fftSize,
      overlap: proc.overlap,
      windowType: proc.windowType,
    },
    seed: resolvedSeed,
    chainOrder: proc.chainOrder.slice(),
    activeModules: activeModuleIds.slice(),
    requestedParams: overrides,
    effectiveParams: appliedModules,
    requestedInternalPolicies: internalPolicies,
    effectiveInternalPolicies: appliedPolicies,
    events: cand.events ?? caseObj.events ?? [],
  };
}

function normalizeEventsForSignature(events, sampleRate) {
  if (!Array.isArray(events) || events.length === 0) return [];
  const sr = Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 48000;
  return events
    .map((ev, idx) => ({
      ev,
      idx,
      samplePos: Math.max(0, Math.round((ev?.timeSec || 0) * sr)),
    }))
    .sort((a, b) => (a.samplePos - b.samplePos) || (a.idx - b.idx))
    .map((x) => x.ev);
}

function canonicalSignature(obj) {
  if (obj === null || typeof obj !== 'object') return JSON.stringify(obj);
  if (Array.isArray(obj)) return `[${obj.map(canonicalSignature).join(',')}]`;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalSignature(obj[k])}`).join(',')}}`;
}

/**
 * Strictly validates the full M8.1 audition manifest.
 * Returns { valid, errors, warnings, coverage, resolvedCases }.
 */
export function validateAuditionManifest(manifest, options = {}) {
  const errors = [];
  const warnings = [];
  const resolvedCases = [];

  if (!manifest || typeof manifest !== 'object') {
    return { valid: false, errors: ['Manifest must be a JSON object'], warnings, coverage: null, resolvedCases };
  }

  if (manifest.schemaVersion !== 'm8-1-audition-v2') {
    errors.push(`Unsupported schemaVersion "${String(manifest.schemaVersion)}" (expected "m8-1-audition-v2")`);
  }
  if (!Number.isInteger(manifest.manifestVersion) || manifest.manifestVersion < 1) {
    errors.push(`manifestVersion must be positive integer, got ${String(manifest.manifestVersion)}`);
  }
  if (!Array.isArray(manifest.rounds) || manifest.rounds.length !== 8) {
    errors.push(`Manifest must define all 8 rounds, got ${Array.isArray(manifest.rounds) ? manifest.rounds.length : 0}`);
  }
  if (!Array.isArray(manifest.cases) || manifest.cases.length === 0) {
    errors.push('Manifest must contain a non-empty cases array');
    return { valid: false, errors, warnings, coverage: null, resolvedCases };
  }

  const roundMap = new Map();
  if (Array.isArray(manifest.rounds)) {
    for (const r of manifest.rounds) {
      if (!r || !r.id || !VALID_ROUND_IDS.includes(r.id)) {
        errors.push(`Invalid round id "${String(r?.id)}"`);
      } else if (roundMap.has(r.id)) {
        errors.push(`Duplicate round id "${r.id}"`);
      } else {
        roundMap.set(r.id, r);
      }
    }
  }

  const seenCaseIds = new Set();
  const coveredModules = new Set();
  const coveredRounds = new Set();

  for (let i = 0; i < manifest.cases.length; i++) {
    const c = manifest.cases[i];
    if (!c || typeof c !== 'object') {
      errors.push(`cases[${i}] must be an object`);
      continue;
    }
    const cid = c.caseId;
    if (!isSafePathComponent(cid)) {
      errors.push(`cases[${i}].caseId="${String(cid)}" must be a single safe path component [A-Za-z0-9._-]`);
      continue;
    }
    if (seenCaseIds.has(cid)) {
      errors.push(`Duplicate caseId "${cid}"`);
      continue;
    }
    seenCaseIds.add(cid);

    if (!roundMap.has(c.roundId)) {
      errors.push(`Case "${cid}": unknown roundId "${String(c.roundId)}"`);
    } else {
      coveredRounds.add(c.roundId);
    }

    if (!VALID_AUDITION_MODES.includes(c.mode)) {
      errors.push(`Case "${cid}": invalid mode "${String(c.mode)}" (expected quick|deep)`);
    }
    if (!VALID_ALIGNMENT_POLICIES.includes(c.alignmentPolicy)) {
      errors.push(`Case "${cid}": invalid alignmentPolicy "${String(c.alignmentPolicy)}"`);
    }
    if (!VALID_STFT_PROFILES.includes(c.stftProfile)) {
      errors.push(`Case "${cid}": invalid stftProfile "${String(c.stftProfile)}"`);
    }
    if (typeof c.question !== 'string' || !c.question.trim()) {
      errors.push(`Case "${cid}": missing central musical question`);
    }
    if (typeof c.durationSec !== 'number' || !Number.isFinite(c.durationSec) || c.durationSec < 2 || c.durationSec > 60) {
      errors.push(`Case "${cid}": durationSec=${String(c.durationSec)} invalid (expected 2..60s)`);
    }
    if (!Number.isInteger(c.seed) || c.seed <= 0) {
      errors.push(`Case "${cid}": seed must be a positive integer, got ${String(c.seed)}`);
    }

    // Module / chain checks
    const caseModules = [];
    if (Array.isArray(c.chain) && c.chain.length > 0) {
      for (const m of c.chain) {
        if (!MODULE_REGISTRY.has(m)) {
          errors.push(`Case "${cid}": unknown module "${String(m)}" in chain`);
        } else {
          caseModules.push(m);
        }
      }
    } else if (typeof c.module === 'string') {
      if (!MODULE_REGISTRY.has(c.module)) {
        errors.push(`Case "${cid}": unknown module "${c.module}"`);
      } else {
        caseModules.push(c.module);
      }
    } else {
      errors.push(`Case "${cid}": must specify "module" or non-empty "chain"`);
    }

    // Fixture checks
    if (!ALL_AUDITION_FIXTURE_IDS.includes(c.fixture)) {
      errors.push(`Case "${cid}": unknown fixture "${String(c.fixture)}"`);
    }
    if (c.sidechainFixture !== undefined && c.sidechainFixture !== null) {
      if (!ALL_AUDITION_FIXTURE_IDS.includes(c.sidechainFixture)) {
        errors.push(`Case "${cid}": unknown sidechainFixture "${String(c.sidechainFixture)}"`);
      }
    }

    // STFT & Events
    errors.push(...validateStftConfig(c.stft, `case "${cid}".stft`));
    errors.push(...validateEventsList(c.events, c.durationSec || 60, `case "${cid}"`));

    // Optional dry asset existence check
    if (typeof options.assetExists === 'function') {
      if (typeof c.dryAudioPath !== 'string' || !c.dryAudioPath || !options.assetExists(c.dryAudioPath)) {
        errors.push(`Case "${cid}": missing dry audio asset "${String(c.dryAudioPath)}"`);
      }
    }

    // Candidates
    if (!Array.isArray(c.candidates) || c.candidates.length < 2) {
      errors.push(`Case "${cid}": must provide at least 2 candidates`);
      continue;
    }

    const seenCandIds = new Set();
    const seenSigs = new Map();
    const resolvedCands = [];

    for (let j = 0; j < c.candidates.length; j++) {
      const cand = c.candidates[j];
      if (!cand || typeof cand !== 'object' || Array.isArray(cand) || !isSafePathComponent(cand.id)) {
        errors.push(`Case "${cid}" candidate[${j}] id="${String(cand?.id)}" must be a single safe path component [A-Za-z0-9._-]`);
        continue;
      }
      if (seenCandIds.has(cand.id)) {
        errors.push(`Case "${cid}": duplicate candidate id "${cand.id}"`);
        continue;
      }
      seenCandIds.add(cand.id);

      if (cand.seed !== undefined && (!Number.isInteger(cand.seed) || cand.seed <= 0)) {
        errors.push(`Case "${cid}" candidate "${cand.id}": seed must be positive integer`);
      }
      if (cand.stft !== undefined) {
        if (!cand.stft || typeof cand.stft !== 'object' || Array.isArray(cand.stft)) {
          errors.push(`case "${cid}" candidate "${cand.id}".stft must be an object`);
        } else {
          if (cand.stft.sampleRate !== undefined && cand.stft.sampleRate !== c.stft?.sampleRate) {
            errors.push(
              `Case "${cid}" candidate "${cand.id}": sampleRate override (${String(cand.stft.sampleRate)}) differs from case sampleRate (${String(c.stft?.sampleRate)}); resampling is unsupported`
            );
          }
          errors.push(...validateStftConfig({ ...c.stft, ...cand.stft }, `case "${cid}" candidate "${cand.id}".stft`));
        }
      }
      if (cand.events !== undefined) {
        errors.push(...validateEventsList(cand.events, c.durationSec || 60, `case "${cid}" candidate "${cand.id}"`));
      }

      if (typeof options.assetExists === 'function') {
        if (typeof cand.audioPath !== 'string' || !cand.audioPath || !options.assetExists(cand.audioPath)) {
          errors.push(`Case "${cid}" candidate "${cand.id}": missing audio asset "${String(cand.audioPath)}"`);
        }
      }

      if (caseModules.length > 0 && caseModules.every((m) => MODULE_REGISTRY.has(m))) {
        const { errors: paramErrs } = resolveCandidateModuleOverrides(c, cand);
        if (paramErrs.length > 0) {
          errors.push(...paramErrs);
          continue;
        }
        const candStftObj = cand.stft && typeof cand.stft === 'object' && !Array.isArray(cand.stft) ? cand.stft : {};
        const candStftErrs = validateStftConfig({ ...c.stft, ...candStftObj }, `${cid}/${cand.id}.stft`);
        if (candStftErrs.length === 0) {
          try {
            const eff = resolveEffectiveDspConfig(c, cand);
            for (const modId of Object.keys(eff.effectiveParams)) {
              if (eff.effectiveParams[modId]?.bypass === false) {
                coveredModules.add(modId);
              }
            }
            const sig = canonicalSignature({
              stft: eff.stft,
              seed: eff.seed,
              chainOrder: eff.chainOrder,
              effectiveParams: eff.effectiveParams,
              effectiveInternalPolicies: eff.effectiveInternalPolicies,
              events: normalizeEventsForSignature(eff.events, eff.stft.sampleRate),
            });
            if (seenSigs.has(sig)) {
              errors.push(
                `Case "${cid}": candidate "${cand.id}" produces identical effective DSP configuration to "${seenSigs.get(sig)}"`
              );
            } else {
              seenSigs.set(sig, cand.id);
            }
            resolvedCands.push({ id: cand.id, label: cand.label, ...eff });
          } catch (err) {
            errors.push(`Case "${cid}" candidate "${cand.id}": ${err instanceof Error ? err.message : String(err)}`);
          }
        }
      }
    }

    resolvedCases.push({ caseId: cid, candidates: resolvedCands });
  }

  const missingModules = VALID_MODULE_IDS.filter((m) => !coveredModules.has(m));
  if (options.requireAll24Modules !== false && missingModules.length > 0) {
    errors.push(`Manifest missing coverage for spectral modules: [${missingModules.join(', ')}]`);
  }
  const missingRounds = VALID_ROUND_IDS.filter((r) => !coveredRounds.has(r));
  if (options.requireAll8Rounds !== false && missingRounds.length > 0) {
    errors.push(`Manifest missing cases for rounds: [${missingRounds.join(', ')}]`);
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    coverage: {
      totalCases: manifest.cases.length,
      coveredModules: Array.from(coveredModules),
      missingModules,
      coveredRounds: Array.from(coveredRounds),
      missingRounds,
    },
    resolvedCases,
  };
}
