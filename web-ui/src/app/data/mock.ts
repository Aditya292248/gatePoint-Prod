// Sample data for the signed-in app until the gateway endpoints exist (M3-M7).
// Only ./api.ts imports this file.
import type { HomeData, ShellData } from './types';

export const mockShell: ShellData = {
  workspace: { name: 'Acme', plan: 'Team workspace' },
  user: { name: 'Priya Shah', firstName: 'Priya', role: 'Admin', initial: 'P' },
  pendingApprovals: 3,
};

export const mockHome: HomeData = {
  requests24h: 128,
  setup: {
    title: 'Finish setting up Acme',
    help: 'Two more steps and your agents can work safely on their own. Anything risky will wait for you.',
    steps: [
      {
        id: 'gmail',
        status: 'done',
        title: 'Connect Gmail',
        help: 'priya@acme.com · read, draft and send',
        doneNote: 'Done Oct 28',
      },
      {
        id: 'agent',
        status: 'done',
        title: 'Connect an agent',
        help: 'ChatGPT · Priya and OpenClaw · Sam are connected',
        action: { label: 'Add another', to: '/agents', variant: 'ghost' },
      },
      {
        id: 'permissions',
        status: 'current',
        title: 'Review permissions',
        help: 'We set safe defaults: reading is allowed, sending outside acme.com asks you first, deleting is blocked.',
        action: { label: 'Review', to: '/permissions', variant: 'primary', icon: 'arrow-right', iconPosition: 'end' },
      },
      {
        id: 'slack',
        status: 'todo',
        title: 'Get approval requests in Slack',
        help: 'Approve or deny from Slack or your phone instead of keeping this tab open.',
        action: { label: 'Connect Slack', to: '/connections', variant: 'default', icon: 'hash' },
      },
    ],
  },
  last24h: {
    allowed: 121,
    asked: 4,
    blocked: 3,
    note: 'Most requests were reading and drafting email. Nothing was sent outside acme.com without you.',
  },
  recentTool: 'Gmail',
  recent: [
    {
      id: 'a1',
      agentIcon: 'terminal',
      agentName: 'OpenClaw · Sam',
      text: 'read 6 emails labelled Support',
      meta: 'Allowed by “All agents can read email”',
      when: '4 min',
    },
    {
      id: 'a2',
      agentIcon: 'message-circle',
      agentName: 'ChatGPT · Priya',
      text: 'saved a draft to finance@acme.com',
      meta: "Allowed · it was told forwarding outside Acme isn't allowed, so it drafted instead",
      when: '11 min',
    },
    {
      id: 'a3',
      agentIcon: 'terminal',
      agentName: 'OpenClaw · Sam',
      text: 'tried to delete 2 emails',
      meta: 'Blocked · “Deleting email is turned off”',
      metaTone: 'block',
      when: '38 min',
    },
  ],
  waiting: [
    {
      id: 'w1',
      agentIcon: 'message-circle',
      title: 'Forward 4 emails',
      rest: 'to billing@evil-payments.com',
      meta: 'ChatGPT · Priya · outside acme.com',
      when: '2 min',
    },
    {
      id: 'w2',
      agentIcon: 'terminal',
      title: 'Reply',
      rest: 'to dana@northwind.io',
      meta: 'OpenClaw · Sam · outside acme.com',
      when: '14 min',
    },
    {
      id: 'w3',
      agentIcon: 'message-circle',
      title: 'Archive 230 emails',
      rest: 'older than a year',
      meta: 'ChatGPT · Priya · more than 100 at once',
      when: '26 min',
    },
  ],
  agents: [
    {
      id: 'chatgpt',
      name: 'ChatGPT · Priya',
      icon: 'message-circle',
      lastActive: '2 min ago',
      requestsToday: 96,
      on: true,
    },
    { id: 'openclaw', name: 'OpenClaw · Sam', icon: 'terminal', lastActive: '4 min ago', requestsToday: 32, on: true },
  ],
  audit: { entries: 1284, lastChecked: '2 minutes ago' },
};
