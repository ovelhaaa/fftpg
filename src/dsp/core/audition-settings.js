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
      if (id === 'scrambler' || id === 'granulator') continue;
      if (state?.persistent && 'rngState' in state.persistent) {
        state.persistent.rngState = ((seed >>> 0) ^ (id.length * 2654435761)) >>> 0 || 1;
      }
    }
    if (typeof proc.setModuleParam === 'function') {
      const fallbackParamSeed = ((seed >>> 0) % 65534) + 1;
      const hasExplicitScrambler = Boolean(settings?.explicitSeeds?.scrambler);
      const hasExplicitGranulator = Boolean(settings?.explicitSeeds?.granulator);
      if (!hasExplicitScrambler && proc.effectiveParams?.scrambler?.seed === 2025) {
        proc.setModuleParam('scrambler', 'seed', fallbackParamSeed);
        proc.resetModuleState?.('scrambler');
      }
      if (!hasExplicitGranulator && proc.effectiveParams?.granulator?.seed === 1337) {
        proc.setModuleParam('granulator', 'seed', fallbackParamSeed);
        proc.resetModuleState?.('granulator');
      }
    }
  }
}
