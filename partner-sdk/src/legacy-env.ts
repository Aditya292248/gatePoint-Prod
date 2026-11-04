/**
 * Environment variables were renamed from CONDUIT_* to GATEPOINT_*. The old names still
 * work but log a one-time deprecation warning per variable.
 */

const LEGACY_PREFIX = "CONDUIT_";
const CURRENT_PREFIX = "GATEPOINT_";

const warnedKeys = new Set<string>();

type Env = Record<string, string | undefined>;

const isSet = (value: string | undefined): value is string => typeof value === "string" && value.trim().length > 0;

/** Logs once per process that `legacyKey` is deprecated in favour of its GATEPOINT_* name. */
export const warnLegacyEnv = (legacyKey: string): void => {
  if (!legacyKey.startsWith(LEGACY_PREFIX) || warnedKeys.has(legacyKey)) {
    return;
  }

  warnedKeys.add(legacyKey);
  const replacement = `${CURRENT_PREFIX}${legacyKey.slice(LEGACY_PREFIX.length)}`;
  console.warn(`[Gatepoint] ${legacyKey} is deprecated; set ${replacement} instead.`);
};

/**
 * Reads GATEPOINT_<suffix>, falling back to the deprecated CONDUIT_<suffix>
 * (with a one-time warning when only the old name is set).
 */
export const readGatepointEnv = (suffix: string, env: Env = process.env): string | undefined => {
  const current = env[`${CURRENT_PREFIX}${suffix}`];

  if (isSet(current)) {
    return current;
  }

  const legacyKey = `${LEGACY_PREFIX}${suffix}`;
  const legacy = env[legacyKey];

  if (isSet(legacy)) {
    warnLegacyEnv(legacyKey);
    return legacy;
  }

  return undefined;
};
