// What to tell the user after the files are written, per MCP client. Commands that use
// an agent token reference an environment variable; the token itself is never printed.

import { DEFAULT_TOKEN_ENV, SERVER_NAME } from './config.mjs';

export const CLIENTS = ['claude-code', 'claude-desktop', 'cursor', 'generic'];

export const CLIENT_TITLES = {
  'claude-code': 'Claude Code',
  'claude-desktop': 'Claude Desktop',
  cursor: 'Cursor',
  generic: 'Other MCP client or script',
};

const text = (value) => ({ kind: 'text', value });
const command = (value) => ({ kind: 'command', value });

/** `$NAME` in POSIX shells, `$env:NAME` in PowerShell. */
export function envReference(name, platform = process.platform) {
  return platform === 'win32' ? `$env:${name}` : `$${name}`;
}

export function claudeCodeOAuthCommand(mcpUrl) {
  return `claude mcp add --transport http ${SERVER_NAME} ${mcpUrl}`;
}

export function claudeCodeHeaderCommand(mcpUrl, tokenEnv = DEFAULT_TOKEN_ENV, platform = process.platform) {
  return `${claudeCodeOAuthCommand(mcpUrl)} --header "Authorization: Bearer ${envReference(tokenEnv, platform)}"`;
}

function tokenHowTo(tokenEnv) {
  return text(
    `Agent tokens (gp_agt_...) are created per agent with POST /v1/dashboard/agents/<agent-id>/grants and shown once. ` +
      `Keep yours in ${tokenEnv} (a .env file or your CI secrets), never in a committed file.`,
  );
}

/**
 * Next steps for one client, as `{ kind: 'text' | 'command', value }` lines.
 */
export function clientInstructions({
  client,
  baseUrl,
  mcpUrl,
  auth,
  tokenEnv = DEFAULT_TOKEN_ENV,
  platform = process.platform,
  packageManager = 'npm',
}) {
  switch (client) {
    case 'claude-code':
      return [
        text(
          auth === 'token'
            ? `Claude Code loads .mcp.json from this folder and sends the token from ${tokenEnv}.`
            : 'Claude Code loads .mcp.json from this folder and signs you in through the browser on first use.',
        ),
        text('To add Gatepoint for all your projects instead (browser sign-in, no token):'),
        command(claudeCodeOAuthCommand(mcpUrl)),
        text(`For CI and scripts, use an agent token from the ${tokenEnv} environment variable:`),
        command(claudeCodeHeaderCommand(mcpUrl, tokenEnv, platform)),
        text(
          'claude mcp add stores the expanded header in your Claude Code settings; .mcp.json in token mode keeps only the variable name.',
        ),
        tokenHowTo(tokenEnv),
      ];
    case 'claude-desktop':
      return [
        text('In Claude Desktop, open Settings > Connectors > Add custom connector and enter:'),
        command(mcpUrl),
        text('Claude Desktop signs you in through the browser. It does not use agent tokens.'),
        text('The .mcp.json written here also works for Claude Code in this folder.'),
      ];
    case 'cursor':
      return [
        text(
          auth === 'token'
            ? `Cursor loads .cursor/mcp.json from this folder and sends the token from ${tokenEnv}; start Cursor with it set.`
            : 'Cursor loads .cursor/mcp.json from this folder. Enable gatepoint in Cursor Settings > MCP and sign in when asked.',
        ),
        ...(auth === 'token' ? [tokenHowTo(tokenEnv)] : []),
      ];
    case 'generic':
      return [
        text('MCP endpoint (streamable HTTP):'),
        command(mcpUrl),
        text(
          `Sign in with OAuth 2.1 (metadata at ${baseUrl}/.well-known/oauth-protected-resource/mcp), ` +
            `or send "Authorization: Bearer <agent token>" with the token read from ${tokenEnv}.`,
        ),
        tokenHowTo(tokenEnv),
        text(`agent.mjs lists the tools this agent may use. Put ${tokenEnv} in .env (see .env.example), then run:`),
        command(`${packageManager} start`),
      ];
    default:
      throw new Error(`Unknown client: ${client}`);
  }
}
