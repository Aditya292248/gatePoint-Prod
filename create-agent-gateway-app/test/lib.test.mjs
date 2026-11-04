import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { ensureGitignore } from '../lib/gitignore.mjs';
import {
  assertPartnerSdkBuilt,
  PARTNER_SDK_DIR_ENV,
  partnerSdkDependency,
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

  it('rejects the monorepo root, whose package.json is also named conduit', async () => {
    await assert.rejects(resolvePartnerSdkRoot({ [PARTNER_SDK_DIR_ENV]: repoRoot }), /partner SDK not found/);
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
    const pkg = { name: 'conduit', exports: { '.': { import: './dist/src/index.js' } } };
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
