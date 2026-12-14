// What the Add agent page (and the hosted demo's setup page) says for each client: the essential
// steps, a link to the client's own settings where one exists, the commands to copy, and the
// requirements that go under "Requirements and connection help". Everything that names the /mcp URL
// is built from the URL the gateway reports, never hardcoded.
//
// The ChatGPT and Claude steps follow the providers' own help pages (checked November 2026):
// - Claude: support.claude.com/en/articles/11175166 (Customize > Connectors > + Add > Add custom
//   connector; Free allows one custom connector; on Team and Enterprise an owner adds it first). The
//   steps follow the newer path in the tutorial video (December 2026): the chat's + menu has Plugins
//   (no Connectors), the name and Claude's OAuth client (CIMD) come pre-filled, and Add goes straight
//   to Gatepoint's Allow screen.
// - ChatGPT: help.openai.com/en/articles/12584461 and developers.openai.com/api/docs/guides/developer-mode
//   (Plugins > + > Add custom MCP server; Business, Enterprise and Edu on the web; Pro is limited to
//   read-only servers).

import { REPO_URL } from '../../../config';

export type ClientId = 'chatgpt' | 'claude' | 'claude-code';
/** A client on the Add agent page: one of the guided ones, or any other MCP client. */
export type ConnectChoice = ClientId | 'custom';

export interface ClientCommand {
  label: string;
  value: string;
}

export interface ClientStep {
  title: string;
  body: string;
  /** A button under the step that opens the client's settings in a new tab. */
  link?: { label: string; href: string };
  /** Commands to copy, shown under the step. */
  commands?: ClientCommand[];
  /** A link inside the dashboard. */
  internal?: { label: string; to: string };
}

export interface ClientGuide {
  id: ConnectChoice;
  /** The client's name: "Connect <name>". */
  name: string;
  /** One line under the panel title. */
  summary: string;
  steps: ClientStep[];
  /** Plans, accounts and limits, for "Requirements and connection help". */
  requirements: string[];
  /** A command that sends a token header instead of signing in, for clients that can use one. */
  tokenCommand?: ClientCommand;
  /** A short screen recording of the whole setup, shown under the steps. */
  video?: ClientVideo;
}

/** A silent tutorial video served from web-ui/public/, with its captions burned in. */
export interface ClientVideo {
  src: string;
  /** The first frame worth showing: the step 1 caption. */
  poster: string;
  /** The line above the video, which also names it. */
  label: string;
}

/** Copy the URL, add it in claude.ai as a custom connector, allow it on Gatepoint, see it in Agents. */
export const CLAUDE_VIDEO: ClientVideo = {
  src: '/videos/connect-claude.mp4',
  poster: '/videos/connect-claude-poster.jpg',
  label: 'Watch: connect Claude in 30 seconds',
};

export const CHATGPT_SETTINGS_URL = 'https://chatgpt.com/plugins';
export const CLAUDE_SETTINGS_URL = 'https://claude.ai/customize/connectors';
/** The README section on putting a local stack behind a public HTTPS tunnel. */
export const TUNNEL_DOCS_URL = `${REPO_URL}#connect-claude-or-chatgpt-through-a-tunnel`;

const LOOPBACK_HOSTS = new Set(['localhost', '0.0.0.0', '[::1]', '[::]']);

/**
 * Why ChatGPT and Claude can't reach this /mcp URL, or null when they can. They connect from their
 * own servers, so the URL must be public HTTPS: not this machine (localhost, *.localhost, 127.x, ::1)
 * and not plain http. An unparseable URL counts as local. Claude Code on the same machine is fine.
 */
export function publicHttpsProblem(mcpUrl: string): 'local' | 'http' | null {
  let url: URL;
  try {
    url = new URL(mcpUrl);
  } catch {
    return 'local';
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (LOOPBACK_HOSTS.has(host) || host.endsWith('.localhost') || isPrivateHost(host)) return 'local';
  return url.protocol === 'https:' ? null : 'http';
}

/**
 * Hosts only this machine or its local network can reach: loopback, private and link-local IPv4,
 * IPv6 unique-local and link-local, IPv4-mapped IPv6, and mDNS (.local) names.
 */
function isPrivateHost(host: string): boolean {
  if (host.endsWith('.local')) return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(host);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return (
      a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254)
    );
  }
  if (host.startsWith('[') && host.endsWith(']')) {
    const v6 = host.slice(1, -1);
    return v6.startsWith('::ffff:') || /^f[cd][0-9a-f]{0,2}:/.test(v6) || /^fe[89ab][0-9a-f]?:/.test(v6);
  }
  return false;
}

/** The guided clients in the order the Add agent page lists them. */
export const CONNECT_CHOICES: ReadonlyArray<{ id: ClientId; name: string }> = [
  { id: 'chatgpt', name: 'ChatGPT' },
  { id: 'claude', name: 'Claude' },
  { id: 'claude-code', name: 'Claude Code' },
];

export const claudeCodeCommand = (mcpUrl: string) => `claude mcp add --transport http gatepoint ${mcpUrl}`;

export const claudeCodeTokenCommand = (mcpUrl: string) =>
  `${claudeCodeCommand(mcpUrl)} --header "Authorization: Bearer gp_agt_..."`;

export const TOKEN_HEADER = 'Authorization: Bearer gp_agt_...';

export function clientGuides(mcpUrl: string): ClientGuide[] {
  return [
    {
      id: 'chatgpt',
      name: 'ChatGPT',
      summary: 'Add Gatepoint as a custom MCP server plugin on chatgpt.com, then sign in.',
      requirements: [
        'ChatGPT on the web, in a Business, Enterprise or Edu workspace that lets you create plugins with MCP servers. Your ChatGPT admin decides.',
        'Pro accounts can only connect read-only servers, which cannot draft or forward mail.',
      ],
      steps: [
        {
          title: 'Open Plugins',
          body: 'In ChatGPT on the web, open Plugins, press +, then Add custom MCP server.',
          link: { label: 'Open ChatGPT plugins', href: CHATGPT_SETTINGS_URL },
        },
        {
          title: 'Add Gatepoint',
          body: 'Name it “Gatepoint”, paste the server address and choose OAuth. Accept the warning, create it, then install it.',
        },
        {
          title: 'Sign in and allow',
          body: 'ChatGPT sends you to Gatepoint: press Allow. In a chat, type @ and pick Gatepoint.',
        },
      ],
    },
    {
      id: 'claude',
      name: 'Claude',
      summary: 'Add Gatepoint as a custom connector in claude.ai or the desktop app, then sign in.',
      requirements: [
        'Works in claude.ai and the Claude desktop app, on any plan. Free allows one custom connector.',
        'On Team and Enterprise, an organization owner adds the connector first; then you press Connect.',
        'Keep the sign-in method as OAuth with Claude’s OAuth client (CIMD). Gatepoint needs no client ID or secret.',
      ],
      steps: [
        {
          title: 'Open plugins in Claude',
          body: 'In claude.ai or the desktop app, press + in a chat, then Plugins, then Add or manage plugins.',
          link: { label: 'Open Claude settings', href: CLAUDE_SETTINGS_URL },
        },
        {
          title: 'Add a custom connector',
          body: 'Press Add, then Add custom connector. Paste the server address and press Continue. Keep the name Gatepoint, OAuth and Claude’s OAuth client (CIMD), and press Add.',
        },
        {
          title: 'Sign in and allow',
          body: 'Claude opens Gatepoint’s screen: check what Claude may do and press Allow. In a chat, turn Gatepoint on under + then Plugins.',
        },
      ],
      video: CLAUDE_VIDEO,
    },
    {
      id: 'claude-code',
      name: 'Claude Code',
      summary: 'One command adds it. You sign in the first time Claude Code uses it.',
      requirements: ['Claude Code with remote MCP server support (HTTP transport).'],
      steps: [
        {
          title: 'Run this command',
          body: 'In your terminal, in the project where you want Gatepoint:',
          commands: [{ label: 'Copy the Claude Code command', value: claudeCodeCommand(mcpUrl) }],
        },
        {
          title: 'Sign in',
          body: 'Start Claude Code, type /mcp, choose gatepoint and pick Authenticate. Sign in and press Allow.',
        },
      ],
      tokenCommand: { label: 'Copy the command with a token header', value: claudeCodeTokenCommand(mcpUrl) },
    },
  ];
}

/** Any other MCP client: the server address and OAuth, or a token header where it can't sign in. */
export const customGuide = (): ClientGuide => ({
  id: 'custom',
  name: 'a custom client',
  summary: 'Any MCP client that can add a remote server over HTTP.',
  requirements: [
    'The client must support remote MCP servers over HTTP (Streamable HTTP).',
    'It signs in with OAuth. A client that cannot sign in can send a token header instead.',
  ],
  steps: [
    {
      title: 'Add a remote MCP server',
      body: 'In your client’s settings, add an MCP server and paste the server address.',
    },
    {
      title: 'Sign in with OAuth',
      body: 'When the client opens Gatepoint, sign in and press Allow. It shows up in Agents once it has signed in.',
    },
  ],
  tokenCommand: { label: 'Copy the token header', value: TOKEN_HEADER },
});
