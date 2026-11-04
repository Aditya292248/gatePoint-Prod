import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { readGatepointEnv } from './env.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// The SDK's npm name is still `conduit`; it is renamed in a follow-up package-name change.
// The SDK lives at the repository root (`<repo>/partner-sdk`), next to this package.
const DEFAULT_PARTNER_SDK_ROOT = path.resolve(__dirname, '../../partner-sdk');
const PARTNER_SDK_PACKAGE_NAME = 'conduit';

export const PARTNER_SDK_DIR_ENV = 'GATEPOINT_SDK_DIR';
/** @deprecated use GATEPOINT_SDK_DIR; still read, with a warning. */
export const LEGACY_PARTNER_SDK_DIR_ENV = 'CONDUIT_SDK_DIR';

async function readPackageJson(dir) {
  try {
    return JSON.parse(await readFile(path.join(dir, 'package.json'), 'utf8'));
  } catch {
    return null;
  }
}

// The monorepo root package.json is also named `conduit`, so match on more than the name:
// the SDK is the publishable (non-private) package with an `exports` map.
function isPartnerSdkPackage(pkg) {
  return Boolean(pkg && pkg.name === PARTNER_SDK_PACKAGE_NAME && !pkg.private && pkg.exports?.['.']);
}

// Locates the local partner SDK checkout. The SDK's npm name (`conduit`) belongs to an
// unrelated package on the public registry, so there is deliberately no registry fallback:
// if the local SDK cannot be found we fail instead of emitting a bare `conduit` dependency.
export async function resolvePartnerSdkRoot(env = process.env, warn = console.warn) {
  const override = readGatepointEnv('SDK_DIR', env, warn);
  const sdkRoot = override ? path.resolve(override) : DEFAULT_PARTNER_SDK_ROOT;

  if (isPartnerSdkPackage(await readPackageJson(sdkRoot))) {
    return sdkRoot;
  }

  throw new Error(
    [
      `Gatepoint partner SDK not found at ${sdkRoot}.`,
      'Run this CLI from a Gatepoint repository checkout (the SDK is expected at <repo>/partner-sdk),',
      `or set ${PARTNER_SDK_DIR_ENV} to the directory containing the SDK's package.json.`,
      'The SDK is not installed from the npm registry: the `conduit` package there is unrelated.',
    ].join('\n'),
  );
}

export function partnerSdkDependency(sdkRoot, projectDir) {
  const relative = path.relative(projectDir, sdkRoot).replace(/\\/g, '/');
  return `file:${relative || '.'}`;
}
