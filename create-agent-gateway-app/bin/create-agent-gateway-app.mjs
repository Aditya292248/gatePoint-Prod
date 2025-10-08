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

function sanitizeAgentId(value) {
  return value.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
}

async function promptUser() {
  const onCancel = () => {
    console.log(chalk.yellow('\nSetup cancelled by user.')); // eslint-disable-line no-console
    process.exit(1);
  };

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
      name: 'agentAlias',
      message: 'Agent alias (letters, numbers, dashes)',
      initial: 'support-bot',
      validate: (value) => {
        if (!value) {
          return 'Agent alias is required.';
        }

        const cleaned = sanitizeAgentId(value);
        if (!cleaned) {
          return 'Alias must include at least one alphanumeric character.';
        }

        if (cleaned.length > 64) {
          return 'Alias must be 64 characters or fewer.';
        }

        return true;
      },
      format: (value) => sanitizeAgentId(value),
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

async function registerAgent({ baseUrl, tenantId, tenantName, tenantApiKey, agentId, publicKeyB64Url }) {
  const url = new URL('/v1/agents/register', baseUrl);
  const payload = {
    agent_id: agentId,
    agent_pubkey_b64url: publicKeyB64Url,
  };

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

async function registerAgentWithPat({ baseUrl, personalAccessToken, agentId, agentAlias, publicKeyB64Url }) {
  const url = new URL('/v1/dashboard/agent-setup', baseUrl);
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-root-admin-token': personalAccessToken,
    },
    body: JSON.stringify({
      agent_id: agentId,
      agent_alias: agentAlias,
      agent_name: agentAlias,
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

async function writeEnvFile(targetDir, values) {
  const envLines = [
    `BASE_URL=${values.baseUrl}`,
    `TENANT_ID=${values.tenantId}`,
    `TENANT_API_KEY=${values.tenantApiKey}`,
    `AGENT_ID=${values.agentId}`,
    `AGENT_PRIVATE_KEY_PATH=${values.keyPath}`,
  ];

  if (values.tenantName) {
    envLines.splice(2, 0, `TENANT_NAME=${values.tenantName}`);
  }

  await fs.writeFile(path.join(targetDir, '.env'), `${envLines.join('\n')}\n`);
}

async function writeProjectFiles(targetDir, projectName) {
  const partnerSdkRoot = path.resolve(__dirname, '../partner-sdk');
  let partnerSdkSpecifier = '^0.1.0';

  if (await fs.pathExists(path.join(partnerSdkRoot, 'package.json'))) {
    const relative = path.relative(targetDir, partnerSdkRoot).replace(/\\/g, '/');
    partnerSdkSpecifier = `file:${relative || '.'}`;
  }

  const packageJson = {
    name: sanitizeAgentId(projectName) || 'conduit-agent',
    version: '0.1.0',
    private: true,
    type: 'module',
    scripts: {
      start: 'tsx src/index.ts',
    },
    dependencies: {
      '@conduit/partner-sdk': partnerSdkSpecifier,
      dotenv: '^16.4.5',
    },
    devDependencies: {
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

  const exampleSource = `import 'dotenv/config';\nimport { promises as fs } from 'node:fs';\nimport { ConduitAgent } from '@conduit/partner-sdk';\n\nasync function main() {\n  const privateKey = (await fs.readFile(process.env.AGENT_PRIVATE_KEY_PATH!, 'utf8')).trim();\n\n  const agent = new ConduitAgent({\n    baseUrl: process.env.BASE_URL!,\n    tenantId: process.env.TENANT_ID!,\n    agentId: process.env.AGENT_ID!,\n    agentPrivateKey: privateKey,\n    tenantApiKey: process.env.TENANT_API_KEY!,\n  });\n\n  await agent.ready();\n\n  const result = await agent.http('https://example.org');\n  console.log('HTTP status:', result.data.response.status);\n}\n\nmain().catch((error) => {\n  console.error(error);\n  process.exit(1);\n});\n`;

  await fs.writeJson(path.join(targetDir, 'package.json'), packageJson, { spaces: 2 });
  await fs.writeJson(path.join(targetDir, 'tsconfig.json'), tsconfig, { spaces: 2 });
  await fs.outputFile(path.join(targetDir, 'src/index.ts'), exampleSource);
}

function installDependencies(targetDir) {
  return new Promise((resolve, reject) => {
    const child = spawn('npm', ['install'], {
      cwd: targetDir,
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
}

async function main() {
  const answers = await promptUser();
  const agentId = sanitizeAgentId(answers.agentAlias);

  const targetDir = await ensureTargetDirectory(answers.targetDir);

  const spinner = ora('Generating key pair').start();

  try {
    const keyPair = answers.generateKey ? await generateKeyPair() : null;

    if (!keyPair) {
      throw new Error('Key generation is required for this workflow.');
    }

    spinner.text = 'Registering agent with Conduit';

    let tenantId = '';
    let tenantName = answers.tenantName ? answers.tenantName.trim() : '';
    let tenantApiKey = answers.tenantApiKey ? answers.tenantApiKey.trim() : '';
    let resolvedAgentId = agentId;

    if (answers.authMethod === 'pat') {
      const setupResult = await registerAgentWithPat({
        baseUrl: answers.baseUrl,
        personalAccessToken: answers.personalAccessToken,
        agentId,
        agentAlias: answers.agentAlias,
        publicKeyB64Url: keyPair.publicKeyB64Url,
      });

      tenantId = setupResult?.tenant?.id ?? '';
      tenantName = setupResult?.tenant?.name ?? tenantName;
      resolvedAgentId = setupResult?.agent?.id ?? resolvedAgentId;
      tenantApiKey = setupResult?.tenant_api_key?.api_key ?? tenantApiKey;

      if (!tenantApiKey) {
        throw new Error(
          'Agent setup completed but no tenant API key was issued. Generate one in the dashboard and update your .env file.',
        );
      }
    } else {
      const response = await registerAgent({
        baseUrl: answers.baseUrl,
        tenantName: answers.tenantName,
        tenantApiKey,
        agentId,
        publicKeyB64Url: keyPair.publicKeyB64Url,
      });

      tenantId = response.tenant_id ?? tenantId;
      tenantName = response.tenant_name ?? tenantName;
      resolvedAgentId = response.agent_id ?? resolvedAgentId;
    }

    if (!tenantId) {
      throw new Error('Unable to determine tenant ID from the registration response.');
    }

    const keyPath = path.resolve(targetDir, answers.keyPath);
    spinner.text = 'Writing private key to disk';
    await writePrivateKey(keyPath, keyPair.privateKeyB64Url);

    spinner.text = 'Scaffolding project files';
    await fs.mkdirp(path.join(targetDir, 'src'));
    await writeProjectFiles(targetDir, answers.projectName);

    spinner.text = 'Writing environment file';
    await writeEnvFile(targetDir, {
      baseUrl: answers.baseUrl,
      tenantId,
      tenantName,
      tenantApiKey,
      agentId: resolvedAgentId,
      keyPath: path.relative(targetDir, keyPath) || './agent.ed25519',
    });

    spinner.text = 'Installing dependencies';
    await installDependencies(targetDir);

    spinner.succeed('Project ready');

    console.log('\nNext steps:'); // eslint-disable-line no-console
    console.log(`  ${chalk.cyan(`cd ${path.relative(process.cwd(), targetDir) || '.'}`)}`);
    console.log(`  ${chalk.cyan('npm start')}`);
    console.log('\nConfiguration saved to .env. Your private key is stored at:', chalk.green(keyPath));
    if (answers.authMethod === 'pat') {
      console.log('A fresh tenant API key was issued for this project. Store it securely.');
    }
  } catch (error) {
    spinner.fail('Setup failed');
    console.error(chalk.red(error instanceof Error ? error.message : String(error))); // eslint-disable-line no-console
    process.exit(1);
  }
}

main();
