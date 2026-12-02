/**
 * Explicit DSP State Lifecycle Policies & Reorder Predecessor Analysis (M1.4 / M1.1 Sec 5 / M2)
 *
 * - RESET: implemented (clears/invalidates temporal DSP history deterministically).
 * - PRESERVE: implemented (retains temporal DSP history across ordinary edits).
 * - SPILLOVER: reserved / NOT YET IMPLEMENTED. Passing SPILLOVER logs an
 *   invalidParamEvents diagnostic and falls back safely to RESET.
 */

export const STATE_POLICIES = Object.freeze({
  RESET: 'RESET',
  PRESERVE: 'PRESERVE',
  SPILLOVER: 'SPILLOVER',
});

export const IMPLEMENTED_STATE_POLICIES = Object.freeze([
  STATE_POLICIES.RESET,
  STATE_POLICIES.PRESERVE,
]);

export const RESERVED_STATE_POLICIES = Object.freeze([
  STATE_POLICIES.SPILLOVER,
]);

/**
 * Resolves a requested policy, incrementing diagnostics.invalidParamEvents for
 * reserved (SPILLOVER) or unknown policies.
 */
export function resolveStatePolicy(policy, diagnostics) {
  if (policy === STATE_POLICIES.PRESERVE) {
    return { valid: true, effectivePolicy: STATE_POLICIES.PRESERVE };
  }
  if (policy === STATE_POLICIES.RESET) {
    return { valid: true, effectivePolicy: STATE_POLICIES.RESET };
  }
  if (policy === STATE_POLICIES.SPILLOVER) {
    if (diagnostics) diagnostics.invalidParamEvents++;
    return { valid: true, effectivePolicy: STATE_POLICIES.RESET, wasReserved: true };
  }
  if (diagnostics) diagnostics.invalidParamEvents++;
  return { valid: false, effectivePolicy: null };
}

/**
 * Returns the subset of stateful module IDs whose chain position or ordered predecessor
 * sequence changed between prevOrder and nextOrder (conservative reset policy, M1.4).
 */
export function findStatefulModulesAffectedByReorder(prevOrder, nextOrder, statefulModuleIds) {
  const affected = [];
  for (let i = 0; i < statefulModuleIds.length; i++) {
    const modId = statefulModuleIds[i];
    const oldIdx = prevOrder.indexOf(modId);
    const newIdx = nextOrder.indexOf(modId);
    if (oldIdx !== newIdx) {
      affected.push(modId);
      continue;
    }
    let predChanged = false;
    for (let j = 0; j < newIdx; j++) {
      if (prevOrder[j] !== nextOrder[j]) {
        predChanged = true;
        break;
      }
    }
    if (predChanged) {
      affected.push(modId);
    }
  }
  return affected;
}
