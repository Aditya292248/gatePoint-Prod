// The Home checklist's steps, worked out from GET /v1/dashboard/onboarding, GET /v1/dashboard/slack
// and one flag kept in this browser (the rules step has no server state: visiting the rules page counts).
import type { OnboardingState } from '../../../services/dashboardApi';
import type { SlackStatus } from '../../../services/slackApi';

export type StepId = 'gmail' | 'client' | 'rules' | 'slack';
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
  /** "Connect Gmail" on the gateway, coming back to Home. */
  gmailConnectUrl: string;
  /** The tenant's Slack install; null when it couldn't be read. */
  slack: SlackStatus | null;
  /** The gateway's Slack install navigation (it lands on /settings to pick a channel). */
  slackInstallUrl: string;
}

type DraftStep = Omit<OnboardingStep, 'status'> & { done: boolean };

/**
 * "Connect Slack for approvals": done once the workspace has a Slack install. Left out when the
 * gateway has no Slack app configured (nobody here can do it) or the status couldn't be read.
 */
function slackStep(slack: SlackStatus | null, installUrl: string): DraftStep | null {
  if (!slack?.configured) return null;
  const title = 'Connect Slack for approvals';
  if (slack.installed) {
    const where = slack.installation?.team_name ? `Installed in ${slack.installation.team_name}.` : 'Installed.';
    const needsChannel = !slack.installation?.channel_id;
    return {
      id: 'slack',
      done: true,
      title,
      help: needsChannel
        ? `${where} Pick the channel approval requests go to.`
        : `${where} Approval requests go there.`,
      action: needsChannel && slack.can_manage ? { kind: 'link', label: 'Pick a channel', to: '/settings' } : undefined,
    };
  }
  return {
    id: 'slack',
    done: false,
    title,
    help: slack.can_manage
      ? "Approve or deny requests from Slack, so you don't have to keep this tab open."
      : 'Approve or deny requests from Slack. Ask a workspace admin to connect it.',
    action: slack.can_manage ? { kind: 'href', label: 'Connect Slack', href: installUrl } : undefined,
  };
}

export function onboardingSteps({
  state,
  rulesReviewed,
  gmailConnectUrl,
  slack,
  slackInstallUrl,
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
    {
      id: 'rules',
      done: rulesReviewed,
      title: 'Review your rules',
      help: 'Reading is allowed, sending asks you first and deleting is blocked. Change any of it.',
      action: rulesReviewed ? undefined : { kind: 'link', label: 'Review', to: '/permissions' },
    },
  ];
  const slackDraft = slackStep(slack, slackInstallUrl);
  if (slackDraft) steps.push(slackDraft);

  const current = steps.findIndex((step) => !step.done);
  return steps.map(({ done, ...step }, i) => ({
    ...step,
    status: done ? 'done' : i === current ? 'current' : 'todo',
  }));
}
