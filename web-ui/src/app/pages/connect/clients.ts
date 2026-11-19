// What the Connect page says for each AI app: three steps, a link to the app's own settings
// where one exists, and the commands to copy. Everything that names the /mcp URL is built
// from the URL the gateway reports, never hardcoded.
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

export const CHATGPT_SETTINGS_URL = 'https://chatgpt.com/#settings/Connectors';
export const CLAUDE_SETTINGS_URL = 'https://claude.ai/settings/connectors';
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
      tabHint: 'A connector in developer mode',
      icon: MessageCircle,
      title: 'Add Gatepoint to ChatGPT',
      lead: 'Takes about a minute. You need a ChatGPT plan that allows developer mode.',
      steps: [
        {
          title: 'Turn on developer mode',
          body: 'In ChatGPT, open Settings, then Apps & Connectors, then Advanced settings, and switch on Developer mode.',
          link: { label: 'Open ChatGPT settings', href: CHATGPT_SETTINGS_URL },
        },
        {
          title: 'Add a connector',
          body: 'Choose Create, name it “Gatepoint” and paste your Gatepoint link as the server URL. Keep OAuth as the sign-in method.',
        },
        {
          title: 'Sign in and allow',
          body: 'ChatGPT sends you to Gatepoint. Sign in as yourself and press Allow. Then pick Gatepoint from the tools in any chat.',
        },
      ],
    },
    {
      id: 'claude',
      tab: 'Claude',
      tabHint: 'claude.ai and the desktop app',
      icon: Sparkle,
      title: 'Add Gatepoint to Claude',
      lead: 'Works in claude.ai and the Claude desktop app. A connector you add in one shows up in the other.',
      steps: [
        {
          title: 'Open connector settings',
          body: 'In claude.ai or the desktop app, open Settings, then Connectors.',
          link: { label: 'Open Claude settings', href: CLAUDE_SETTINGS_URL },
        },
        {
          title: 'Add a custom connector',
          body: 'Choose Add custom connector, name it “Gatepoint” and paste your Gatepoint link. Press Add.',
        },
        {
          title: 'Connect and sign in',
          body: 'Press Connect next to Gatepoint, sign in as yourself and press Allow.',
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
