// The Home checklist's steps, worked out from GET /v1/dashboard/onboarding, GET /v1/dashboard/rules and
// two flags kept in this browser (whether you've opened the rules page and the Approvals inbox from here).
import type { OnboardingState } from '../../../services/dashboardApi';
import type { RulesResponse } from '../../data/api';

export type StepId = 'gmail' | 'client' | 'rules' | 'approvals';
export type StepStatus = 'done' | 'current' | 'todo';

export type StepAction = { kind: 'href'; label: string; href: string } | { kind: 'link'; label: string; to: string };

export interface OnboardingStep {
  id: StepId;
  status: StepStatus;
  title: string;
  help: string;
  /** Omitted when there is nothing to click (a done step, or Gmail on a gateway without Google). */
  action?: StepAction;
}

export interface StepInputs {
  state: OnboardingState;
  rulesReviewed: boolean;
  /** The workspace's rules; null when they couldn't be read. */
  rules: RulesResponse | null;
  /** "Connect Gmail" on the gateway, coming back to Home. */
  gmailConnectUrl: string;
  /** You've opened the Approvals inbox from the checklist in this browser. */
  approvalsSeen: boolean;
}

type DraftStep = Omit<OnboardingStep, 'status'> & { done: boolean };

type RiskTier = 'READ' | 'WRITE' | 'DESTRUCTIVE';
type GridEffect = RulesResponse['cells'][number]['effect'];

const TIER_ORDER: RiskTier[] = ['READ', 'WRITE', 'DESTRUCTIVE'];
const TIER_NOUN: Record<RiskTier, string> = {
  READ: 'reading',
  WRITE: 'drafting or forwarding',
  DESTRUCTIVE: 'deleting',
};
const EFFECT_PHRASE: Record<GridEffect | 'MIXED', string> = {
  ALLOW: 'is allowed',
  ASK: 'asks you first',
  BLOCK: 'is blocked',
  MIXED: 'depends on the action',
};

/** The grid's "every agent" row, as the engine applies it, one effect per risk tier. */
export interface RulesSummary {
  tiers: Array<{ tier: RiskTier; effect: GridEffect | 'MIXED' }>;
  /** Someone in the workspace has saved a rule (the gateway's own defaults don't count). */
  changed: boolean;
  /** Someone has changed the "every agent" row itself, the row `tiers` describes. */
  defaultsChanged: boolean;
}

/** updatedByUserId of the risk-tier defaults the gateway seeds itself. */
const GRID_SYSTEM_USER = 'system';

export function summarizeRules(rules: RulesResponse): RulesSummary {
  const anyAgent = rules.agents.find((agent) => agent.kind === null)?.key ?? '*';
  const tierOf = new Map(rules.actions.map((action) => [action.id, action.risk_tier]));
  const savedByPerson = (cell: RulesResponse['cells'][number]) =>
    cell.updated_by_user_id !== null && cell.updated_by_user_id !== GRID_SYSTEM_USER;
  const effects = new Map<RiskTier, Set<GridEffect>>();
  for (const cell of rules.cells) {
    const tier = TIER_ORDER.find((known) => known === tierOf.get(cell.action_id));
    if (cell.agent_key !== anyAgent || !tier) continue;
    effects.set(tier, (effects.get(tier) ?? new Set<GridEffect>()).add(cell.effect));
  }
  return {
    tiers: TIER_ORDER.filter((tier) => effects.has(tier)).map((tier) => {
      const seen = [...(effects.get(tier) ?? [])];
      return { tier, effect: seen.length === 1 ? seen[0] : 'MIXED' };
    }),
    changed: rules.cells.some(savedByPerson),
    defaultsChanged: rules.cells.some((cell) => cell.agent_key === anyAgent && savedByPerson(cell)),
  };
}

const joinClauses = (clauses: string[]) =>
  clauses.length > 1 ? `${clauses.slice(0, -1).join(', ')} and ${clauses[clauses.length - 1]}` : clauses[0];

/**
 * "Review your rules": says what the rules do right now. Done once you've opened the rules page in
 * this browser, or once someone in the workspace has changed a rule.
 */
function rulesStep(rules: RulesResponse | null, reviewed: boolean): DraftStep {
  const summary = rules ? summarizeRules(rules) : null;
  const done = reviewed || Boolean(summary?.changed);
  const clauses = summary?.tiers.map(({ tier, effect }) => `${TIER_NOUN[tier]} ${EFFECT_PHRASE[effect]}`) ?? [];
  const lead = summary?.defaultsChanged ? 'Right now' : 'By default';
  return {
    id: 'rules',
    done,
    title: 'Review your rules',
    help: clauses.length
      ? `${lead}, ${joinClauses(clauses)}. Change any of it.`
      : 'Choose what your agents can do on their own, what asks you first and what is blocked.',
    action: done ? undefined : { kind: 'link', label: 'Review', to: '/permissions' },
  };
}

/**
 * "Answer requests in Approvals": where a request waits when a rule says Ask me. Done once you've
 * opened the inbox from here in this browser. Slack approval cards are not shipped, so the inbox is
 * the only place to answer.
 */
function approvalsStep(seen: boolean): DraftStep {
  return {
    id: 'approvals',
    done: seen,
    title: 'Answer requests in Approvals',
    help: seen
      ? 'Requests that ask you first wait in Approvals until you answer them.'
      : "When a rule says Ask me, the request waits in Approvals until you approve or deny it. Approval cards in Slack aren't available yet.",
    action: seen ? undefined : { kind: 'link', label: 'Open Approvals', to: '/approvals' },
  };
}

export function onboardingSteps({
  state,
  rulesReviewed,
  rules,
  gmailConnectUrl,
  approvalsSeen,
}: StepInputs): OnboardingStep[] {
  const steps: DraftStep[] = [
    state.gmail.connected
      ? {
          id: 'gmail',
          done: true,
          title: 'Connect Gmail',
          help: state.gmail.email ? `Connected as ${state.gmail.email}.` : 'Connected.',
        }
      : {
          id: 'gmail',
          done: false,
          title: 'Connect Gmail',
          help: state.gmail.can_connect
            ? 'Gatepoint keeps the sign-in safe and makes each Gmail call for your agents.'
            : "This gateway can't connect Gmail yet. Ask whoever runs it to set up Google sign-in.",
          action: state.gmail.can_connect ? { kind: 'href', label: 'Connect Gmail', href: gmailConnectUrl } : undefined,
        },
    {
      id: 'client',
      done: state.client.connected,
      title: 'Connect ChatGPT or Claude',
      help: state.client.connected
        ? 'An AI app is connected. You can add more from the Connect page.'
        : 'Paste your Gatepoint link into the AI app you use, then sign in.',
      action: state.client.connected ? undefined : { kind: 'link', label: 'Connect', to: '/connect' },
    },
    rulesStep(rules, rulesReviewed),
    approvalsStep(approvalsSeen),
  ];

  const current = steps.findIndex((step) => !step.done);
  return steps.map(({ done, ...step }, i) => ({
    ...step,
    status: done ? 'done' : i === current ? 'current' : 'todo',
  }));
}
