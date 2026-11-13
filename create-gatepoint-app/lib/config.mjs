// MCP client configuration files. They hold the gateway URL and, in token mode, a
// reference to an environment variable; never a token value.

export const SERVER_NAME = 'gatepoint';
export const DEFAULT_TOKEN_ENV = 'GATEPOINT_AGENT_TOKEN';
export const AUTH_MODES = ['oauth', 'token'];

const ENV_NAME_PATTERN = /^[A-Z_][A-Z0-9_]*$/u;

export function assertTokenEnvName(name) {
  if (!ENV_NAME_PATTERN.test(name)) {
    throw new Error(`Invalid environment variable name: ${name}. Use letters, digits and underscores.`);
  }
  return name;
}

/**
 * The `.mcp.json` server entry (Claude Code project scope, streamable HTTP). In token
 * mode Claude Code expands `${NAME}` from the environment when it loads the file.
 */
export function mcpJsonServerEntry({ mcpUrl, auth, tokenEnv = DEFAULT_TOKEN_ENV }) {
  const entry = { type: 'http', url: mcpUrl };
  if (auth === 'token') {
    entry.headers = { Authorization: `Bearer \${${assertTokenEnvName(tokenEnv)}}` };
  }
  return entry;
}

/** The `.cursor/mcp.json` server entry. Cursor interpolates `${env:NAME}`. */
export function cursorServerEntry({ mcpUrl, auth, tokenEnv = DEFAULT_TOKEN_ENV }) {
  const entry = { url: mcpUrl };
  if (auth === 'token') {
    entry.headers = { Authorization: `Bearer \${env:${assertTokenEnvName(tokenEnv)}}` };
  }
  return entry;
}

/**
 * Adds or replaces the `gatepoint` server in an MCP config file's text and keeps every
 * other server. Text that is not a JSON object is replaced (the caller only passes
 * existing text when the user asked to overwrite).
 */
export function mergeMcpConfig(existingText, entry, serverName = SERVER_NAME) {
  let config = {};
  if (typeof existingText === 'string' && existingText.trim()) {
    try {
      const parsed = JSON.parse(existingText);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        config = parsed;
      }
    } catch {
      config = {};
    }
  }

  const servers =
    config.mcpServers && typeof config.mcpServers === 'object' && !Array.isArray(config.mcpServers)
      ? config.mcpServers
      : {};
  const merged = { ...config, mcpServers: { ...servers, [serverName]: entry } };
  return `${JSON.stringify(merged, null, 2)}\n`;
}
