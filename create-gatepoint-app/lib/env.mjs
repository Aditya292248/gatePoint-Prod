// Environment variables were renamed from CONDUIT_* to GATEPOINT_*. The old names still
// work but log a one-time deprecation warning per variable.

// Deduplicated per warn function, so a caller that injects its own logger (tests) always
// sees the warning regardless of what ran earlier in the process.
const warnedKeysByLogger = new WeakMap();

const isSet = (value) => typeof value === 'string' && value.trim().length > 0;

/**
 * Reads GATEPOINT_<suffix>, falling back to the deprecated CONDUIT_<suffix>
 * (with a one-time warning when only the old name is set).
 */
export function readGatepointEnv(suffix, env = process.env, warn = console.warn) {
  const current = env[`GATEPOINT_${suffix}`];

  if (isSet(current)) {
    return current;
  }

  const legacyKey = `CONDUIT_${suffix}`;
  const legacy = env[legacyKey];

  if (isSet(legacy)) {
    let warnedKeys = warnedKeysByLogger.get(warn);
    if (!warnedKeys) {
      warnedKeys = new Set();
      warnedKeysByLogger.set(warn, warnedKeys);
    }
    if (!warnedKeys.has(legacyKey)) {
      warnedKeys.add(legacyKey);
      warn(`[Gatepoint] ${legacyKey} is deprecated; set GATEPOINT_${suffix} instead.`);
    }
    return legacy;
  }

  return undefined;
}
