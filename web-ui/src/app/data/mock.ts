// Sample data for the signed-in app until the gateway endpoints exist (M3-M7).
// Only ./api.ts imports this file.
import type { Decision, HomeData, PermissionsData, RulePreview, ShellData, VerbId } from './types';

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

export const mockPermissions: PermissionsData = {
  tools: [
    { id: 'gmail', name: 'Gmail', icon: 'mail', connected: true, account: 'priya@acme.com' },
    { id: 'cal', name: 'Google Calendar', icon: 'calendar', connected: false },
    { id: 'drive', name: 'Google Drive', icon: 'hard-drive', connected: false },
  ],
  verbs: [
    { id: 'read', label: 'Read' },
    { id: 'create', label: 'Create' },
    { id: 'update', label: 'Update' },
    { id: 'send', label: 'Send / Share' },
    { id: 'delete', label: 'Delete' },
  ],
  agents: [
    { id: 'all', name: 'All agents', sub: 'Defaults for every agent', icon: 'users', owner: 'Priya Shah' },
    { id: 'chatgpt', name: 'ChatGPT · Priya', sub: 'priya@acme.com', icon: 'message-circle', owner: 'Priya Shah' },
    { id: 'openclaw', name: 'OpenClaw · Sam', sub: 'Token …4f2a', icon: 'terminal', owner: 'Sam Ortiz' },
  ],
  rules: {
    all: {
      'gmail.read': { decision: 'allow' },
      'gmail.create': { decision: 'allow' },
      'gmail.update': {
        decision: 'allow',
        conditions: ['bulk'],
        short: 'asks over 100',
        long: 'Allowed, but asks you before changing more than 100 emails at once',
      },
      'gmail.send': {
        decision: 'ask',
        conditions: ['inside'],
        short: 'outside acme.com',
        long: 'Ask me before sending outside acme.com',
      },
      'gmail.delete': { decision: 'block' },
      'cal.read': { decision: 'allow' },
      'cal.create': { decision: 'ask' },
      'cal.update': { decision: 'ask' },
      'cal.send': {
        decision: 'ask',
        conditions: ['inside'],
        short: 'outside acme.com',
        long: 'Ask me before inviting people outside acme.com',
      },
      'cal.delete': { decision: 'block' },
      'drive.read': { decision: 'allow' },
      'drive.create': { decision: 'allow' },
      'drive.update': { decision: 'ask' },
      'drive.send': {
        decision: 'ask',
        conditions: ['inside'],
        short: 'outside acme.com',
        long: 'Ask me before sharing outside acme.com',
      },
      'drive.delete': { decision: 'block' },
    },
    chatgpt: {
      'gmail.send': {
        decision: 'ask',
        conditions: ['inside', 'partner'],
        short: 'outside acme.com, northwind.io',
        long: 'Ask me before sending outside acme.com and northwind.io',
      },
    },
    openclaw: {
      'gmail.read': {
        decision: 'allow',
        conditions: ['label'],
        short: 'Support label only',
        long: 'Can read only emails labelled Support',
      },
      'gmail.update': { decision: 'block' },
      'gmail.send': { decision: 'block' },
    },
  },
  phrases: {
    'gmail.read': 'search and read email',
    'gmail.create': 'write drafts',
    'gmail.update': 'label, archive and mark email',
    'gmail.send': 'send, reply and forward email',
    'gmail.delete': 'delete email',
    'cal.read': 'see events and free time',
    'cal.create': 'create events',
    'cal.update': 'move or change events',
    'cal.send': 'invite people',
    'cal.delete': 'cancel events',
    'drive.read': 'search and open files',
    'drive.create': 'create files',
    'drive.update': 'edit files',
    'drive.send': 'share files',
    'drive.delete': 'delete files',
  },
  conditions: {
    read: [
      {
        id: 'label',
        text: ['Only emails with the label ', { chip: 'Support' }],
        help: 'Everything else is hidden from the agent.',
      },
      { id: 'redact', text: ['Hide card and bank numbers in what the agent reads'] },
      { id: 'noattach', text: ["Don't open attachments"] },
    ],
    create: [{ id: 'inside', text: ['Only drafts addressed inside ', { chip: 'acme.com' }] }],
    update: [
      {
        id: 'bulk',
        text: ['Ask me before changing more than ', { chip: '100' }, ' at once'],
        help: 'Smaller batches follow the setting above.',
      },
    ],
    send: [
      {
        id: 'inside',
        text: ['Allow without asking inside ', { chip: 'acme.com' }],
        help: 'Anything going to other domains follows the setting above.',
      },
      { id: 'partner', text: ['Also treat ', { chip: 'northwind.io' }, ' as inside'] },
      { id: 'attach', text: ['Always ask if there are attachments'] },
      { id: 'pii', text: ['Block if it contains card or bank numbers'] },
      { id: 'hours', text: ['Only on weekdays, 9:00 to 18:00'] },
      { id: 'rate', text: ['No more than ', { chip: '20' }, ' per hour'] },
    ],
    delete: [
      { id: 'trash', text: ['Move to trash only, never delete forever'] },
      { id: 'bulk', text: ['Ask me before deleting more than ', { chip: '10' }, ' at once'] },
    ],
  },
  feedback: {
    read: 'This agent can only read emails labelled Support. Ask Sam to share anything else.',
    create: 'Drafts can only be addressed to acme.com. Leave the recipient empty and the user can add it.',
    update: 'Changing more than 100 emails at once needs approval. Try a smaller batch.',
    send: 'Sending outside Acme needs approval from Priya. You can save it as a draft, or send it to an acme.com address.',
    delete: 'Deleting is turned off at Acme. You can archive the email instead.',
  },
  summary: [
    {
      decision: 'allow',
      title: 'Reading and drafting run freely',
      body: 'Agents can search, read and draft without bothering you.',
    },
    {
      decision: 'ask',
      title: 'Anything leaving Acme asks you',
      body: 'Sending, inviting or sharing outside acme.com waits for a yes.',
    },
    { decision: 'block', title: 'Deleting is off', body: 'Agents are told to archive instead.' },
  ],
};

/**
 * What would have happened to the last 50 requests of this kind under a draft rule.
 * The gateway will answer this from the audit log; these numbers are made up.
 */
export function mockPreview(
  agentId: string,
  toolId: string,
  verb: VerbId,
  decision: Decision,
  conditions: string[],
): RulePreview | null {
  const tool = mockPermissions.tools.find((t) => t.id === toolId);
  if (!tool?.connected) return null;

  let total = 50;
  const has = (c: string) => conditions.includes(c);
  const out: RulePreview = { total, allow: 0, ask: 0, block: 0 };

  if (verb === 'send') {
    const inside = has('inside') ? (agentId === 'openclaw' ? 44 : 47) + (has('partner') ? 1 : 0) : 0;
    if (decision === 'allow') {
      out.allow = total;
      if (has('attach')) {
        out.allow -= 6;
        out.ask = 6;
      }
    } else {
      out.allow = inside;
      out[decision] = total - inside;
    }
  } else if (verb === 'update') {
    if (decision === 'allow' && has('bulk')) {
      out.allow = 49;
      out.ask = 1;
    } else {
      out[decision] = total;
    }
  } else if (verb === 'read') {
    if (has('label') && decision !== 'block') {
      out[decision] = 31;
      out.block = 19;
    } else {
      out[decision] = total;
    }
  } else if (verb === 'delete') {
    total = agentId === 'chatgpt' ? 0 : 2;
    out.total = total;
    out[decision] = total;
  } else {
    out[decision] = total;
  }
  return out;
}
