// Writes the MCP client configuration (and, for the generic client, a Node starter) into
// a project folder. Nothing that exists is changed unless `force` is set, and
// .gitignore and .env.example are only ever appended to.

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import {
  AUTH_MODES,
  assertTokenEnvName,
  cursorServerEntry,
  DEFAULT_TOKEN_ENV,
  mcpJsonServerEntry,
  mergeMcpConfig,
} from './config.mjs';
import { mergeGitignore } from './gitignore.mjs';
import { CLIENTS } from './instructions.mjs';
import { normalizeGatewayUrl } from './url.mjs';
import { mergeEnvExample, starterAgentSource, starterPackageJson } from './starter.mjs';

// Files that are only ever appended to, so an existing one is not a conflict.
const APPEND_ONLY = new Set(['gitignore', 'env-example']);

export class ExistingFilesError extends Error {
  constructor(paths) {
    super(`These files already exist: ${paths.join(', ')}. Run again with --force to update them.`);
    this.name = 'ExistingFilesError';
    this.paths = paths;
  }
}

/** The files to write, relative to the project folder. */
export function planFiles({ client, mcpUrl, auth, tokenEnv, projectName }) {
  const files = [
    { path: '.mcp.json', kind: 'mcp-config', entry: mcpJsonServerEntry({ mcpUrl, auth, tokenEnv }) },
    { path: '.gitignore', kind: 'gitignore' },
  ];

  if (client === 'cursor') {
    files.push({
      path: '.cursor/mcp.json',
      kind: 'mcp-config',
      entry: cursorServerEntry({ mcpUrl, auth, tokenEnv }),
    });
  }

  if (client === 'generic' || auth === 'token') {
    files.push({ path: '.env.example', kind: 'env-example', tokenEnv });
  }

  if (client === 'generic') {
    files.push(
      { path: 'package.json', kind: 'text', content: starterPackageJson(projectName) },
      { path: 'agent.mjs', kind: 'text', content: starterAgentSource({ mcpUrl, tokenEnv }) },
    );
  }

  return files;
}

async function readIfExists(filePath) {
  try {
    return await readFile(filePath, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') {
      return null;
    }
    throw error;
  }
}

function contentFor(file, existing) {
  switch (file.kind) {
    case 'mcp-config':
      // Keeps the other servers in an existing config file.
      return mergeMcpConfig(existing, file.entry);
    case 'gitignore':
      return mergeGitignore(existing);
    case 'env-example':
      return mergeEnvExample(existing, file.tokenEnv);
    default:
      return file.content;
  }
}

/**
 * Validates the options, then writes the project files. Throws GatewayUrlError for a bad
 * URL and ExistingFilesError (before writing anything) when a file exists and `force`
 * is not set. Returns the MCP URL and what happened to each file.
 */
export async function scaffold({
  targetDir,
  gatewayUrl,
  client = 'claude-code',
  auth = 'oauth',
  tokenEnv = DEFAULT_TOKEN_ENV,
  force = false,
}) {
  const { baseUrl, mcpUrl } = normalizeGatewayUrl(gatewayUrl);
  if (!CLIENTS.includes(client)) {
    throw new Error(`Unknown client: ${client}. Use one of: ${CLIENTS.join(', ')}.`);
  }
  if (!AUTH_MODES.includes(auth)) {
    throw new Error(`Unknown auth mode: ${auth}. Use one of: ${AUTH_MODES.join(', ')}.`);
  }
  assertTokenEnvName(tokenEnv);

  const root = path.resolve(targetDir);
  const projectName = path.basename(root);
  const files = planFiles({ client, mcpUrl, auth, tokenEnv, projectName });

  const existing = await Promise.all(files.map((file) => readIfExists(path.join(root, file.path))));
  const conflicts = files.filter((file, index) => !APPEND_ONLY.has(file.kind) && existing[index] !== null);
  if (conflicts.length > 0 && !force) {
    throw new ExistingFilesError(conflicts.map((file) => file.path));
  }

  const results = [];
  for (const [index, file] of files.entries()) {
    const before = existing[index];
    const content = contentFor(file, before);
    const absolute = path.join(root, file.path);

    if (content === null || content === before) {
      results.push({ path: file.path, status: 'unchanged' });
      continue;
    }

    await mkdir(path.dirname(absolute), { recursive: true });
    // `wx` fails instead of overwriting a file that appeared after the check above.
    await writeFile(absolute, content, { flag: before === null ? 'wx' : 'w' });
    results.push({ path: file.path, status: before === null ? 'created' : 'updated' });
  }

  return { root, baseUrl, mcpUrl, files: results };
}
