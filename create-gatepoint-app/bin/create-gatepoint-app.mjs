#!/usr/bin/env node

// create-gatepoint-app: connects an MCP client (Claude Code, Claude Desktop, Cursor or a
// script) to a Gatepoint gateway. It writes `.mcp.json` and a `.gitignore`, and prints the
// commands for the chosen client. It never asks for, prints or stores an agent token.

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { styleText } from 'node:util';

import prompts from 'prompts';

import { parseCliArgs, USAGE } from '../lib/args.mjs';
import { AUTH_MODES, DEFAULT_TOKEN_ENV } from '../lib/config.mjs';
import { CLIENT_TITLES, CLIENTS, clientInstructions } from '../lib/instructions.mjs';
import { ExistingFilesError, scaffold } from '../lib/scaffold.mjs';
import { detectPackageManager, runCommand } from '../lib/spawn.mjs';
import { normalizeGatewayUrl } from '../lib/url.mjs';

const DEFAULT_URL = 'http://localhost:3000';

const style = (format, value) => styleText(format, value, { stream: process.stdout });

function fail(message, code = 1) {
  console.error(styleText('red', message, { stream: process.stderr }));
  process.exit(code);
}

async function readVersion() {
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  return manifest.version;
}

function validateUrl(value) {
  try {
    normalizeGatewayUrl(value);
    return true;
  } catch (error) {
    return error.message;
  }
}

async function ask(args) {
  const onCancel = () => fail('Cancelled.');
  const answers = await prompts(
    [
      {
        type: args.dir === undefined ? 'text' : null,
        name: 'dir',
        message: 'Project folder',
        initial: '.',
      },
      {
        type: args.url === undefined ? 'text' : null,
        name: 'url',
        message: 'Gateway URL',
        initial: DEFAULT_URL,
        validate: validateUrl,
      },
      {
        type: args.client === undefined ? 'select' : null,
        name: 'client',
        message: 'Which MCP client will use Gatepoint?',
        choices: CLIENTS.map((value) => ({ title: CLIENT_TITLES[value], value })),
        initial: 0,
      },
      {
        type: (_prev, values) =>
          args.auth === undefined && (values.client ?? args.client) !== 'claude-desktop' ? 'select' : null,
        name: 'auth',
        message: 'How should the client sign in?',
        choices: [
          { title: 'Browser sign-in (OAuth)', value: 'oauth' },
          { title: `Agent token from the ${args.tokenEnv ?? DEFAULT_TOKEN_ENV} environment variable`, value: 'token' },
        ],
        initial: 0,
      },
    ],
    { onCancel },
  );
  return answers;
}

async function maybeInstall({ root, args, interactive, packageManager }) {
  let install = args.install;
  if (install === undefined && interactive) {
    const answer = await prompts(
      { type: 'confirm', name: 'install', message: `Install dependencies with ${packageManager}?`, initial: true },
      { onCancel: () => fail('Cancelled.') },
    );
    install = answer.install;
  }
  if (!install) {
    console.log(`\nInstall dependencies later with: ${style('cyan', `${packageManager} install`)}`);
    return;
  }

  console.log(`\nInstalling dependencies with ${packageManager}...`);
  let code;
  try {
    code = await runCommand(packageManager, ['install'], { cwd: root });
  } catch (error) {
    code = error.code ?? 1;
  }
  if (code !== 0) {
    console.log(style('yellow', `${packageManager} install failed. Run it yourself in ${root}.`));
  }
}

async function main() {
  let args;
  try {
    args = parseCliArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`${error.message}\n`);
    console.error(USAGE);
    process.exit(2);
  }

  if (args.help) {
    console.log(USAGE);
    return;
  }
  if (args.version) {
    console.log(await readVersion());
    return;
  }
  if (args.client !== undefined && !CLIENTS.includes(args.client)) {
    fail(`Unknown client: ${args.client}. Use one of: ${CLIENTS.join(', ')}.`, 2);
  }
  if (args.auth !== undefined && !AUTH_MODES.includes(args.auth)) {
    fail(`Unknown auth mode: ${args.auth}. Use one of: ${AUTH_MODES.join(', ')}.`, 2);
  }

  const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY) && !args.yes;
  const answers = interactive ? await ask(args) : {};
  const options = {
    dir: args.dir ?? answers.dir ?? '.',
    url: args.url ?? answers.url,
    client: args.client ?? answers.client ?? 'claude-code',
    auth: args.auth ?? answers.auth ?? 'oauth',
    tokenEnv: args.tokenEnv ?? DEFAULT_TOKEN_ENV,
  };
  if (!options.url) {
    fail('Pass the gateway URL with --url when not running interactively.', 2);
  }

  let result;
  try {
    result = await scaffold({
      targetDir: options.dir,
      gatewayUrl: options.url,
      client: options.client,
      auth: options.auth,
      tokenEnv: options.tokenEnv,
      force: args.force,
    });
  } catch (error) {
    if (error instanceof ExistingFilesError) {
      fail(
        `Not changing files that already exist in ${path.resolve(options.dir)}:\n` +
          error.paths.map((file) => `  ${file}`).join('\n') +
          '\nRun again with --force to update them. Other MCP servers in those files are kept.',
      );
    }
    fail(error.message);
  }

  const packageManager = detectPackageManager();
  console.log(`\nGatepoint MCP endpoint: ${style('cyan', result.mcpUrl)}\n`);
  for (const file of result.files) {
    console.log(`  ${file.status.padEnd(9)} ${file.path}`);
  }
  console.log(`\n${style('bold', `Next steps (${CLIENT_TITLES[options.client]})`)}`);
  if (result.root !== process.cwd()) {
    const relative = path.relative(process.cwd(), result.root);
    const shown = relative.startsWith('..') || path.isAbsolute(relative) ? result.root : relative;
    console.log(`  ${style('cyan', `cd ${JSON.stringify(shown)}`)}`);
  }
  for (const line of clientInstructions({ ...options, ...result, packageManager })) {
    console.log(line.kind === 'command' ? `  ${style('cyan', line.value)}` : `\n${line.value}`);
  }

  if (options.client === 'generic') {
    await maybeInstall({ root: result.root, args, interactive, packageManager });
  }
}

main().catch((error) => fail(error instanceof Error ? error.message : String(error)));
