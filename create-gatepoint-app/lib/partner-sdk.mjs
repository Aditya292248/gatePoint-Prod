import { access, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { readGatepointEnv } from './env.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// In a repository checkout the SDK lives at the repository root (`<repo>/partner-sdk`),
// next to this package.
const DEFAULT_PARTNER_SDK_ROOT = path.resolve(__dirname, '../../partner-sdk');
// This package's own directory, whose package.json records the SDK version it was released with.
const OWN_PACKAGE_DIR = path.resolve(__dirname, '..');
const PARTNER_SDK_PACKAGE_NAME = '@gatepoint/sdk';
// The SDK's npm name before the rename. A checkout that old is rejected with a hint
// instead of accepted, so generated projects always depend on `@gatepoint/sdk`.
const LEGACY_PARTNER_SDK_PACKAGE_NAME = 'conduit';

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

// Match on more than the name: the SDK is the publishable (non-private) package with an
// `exports` map.
function isPartnerSdkPackage(pkg) {
  return Boolean(pkg && pkg.name === PARTNER_SDK_PACKAGE_NAME && !pkg.private && pkg.exports?.['.']);
}

function partnerSdkNotFoundError(sdkRoot, pkg) {
  const lines = [
    `Gatepoint partner SDK not found at ${sdkRoot}.`,
    'Run this CLI from a Gatepoint repository checkout (the SDK is expected at <repo>/partner-sdk),',
    `or set ${PARTNER_SDK_DIR_ENV} to the directory containing the SDK's package.json.`,
  ];
  if (pkg?.name === LEGACY_PARTNER_SDK_PACKAGE_NAME && pkg.exports?.['.']) {
    lines.push(
      `The package there is named \`${LEGACY_PARTNER_SDK_PACKAGE_NAME}\`, the SDK's name before it was renamed`,
      `to \`${PARTNER_SDK_PACKAGE_NAME}\`. Update that checkout and rebuild it.`,
    );
  }
  return new Error(lines.join('\n'));
}

// Locates a local partner SDK checkout: GATEPOINT_SDK_DIR if set, else <repo>/partner-sdk.
export async function resolvePartnerSdkRoot(env = process.env, warn = console.warn) {
  const override = readGatepointEnv('SDK_DIR', env, warn);
  const sdkRoot = override ? path.resolve(override) : DEFAULT_PARTNER_SDK_ROOT;

  const pkg = await readPackageJson(sdkRoot);
  if (isPartnerSdkPackage(pkg)) {
    return sdkRoot;
  }
  throw partnerSdkNotFoundError(sdkRoot, pkg);
}

// The registry range to use when this CLI runs from an npm install. In the workspace this
// package has a `workspace:*` devDependency on the SDK; `pnpm publish` rewrites it to the
// SDK's exact version, so only a released copy of this CLI carries a usable version here.
export function registryPartnerSdkRange(ownManifest) {
  const version = ownManifest?.devDependencies?.[PARTNER_SDK_PACKAGE_NAME];
  return typeof version === 'string' && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.test(version) ? `^${version}` : null;
}

/**
 * Decides how a generated project depends on the SDK:
 * - `{ kind: 'local', root }`: a built SDK checkout, referenced through a `file:` path. Used
 *   whenever GATEPOINT_SDK_DIR is set or the CLI runs from a repository checkout.
 * - `{ kind: 'registry', range }`: `@gatepoint/sdk` from npm, at the version this CLI was
 *   released with. Used only when the CLI is installed from npm and no checkout is around.
 * It never falls back to a registry name without a released version, and never to the
 * pre-rename `conduit` name, which belongs to an unrelated package on npm.
 */
export async function resolvePartnerSdk({
  env = process.env,
  warn = console.warn,
  defaultSdkRoot = DEFAULT_PARTNER_SDK_ROOT,
  ownPackageDir = OWN_PACKAGE_DIR,
} = {}) {
  const override = readGatepointEnv('SDK_DIR', env, warn);
  const sdkRoot = override ? path.resolve(override) : defaultSdkRoot;
  const pkg = await readPackageJson(sdkRoot);

  if (isPartnerSdkPackage(pkg)) {
    await assertPartnerSdkBuilt(sdkRoot);
    return { kind: 'local', root: sdkRoot };
  }

  if (!override && pkg === null) {
    const range = registryPartnerSdkRange(await readPackageJson(ownPackageDir));
    if (range) {
      return { kind: 'registry', range };
    }
  }

  throw partnerSdkNotFoundError(sdkRoot, pkg);
}

// `partner-sdk/dist/` is a build output and is not committed, so a fresh checkout has
// no compiled SDK until it is built. Fail early instead of generating a project whose
// `@gatepoint/sdk` import cannot be resolved.
export async function assertPartnerSdkBuilt(sdkRoot) {
  const pkg = await readPackageJson(sdkRoot);
  const rootExport = pkg?.exports?.['.'];
  const entry = (typeof rootExport === 'string' ? rootExport : rootExport?.import) ?? pkg?.main ?? 'index.js';
  try {
    await access(path.join(sdkRoot, entry));
  } catch {
    throw new Error(
      [
        `Gatepoint partner SDK at ${sdkRoot} has not been built (${entry} is missing).`,
        'Run `pnpm install && pnpm build` at the repository root, then run this CLI again.',
      ].join('\n'),
    );
  }
}

export function partnerSdkDependency(sdkRoot, projectDir) {
  const relative = path.relative(projectDir, sdkRoot).replace(/\\/g, '/');
  return `file:${relative || '.'}`;
}

// The dependency specifier for `@gatepoint/sdk` in a generated project's package.json.
export function partnerSdkSpecifier(sdk, projectDir) {
  return sdk.kind === 'registry' ? sdk.range : partnerSdkDependency(sdk.root, projectDir);
}
