import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { insertFetchAutoImport } from '../lib/fetch-auto-import.mjs';
import { ensureGitignore } from '../lib/gitignore.mjs';
import {
  assertPartnerSdkBuilt,
  LEGACY_PARTNER_SDK_DIR_ENV,
  PARTNER_SDK_DIR_ENV,
  partnerSdkDependency,
  partnerSdkSpecifier,
  registryPartnerSdkRange,
  resolvePartnerSdk,
  resolvePartnerSdkRoot,
} from '../lib/partner-sdk.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const tempDirs = [];

async function makeTempDir() {
  const dir = await mkdtemp(path.join(tmpdir(), 'cagw-test-'));
  tempDirs.push(dir);
  return dir;
}

after(async () => {
  await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('resolvePartnerSdkRoot', () => {
  it('finds the repo partner-sdk by default', async () => {
    assert.equal(await resolvePartnerSdkRoot({}), path.join(repoRoot, 'partner-sdk'));
  });

  it('throws when the SDK directory does not exist', async () => {
    const env = { [PARTNER_SDK_DIR_ENV]: path.join(await makeTempDir(), 'missing') };
    await assert.rejects(resolvePartnerSdkRoot(env), /partner SDK not found/);
  });

  it('reads GATEPOINT_SDK_DIR before the deprecated CONDUIT_SDK_DIR', async () => {
    const warnings = [];
    const env = {
      [PARTNER_SDK_DIR_ENV]: path.join(repoRoot, 'partner-sdk'),
      [LEGACY_PARTNER_SDK_DIR_ENV]: path.join(await makeTempDir(), 'missing'),
    };
    assert.equal(
      await resolvePartnerSdkRoot(env, (message) => warnings.push(message)),
      path.join(repoRoot, 'partner-sdk'),
    );
    assert.deepEqual(warnings, []);
  });

  it('falls back to CONDUIT_SDK_DIR with a deprecation warning', async () => {
    const warnings = [];
    const warn = (message) => warnings.push(message);
    const env = { [LEGACY_PARTNER_SDK_DIR_ENV]: path.join(repoRoot, 'partner-sdk') };
    assert.equal(await resolvePartnerSdkRoot(env, warn), path.join(repoRoot, 'partner-sdk'));
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /CONDUIT_SDK_DIR is deprecated; set GATEPOINT_SDK_DIR/);

    await resolvePartnerSdkRoot(env, warn);
    assert.equal(warnings.length, 1, 'warns once per variable');
  });

  it('rejects the monorepo root', async () => {
    await assert.rejects(resolvePartnerSdkRoot({ [PARTNER_SDK_DIR_ENV]: repoRoot }), /partner SDK not found/);
  });

  it('accepts a directory containing @gatepoint/sdk', async () => {
    const dir = await makeTempDir();
    const pkg = { name: '@gatepoint/sdk', exports: { '.': { import: './dist/src/index.js' } } };
    await writeFile(path.join(dir, 'package.json'), JSON.stringify(pkg));
    assert.equal(await resolvePartnerSdkRoot({ [PARTNER_SDK_DIR_ENV]: dir }), path.resolve(dir));
  });

  it('rejects a pre-rename SDK checkout named conduit, with an update hint', async () => {
    const dir = await makeTempDir();
    const pkg = { name: 'conduit', exports: { '.': { import: './dist/src/index.js' } } };
    await writeFile(path.join(dir, 'package.json'), JSON.stringify(pkg));
    await assert.rejects(resolvePartnerSdkRoot({ [PARTNER_SDK_DIR_ENV]: dir }), /name before it was renamed/);
  });

  it('rejects an unrelated package', async () => {
    const dir = await makeTempDir();
    await writeFile(path.join(dir, 'package.json'), JSON.stringify({ name: 'something-else' }));
    await assert.rejects(resolvePartnerSdkRoot({ [PARTNER_SDK_DIR_ENV]: dir }), /partner SDK not found/);
  });
});

describe('assertPartnerSdkBuilt', () => {
  async function makeSdk() {
    const dir = await makeTempDir();
    const pkg = { name: '@gatepoint/sdk', exports: { '.': { import: './dist/src/index.js' } } };
    await writeFile(path.join(dir, 'package.json'), JSON.stringify(pkg));
    return dir;
  }

  it('throws when the SDK entry point has not been built', async () => {
    await assert.rejects(assertPartnerSdkBuilt(await makeSdk()), /has not been built/);
  });

  it('passes once the entry point exists', async () => {
    const dir = await makeSdk();
    await mkdir(path.join(dir, 'dist', 'src'), { recursive: true });
    await writeFile(path.join(dir, 'dist', 'src', 'index.js'), '');
    await assertPartnerSdkBuilt(dir);
  });
});

describe('partnerSdkDependency', () => {
  it('always returns a file: specifier, never a registry range', () => {
    const sdkRoot = path.join(repoRoot, 'partner-sdk');
    assert.equal(partnerSdkDependency(sdkRoot, path.join(repoRoot, 'apps', 'my-agent')), 'file:../../partner-sdk');
    assert.equal(partnerSdkDependency(sdkRoot, sdkRoot), 'file:.');
  });
});

describe('resolvePartnerSdk', () => {
  async function makeOwnPackage(devDependencies) {
    const dir = await makeTempDir();
    await writeFile(path.join(dir, 'package.json'), JSON.stringify({ name: 'create-gatepoint-app', devDependencies }));
    return dir;
  }

  it('uses the repository checkout, as a file: path, when it is built', async () => {
    const sdk = await resolvePartnerSdk({ env: {} });
    assert.deepEqual(sdk, { kind: 'local', root: path.join(repoRoot, 'partner-sdk') });
    assert.equal(partnerSdkSpecifier(sdk, path.join(repoRoot, 'apps', 'a')), 'file:../../partner-sdk');
  });

  it('falls back to the released SDK version when installed from npm without a checkout', async () => {
    const sdk = await resolvePartnerSdk({
      env: {},
      defaultSdkRoot: path.join(await makeTempDir(), 'missing'),
      ownPackageDir: await makeOwnPackage({ '@gatepoint/sdk': '0.2.0' }),
    });
    assert.deepEqual(sdk, { kind: 'registry', range: '^0.2.0' });
    assert.equal(partnerSdkSpecifier(sdk, '/anywhere'), '^0.2.0');
  });

  it('does not fall back from an unpublished workspace copy', async () => {
    const options = {
      env: {},
      defaultSdkRoot: path.join(await makeTempDir(), 'missing'),
      ownPackageDir: await makeOwnPackage({ '@gatepoint/sdk': 'workspace:*' }),
    };
    await assert.rejects(resolvePartnerSdk(options), /partner SDK not found/);
  });

  it('does not fall back when GATEPOINT_SDK_DIR points at a missing SDK', async () => {
    const options = {
      env: { [PARTNER_SDK_DIR_ENV]: path.join(await makeTempDir(), 'missing') },
      ownPackageDir: await makeOwnPackage({ '@gatepoint/sdk': '0.2.0' }),
    };
    await assert.rejects(resolvePartnerSdk(options), /partner SDK not found/);
  });

  it('does not fall back over a pre-rename conduit checkout', async () => {
    const root = await makeTempDir();
    const pkg = { name: 'conduit', exports: { '.': { import: './dist/src/index.js' } } };
    await writeFile(path.join(root, 'package.json'), JSON.stringify(pkg));
    const options = {
      env: {},
      defaultSdkRoot: root,
      ownPackageDir: await makeOwnPackage({ '@gatepoint/sdk': '0.2.0' }),
    };
    await assert.rejects(resolvePartnerSdk(options), /name before it was renamed/);
  });

  it('only accepts an exact released version as the fallback', () => {
    assert.equal(registryPartnerSdkRange({ devDependencies: { '@gatepoint/sdk': '1.4.0-beta.1' } }), '^1.4.0-beta.1');
    for (const version of ['workspace:*', 'workspace:^', '^0.2.0', 'latest', '', undefined]) {
      assert.equal(registryPartnerSdkRange({ devDependencies: { '@gatepoint/sdk': version } }), null, String(version));
    }
    assert.equal(registryPartnerSdkRange({ devDependencies: { conduit: '0.1.0' } }), null);
    assert.equal(registryPartnerSdkRange(null), null);
  });
});

describe('insertFetchAutoImport', () => {
  it('adds the @gatepoint/sdk import after the last import', () => {
    const { changed, updated } = insertFetchAutoImport("import a from 'a';\nimport b from 'b';\nrun();\n");
    assert.equal(changed, true);
    assert.equal(updated, "import a from 'a';\nimport b from 'b';\nimport '@gatepoint/sdk/fetch-auto';\nrun();\n");
  });

  it('adds the import at the top of a file without imports', () => {
    assert.equal(insertFetchAutoImport('run();\n').updated, "import '@gatepoint/sdk/fetch-auto';\nrun();\n");
  });

  for (const existing of [
    "import '@gatepoint/sdk/fetch-auto';",
    'import "@gatepoint/sdk/fetch-auto"',
    "import 'conduit/fetch-auto';",
    "export * from 'conduit/fetch-auto';",
  ]) {
    it(`leaves a file that already has ${existing} unchanged`, () => {
      const content = `${existing}\nrun();\n`;
      assert.deepEqual(insertFetchAutoImport(content), { changed: false, updated: content });
    });
  }

  it('does not treat an unrelated fetch-auto import as the SDK one', () => {
    assert.equal(insertFetchAutoImport("import 'other/fetch-auto';\n").changed, true);
  });
});

describe('ensureGitignore', () => {
  it('writes a full .gitignore including the key path', async () => {
    const dir = await makeTempDir();
    await ensureGitignore(dir, './keys/agent.key');
    const lines = (await readFile(path.join(dir, '.gitignore'), 'utf8')).split('\n');
    for (const entry of ['node_modules/', '.env', '.env.*', '!.env.example', '*.ed25519', '/keys/agent.key']) {
      assert.ok(lines.includes(entry), `missing ${entry}`);
    }
  });

  it('appends only missing secret entries to an existing .gitignore', async () => {
    const dir = await makeTempDir();
    await writeFile(path.join(dir, '.gitignore'), 'build/\n.env');
    await ensureGitignore(dir, './agent.ed25519');
    const content = await readFile(path.join(dir, '.gitignore'), 'utf8');
    assert.ok(content.startsWith('build/\n.env\n'));
    assert.equal(content.split('\n').filter((line) => line === '.env').length, 1);
    assert.ok(content.includes('*.ed25519'));
    assert.ok(!content.includes('node_modules/'));

    await ensureGitignore(dir, './agent.ed25519');
    assert.equal(await readFile(path.join(dir, '.gitignore'), 'utf8'), content);
  });

  it('skips a key path outside the project', async () => {
    const dir = await makeTempDir();
    await ensureGitignore(dir, '../agent.ed25519');
    assert.ok(!(await readFile(path.join(dir, '.gitignore'), 'utf8')).includes('..'));
  });
});
