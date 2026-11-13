import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { ExistingFilesError, scaffold } from '../lib/scaffold.mjs';
import { GatewayUrlError } from '../lib/url.mjs';

const tempDirs = [];

async function makeTempDir() {
  const dir = await mkdtemp(path.join(tmpdir(), 'create-gatepoint-app-'));
  tempDirs.push(dir);
  return dir;
}

async function readJson(file) {
  return JSON.parse(await readFile(file, 'utf8'));
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('scaffold', () => {
  it('writes a valid .mcp.json streamable HTTP entry that points at <url>/mcp', async () => {
    const dir = await makeTempDir();
    const result = await scaffold({ targetDir: dir, gatewayUrl: 'https://gp.example.com/' });

    expect(result.mcpUrl).toBe('https://gp.example.com/mcp');
    const config = await readJson(path.join(dir, '.mcp.json'));
    expect(config).toEqual({ mcpServers: { gatepoint: { type: 'http', url: 'https://gp.example.com/mcp' } } });
    expect(result.files).toEqual([
      { path: '.mcp.json', status: 'created' },
      { path: '.gitignore', status: 'created' },
    ]);
  });

  it('does not append /mcp twice', async () => {
    const dir = await makeTempDir();
    const result = await scaffold({ targetDir: dir, gatewayUrl: 'http://localhost:3000/mcp' });
    expect(result.mcpUrl).toBe('http://localhost:3000/mcp');
  });

  it('in token mode references the env var and never writes a token value', async () => {
    const dir = await makeTempDir();
    await scaffold({ targetDir: dir, gatewayUrl: 'https://gp.example.com', auth: 'token', tokenEnv: 'MY_GP_TOKEN' });

    const config = await readJson(path.join(dir, '.mcp.json'));
    expect(config.mcpServers.gatepoint.headers).toEqual({ Authorization: 'Bearer ${MY_GP_TOKEN}' });
    const envExample = await readFile(path.join(dir, '.env.example'), 'utf8');
    expect(envExample).toMatch(/^MY_GP_TOKEN=$/mu);
    expect(envExample).not.toContain('gp_agt_0');
  });

  it('writes .cursor/mcp.json for Cursor with ${env:NAME} interpolation', async () => {
    const dir = await makeTempDir();
    await scaffold({ targetDir: dir, gatewayUrl: 'https://gp.example.com', client: 'cursor', auth: 'token' });

    const config = await readJson(path.join(dir, '.cursor', 'mcp.json'));
    expect(config.mcpServers.gatepoint).toEqual({
      url: 'https://gp.example.com/mcp',
      headers: { Authorization: 'Bearer ${env:GATEPOINT_AGENT_TOKEN}' },
    });
  });

  it('writes the generic starter without any legacy SDK dependency', async () => {
    const dir = path.join(await makeTempDir(), 'My Agent');
    await scaffold({ targetDir: dir, gatewayUrl: 'https://gp.example.com', client: 'generic' });

    const pkg = await readJson(path.join(dir, 'package.json'));
    expect(pkg.name).toBe('my-agent');
    expect(Object.keys(pkg.dependencies)).toEqual(['@modelcontextprotocol/sdk']);
    const source = await readFile(path.join(dir, 'agent.mjs'), 'utf8');
    expect(source).toContain('"https://gp.example.com/mcp"');
    expect(source).toContain('process.env.GATEPOINT_AGENT_TOKEN');
    for (const text of [JSON.stringify(pkg), source]) {
      expect(text).not.toMatch(/@gatepoint\/sdk|\/v1\/call|fetch-auto|conduit/u);
    }
  });

  it('writes a .gitignore that ignores .env files and keys but keeps .env.example', async () => {
    const dir = await makeTempDir();
    await scaffold({ targetDir: dir, gatewayUrl: 'https://gp.example.com' });

    const lines = (await readFile(path.join(dir, '.gitignore'), 'utf8')).split('\n');
    expect(lines).toEqual(expect.arrayContaining(['.env*', '!.env.example', '*.ed25519', 'node_modules/']));
    expect(lines.indexOf('!.env.example')).toBeGreaterThan(lines.indexOf('.env*'));
  });

  it('appends missing entries to an existing .gitignore without --force', async () => {
    const dir = await makeTempDir();
    await writeFile(path.join(dir, '.gitignore'), '!.env.example\nbuild/');
    await scaffold({ targetDir: dir, gatewayUrl: 'https://gp.example.com' });

    const content = await readFile(path.join(dir, '.gitignore'), 'utf8');
    expect(content.startsWith('!.env.example\nbuild/\n')).toBe(true);
    // The negation is repeated after `.env*`, so .env.example stays tracked.
    expect(content.endsWith('.env*\n!.env.example\n*.ed25519\n')).toBe(true);
  });

  it('appends the token variable to an existing .env.example instead of replacing it', async () => {
    const dir = await makeTempDir();
    await writeFile(path.join(dir, '.env.example'), 'DATABASE_URL=\n');
    await scaffold({ targetDir: dir, gatewayUrl: 'https://gp.example.com', auth: 'token' });

    expect(await readFile(path.join(dir, '.env.example'), 'utf8')).toBe(
      'DATABASE_URL=\n# Gatepoint agent token (gp_agt_...)\nGATEPOINT_AGENT_TOKEN=\n',
    );
  });

  it('refuses http for a host that is not localhost and writes nothing', async () => {
    const dir = path.join(await makeTempDir(), 'project');
    await expect(scaffold({ targetDir: dir, gatewayUrl: 'http://gp.example.com' })).rejects.toThrow(GatewayUrlError);
    await expect(readFile(path.join(dir, '.mcp.json'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('does not overwrite existing files without --force', async () => {
    const dir = await makeTempDir();
    const original = '{"mcpServers":{"other":{"type":"http","url":"https://other.example.com/mcp"}}}';
    await writeFile(path.join(dir, '.mcp.json'), original);

    const attempt = scaffold({ targetDir: dir, gatewayUrl: 'https://gp.example.com' });
    await expect(attempt).rejects.toBeInstanceOf(ExistingFilesError);
    await expect(attempt).rejects.toMatchObject({ paths: ['.mcp.json'] });
    expect(await readFile(path.join(dir, '.mcp.json'), 'utf8')).toBe(original);
    // Nothing else was written either.
    await expect(readFile(path.join(dir, '.gitignore'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('with --force adds gatepoint to an existing .mcp.json and keeps other servers', async () => {
    const dir = await makeTempDir();
    await writeFile(
      path.join(dir, '.mcp.json'),
      JSON.stringify({ mcpServers: { other: { type: 'http', url: 'https://other.example.com/mcp' } } }),
    );

    const result = await scaffold({ targetDir: dir, gatewayUrl: 'https://gp.example.com', force: true });
    expect(result.files[0]).toEqual({ path: '.mcp.json', status: 'updated' });
    const config = await readJson(path.join(dir, '.mcp.json'));
    expect(Object.keys(config.mcpServers)).toEqual(['other', 'gatepoint']);
  });

  it('rejects an unknown client and an invalid token env name', async () => {
    const dir = await makeTempDir();
    await expect(scaffold({ targetDir: dir, gatewayUrl: 'https://gp.example.com', client: 'vscode' })).rejects.toThrow(
      /Unknown client/u,
    );
    await expect(
      scaffold({ targetDir: dir, gatewayUrl: 'https://gp.example.com', auth: 'token', tokenEnv: 'X; rm -rf /' }),
    ).rejects.toThrow(/Invalid environment variable name/u);
  });

  it('creates a missing project folder', async () => {
    const dir = path.join(await makeTempDir(), 'nested', 'project');
    await scaffold({ targetDir: dir, gatewayUrl: 'https://gp.example.com' });
    expect((await readJson(path.join(dir, '.mcp.json'))).mcpServers.gatepoint.url).toBe('https://gp.example.com/mcp');
  });
});
