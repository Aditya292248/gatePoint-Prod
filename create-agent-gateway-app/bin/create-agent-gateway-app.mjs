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

import { partnerSdkDependency, resolvePartnerSdkRoot } from '../lib/partner-sdk.mjs';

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

function sanitizeAgentId(value) {
  return value.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
}

function toTitleCase(slug) {
  return slug
    .split(/[-_]+/u)
    .filter(Boolean)
    .map((segment) => segment.charAt(0).toUpperCase() + segment.slice(1))
    .join(' ');
}

async function readExampleDescription(exampleDir) {
  const readmePath = path.join(exampleDir, 'README.md');

  if (!(await fs.pathExists(readmePath))) {
    return null;
  }

  const contents = await fs.readFile(readmePath, 'utf8');
  const lines = contents.split(/\r?\n/u).map((line) => line.trim());
  for (const line of lines) {
    if (!line) {
      continue;
    }

    if (line.startsWith('#')) {
      const title = line.replace(/^#+\s*/u, '').trim();
      if (title) {
        return title;
      }
    } else {
      return line;
    }
  }

  return null;
}

async function loadSdkTemplates(partnerSdkRoot) {
  const sdkExamplesDir = path.join(partnerSdkRoot, 'examples/with-conduit');

  if (!(await fs.pathExists(sdkExamplesDir))) {
    return [];
  }

  const entries = await fs.readdir(sdkExamplesDir, { withFileTypes: true });
  const templates = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue;
    }

    const exampleDir = path.join(sdkExamplesDir, entry.name);
    const agentPath = path.join(exampleDir, 'agent.ts');
    const runPath = path.join(exampleDir, 'run.ts');

    if (!(await fs.pathExists(agentPath)) || !(await fs.pathExists(runPath))) {
      continue;
    }

    const description = (await readExampleDescription(exampleDir))
      ?? `SDK example: ${toTitleCase(entry.name)}`;

    templates.push({
      id: `sdk:${entry.name}`,
      title: `SDK Example – ${toTitleCase(entry.name)}`,
      description,
      kind: 'sdk-example',
      exampleDir,
      agentPath,
      runPath,
    });
  }

  return templates.sort((a, b) => a.title.localeCompare(b.title));
}

const SDK_TEMPLATE_DEPENDENCIES = {
  'city-briefing': { '@noble/ed25519': '^3.0.0', openai: '^4.56.0' },
  ecommerce: { '@noble/ed25519': '^3.0.0' },
  'minimal-http': { '@noble/ed25519': '^3.0.0' },
  'smart-home-extension': { '@noble/ed25519': '^3.0.0' },
};

const SDK_TEMPLATE_ENV = {
  'city-briefing': [
    ['OPENAI_API_KEY', ''],
    ['OPENAI_MODEL', 'gpt-4o-mini'],
    ['DEFAULT_COUNTRY', ''],
    ['DEFAULT_WEBHOOK_URL', ''],
    ['WEBHOOK_URL', ''],
    ['COUNTRY', ''],
    ['TOOL_ID', ''],
  ],
  ecommerce: [
    ['STRIPE_API_KEY', ''],
    ['SENDGRID_API_KEY', ''],
    ['INSIGHTS_WEBHOOK_URL', ''],
    ['DEFAULT_CURRENCY', 'usd'],
    ['PRODUCT_API_BASE', 'http://localhost:4000'],
    ['PRODUCT_ID', 'sku-001'],
    ['BUYER_EMAIL', 'buyer@example.com'],
    ['TOOL_ID', ''],
  ],
  'minimal-http': [],
  'smart-home-extension': [
    ['SMART_HOME_API_BASE_URL', 'https://mock.conduit.house'],
    ['SMART_HOME_CURRENCY', 'USD'],
    ['SMART_HOME_DRY_RUN', 'true'],
    ['SMART_HOME_PLAN_FILE', ''],
  ],
};

function rewriteExampleAgentSource(source) {
  return source
    .replace(/(['"])(?:\.\.\/)+src\//gu, '$1conduit/')
    .replace(/(['"])(?:\.\.\/)+dist\/src\//gu, '$1conduit/');
}

function rewriteExampleRunSource(source) {
  let result = source.replace(/import\s+['"](?:\.\.\/)+load-env\.(?:ts|js)['"];?\s*/gu, '');

  if (!/dotenv\/config/u.test(result)) {
    result = `import 'dotenv/config';\n${result}`;
  }

  return result.replace(/(['"])(?:\.\.\/)+src\//gu, '$1conduit/');
}

function createSdkTemplate(template) {
  const exampleName = template.id.replace(/^sdk:/u, '');
  const dependencies = {
    ...(SDK_TEMPLATE_DEPENDENCIES[exampleName] ?? {}),
  };

  const additionalEnv = SDK_TEMPLATE_ENV[exampleName] ?? [];

  return {
    ...template,
    dependencies,
    getAdditionalEnvEntries: () => additionalEnv,
    async writeSourceFiles(targetDir) {
      const agentSource = rewriteExampleAgentSource(await fs.readFile(template.agentPath, 'utf8'));
      const runSource = rewriteExampleRunSource(await fs.readFile(template.runPath, 'utf8'));

      await fs.outputFile(path.join(targetDir, 'src/agent.ts'), agentSource);
      await fs.outputFile(path.join(targetDir, 'src/index.ts'), runSource);

      const readmePath = path.join(template.exampleDir, 'README.md');
      const targetReadme = path.join(targetDir, 'README.md');

      if ((await fs.pathExists(readmePath)) && !(await fs.pathExists(targetReadme))) {
        await fs.copy(readmePath, targetReadme);
      }
    },
  };
}

function resolveTemplateId(input, templateChoices) {
  if (!input) {
    return null;
  }

  const trimmed = input.trim();

  if (!trimmed) {
    return null;
  }

  const lower = trimmed.toLowerCase();
  const normalizedCandidates = new Set([lower]);
  const sanitized = sanitizeAgentId(lower);

  if (sanitized) {
    normalizedCandidates.add(sanitized);
  }

  for (const template of templateChoices) {
    const templateIdLower = template.id.toLowerCase();

    if (normalizedCandidates.has(templateIdLower)) {
      return template.id;
    }

    if (template.id.startsWith('sdk:')) {
      const slug = template.id.slice('sdk:'.length);
      const slugLower = slug.toLowerCase();
      if (normalizedCandidates.has(slugLower)) {
        return template.id;
      }
    }
  }

  return null;
}

async function loadTemplates(partnerSdkRoot) {
  const sdkTemplatesMeta = await loadSdkTemplates(partnerSdkRoot);
  const sdkTemplates = sdkTemplatesMeta.map(createSdkTemplate);

  const baseTemplate = {
    id: 'starter',
    title: 'Starter project',
    description: 'Basic Conduit agent that makes a single HTTP request.',
    kind: 'starter',
  };

  return [baseTemplate, ...sdkTemplates];
}

async function promptUser(templateChoices, { templateId: presetTemplateId } = {}) {
  if (presetTemplateId) {
    prompts.override({ templateId: presetTemplateId });
  }

  const onCancel = () => {
    console.log(chalk.yellow('\nSetup cancelled by user.')); // eslint-disable-line no-console
    process.exit(1);
  };

  const isInteractive = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const shouldPromptForTemplate = !presetTemplateId;

  const templateHint = templateChoices
    .map((template) => `${template.id} — ${template.title}`)
    .join('\n');

  const questions = [
    {
      type: 'text',
      name: 'projectName',
      message: 'What should your project be called?',
      initial: 'my-agent',
      validate: (value) => (value && value.trim().length > 0 ? true : 'Project name is required.'),
    },
    {
      type: (prev) => (prev ? 'text' : null),
      name: 'targetDir',
      message: 'Where should we create it?',
      initial: (prev) => `./${sanitizeAgentId(prev) || 'my-agent'}`,
      validate: (value) => (value && value.trim().length > 0 ? true : 'Directory is required.'),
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
      message: 'Tenant API key (required; obtain from Gateway dashboard Settings → Tenant API Key)',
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
      name: 'agentName',
      message: 'Agent display name (optional)',
      format: (value) => (value ? value.trim() : ''),
    },
    {
      type: 'text',
      name: 'agentId',
      message: 'Existing agent ID (leave blank to create new)',
      format: (value) => (value ? value.trim() : ''),
    },
    {
      type: 'confirm',
      name: 'generateKey',
      message: 'Generate and store a local Ed25519 key for this agent?',
      initial: true,
    },
    {
      type: (prev, values) => (values.generateKey ? 'text' : null),
      name: 'keyPath',
      message: 'Key file location',
      initial: './agent.ed25519',
      validate: (value) => (value && value.trim().length > 0 ? true : 'Key path is required.'),
    },
    {
      type: (prev, values) => (values.authMethod === 'pat' ? 'confirm' : null),
      name: 'shouldGeneratePolicy',
      message: 'Generate a starter guardrail policy now?',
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
      message: 'Where should we save the generated policy?',
      initial: 'policies/agent-policy.json',
      format: (value) => (value ? value.trim() : ''),
    },
    {
      type: () => {
        if (!shouldPromptForTemplate) {
          return null;
        }

        if (isInteractive) {
          return 'select';
        }

        return 'text';
      },
      name: 'templateId',
      message: () => (isInteractive ? 'Starter template' : 'Starter template (enter template ID)'),
      choices: templateChoices.map((template) => ({
        title: template.title,
        description: template.description,
        value: template.id,
      })),
      initial: () => (isInteractive ? 0 : 'starter'),
      hint: isInteractive ? undefined : templateHint,
      validate: (value) => {
        if (!shouldPromptForTemplate) {
          return true;
        }

        if (isInteractive) {
          return true;
        }

        return resolveTemplateId(value, templateChoices)
          ? true
          : `Unknown template. Available options:\n${templateHint}`;
      },
      format: (value) => {
        if (!shouldPromptForTemplate || isInteractive) {
          return value;
        }

        return resolveTemplateId(value, templateChoices) ?? value;
      },
    },
  ];

  const answers = await prompts(questions, { onCancel });
  return answers;
}

async function ensureTargetDirectory(targetDir) {
  const resolved = path.resolve(process.cwd(), targetDir);

  if (await fs.pathExists(resolved)) {
    const contents = await fs.readdir(resolved);
    if (contents.length > 0) {
      throw new Error(`Target directory ${resolved} already exists and is not empty.`);
    }
  } else {
    await fs.mkdirp(resolved);
  }

  return resolved;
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
      issue_api_key: false,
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

async function readExistingEnvKey(envPath) {
  if (!(await fs.pathExists(envPath))) {
    return null;
  }

  try {
    const contents = await fs.readFile(envPath, 'utf8');
    const lines = contents.split(/\r?\n/);
    
    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed.startsWith('TENANT_API_KEY=')) {
        const value = trimmed.slice('TENANT_API_KEY='.length).trim();
        // Ignore placeholder values
        if (value && value !== '<generate-in-settings>' && !value.startsWith('<')) {
          return value;
        }
      }
    }
  } catch (error) {
    // If we can't read the file, return null and let it proceed
    console.warn(chalk.yellow(`Warning: Could not read existing .env file: ${error.message}`));
  }

  return null;
}

async function writeEnvFile(targetDir, template, values) {
  const envPath = path.join(targetDir, '.env');
  const tenantApiKeyLine = values.tenantApiKey && values.tenantApiKey.trim().length > 0
    ? `TENANT_API_KEY=${values.tenantApiKey.trim()}`
    : 'TENANT_API_KEY=<obtain-from-dashboard>';

  const envLines = [
    `BASE_URL=${values.baseUrl}`,
    `TENANT_ID=${values.tenantId}`,
    tenantApiKeyLine,
    `AGENT_ID=${values.agentId}`,
    `AGENT_PRIVATE_KEY_PATH=${values.keyPath}`,
  ];

  if (values.agentName) {
    envLines.splice(4, 0, `AGENT_NAME=${values.agentName}`);
  }

  if (values.tenantName) {
    envLines.splice(2, 0, `TENANT_NAME=${values.tenantName}`);
  }

  const additionalEntries =
    typeof template.getAdditionalEnvEntries === 'function'
      ? template.getAdditionalEnvEntries(values)
      : [];

  for (const [key, value] of additionalEntries) {
    envLines.push(`${key}=${value}`);
  }

  await fs.writeFile(envPath, `${envLines.join('\n')}\n`);
}

async function maybeGeneratePolicy({
  baseUrl,
  authMethod,
  personalAccessToken,
  tenantId,
  agentId,
  targetDir,
  shouldGeneratePolicy,
  policyPrompt,
  policyPath,
}) {
  if (authMethod !== 'pat') {
    console.log(chalk.yellow('\nPolicy generation requires a personal access token. You can create guardrails later from the dashboard.'));
    return;
  }

  if (!personalAccessToken) {
    console.log(chalk.yellow('Skipping policy generation because no personal access token was provided.'));
    return;
  }

  let wantsPolicy = shouldGeneratePolicy;

  if (typeof wantsPolicy !== 'boolean') {
    const response = await prompts({
      type: 'confirm',
      name: 'shouldGenerate',
      message: 'Would you like to generate a starter guardrail policy now?',
      initial: true,
    });

    wantsPolicy = Boolean(response.shouldGenerate);
  }

  if (!wantsPolicy) {
    console.log(chalk.yellow('Skipping policy generation — not requested.'));
    return;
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
      message: 'Where should we save the generated policy?',
      initial: defaultPolicyFile,
      validate: (value) => (value && value.trim().length > 0 ? true : 'Please provide a file path.'),
    });

    trimmedPolicyPath = normalizePolicyPath(response.policyPath?.trim());
  }

  if (!trimmedPolicyPath) {
    console.log(chalk.yellow('Skipping policy generation — no policy path provided.'));
    return;
  }

  let description = policyPrompt?.trim();

  if (!description) {
    const response = await prompts({
      type: 'text',
      name: 'policyPrompt',
      message: 'Enter policy prompt',
      validate: (value) => (value && value.trim().length > 0 ? true : 'Please provide a short description.'),
    });

    description = response.policyPrompt?.trim();
  }

  if (!description) {
    console.log(chalk.yellow('Skipping policy generation — no description provided.'));
    return;
  }

  const spinner = ora('Generating policy with Conduit').start();
  const scope = { tenant_id: tenantId, agent_id: agentId };
  const headers = {
    'content-type': 'application/json',
    'x-root-admin-token': personalAccessToken,
  };

  try {
    spinner.text = 'Requesting policy from Conduit';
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
      throw new Error('Conduit returned an unexpected policy payload.');
    }

    spinner.text = 'Saving policy locally';
    const resolvedPolicyPath = path.resolve(targetDir, trimmedPolicyPath);
    await fs.mkdirp(path.dirname(resolvedPolicyPath));
    const policyIdentifier = typeof policy.policy_id === 'string' && policy.policy_id.trim().length > 0
      ? policy.policy_id.trim()
      : `${agentId}-policy`;
    await fs.writeFile(resolvedPolicyPath, `${JSON.stringify(policy, null, 2)}\n`);

    spinner.text = 'Registering policy with Conduit';
    const createResponse = await fetch(new URL('/v1/dashboard/policies', baseUrl), {
      method: 'POST',
      headers,
      body: JSON.stringify({ policy, is_enabled: true }),
    });

    if (!createResponse.ok) {
      if (createResponse.status === 409) {
        const updateResponse = await fetch(new URL(`/v1/dashboard/policies/${encodeURIComponent(policyIdentifier)}`, baseUrl), {
          method: 'PUT',
          headers,
          body: JSON.stringify({ policy }),
        });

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
    console.log(
      `Policy written to ${chalk.cyan(path.relative(process.cwd(), resolvedPolicyPath) || resolvedPolicyPath)}`,
    );
  } catch (error) {
    spinner.fail('Policy generation failed');
    console.error(chalk.yellow(error instanceof Error ? error.message : String(error)));
  }
}

async function writeProjectFiles(targetDir, projectName, template, partnerSdkRoot) {
  const partnerSdkSpecifier = partnerSdkDependency(partnerSdkRoot, targetDir);

  const packageJson = {
    name: sanitizeAgentId(projectName) || 'conduit-agent',
    version: '0.1.0',
    private: true,
    type: 'module',
    scripts: {
      start: 'tsx src/index.ts',
    },
    dependencies: {
      conduit: partnerSdkSpecifier,
      dotenv: '^16.4.5',
    },
    devDependencies: {
      '@types/node': '^20.12.7',
      tsx: '^4.20.0',
      typescript: '^5.4.0',
    },
  };

  const tsconfig = {
    compilerOptions: {
      target: 'ES2022',
      module: 'ES2022',
      moduleResolution: 'NodeNext',
      esModuleInterop: true,
      allowSyntheticDefaultImports: true,
      skipLibCheck: true,
      strict: false,
      outDir: 'dist',
    },
    include: ['src'],
  };

  if (typeof template.modifyPackageJson === 'function') {
    await template.modifyPackageJson(packageJson);
  }

  if (typeof template.modifyTsconfig === 'function') {
    await template.modifyTsconfig(tsconfig);
  }

  const dependenciesOverride = template.dependencies ?? {};
  const devDependenciesOverride = template.devDependencies ?? {};

  packageJson.dependencies = { ...packageJson.dependencies, ...dependenciesOverride };
  packageJson.devDependencies = { ...packageJson.devDependencies, ...devDependenciesOverride };

  await fs.writeJson(path.join(targetDir, 'package.json'), packageJson, { spaces: 2 });
  await fs.writeJson(path.join(targetDir, 'tsconfig.json'), tsconfig, { spaces: 2 });

  // Keep the generated agent key and .env (tenant API key) out of version control.
  const gitignorePath = path.join(targetDir, '.gitignore');
  if (!(await fs.pathExists(gitignorePath))) {
    await fs.outputFile(gitignorePath, 'node_modules/\ndist/\n.env\n.env.*\n!.env.example\n*.ed25519\n');
  }

  if (typeof template.writeSourceFiles === 'function') {
    await template.writeSourceFiles(targetDir);
  } else {
    const exampleSource = `import 'dotenv/config';\nimport { promises as fs } from 'node:fs';\nimport { ConduitAgent } from 'conduit';\n\nasync function main() {\n  const privateKey = (await fs.readFile(process.env.AGENT_PRIVATE_KEY_PATH!, 'utf8')).trim();\n\n  const agent = new ConduitAgent({\n    baseUrl: process.env.BASE_URL!,\n    tenantId: process.env.TENANT_ID!,\n    agentId: process.env.AGENT_ID!,\n    agentPrivateKey: privateKey,\n    tenantApiKey: process.env.TENANT_API_KEY!,\n  });\n\n  await agent.ready();\n\n  const result = await agent.http('https://example.org');\n  const status = result.data.response ? result.data.response.status : 'unavailable';\n  console.log('HTTP status:', status);\n}\n\nmain().catch((error) => {\n  console.error(error);\n  process.exit(1);\n});\n`;

    await fs.outputFile(path.join(targetDir, 'src/index.ts'), exampleSource);
  }
}

function installDependencies(targetDir) {
  return new Promise((resolve, reject) => {
    // Try different package managers in order of preference
    const packageManagers = ['npm', 'yarn', 'pnpm'];
    let currentIndex = 0;

    function tryNextPackageManager() {
      if (currentIndex >= packageManagers.length) {
        reject(new Error('No package manager found. Please install npm, yarn, or pnpm.'));
        return;
      }

      const pm = packageManagers[currentIndex];
      console.log(`Trying to install dependencies with ${pm}...`);
      
      const child = spawn(pm, ['install'], {
        cwd: targetDir,
        stdio: 'inherit',
        shell: true, // Use shell to ensure PATH is available
      });

      child.on('exit', (code) => {
        if (code === 0) {
          console.log(`✓ Dependencies installed successfully with ${pm}`);
          resolve();
        } else {
          console.log(`✗ ${pm} failed with code ${code}, trying next package manager...`);
          currentIndex++;
          tryNextPackageManager();
        }
      });

      child.on('error', (error) => {
        if (error.code === 'ENOENT') {
          console.log(`✗ ${pm} not found, trying next package manager...`);
          currentIndex++;
          tryNextPackageManager();
        } else {
          reject(error);
        }
      });
    }

    tryNextPackageManager();
  });
}

function parseCliArgs(argv) {
  const args = { templateId: null };

  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];

    if (value === '--template' || value === '-t') {
      const next = argv[index + 1];
      if (next) {
        args.templateId = next;
        index += 1;
      }
    }
  }

  return args;
}

async function main() {
  const cliArgs = parseCliArgs(process.argv.slice(2));

  let partnerSdkRoot;
  try {
    partnerSdkRoot = await resolvePartnerSdkRoot();
  } catch (error) {
    console.error(chalk.red(error instanceof Error ? error.message : String(error))); // eslint-disable-line no-console
    process.exit(1);
  }

  const templates = await loadTemplates(partnerSdkRoot);
  const resolvedCliTemplateId = resolveTemplateId(cliArgs.templateId, templates);

  if (cliArgs.templateId && !resolvedCliTemplateId) {
    console.error(chalk.red(`Unknown template: ${cliArgs.templateId}`)); // eslint-disable-line no-console
    console.error('Available templates:'); // eslint-disable-line no-console
    for (const template of templates) {
      console.error(`  ${chalk.cyan(template.id)} - ${template.title}`); // eslint-disable-line no-console
    }
    process.exit(1);
  }

  const answers = await promptUser(templates, { templateId: resolvedCliTemplateId });
  const chosenTemplateId = answers.templateId ?? resolvedCliTemplateId;
  const selectedTemplate = templates.find((template) => template.id === chosenTemplateId)
    ?? templates[0];
  const providedAgentId = answers.agentId && answers.agentId.length > 0 ? answers.agentId : null;

  const targetDir = await ensureTargetDirectory(answers.targetDir);
  const envPath = path.join(targetDir, '.env');

  // Check for existing TENANT_API_KEY in .env
  const existingTenantApiKey = await readExistingEnvKey(envPath);
  
  // If using PAT auth and no existing key in .env or answers, prompt for it
  let tenantApiKey = answers.tenantApiKey ? answers.tenantApiKey.trim() : (existingTenantApiKey ?? '');
  
  if (answers.authMethod === 'pat' && !tenantApiKey) {
    const keyPrompt = await prompts({
      type: 'password',
      name: 'tenantApiKey',
      message: 'Enter your Tenant API Key:',
      validate: (value) => (value && value.trim().length > 0 ? true : 'Tenant API Key is required.'),
    });

    if (!keyPrompt.tenantApiKey || !keyPrompt.tenantApiKey.trim()) {
      console.error(chalk.red('❌ Tenant API Key is required to proceed. Please obtain it from your Gateway dashboard (Settings → Tenant API Key).'));
      process.exit(1);
    }

    tenantApiKey = keyPrompt.tenantApiKey.trim();
  }

  const spinner = ora('Generating key pair').start();

  try {
    const keyPair = answers.generateKey ? await generateKeyPair() : null;

    if (!keyPair) {
      throw new Error('Key generation is required for this workflow.');
    }

    spinner.text = 'Registering agent with Conduit';

    let tenantId = '';
    let tenantName = answers.tenantName ? answers.tenantName.trim() : '';
    let resolvedAgentId = providedAgentId ?? '';
    let resolvedAgentName = answers.agentName && answers.agentName.length > 0 ? answers.agentName : undefined;

    if (answers.authMethod === 'pat') {
      const setupResult = await registerAgentWithPat({
        baseUrl: answers.baseUrl,
        personalAccessToken: answers.personalAccessToken,
        agentId: providedAgentId,
        agentName: answers.agentName,
        publicKeyB64Url: keyPair.publicKeyB64Url,
      });

      tenantId = setupResult?.tenant?.id ?? '';
      tenantName = setupResult?.tenant?.name ?? tenantName;
      resolvedAgentId = setupResult?.agent?.id ?? resolvedAgentId;
      resolvedAgentName = setupResult?.agent?.name ?? resolvedAgentName;
      // tenantApiKey remains the value we prompted for or read from .env
    } else {
      const response = await registerAgent({
        baseUrl: answers.baseUrl,
        tenantName: answers.tenantName,
        tenantApiKey,
        agentId: providedAgentId,
        agentName: answers.agentName,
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

    const keyPath = path.resolve(targetDir, answers.keyPath);
    spinner.text = 'Writing private key to disk';
    await writePrivateKey(keyPath, keyPair.privateKeyB64Url);

    spinner.text = 'Scaffolding project files';
    await fs.mkdirp(path.join(targetDir, 'src'));
    await writeProjectFiles(targetDir, answers.projectName, selectedTemplate, partnerSdkRoot);

    spinner.text = 'Writing environment file';
    await writeEnvFile(targetDir, selectedTemplate, {
      baseUrl: answers.baseUrl,
      tenantId,
      tenantName,
      tenantApiKey,
      agentId: resolvedAgentId,
      agentName: resolvedAgentName,
      keyPath: path.relative(targetDir, keyPath) || './agent.ed25519',
      privateKeyB64Url: keyPair.privateKeyB64Url,
    });

    spinner.text = 'Installing dependencies';
    try {
      await installDependencies(targetDir);
    } catch (error) {
      spinner.warn('Dependency installation failed');
      console.log(chalk.yellow(`\n⚠️  ${error.message}`));
      console.log(chalk.yellow('You can manually install dependencies later by running:'));
      console.log(chalk.cyan(`  cd ${path.relative(process.cwd(), targetDir) || '.'}`));
      console.log(chalk.cyan('  npm install  # or yarn install, or pnpm install'));
    }

    spinner.succeed('Project ready');

    console.log('');
    console.log(`  Agent ID:   ${chalk.cyan(resolvedAgentId)}`); // eslint-disable-line no-console
    if (resolvedAgentName) {
      console.log(`  Agent name: ${chalk.cyan(resolvedAgentName)}`); // eslint-disable-line no-console
    }

    console.log('\nNext steps:'); // eslint-disable-line no-console
    console.log(`  ${chalk.cyan(`cd ${path.relative(process.cwd(), targetDir) || '.'}`)}`);
    console.log(`  ${chalk.cyan('npm start')}`);
    console.log('\nConfiguration saved to .env. Your private key is stored at:', chalk.green(keyPath));
    console.log('Template selected:', chalk.cyan(selectedTemplate.title));
    if (tenantApiKey && tenantApiKey.trim().length > 0 && tenantApiKey !== '<obtain-from-dashboard>') {
      console.log(chalk.green('✓ Tenant API key saved to your environment file.'));
    } else {
      console.log(
        chalk.yellow(
          '⚠️  TENANT_API_KEY not set. This CLI requires a valid Tenant API Key from your Gateway dashboard (Settings → Tenant API Key).',
        ),
      );
    }

    console.log('');

    await maybeGeneratePolicy({
      baseUrl: answers.baseUrl,
      authMethod: answers.authMethod,
      personalAccessToken: answers.personalAccessToken,
      tenantId,
      agentId: resolvedAgentId,
      targetDir,
      shouldGeneratePolicy: answers.shouldGeneratePolicy,
      policyPrompt: answers.policyPrompt,
      policyPath: answers.policyPath,
    });
  } catch (error) {
    spinner.fail('Setup failed');
    console.error(chalk.red(error instanceof Error ? error.message : String(error))); // eslint-disable-line no-console
    process.exit(1);
  }
}

main();
