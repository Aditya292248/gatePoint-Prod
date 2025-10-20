#!/usr/bin/env node

import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import chalk from 'chalk';
import fs from 'fs-extra';
import fetch from 'node-fetch';
import ora from 'ora';
import prompts from 'prompts';
import { getPublicKey, hashes as edHashes, utils as edUtils } from '@noble/ed25519';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Patch noble to use Node's sha512 implementation when generating keys.
edHashes.sha512 = (message) => {
  const hash = createHash('sha512');

  if (Array.isArray(message)) {
    for (const chunk of message) {
      hash.update(chunk);
    }
  } else {
    hash.update(message);
  }

  return new Uint8Array(hash.digest());
};

const DEFAULT_BASE_URL = process.env.CONDUIT_BASE_URL ?? 'https://api.conduit.run';

function toBase64Url(buffer) {
  return Buffer.from(buffer).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/u, '');
}

function randomPrivateKey() {
  const generator = (edUtils && typeof edUtils.randomPrivateKey === 'function')
    ? edUtils.randomPrivateKey
    : () => randomBytes(32);

  return generator();
}

async function generateKeyPair() {
  const privateKey = randomPrivateKey();
  const publicKey = await getPublicKey(privateKey);

  return {
    privateKeyB64Url: toBase64Url(privateKey),
    publicKeyB64Url: toBase64Url(publicKey),
  };
}

async function registerAgent({ baseUrl, tenantId, tenantName, tenantApiKey, agentId, agentName, publicKeyB64Url }) {
  const url = new URL('/v1/agents/register', baseUrl);
  const payload = {
    agent_pubkey_b64url: publicKeyB64Url,
  };

  if (agentId) {
    payload.agent_id = agentId;
  }

  if (agentName) {
    payload.agent_name = agentName;
  }

  if (tenantId) {
    payload.tenant_id = tenantId;
  }

  if (tenantName) {
    payload.tenant_name = tenantName;
  }

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-tenant-api-key': tenantApiKey,
    },
    body: JSON.stringify(payload),
  });

  if (response.ok) {
    return response.json();
  }

  const text = await response.text();
  throw new Error(
    `Failed to register agent (status ${response.status} ${response.statusText})${text ? ` - ${text}` : ''}`,
  );
}

async function registerAgentWithPat({ baseUrl, personalAccessToken, agentId, agentName, publicKeyB64Url }) {
  const url = new URL('/v1/dashboard/agent-setup', baseUrl);
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-root-admin-token': personalAccessToken,
    },
    body: JSON.stringify({
      agent_id: agentId || undefined,
      agent_name: agentName || undefined,
      agent_pubkey_b64url: publicKeyB64Url,
      issue_api_key: true,
    }),
  });

  if (response.ok) {
    return response.json();
  }

  const text = await response.text();
  throw new Error(
    `Failed to set up agent with personal access token (status ${response.status} ${response.statusText})${text ? ` - ${text}` : ''}`,
  );
}

async function writePrivateKey(filePath, privateKeyB64Url) {
  await fs.outputFile(filePath, `${privateKeyB64Url}\n`, { mode: 0o600 });
}

async function promptIntegrationUser() {
  const onCancel = () => {
    console.log(chalk.yellow('\nSetup cancelled by user.'));
    process.exit(1);
  };

  const questions = [
    {
      type: 'text',
      name: 'projectDir',
      message: 'Path to existing agent project',
      initial: '.',
      validate: (value) => (value && value.trim().length > 0 ? true : 'Project directory is required.'),
    },
    {
      type: 'text',
      name: 'baseUrl',
      message: 'Gateway base URL',
      initial: DEFAULT_BASE_URL,
      validate: (value) => {
        if (!value) {
          return 'Base URL is required.';
        }

        try {
          // eslint-disable-next-line no-new
          new URL(value);
          return true;
        } catch (error) {
          return `Invalid URL: ${error instanceof Error ? error.message : String(error)}`;
        }
      },
    },
    {
      type: 'select',
      name: 'authMethod',
      message: 'How would you like to authenticate?',
      choices: [
        { title: 'Personal access token', value: 'pat' },
        { title: 'Tenant API key', value: 'api-key' },
      ],
      initial: 0,
    },
    {
      type: (prev, values) => (values.authMethod === 'api-key' ? 'text' : null),
      name: 'tenantName',
      message: 'Tenant name',
      validate: (value) => (value && value.trim().length > 0 ? true : 'Tenant name is required.'),
    },
    {
      type: (prev, values) => (values.authMethod === 'api-key' ? 'password' : null),
      name: 'tenantApiKey',
      message: 'Tenant API key (kept local)',
      validate: (value) => (value && value.trim().length > 0 ? true : 'Tenant API key is required.'),
    },
    {
      type: (prev, values) => (values.authMethod === 'pat' ? 'password' : null),
      name: 'personalAccessToken',
      message: 'Personal access token',
      validate: (value) => (value && value.trim().length > 0 ? true : 'Personal access token is required.'),
    },
    {
      type: 'text',
      name: 'agentId',
      message: 'Agent ID (from Conduit dashboard)',
      validate: (value) => (value && value.trim().length > 0 ? true : 'Agent ID is required.'),
      format: (value) => (value ? value.trim() : ''),
    },
    {
      type: 'text',
      name: 'agentName',
      message: 'Agent display name (optional)',
      format: (value) => (value ? value.trim() : ''),
    },
    {
      type: 'text',
      name: 'keyPath',
      message: 'Where should the private key be stored?',
      initial: '.conduit/agent.ed25519',
      validate: (value) => (value && value.trim().length > 0 ? true : 'Key path is required.'),
    },
    {
      type: 'text',
      name: 'adapterPath',
      message: 'Helper module path for Conduit fetch adapter',
      initial: 'conduit-gateway-adapter.ts',
      validate: (value) => (value && value.trim().length > 0 ? true : 'Adapter path is required.'),
    },
    {
      type: 'text',
      name: 'scanDirs',
      message: 'Directories to scan for fetch() calls (comma separated)',
      initial: 'src,.',
    },
    {
      type: 'confirm',
      name: 'autoApprove',
      message: 'Auto-approve all modifications?',
      initial: false,
    },
  ];

  const answers = await prompts(questions, { onCancel });
  return answers;
}

async function confirmChange(autoApprove, message) {
  if (autoApprove) {
    return true;
  }

  const response = await prompts({
    type: 'confirm',
    name: 'confirm',
    message,
    initial: true,
  });

  return Boolean(response.confirm);
}

async function resolvePartnerSdkSpecifier(projectDir) {
  const partnerSdkRoot = path.resolve(__dirname, '../partner-sdk');

  if (await fs.pathExists(path.join(partnerSdkRoot, 'package.json'))) {
    const relative = path.relative(projectDir, partnerSdkRoot).replace(/\\/g, '/');
    return `file:${relative || '.'}`;
  }

  return '^0.1.0';
}

async function updatePackageJson(projectDir, autoApprove) {
  const packagePath = path.join(projectDir, 'package.json');

  if (!(await fs.pathExists(packagePath))) {
    throw new Error(`package.json not found in ${projectDir}`);
  }

  const packageJson = await fs.readJson(packagePath);
  packageJson.dependencies = packageJson.dependencies ?? {};

  const desiredDependencies = {
    '@noble/ed25519': '^3.0.0',
    dotenv: '^16.4.5',
    '@conduit/partner-sdk': await resolvePartnerSdkSpecifier(projectDir),
  };

  const missingDeps = Object.entries(desiredDependencies).filter(([name, version]) => {
    return !packageJson.dependencies[name] || packageJson.dependencies[name] !== version;
  });

  if (missingDeps.length === 0) {
    return { changed: false, packageJson };
  }

  const summary = missingDeps.map(([name, version]) => `${name}@${version}`).join(', ');
  const approved = await confirmChange(autoApprove, `Add/update dependencies in package.json: ${summary}?`);

  if (!approved) {
    return { changed: false, packageJson };
  }

  for (const [name, version] of missingDeps) {
    packageJson.dependencies[name] = version;
  }

  await fs.writeJson(packagePath, packageJson, { spaces: 2 });
  return { changed: true, packageJson };
}

function parseEnvFile(contents) {
  const lines = contents.split(/\r?\n/u);
  const entries = new Map();

  lines.forEach((line, index) => {
    const trimmed = line.trim();

    if (!trimmed || trimmed.startsWith('#')) {
      return;
    }

    const equalIndex = trimmed.indexOf('=');

    if (equalIndex === -1) {
      return;
    }

    const key = trimmed.slice(0, equalIndex).trim();
    const value = trimmed.slice(equalIndex + 1);

    if (key) {
      entries.set(key, { index, value });
    }
  });

  return { lines, entries };
}

async function loadEnvState(envPath) {
  if (!(await fs.pathExists(envPath))) {
    return { lines: [], entries: new Map() };
  }

  const contents = await fs.readFile(envPath, 'utf8');
  return parseEnvFile(contents);
}

async function saveEnvState(envPath, state) {
  let lines = state.lines;

  if (lines.length > 0 && lines[lines.length - 1] !== '') {
    lines = [...lines, ''];
  }

  await fs.writeFile(envPath, `${lines.join('\n')}`);
}

async function applyEnvEntry(state, key, value) {
  const existing = state.entries.get(key);

  if (existing) {
    state.lines[existing.index] = `${key}=${value}`;
    existing.value = value;
  } else {
    if (state.lines.length > 0 && state.lines[state.lines.length - 1].trim() !== '') {
      state.lines.push('');
    }

    const index = state.lines.length;
    state.lines.push(`${key}=${value}`);
    state.entries.set(key, { index, value });
  }
}

async function updateEnvFile(projectDir, autoApprove, updates) {
  const envPath = path.join(projectDir, '.env');
  const state = await loadEnvState(envPath);
  let changed = false;

  for (const [key, value] of updates) {
    const existing = state.entries.get(key);
    const message = existing
      ? `Update ${key} in .env (was ${existing.value}, new ${value})?`
      : `Add ${key}=${value} to .env?`;

    const approved = await confirmChange(autoApprove, message);

    if (!approved) {
      continue;
    }

    await applyEnvEntry(state, key, value);
    changed = true;
  }

  if (changed) {
    await saveEnvState(envPath, state);
  }

  return changed;
}

function normalizeScanDirectories(projectDir, answer) {
  const parts = answer.split(',').map((part) => part.trim()).filter(Boolean);

  if (parts.length === 0) {
    return [projectDir];
  }

  return parts.map((part) => path.resolve(projectDir, part));
}

async function findCandidateFiles(baseDirs) {
  const files = [];
  const ignore = new Set(['node_modules', '.git', 'dist', 'build', 'out']);
  const allowedExtensions = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs']);

  async function walk(currentDir) {
    const entries = await fs.readdir(currentDir, { withFileTypes: true });

    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (ignore.has(entry.name)) {
          continue;
        }

        await walk(path.join(currentDir, entry.name));
        continue;
      }

      if (!entry.isFile()) {
        continue;
      }

      const ext = path.extname(entry.name);

      if (allowedExtensions.has(ext)) {
        files.push(path.join(currentDir, entry.name));
      }
    }
  }

  for (const dir of baseDirs) {
    if (await fs.pathExists(dir)) {
      await walk(dir);
    }
  }

  return files;
}

function ensureImportStatement(content, importStatement) {
  if (content.includes(importStatement)) {
    return content;
  }

  const lines = content.split(/\r?\n/u);
  let lastImportIndex = -1;

  for (let index = 0; index < lines.length; index += 1) {
    if (/^\s*import\s/u.test(lines[index])) {
      lastImportIndex = index;
    }
  }

  if (lastImportIndex === -1) {
    return `${importStatement}\n${content}`;
  }

  const before = lines.slice(0, lastImportIndex + 1);
  const after = lines.slice(lastImportIndex + 1);
  return `${before.join('\n')}\n${importStatement}\n${after.join('\n')}`;
}

function replaceFetchCalls(content) {
  const pattern = /(?<![\w$.])fetch\s*\(/gu;
  let replacements = 0;

  const updated = content.replace(pattern, () => {
    replacements += 1;
    return 'conduitFetch(';
  });

  return { content: updated, replacements };
}

async function transformFile(filePath, adapterPath) {
  const original = await fs.readFile(filePath, 'utf8');

  if (!original.includes('fetch(')) {
    return { changed: false };
  }

  const esmCandidate = /\bimport\s+/u.test(original) || /export\s+(?:const|function|class|default)/u.test(original);

  if (!esmCandidate) {
    return { changed: false, skipped: true, reason: 'File does not appear to use ES modules.' };
  }

  const { content, replacements } = replaceFetchCalls(original);

  if (replacements === 0) {
    return { changed: false };
  }

  const relativeImport = path.relative(path.dirname(filePath), adapterPath).replace(/\\/g, '/');
  const normalizedImport = relativeImport.startsWith('.') ? relativeImport : `./${relativeImport}`;
  const importStatement = `import { conduitFetch } from '${normalizedImport.replace(/\.ts$/u, '.js')}';`;

  const updated = ensureImportStatement(content, importStatement);

  return {
    changed: true,
    replacements,
    updated,
  };
}

async function writeAdapterFile(projectDir, adapterPath, autoApprove) {
  const targetPath = path.resolve(projectDir, adapterPath);
  const exists = await fs.pathExists(targetPath);
  const message = exists
    ? `Overwrite existing adapter at ${adapterPath}?`
    : `Create adapter helper at ${adapterPath}?`;

  const approved = await confirmChange(autoApprove, message);

  if (!approved) {
    return false;
  }

  const adapterDir = path.dirname(targetPath);
  await fs.mkdirp(adapterDir);

  const content = `import 'dotenv/config';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { ConduitAgent } from '@conduit/partner-sdk';

let agentPromise;

const requireEnv = (key) => {
  const value = process.env[key];

  if (!value) {
    throw new Error(\`Missing required env var: \${key}\`);
  }

  return value;
};

const readPrivateKey = async () => {
  const keyPath = process.env.AGENT_PRIVATE_KEY_PATH;

  if (!keyPath) {
    throw new Error('Set AGENT_PRIVATE_KEY_PATH in your environment.');
  }

  const absolute = path.resolve(process.cwd(), keyPath);
  const contents = await fs.readFile(absolute, 'utf8');
  return contents.trim();
};

async function getAgent() {
  if (!agentPromise) {
    agentPromise = (async () => {
      const agent = new ConduitAgent({
        baseUrl: requireEnv('BASE_URL'),
        tenantId: requireEnv('TENANT_ID'),
        agentId: requireEnv('AGENT_ID'),
        tenantApiKey: requireEnv('TENANT_API_KEY'),
        agentPrivateKey: await readPrivateKey(),
      });

      await agent.ready();
      return agent;
    })();
  }

  return agentPromise;
}

const normalizeHeaders = (init) => {
  if (!init) {
    return undefined;
  }

  if (typeof Headers !== 'undefined' && init instanceof Headers) {
    const record = {};
    init.forEach((value, key) => {
      record[key] = value;
    });
    return record;
  }

  if (Array.isArray(init)) {
    const record = {};
    for (const [key, value] of init) {
      record[key] = value;
    }
    return record;
  }

  if (typeof init === 'object' && init !== null) {
    return { ...init };
  }

  return undefined;
};

const normalizeBody = (body) => {
  if (body === undefined || body === null) {
    return undefined;
  }

  if (typeof body === 'string') {
    return body;
  }

  if (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) {
    return body.toString();
  }

  throw new Error('Only string request bodies are supported by conduitFetch.');
};

const buildRequest = (input, init = {}) => {
  let url;

  if (typeof input === 'string') {
    url = input;
  } else if (input instanceof URL) {
    url = input.toString();
  } else {
    throw new Error('Unsupported fetch input. Provide a URL string.');
  }

  const headers = normalizeHeaders(init.headers);
  const payload = normalizeBody(init.body);

  const request = { url };

  if (init.method) {
    request.method = init.method;
  }

  if (headers) {
    request.headers = headers;
  }

  if (payload !== undefined) {
    request.payload = payload;
  }

  return request;
};

const createResponse = (request, result) => {
  const { response } = result.data;
  const headersEntries = Object.entries(response.headers ?? {});
  const headers = typeof Headers !== 'undefined' ? new Headers(headersEntries) : Object.fromEntries(headersEntries);
  const encoding = response.body_encoding;
  const body = response.body;

  const decodeText = () => {
    if (encoding === 'json') {
      return JSON.stringify(body);
    }

    if (encoding === 'base64') {
      return Buffer.from(typeof body === 'string' ? body : '', 'base64').toString('utf8');
    }

    return typeof body === 'string' ? body : String(body ?? '');
  };

  const decodeArrayBuffer = () => {
    if (encoding === 'base64') {
      return Buffer.from(typeof body === 'string' ? body : '', 'base64');
    }

    return Buffer.from(decodeText(), 'utf8');
  };

  return {
    url: request.url,
    status: response.status,
    statusText: response.status_text,
    ok: response.status >= 200 && response.status < 300,
    headers,
    async text() {
      return decodeText();
    },
    async json() {
      if (encoding === 'json') {
        return body;
      }

      return JSON.parse(decodeText());
    },
    async arrayBuffer() {
      return decodeArrayBuffer();
    },
  };
};

export const conduitFetch = async (input, init) => {
  const agent = await getAgent();
  const request = buildRequest(input, init);
  const result = await agent.http(request.url, {
    method: request.method,
    headers: request.headers,
    payload: request.payload,
  });

  return createResponse(request, result);
};
`;

  await fs.writeFile(targetPath, content);
  return true;
}

async function applyFileTransforms(files, adapterPath, autoApprove) {
  const modified = [];

  for (const file of files) {
    const result = await transformFile(file, adapterPath);

    if (!result.changed) {
      if (result.skipped) {
        console.log(chalk.yellow(`Skipping ${path.relative(process.cwd(), file)}: ${result.reason}`));
      }
      continue;
    }

    const rel = path.relative(process.cwd(), file);
    const approved = await confirmChange(autoApprove, `Update ${rel} (${result.replacements} fetch calls)?`);

    if (!approved) {
      continue;
    }

    await fs.writeFile(file, result.updated);
    modified.push({ file, replacements: result.replacements });
  }

  return modified;
}

async function runNpmInstall(projectDir, autoApprove) {
  const approved = await confirmChange(autoApprove, 'Run npm install to install updated dependencies?');

  if (!approved) {
    return false;
  }

  await new Promise((resolve, reject) => {
    const child = spawn('npm', ['install'], {
      cwd: projectDir,
      stdio: 'inherit',
    });

    child.on('exit', (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`npm install exited with code ${code}`));
      }
    });
    child.on('error', reject);
  });

  return true;
}

async function main() {
  const answers = await promptIntegrationUser();
  const projectDir = path.resolve(process.cwd(), answers.projectDir);

  if (!(await fs.pathExists(projectDir))) {
    throw new Error(`Project directory not found: ${projectDir}`);
  }

  const packagePath = path.join(projectDir, 'package.json');

  if (!(await fs.pathExists(packagePath))) {
    throw new Error('package.json not found in the selected project.');
  }

  const keyPair = await generateKeyPair();
  const agentId = answers.agentId && answers.agentId.length > 0 ? answers.agentId : null;
  const agentName = answers.agentName && answers.agentName.length > 0 ? answers.agentName : undefined;

  const spinner = ora('Registering agent with Conduit');
  const shouldRegister = await confirmChange(answers.autoApprove, 'Register this agent with Conduit now?');

  if (!shouldRegister) {
    throw new Error('Agent registration is required to continue.');
  }

  spinner.start();

  let tenantId = '';
  let tenantName = answers.tenantName ? answers.tenantName.trim() : '';
  let tenantApiKey = answers.tenantApiKey ? answers.tenantApiKey.trim() : '';
  let resolvedAgentId = agentId ?? '';
  let resolvedAgentName = agentName;

  try {
    if (answers.authMethod === 'pat') {
      const setupResult = await registerAgentWithPat({
        baseUrl: answers.baseUrl,
        personalAccessToken: answers.personalAccessToken,
        agentId,
        agentName,
        publicKeyB64Url: keyPair.publicKeyB64Url,
      });

      tenantId = setupResult?.tenant?.id ?? '';
      tenantName = setupResult?.tenant?.name ?? tenantName;
      resolvedAgentId = setupResult?.agent?.id ?? resolvedAgentId;
      resolvedAgentName = setupResult?.agent?.name ?? resolvedAgentName;
      tenantApiKey = setupResult?.tenant_api_key?.api_key ?? tenantApiKey;

      if (!tenantApiKey) {
        throw new Error('Agent setup completed but no tenant API key was issued. Generate one in the dashboard and re-run the integration.');
      }
    } else {
      const response = await registerAgent({
        baseUrl: answers.baseUrl,
        tenantName: answers.tenantName,
        tenantApiKey,
        tenantId,
        agentId,
        agentName,
        publicKeyB64Url: keyPair.publicKeyB64Url,
      });

      tenantId = response.tenant_id ?? tenantId;
      tenantName = response.tenant_name ?? tenantName;
      resolvedAgentId = response.agent_id ?? resolvedAgentId;
      resolvedAgentName = response.agent_name ?? resolvedAgentName;
    }

    if (!tenantId) {
      throw new Error('Unable to determine tenant ID from the registration response.');
    }

    if (!resolvedAgentId) {
      throw new Error('Unable to determine agent ID from the registration response.');
    }

    spinner.succeed('Agent registered');
  } catch (error) {
    spinner.fail('Registration failed');
    throw error;
  }

  const keyPath = path.resolve(projectDir, answers.keyPath);
  const relativeKeyPath = path.relative(projectDir, keyPath) || path.basename(keyPath);

  const wroteKey = await confirmChange(answers.autoApprove, `Write private key to ${relativeKeyPath}?`);

  if (wroteKey) {
    await writePrivateKey(keyPath, keyPair.privateKeyB64Url);
  }

  const envUpdates = [
    ['BASE_URL', answers.baseUrl],
    ['TENANT_ID', tenantId],
    ['TENANT_API_KEY', tenantApiKey],
    ['AGENT_ID', resolvedAgentId],
  ];

  if (resolvedAgentName) {
    envUpdates.push(['AGENT_NAME', resolvedAgentName]);
  }

  if (tenantName) {
    envUpdates.push(['TENANT_NAME', tenantName]);
  }

  if (wroteKey) {
    envUpdates.push(['AGENT_PRIVATE_KEY_PATH', relativeKeyPath.startsWith('.') ? relativeKeyPath : `./${relativeKeyPath}`]);
  }

  await updateEnvFile(projectDir, answers.autoApprove, envUpdates);

  const { changed: depsChanged } = await updatePackageJson(projectDir, answers.autoApprove);

  const adapterCreated = await writeAdapterFile(projectDir, answers.adapterPath, answers.autoApprove);

  const scanDirs = normalizeScanDirectories(projectDir, answers.scanDirs ?? '');
  const files = await findCandidateFiles(scanDirs);
  const modifiedFiles = await applyFileTransforms(files, path.resolve(projectDir, answers.adapterPath), answers.autoApprove);

  if (depsChanged) {
    try {
      await runNpmInstall(projectDir, answers.autoApprove);
    } catch (error) {
      console.warn(chalk.yellow(`npm install failed: ${error instanceof Error ? error.message : String(error)}`));
    }
  }

  console.log('\nIntegration summary:');
  console.log(`  Agent ID: ${chalk.cyan(resolvedAgentId)}`);
  if (resolvedAgentName) {
    console.log(`  Agent name: ${chalk.cyan(resolvedAgentName)}`);
  }
  console.log(`  Tenant ID: ${chalk.cyan(tenantId)}`);
  console.log(`  Adapter module: ${chalk.cyan(answers.adapterPath)}`);
  console.log(`  Files updated: ${chalk.cyan(String(modifiedFiles.length))}`);
  if (adapterCreated) {
    console.log('  Adapter helper created.');
  }
  console.log('  Update your code to import conduitFetch where needed.');
}

main().catch((error) => {
  console.error(chalk.red(error instanceof Error ? error.message : String(error)));
  process.exit(1);
});

