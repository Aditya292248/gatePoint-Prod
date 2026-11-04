/**
 * Environment variables were renamed from CONDUIT_* to GATEPOINT_*. The old names still
 * work but log a one-time deprecation warning per variable.
 */
type Env = Record<string, string | undefined>;
/** Logs once per process that `legacyKey` is deprecated in favour of its GATEPOINT_* name. */
export declare const warnLegacyEnv: (legacyKey: string) => void;
/**
 * Reads GATEPOINT_<suffix>, falling back to the deprecated CONDUIT_<suffix>
 * (with a one-time warning when only the old name is set).
 */
export declare const readGatepointEnv: (suffix: string, env?: Env) => string | undefined;
export {};
//# sourceMappingURL=legacy-env.d.ts.map