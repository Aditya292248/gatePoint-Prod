// The starter for the `generic` client: a Node script that connects to the gateway's MCP
// endpoint with an agent token from the environment and lists the tools it may use.

export const MCP_SDK_VERSION = '^1.32.2';

export function packageName(dirName) {
  const name = dirName
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/gu, '-')
    .replace(/^[-._]+|[-._]+$/gu, '');
  return name || 'gatepoint-agent';
}

export function starterPackageJson(projectName) {
  const pkg = {
    name: packageName(projectName),
    version: '0.1.0',
    private: true,
    type: 'module',
    scripts: {
      start: 'node --env-file-if-exists=.env agent.mjs',
    },
    dependencies: {
      '@modelcontextprotocol/sdk': MCP_SDK_VERSION,
    },
    engines: {
      node: '>=22.9',
    },
  };
  return `${JSON.stringify(pkg, null, 2)}\n`;
}

export function starterAgentSource({ mcpUrl, tokenEnv }) {
  return `// Lists the tools this agent may use through Gatepoint.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const url = new URL(process.env.GATEPOINT_MCP_URL ?? ${JSON.stringify(mcpUrl)});
const token = process.env.${tokenEnv};
if (!token) {
  console.error('Set ${tokenEnv} to an agent token (in .env or the environment).');
  process.exit(1);
}

const transport = new StreamableHTTPClientTransport(url, {
  requestInit: { headers: { Authorization: \`Bearer \${token}\` } },
});
const client = new Client({ name: 'gatepoint-starter', version: '0.1.0' });

await client.connect(transport);
try {
  const { tools } = await client.listTools();
  if (tools.length === 0) {
    console.log('No tools yet: connect Gmail and check this agent\\'s rules in the Gatepoint dashboard.');
  }
  for (const tool of tools) {
    console.log(\`\${tool.name}: \${tool.description ?? ''}\`);
  }
} finally {
  await client.close();
}
`;
}

export function envExample(tokenEnv) {
  return `# Copy to .env and fill in. .env is gitignored; this file is committed.
# Agent token (gp_agt_...), shown once when the grant is created.
${tokenEnv}=
`;
}

/**
 * Returns the .env.example text to write, or null when it already lists the variable. An
 * existing .env.example is only appended to.
 */
export function mergeEnvExample(existing, tokenEnv) {
  if (existing === null || existing === undefined) {
    return envExample(tokenEnv);
  }
  if (existing.split(/\r?\n/u).some((line) => line.trim().startsWith(`${tokenEnv}=`))) {
    return null;
  }
  const separator = existing.length === 0 || existing.endsWith('\n') ? '' : '\n';
  return `${existing}${separator}# Gatepoint agent token (gp_agt_...)\n${tokenEnv}=\n`;
}
