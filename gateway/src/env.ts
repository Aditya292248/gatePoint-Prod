import { CORS_CREDENTIALS, getConfig } from "./config";

/**
 * Compatibility exports for code that imported individual values from "./env"
 * before config.ts existed. New code should take what it needs from getConfig().
 *
 * Importing this module validates the environment and throws ConfigError when it is
 * invalid. server.ts validates first, so it can print the error and exit cleanly.
 */
const config = getConfig();

export { CORS_CREDENTIALS };

export const env = config.env;
export const port = config.port;
export const corsOrigins = config.corsOrigins;
export const trustProxy = config.trustProxy;
export const cookieSecure = config.cookieSecure;
export const rootAdminAllowedIps = config.rootAdminAllowedIps;
export const rateLimits = config.rateLimits;
