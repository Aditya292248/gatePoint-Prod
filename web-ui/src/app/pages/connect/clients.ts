// What the Connect page (and the hosted demo's setup page) says for each AI app: three steps, a
// link to the app's own settings where one exists, and the commands to copy. Everything that
// names the /mcp URL is built from the URL the gateway reports, never hardcoded.
//
// The ChatGPT and Claude steps follow the providers' own help pages (checked November 2026):
// - Claude: support.claude.com/en/articles/11175166 (Customize > Connectors > + > Add custom
//   connector; Free allows one custom connector; on Team and Enterprise an owner adds it first).
// - ChatGPT: help.openai.com/en/articles/12584461 and developers.openai.com/api/docs/guides/developer-mode
//   (Plugins > + > Add custom MCP server; Business, Enterprise and Edu on the web; Pro is limited to
//   read-only servers).
import { MessageCircle, Sparkle, Terminal, type LucideIcon } from 'lucide-react';

export type ClientId = 'chatgpt' | 'claude' | 'claude-code';

export interface ClientCommand {
  label: string;
  value: string;
}

export interface ClientStep {
  title: string;
  body: string;
  /** A button under the step that opens the app's settings in a new tab. */
  link?: { label: string; href: string };
  /** Commands to copy, shown under the step. */
  commands?: ClientCommand[];
  /** A link inside the dashboard, e.g. to where grant tokens are made. */
  internal?: { label: string; to: string };
}

export interface ClientGuide {
  id: ClientId;
  tab: string;
  tabHint: string;
  icon: LucideIcon;
  title: string;
  lead: string;
  steps: [ClientStep, ClientStep, ClientStep];
}

export const CHATGPT_SETTINGS_URL = 'https://chatgpt.com/plugins';
export const CLAUDE_SETTINGS_URL = 'https://claude.ai/customize/connectors';
/** Where people create a grant token for an agent that can't sign in. */
export const GRANT_TOKENS_PATH = '/agents';

export const claudeCodeCommand = (mcpUrl: string) => `claude mcp add --transport http gatepoint ${mcpUrl}`;

export const claudeCodeTokenCommand = (mcpUrl: string) =>
  `${claudeCodeCommand(mcpUrl)} --header "Authorization: Bearer gp_agt_..."`;

export function clientGuides(mcpUrl: string): ClientGuide[] {
  return [
    {
      id: 'chatgpt',
      tab: 'ChatGPT',
      tabHint: 'A custom MCP server plugin',
      icon: MessageCircle,
      title: 'Add Gatepoint to ChatGPT',
      lead: 'On chatgpt.com, with a Business, Enterprise or Edu workspace that lets you create plugins with MCP servers (your admin decides). Pro accounts can only connect read-only servers, which cannot draft or forward mail.',
      steps: [
        {
          title: 'Open Plugins',
          body: 'In ChatGPT on the web, open Plugins, press +, then Add custom MCP server.',
          link: { label: 'Open ChatGPT plugins', href: CHATGPT_SETTINGS_URL },
        },
        {
          title: 'Add Gatepoint',
          body: 'Name it “Gatepoint”, paste your Gatepoint link as the server URL and choose OAuth. Accept the warning, create it, then install it.',
        },
        {
          title: 'Sign in and allow',
          body: 'ChatGPT sends you to Gatepoint: press Allow. In a chat, type @ and pick Gatepoint.',
        },
      ],
    },
    {
      id: 'claude',
      tab: 'Claude',
      tabHint: 'claude.ai and the desktop app',
      icon: Sparkle,
      title: 'Add Gatepoint to Claude',
      lead: 'Works in claude.ai and the Claude desktop app, on any plan (Free allows one custom connector). On Team and Enterprise, an organization owner adds the connector first; then you press Connect.',
      steps: [
        {
          title: 'Open connector settings',
          body: 'In claude.ai or the desktop app, open Customize, then Connectors.',
          link: { label: 'Open Claude settings', href: CLAUDE_SETTINGS_URL },
        },
        {
          title: 'Add a custom connector',
          body: 'Press +, then Add custom connector. Name it “Gatepoint”, paste your Gatepoint link and press Add. Leave the sign-in options as they are.',
        },
        {
          title: 'Connect and sign in',
          body: 'Press Connect next to Gatepoint and press Allow on Gatepoint’s screen. In a chat, turn Gatepoint on under + then Connectors.',
        },
      ],
    },
    {
      id: 'claude-code',
      tab: 'Claude Code',
      tabHint: 'One command in your terminal',
      icon: Terminal,
      title: 'Add Gatepoint to Claude Code',
      lead: 'One command adds it. You sign in the first time Claude Code uses it.',
      steps: [
        {
          title: 'Run this command',
          body: 'In your terminal, in the project where you want Gatepoint:',
          commands: [{ label: 'Copy the Claude Code command', value: claudeCodeCommand(mcpUrl) }],
        },
        {
          title: 'Sign in',
          body: 'Start Claude Code, type /mcp, choose gatepoint and pick Authenticate. Your browser opens Gatepoint: sign in and press Allow.',
        },
        {
          title: 'For CI and scripts, use a token',
          body: 'Where nobody can sign in, create a grant token and send it as a header instead. Keep the token in your secrets manager.',
          commands: [{ label: 'Copy the command with a token header', value: claudeCodeTokenCommand(mcpUrl) }],
          internal: { label: 'Create a token', to: GRANT_TOKENS_PATH },
        },
      ],
    },
  ];
}
