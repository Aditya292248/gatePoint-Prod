import { parseArgs } from 'node:util';

export const USAGE = `Usage: create-gatepoint-app [directory] [options]

Writes MCP client configuration for a Gatepoint gateway into a project folder
(default: the current folder). Asks for anything not given as a flag.

Options:
  -u, --url <url>         Gateway URL (https, or http on localhost)
  -c, --client <client>   claude-code | claude-desktop | cursor | generic
      --auth <mode>       oauth (browser sign-in, default) | token (agent token from an env var)
      --token-env <name>  Environment variable that holds the agent token (default GATEPOINT_AGENT_TOKEN)
  -f, --force             Update files that already exist (other MCP servers are kept)
  -y, --yes               Do not ask; use flags and defaults (requires --url)
      --install           Install the generic starter's dependencies (--no-install to skip)
  -h, --help              Show this help
  -v, --version           Show the version
`;

const OPTIONS = {
  url: { type: 'string', short: 'u' },
  client: { type: 'string', short: 'c' },
  auth: { type: 'string' },
  'token-env': { type: 'string' },
  force: { type: 'boolean', short: 'f' },
  yes: { type: 'boolean', short: 'y' },
  install: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'v' },
};

/** Parses argv (without node and the script). Throws on unknown flags or extra arguments. */
export function parseCliArgs(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    options: OPTIONS,
    allowPositionals: true,
    allowNegative: true,
    strict: true,
  });

  if (positionals.length > 1) {
    throw new Error(`Expected at most one directory, got: ${positionals.join(' ')}`);
  }

  return {
    dir: positionals[0],
    url: values.url,
    client: values.client?.toLowerCase(),
    auth: values.auth?.toLowerCase(),
    tokenEnv: values['token-env'],
    force: values.force ?? false,
    yes: values.yes ?? false,
    install: values.install,
    help: values.help ?? false,
    version: values.version ?? false,
  };
}
