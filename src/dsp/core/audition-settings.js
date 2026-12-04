// Validated audition-only settings; never expose arbitrary persistent fields.
export function applyAuditionSettings(proc, settings) {
  const gran = proc.moduleStates.granulator?.persistent;
  const smear = proc.moduleStates.smear?.persistent;
  const norm = settings?.internalPolicies?.granulator?.normStrategy;
  const energy = settings?.internalPolicies?.smear?.energyPolicy;
  if (gran) gran.normStrategy = ['energy', 'legacy', 'coherent'].includes(norm) ? norm : 'energy';
  if (smear) smear.energyPolicy = ['bounded', 'exact', 'legacy'].includes(energy) ? energy : 'bounded';
  // Granulator/Scrambler explicit seed params are already in effectiveParams.
  const seed = settings?.seed;
  if (Number.isInteger(seed) && seed > 0) {
    for (const [id, state] of Object.entries(proc.moduleStates)) {
      if (state?.persistent && 'rngState' in state.persistent) {
        state.persistent.rngState = ((seed >>> 0) ^ (id.length * 2654435761)) >>> 0 || 1;
      }
    }
  }
}
