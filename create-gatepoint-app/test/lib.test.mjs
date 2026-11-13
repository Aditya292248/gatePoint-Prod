import { EventEmitter } from 'node:events';

import { describe, expect, it } from 'vitest';

import { parseCliArgs } from '../lib/args.mjs';
import { mergeMcpConfig } from '../lib/config.mjs';
import { gitignoreContent, mergeGitignore } from '../lib/gitignore.mjs';
import { claudeCodeHeaderCommand, claudeCodeOAuthCommand, clientInstructions } from '../lib/instructions.mjs';
import { detectPackageManager, runCommand, spawnSpec } from '../lib/spawn.mjs';
import { GatewayUrlError, normalizeGatewayUrl } from '../lib/url.mjs';

describe('normalizeGatewayUrl', () => {
  it.each([
    ['https://gp.example.com', 'https://gp.example.com/mcp'],
    ['https://gp.example.com/', 'https://gp.example.com/mcp'],
    ['https://gp.example.com/mcp', 'https://gp.example.com/mcp'],
    ['https://example.com/gatepoint/', 'https://example.com/gatepoint/mcp'],
    ['http://localhost:3000', 'http://localhost:3000/mcp'],
    ['http://127.0.0.1:3000', 'http://127.0.0.1:3000/mcp'],
    ['http://[::1]:3000', 'http://[::1]:3000/mcp'],
    ['http://gateway.localhost', 'http://gateway.localhost/mcp'],
  ])('accepts %s', (input, mcpUrl) => {
    expect(normalizeGatewayUrl(input).mcpUrl).toBe(mcpUrl);
  });

  it.each([
    ['http://gp.example.com', /must use https/u],
    ['http://localhost.example.com', /must use https/u],
    ['http://10.0.0.5:3000', /must use https/u],
    ['ftp://gp.example.com', /must use https/u],
    ['https://user:pass@gp.example.com', /username or password/u],
    ['https://gp.example.com/?token=abc', /query string/u],
    ['gp.example.com', /Not a valid URL/u],
    ['', /required/u],
  ])('refuses %s', (input, message) => {
    expect(() => normalizeGatewayUrl(input)).toThrow(GatewayUrlError);
    expect(() => normalizeGatewayUrl(input)).toThrow(message);
  });
});

describe('gitignore', () => {
  it('ignores .env files and Ed25519 keys and keeps .env.example', () => {
    expect(gitignoreContent()).toBe(
      'node_modules/\ndist/\n\n# Gatepoint agent secrets\n.env*\n!.env.example\n*.ed25519\n',
    );
  });

  it('leaves a complete .gitignore alone', () => {
    expect(mergeGitignore('.env*\r\n!.env.example\r\n*.ed25519\r\n')).toBeNull();
  });
});

describe('mergeMcpConfig', () => {
  it('replaces text that is not a JSON object', () => {
    const entry = { type: 'http', url: 'https://gp.example.com/mcp' };
    expect(JSON.parse(mergeMcpConfig('not json', entry))).toEqual({ mcpServers: { gatepoint: entry } });
    expect(JSON.parse(mergeMcpConfig('[1]', entry))).toEqual({ mcpServers: { gatepoint: entry } });
  });
});

describe('instructions', () => {
  const mcpUrl = 'https://gp.example.com/mcp';

  it('prints the browser sign-in command without a header', () => {
    expect(claudeCodeOAuthCommand(mcpUrl)).toBe('claude mcp add --transport http gatepoint https://gp.example.com/mcp');
  });

  it('prints the header variant with an env var placeholder', () => {
    expect(claudeCodeHeaderCommand(mcpUrl, 'GATEPOINT_AGENT_TOKEN', 'linux')).toBe(
      'claude mcp add --transport http gatepoint https://gp.example.com/mcp --header "Authorization: Bearer $GATEPOINT_AGENT_TOKEN"',
    );
    expect(claudeCodeHeaderCommand(mcpUrl, 'GATEPOINT_AGENT_TOKEN', 'win32')).toContain(
      '"Authorization: Bearer $env:GATEPOINT_AGENT_TOKEN"',
    );
  });

  it('includes both Claude Code commands', () => {
    const commands = clientInstructions({ client: 'claude-code', baseUrl: 'https://gp.example.com', mcpUrl })
      .filter((line) => line.kind === 'command')
      .map((line) => line.value);
    expect(commands).toHaveLength(2);
    expect(commands[0]).not.toContain('--header');
    expect(commands[1]).toContain('--header');
  });

  it('never prints a literal agent token', () => {
    for (const client of ['claude-code', 'claude-desktop', 'cursor', 'generic']) {
      for (const auth of ['oauth', 'token']) {
        const lines = clientInstructions({ client, auth, baseUrl: 'https://gp.example.com', mcpUrl });
        expect(lines.map((line) => line.value).join('\n')).not.toMatch(/gp_agt_[0-9a-f]/u);
      }
    }
  });
});

describe('spawnSpec', () => {
  it('spawns directly without a shell outside Windows', () => {
    expect(spawnSpec('pnpm', ['install'], 'linux')).toEqual({
      command: 'pnpm',
      args: ['install'],
      options: { shell: false },
    });
  });

  it('on Windows runs one command line through the shell so .cmd shims resolve', () => {
    expect(spawnSpec('npm', ['install'], 'win32')).toEqual({
      command: 'npm install',
      args: [],
      options: { shell: true, windowsHide: true },
    });
  });

  it('on Windows refuses arguments that would need shell quoting', () => {
    expect(() => spawnSpec('npm', ['install', 'a b'], 'win32')).toThrow(/shell quoting/u);
    expect(() => spawnSpec('npm', ['install', 'x&calc'], 'win32')).toThrow(/shell quoting/u);
    expect(() => spawnSpec('npm', ['install', '"x"'], 'win32')).toThrow(/shell quoting/u);
    expect(() => spawnSpec('npm', ['install', '%PATH%'], 'win32')).toThrow(/shell quoting/u);
  });

  it('runCommand passes the Windows spec to spawn and resolves with the exit code', async () => {
    const calls = [];
    const spawnImpl = (command, args, options) => {
      calls.push({ command, args, options });
      const child = new EventEmitter();
      setImmediate(() => child.emit('exit', 0, null));
      return child;
    };

    await expect(runCommand('pnpm', ['install'], { cwd: 'C:\\proj', platform: 'win32', spawnImpl })).resolves.toBe(0);
    expect(calls).toEqual([
      {
        command: 'pnpm install',
        args: [],
        options: { shell: true, windowsHide: true, cwd: 'C:\\proj', stdio: 'inherit' },
      },
    ]);
  });

  it('runCommand rejects when the command cannot start', async () => {
    const spawnImpl = () => {
      const child = new EventEmitter();
      setImmediate(() => child.emit('error', Object.assign(new Error('spawn npm ENOENT'), { code: 'ENOENT' })));
      return child;
    };
    await expect(runCommand('npm', ['install'], { platform: 'linux', spawnImpl })).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });
});

describe('detectPackageManager', () => {
  it.each([
    ['pnpm/10.24.0 npm/? node/v24.11.1 win32 x64', 'pnpm'],
    ['yarn/4.5.0 npm/? node/v24.11.1 linux x64', 'yarn'],
    ['npm/11.6.2 node/v24.11.1 darwin arm64 workspaces/false', 'npm'],
    ['', 'npm'],
    ['something-else/1.0', 'npm'],
  ])('%s -> %s', (userAgent, expected) => {
    expect(detectPackageManager(userAgent)).toBe(expected);
  });
});

describe('parseCliArgs', () => {
  it('reads the directory and flags', () => {
    expect(
      parseCliArgs([
        'my-app',
        '--url',
        'https://gp.example.com',
        '-c',
        'Cursor',
        '--auth',
        'token',
        '-f',
        '--no-install',
      ]),
    ).toMatchObject({
      dir: 'my-app',
      url: 'https://gp.example.com',
      client: 'cursor',
      auth: 'token',
      force: true,
      install: false,
    });
  });

  it('rejects unknown flags and extra positionals', () => {
    expect(() => parseCliArgs(['--token', 'gp_agt_x'])).toThrow();
    expect(() => parseCliArgs(['a', 'b'])).toThrow(/at most one directory/u);
  });
});
