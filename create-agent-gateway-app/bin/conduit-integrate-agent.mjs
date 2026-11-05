#!/usr/bin/env node

import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';

import chalk from 'chalk';
import fs from 'fs-extra';
import fetch from 'node-fetch';
import ora from 'ora';
import prompts from 'prompts';
import { getPublicKey, hashes as edHashes, utils as edUtils } from '@noble/ed25519';

import { readGatepointEnv } from '../lib/env.mjs';
import { assertPartnerSdkBuilt, partnerSdkDependency, resolvePartnerSdkRoot } from '../lib/partner-sdk.mjs';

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

const DEFAULT_BASE_URL = readGatepointEnv('BASE_URL') ?? 'https://api.conduit.run';
const FUNCTION_PROXY_DIR = '.gatepoint';
const FUNCTION_PROXY_FILENAME_BASE = 'gatepoint-function-proxy';
// Projects integrated before the rename have their bootstrap here; it is reused so a
// re-run does not add a second bootstrap import.
const LEGACY_FUNCTION_PROXY_DIR = '.conduit';
const LEGACY_FUNCTION_PROXY_FILENAME_BASE = 'conduit-function-proxy';

function toBase64Url(buffer) {
  return Buffer.from(buffer).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/u, '');
}

function randomPrivateKey() {
  const generator =
    edUtils && typeof edUtils.randomPrivateKey === 'function' ? edUtils.randomPrivateKey : () => randomBytes(32);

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
      format: (value) => (value ? value.trim() : ''),
    },
    {
      type: 'text',
      name: 'agentName',
      message: 'Agent display name',
      validate: (value) => (value && value.trim().length > 0 ? true : 'Agent name is required.'),
      format: (value) => (value ? value.trim() : ''),
    },
    {
      type: 'text',
      name: 'agentId',
      message: 'Agent ID (leave blank to create new)',
      format: (value) => (value ? value.trim() : ''),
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
      name: 'keyPath',
      message: 'Where should the private key be stored?',
      initial: '.gatepoint/agent.ed25519',
      validate: (value) => (value && value.trim().length > 0 ? true : 'Key path is required.'),
    },
    {
      type: 'text',
      name: 'decoratorTargets',
      message: 'Files that should import conduit/fetch-auto (comma separated)',
      initial: 'src/agent.ts',
    },
    {
      type: 'text',
      name: 'functionProxyModules',
      message: 'Modules exporting classes to register with the function proxy (comma separated)',
      initial: '',
    },
    {
      type: 'confirm',
      name: 'autoApprove',
      message: 'Auto-approve all modifications?',
      initial: false,
    },
    {
      type: (prev, values) => (values.authMethod === 'pat' ? 'confirm' : null),
      name: 'shouldGeneratePolicy',
      message: 'Would you like to generate a guardrail policy now?',
      initial: true,
    },
    {
      type: (prev, values) => (values.authMethod === 'pat' && values.shouldGeneratePolicy ? 'text' : null),
      name: 'policyPrompt',
      message: 'Describe the guardrail policy you want to generate (leave blank to skip)',
      format: (value) => (value ? value.trim() : ''),
    },
    {
      type: (prev, values) => (values.authMethod === 'pat' && values.shouldGeneratePolicy ? 'text' : null),
      name: 'policyPath',
      message: 'Where should the generated policy be saved?',
      initial: 'policies/agent-policy.json',
      format: (value) => (value ? value.trim() : ''),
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

async function updatePackageJson(projectDir, autoApprove, partnerSdkRoot) {
  const packagePath = path.join(projectDir, 'package.json');

  if (!(await fs.pathExists(packagePath))) {
    throw new Error(`package.json not found in ${projectDir}`);
  }

  const packageJson = await fs.readJson(packagePath);
  packageJson.dependencies = packageJson.dependencies ?? {};

  const desiredDependencies = {
    '@noble/ed25519': '^3.0.0',
    dotenv: '^16.4.5',
    conduit: partnerSdkDependency(partnerSdkRoot, projectDir),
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

function parseDecoratorTargets(projectDir, answer) {
  if (!answer) {
    return [];
  }

  return answer
    .split(/[\n,]/u)
    .map((segment) => segment.trim())
    .filter(Boolean)
    .map((segment) => path.resolve(projectDir, segment));
}

function parseFunctionProxyModules(projectDir, answer) {
  if (!answer) {
    return [];
  }

  return answer
    .split(/[\n,]/u)
    .map((segment) => segment.trim())
    .filter(Boolean)
    .map((segment) => path.resolve(projectDir, segment));
}

const FETCH_AUTO_IMPORT_PATTERN = /import\s+['"]conduit\/fetch-auto['"];?|from\s+['"]conduit\/fetch-auto['"]/u;

function insertFetchAutoImport(content) {
  if (FETCH_AUTO_IMPORT_PATTERN.test(content)) {
    return { changed: false, updated: content };
  }

  const lines = content.split(/\r?\n/u);
  let lastImportIndex = -1;

  for (let index = 0; index < lines.length; index += 1) {
    if (/^\s*import\s/u.test(lines[index])) {
      lastImportIndex = index;
    }
  }

  const statement = "import 'conduit/fetch-auto';";

  if (lastImportIndex === -1) {
    return { changed: true, updated: `${statement}\n${content}` };
  }

  const before = lines.slice(0, lastImportIndex + 1);
  const after = lines.slice(lastImportIndex + 1);
  const updated = `${before.join('\n')}\n${statement}\n${after.join('\n')}`;

  return { changed: true, updated };
}

async function prepareDecoratorImport(filePath) {
  const original = await fs.readFile(filePath, 'utf8');
  const esmCandidate = /\bimport\s+/u.test(original) || /export\s+(?:const|function|class|default)/u.test(original);

  if (!esmCandidate) {
    return { changed: false, skipped: true, reason: 'File does not appear to use ES modules.' };
  }

  const { changed, updated } = insertFetchAutoImport(original);

  if (!changed) {
    return { changed: false };
  }

  return { changed: true, updated };
}

async function applyDecoratorImports(projectDir, targets, autoApprove) {
  const results = [];

  for (const target of targets) {
    if (!(await fs.pathExists(target))) {
      console.log(chalk.yellow(`Skipping missing file ${path.relative(projectDir, target)}`));
      continue;
    }

    const preparation = await prepareDecoratorImport(target);
    const rel = path.relative(process.cwd(), target);

    if (preparation.skipped) {
      console.log(chalk.yellow(`Skipping ${rel}: ${preparation.reason}`));
      continue;
    }

    if (!preparation.changed) {
      console.log(chalk.gray(`No changes needed for ${rel}`));
      continue;
    }

    const approved = await confirmChange(autoApprove, `Add conduit/fetch-auto import to ${rel}?`);

    if (!approved) {
      continue;
    }

    await fs.writeFile(target, preparation.updated);
    results.push(target);
  }

  return results;
}

function determineFunctionProxyExtension(targets, modulePaths) {
  const hasTypeScriptTarget = targets.some((target) => /\.[cm]?tsx?$/u.test(target));
  const hasTypeScriptModule = modulePaths.some((modulePath) => /\.[cm]?tsx?$/u.test(modulePath));

  return hasTypeScriptTarget || hasTypeScriptModule ? 'ts' : 'js';
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

function buildFunctionProxyModuleContent({ projectDir, outputPath, modulePaths, useTypeScript }) {
  const importEntries = modulePaths.map((absolute, index) => {
    const relativeToOutput = path.relative(path.dirname(outputPath), absolute).replace(/\\/g, '/');
    let importPath = relativeToOutput.startsWith('.') ? relativeToOutput : `./${relativeToOutput}`;

    if (useTypeScript) {
      importPath = importPath.replace(/\.(cts|mts|tsx?|d\.[^./]+)$/iu, '');
    }

    const source = path.relative(projectDir, absolute).replace(/\\/g, '/');
    return {
      identifier: `Module${index}`,
      importPath,
      source,
    };
  });

  const lines = [];
  lines.push("import { registerFunctionProxy } from 'conduit/function/auto';");

  importEntries.forEach(({ identifier, importPath }) => {
    lines.push(`import * as ${identifier} from '${importPath}';`);
  });

  lines.push('');
  lines.push('const modules = [');
  importEntries.forEach(({ identifier, source }) => {
    lines.push(`  { module: ${identifier}, source: '${source}' },`);
  });
  lines.push('] as const;');
  lines.push('');
  lines.push('const registerModuleExports = (module, source) => {');
  lines.push('  for (const [exportName, exported] of Object.entries(module)) {');
  lines.push("    if (typeof exported !== 'function') {");
  lines.push('      continue;');
  lines.push('    }');
  lines.push('');
  lines.push('    const prototype = exported.prototype;');
  lines.push('');
  lines.push('    if (!prototype || typeof prototype !== "object") {');
  lines.push('      continue;');
  lines.push('    }');
  lines.push('');
  lines.push('    const methodNames = Object.getOwnPropertyNames(prototype).filter((name) => name !== "constructor");');
  lines.push('');
  lines.push('    if (methodNames.length === 0) {');
  lines.push('      continue;');
  lines.push('    }');
  lines.push('');
  lines.push('    const namespaceParts = source');
  lines.push("      .replace(/\\.[^./]+$/u, '')");
  lines.push('      .split(/[\\\\/]+/u)');
  lines.push('      .filter(Boolean);');
  lines.push('');
  lines.push("    const exportLabel = exportName === 'default' ? exported.name ?? 'default' : exportName;");
  lines.push('');
  lines.push('    if (exportLabel) {');
  lines.push('      namespaceParts.push(String(exportLabel));');
  lines.push('    }');
  lines.push('');
  lines.push("    const namespace = namespaceParts.join('.')");
  lines.push('    const options = namespace ? { namespace } : undefined;');
  lines.push('');
  lines.push('    registerFunctionProxy(exported, options);');
  lines.push('  }');
  lines.push('};');
  lines.push('');
  lines.push('for (const entry of modules) {');
  lines.push('  registerModuleExports(entry.module, entry.source);');
  lines.push('}');
  lines.push('');

  return `${lines.join('\n')}\n`;
}

async function generateFunctionProxyModule({ projectDir, modulePaths, autoApprove, targets }) {
  if (modulePaths.length === 0) {
    return { generated: false };
  }

  const uniqueModulePaths = [...new Set(modulePaths)];
  const extension = determineFunctionProxyExtension(targets, uniqueModulePaths);
  const legacyOutputPath = path.join(
    projectDir,
    LEGACY_FUNCTION_PROXY_DIR,
    `${LEGACY_FUNCTION_PROXY_FILENAME_BASE}.${extension}`,
  );
  const outputPath = (await fs.pathExists(legacyOutputPath))
    ? legacyOutputPath
    : path.join(projectDir, FUNCTION_PROXY_DIR, `${FUNCTION_PROXY_FILENAME_BASE}.${extension}`);

  const content = buildFunctionProxyModuleContent({
    projectDir,
    outputPath,
    modulePaths: uniqueModulePaths,
    useTypeScript: extension === 'ts',
  });

  const relativeOutput = path.relative(projectDir, outputPath).replace(/\\/g, '/');
  const sources = uniqueModulePaths.map((modulePath) => path.relative(projectDir, modulePath).replace(/\\/g, '/'));
  const message = `Write function proxy bootstrap to ${relativeOutput} for ${sources.join(', ')}?`;

  const approved = await confirmChange(autoApprove, message);

  if (!approved) {
    return { generated: false, reason: 'denied', extension };
  }

  await fs.outputFile(outputPath, content);
  return {
    generated: true,
    outputPath,
    extension,
    moduleCount: uniqueModulePaths.length,
  };
}

function buildFunctionProxyImportPath(targetPath, modulePath, useTypeScript) {
  let relative = path.relative(path.dirname(targetPath), modulePath).replace(/\\/g, '/');

  if (!relative.startsWith('.')) {
    relative = `./${relative}`;
  }

  if (useTypeScript) {
    relative = relative.replace(/\.(cts|mts|tsx?|d\.[^./]+)$/iu, '');
  }

  return relative;
}

function insertSideEffectImport(content, importPath) {
  const importPattern = new RegExp(`import\\s+['"]${escapeRegExp(importPath)}['"];?`, 'u');

  if (importPattern.test(content)) {
    return { changed: false, updated: content };
  }

  const lines = content.split(/\r?\n/u);
  let lastImportIndex = -1;

  for (let index = 0; index < lines.length; index += 1) {
    if (/^\s*import\s/u.test(lines[index])) {
      lastImportIndex = index;
    }
  }

  const statement = `import '${importPath}';`;

  if (lastImportIndex === -1) {
    return { changed: true, updated: `${statement}\n${content}` };
  }

  const before = lines.slice(0, lastImportIndex + 1);
  const after = lines.slice(lastImportIndex + 1);
  const updated = `${before.join('\n')}\n${statement}\n${after.join('\n')}`;

  return { changed: true, updated };
}

async function applyFunctionProxyImports(projectDir, targets, modulePath, autoApprove, useTypeScript) {
  const results = [];

  for (const target of targets) {
    if (!(await fs.pathExists(target))) {
      continue;
    }

    const importPath = buildFunctionProxyImportPath(target, modulePath, useTypeScript);
    const original = await fs.readFile(target, 'utf8');
    const { changed, updated } = insertSideEffectImport(original, importPath);

    if (!changed) {
      continue;
    }

    const rel = path.relative(projectDir, target);
    const approved = await confirmChange(autoApprove, `Add function proxy bootstrap import to ${rel}?`);

    if (!approved) {
      continue;
    }

    await fs.writeFile(target, updated);
    results.push(target);
  }

  return results;
}

async function maybeGeneratePolicy({
  baseUrl,
  authMethod,
  personalAccessToken,
  tenantId,
  agentId,
  projectDir,
  shouldGeneratePolicy,
  policyPrompt,
  policyPath,
}) {
  if (authMethod !== 'pat') {
    console.log(
      chalk.yellow(
        '\nPolicy generation requires a personal access token. You can create guardrails later from the dashboard.',
      ),
    );
    return { generated: false, reason: 'no-pat' };
  }

  if (!personalAccessToken) {
    console.log(chalk.yellow('Skipping policy generation because no personal access token was provided.'));
    return { generated: false, reason: 'missing-token' };
  }

  let wantsPolicy = shouldGeneratePolicy;

  if (typeof wantsPolicy !== 'boolean') {
    const response = await prompts({
      type: 'confirm',
      name: 'shouldGenerate',
      message: 'Would you like to generate a guardrail policy now?',
      initial: true,
    });

    wantsPolicy = Boolean(response.shouldGenerate);
  }

  if (!wantsPolicy) {
    console.log(chalk.yellow('Skipping policy generation — not requested.'));
    return { generated: false, reason: 'declined' };
  }

  let description = policyPrompt?.trim();

  if (!description) {
    const response = await prompts({
      type: 'text',
      name: 'policyPrompt',
      message: 'Describe the guardrail policy you want to generate (leave blank to skip)',
    });

    description = response.policyPrompt?.trim();
  }

  if (!description) {
    console.log(chalk.yellow('Skipping policy generation — no description provided.'));
    return { generated: false, reason: 'no-description' };
  }

  const defaultPolicyFile = path.join('policies', `${agentId || 'agent'}-policy.json`);
  let trimmedPolicyPath = policyPath?.trim();

  const normalizePolicyPath = (candidate) => {
    if (!candidate) {
      return candidate;
    }

    if (candidate === 'policies/agent-policy.json') {
      return defaultPolicyFile;
    }

    return candidate;
  };

  trimmedPolicyPath = normalizePolicyPath(trimmedPolicyPath);

  if (!trimmedPolicyPath) {
    const response = await prompts({
      type: 'text',
      name: 'policyPath',
      message: 'Where should the generated policy be saved?',
      initial: defaultPolicyFile,
      validate: (value) => (value && value.trim().length > 0 ? true : 'Please provide a file path.'),
    });

    trimmedPolicyPath = normalizePolicyPath(response.policyPath?.trim());
  }

  if (!trimmedPolicyPath) {
    console.log(chalk.yellow('Skipping policy generation — no file path provided.'));
    return { generated: false, reason: 'no-path' };
  }

  const spinner = ora('Generating policy with Gatepoint').start();
  const scope = { tenant_id: tenantId, agent_id: agentId };
  const headers = {
    'content-type': 'application/json',
    'x-root-admin-token': personalAccessToken,
  };

  try {
    spinner.text = 'Requesting policy from Gatepoint';
    const generateResponse = await fetch(new URL('/v1/dashboard/policies/generate', baseUrl), {
      method: 'POST',
      headers,
      body: JSON.stringify({ description, scope }),
    });

    if (!generateResponse.ok) {
      const errorBody = await generateResponse.text();
      throw new Error(
        `Policy generation failed: ${generateResponse.status} ${generateResponse.statusText}${errorBody ? ` - ${errorBody}` : ''}`,
      );
    }

    const generateResult = await generateResponse.json();
    const policy = generateResult?.policy;

    if (!policy || typeof policy !== 'object') {
      throw new Error('Gatepoint returned an unexpected policy payload.');
    }

    spinner.text = 'Saving policy locally';
    const resolvedPolicyPath = path.resolve(projectDir, trimmedPolicyPath);
    await fs.mkdirp(path.dirname(resolvedPolicyPath));
    await fs.writeFile(resolvedPolicyPath, `${JSON.stringify(policy, null, 2)}\n`);

    spinner.text = 'Registering policy with Gatepoint';
    const createResponse = await fetch(new URL('/v1/dashboard/policies', baseUrl), {
      method: 'POST',
      headers,
      body: JSON.stringify({ policy, is_enabled: true }),
    });

    if (!createResponse.ok) {
      if (createResponse.status === 409) {
        const identifier =
          typeof policy.policy_id === 'string' && policy.policy_id.trim().length > 0
            ? policy.policy_id.trim()
            : `${agentId}-policy`;

        const updateResponse = await fetch(
          new URL(`/v1/dashboard/policies/${encodeURIComponent(identifier)}`, baseUrl),
          {
            method: 'PUT',
            headers,
            body: JSON.stringify({ policy }),
          },
        );

        if (!updateResponse.ok) {
          const updateBody = await updateResponse.text();
          throw new Error(
            `Failed to update existing policy: ${updateResponse.status} ${updateResponse.statusText}${updateBody ? ` - ${updateBody}` : ''}`,
          );
        }
      } else {
        const createBody = await createResponse.text();
        throw new Error(
          `Failed to save policy: ${createResponse.status} ${createResponse.statusText}${createBody ? ` - ${createBody}` : ''}`,
        );
      }
    }

    spinner.succeed('Policy generated and saved');
    return { generated: true, policyPath: trimmedPolicyPath };
  } catch (error) {
    spinner.fail('Policy generation failed');
    console.error(chalk.yellow(error instanceof Error ? error.message : String(error)));
    return { generated: false, reason: 'error' };
  }
}

async function runNpmInstall(projectDir, autoApprove) {
  const approved = await confirmChange(autoApprove, 'Run npm install to install updated dependencies?');

  if (!approved) {
    return false;
  }

  await new Promise((resolve, reject) => {
    const child = spawn(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['install'], {
      cwd: projectDir,
      stdio: 'inherit',
      shell: process.platform === 'win32',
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
  const partnerSdkRoot = await resolvePartnerSdkRoot();
  await assertPartnerSdkBuilt(partnerSdkRoot);
  const answers = await promptIntegrationUser();
  const projectDirInput = answers.projectDir ? answers.projectDir.trim() : '';
  const projectDir = path.resolve(process.cwd(), projectDirInput);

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

  const spinner = ora('Registering agent with Gatepoint');
  const shouldRegister = await confirmChange(answers.autoApprove, 'Register this agent with Gatepoint now?');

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
        throw new Error(
          'Agent setup completed but no tenant API key was issued. Generate one in the dashboard and re-run the integration.',
        );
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

  const defaultKeyFileName = 'agent.ed25519';
  const keyPathInput = answers.keyPath.trim();
  let keyPath = path.resolve(projectDir, keyPathInput);

  const endsWithSlash = /[\\/]$/.test(keyPathInput);

  if (endsWithSlash) {
    keyPath = path.join(keyPath, defaultKeyFileName);
    console.log(
      chalk.yellow(
        `Provided key path appears to be a directory. Using ${path.relative(projectDir, keyPath)} for the private key.`,
      ),
    );
  } else if (await fs.pathExists(keyPath)) {
    const stats = await fs.stat(keyPath);

    if (stats.isDirectory()) {
      keyPath = path.join(keyPath, defaultKeyFileName);
      console.log(
        chalk.yellow(
          `Provided key path is a directory. Using ${path.relative(projectDir, keyPath)} for the private key.`,
        ),
      );
    }
  }

  const relativeKeyPath = path.relative(projectDir, keyPath) || path.basename(keyPath);

  const wroteKey = await confirmChange(answers.autoApprove, `Write private key to ${relativeKeyPath}?`);

  if (wroteKey) {
    await writePrivateKey(keyPath, keyPair.privateKeyB64Url);
  }

  const decoratorTargets = parseDecoratorTargets(projectDir, answers.decoratorTargets ?? '');
  const functionProxyModules = parseFunctionProxyModules(projectDir, answers.functionProxyModules ?? '');

  const envUpdates = [
    ['BASE_URL', answers.baseUrl],
    ['TENANT_ID', tenantId],
    ['TENANT_API_KEY', tenantApiKey],
    ['AGENT_ID', resolvedAgentId],
  ];

  if (resolvedAgentName ?? answers.agentName) {
    envUpdates.push(['AGENT_NAME', resolvedAgentName ?? answers.agentName]);
  }

  if (tenantName) {
    envUpdates.push(['TENANT_NAME', tenantName]);
  }

  if (wroteKey) {
    envUpdates.push([
      'AGENT_PRIVATE_KEY_PATH',
      relativeKeyPath.startsWith('.') ? relativeKeyPath : `./${relativeKeyPath}`,
    ]);
  }

  if (functionProxyModules.length > 0) {
    envUpdates.push(['GATEPOINT_FUNCTION_PROXY', '1']);
  }

  await updateEnvFile(projectDir, answers.autoApprove, envUpdates);

  const { changed: depsChanged } = await updatePackageJson(projectDir, answers.autoApprove, partnerSdkRoot);

  const modifiedFiles = await applyDecoratorImports(projectDir, decoratorTargets, answers.autoApprove);

  let functionProxyResult = { generated: false };
  let functionProxyImports = [];

  if (functionProxyModules.length > 0) {
    functionProxyResult = await generateFunctionProxyModule({
      projectDir,
      modulePaths: functionProxyModules,
      autoApprove: answers.autoApprove,
      targets: decoratorTargets,
    });

    if (functionProxyResult.generated) {
      if (decoratorTargets.length === 0) {
        console.log(chalk.yellow('Function proxy bootstrap created. Import it in your entrypoint to enable routing.'));
      } else {
        functionProxyImports = await applyFunctionProxyImports(
          projectDir,
          decoratorTargets,
          functionProxyResult.outputPath,
          answers.autoApprove,
          functionProxyResult.extension === 'ts',
        );
      }
    }
  }

  const policyResult = await maybeGeneratePolicy({
    baseUrl: answers.baseUrl,
    authMethod: answers.authMethod,
    personalAccessToken: answers.personalAccessToken,
    tenantId,
    agentId: resolvedAgentId,
    projectDir,
    shouldGeneratePolicy: answers.shouldGeneratePolicy,
    policyPrompt: answers.policyPrompt,
    policyPath: answers.policyPath,
  });

  if (depsChanged) {
    try {
      await runNpmInstall(projectDir, answers.autoApprove);
    } catch (error) {
      console.warn(chalk.yellow(`npm install failed: ${error instanceof Error ? error.message : String(error)}`));
    }
  }

  console.log('\nIntegration summary:');
  console.log(`  Agent ID: ${chalk.cyan(resolvedAgentId)}`);
  console.log(`  Agent name: ${chalk.cyan(resolvedAgentName ?? answers.agentName)}`);
  console.log(`  Tenant ID: ${chalk.cyan(tenantId)}`);
  console.log(`  Files updated with conduit/fetch-auto: ${chalk.cyan(String(modifiedFiles.length))}`);
  if (functionProxyModules.length > 0) {
    if (functionProxyResult.generated) {
      const bootstrapPath = path.relative(projectDir, functionProxyResult.outputPath).replace(/\\/g, '/');
      console.log(`  Function proxy bootstrap: ${chalk.cyan(bootstrapPath)}`);
      console.log(
        `  Modules registered for function proxy: ${chalk.cyan(String(functionProxyResult.moduleCount ?? 0))}`,
      );
      console.log(`  Files importing function proxy bootstrap: ${chalk.cyan(String(functionProxyImports.length))}`);
    } else {
      console.log('  Function proxy bootstrap: skipped (changes not applied).');
    }
  }
  if (policyResult.generated && policyResult.policyPath) {
    console.log(`  Policy saved to: ${chalk.cyan(policyResult.policyPath)}`);
  }
  console.log('  conduit/fetch-auto now decorates global fetch for policy enforcement.');
  if (functionProxyModules.length > 0) {
    console.log('  Function calls on registered classes now route through Gatepoint when enabled.');
  }
}

main().catch((error) => {
  console.error(chalk.red(error instanceof Error ? error.message : String(error)));
  process.exit(1);
});
