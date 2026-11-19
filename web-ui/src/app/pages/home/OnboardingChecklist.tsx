// The first-run checklist on Home: Connect Gmail, connect ChatGPT or Claude, review your rules,
// connect Slack for approvals. Steps come from GET /v1/dashboard/onboarding, GET /v1/dashboard/rules
// and GET /v1/dashboard/slack. It can be hidden once every step is done, and comes back if one undoes.
import React, { useCallback, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Check, Hash, Mail, X } from 'lucide-react';
import { consentApi } from '../../../services/consentApi';
import { dashboardApi } from '../../../services/dashboardApi';
import { slackApi, slackInstallUrl } from '../../../services/slackApi';
import { Button, Card, Skeleton, cx } from '../../../ui';
import { gatewayRequest, type RulesResponse } from '../../data/api';
import { useResource } from '../../data/useResource';
import { onboardingSteps, type OnboardingStep } from './onboardingSteps';

/**
 * The onboarding state, the workspace's rules and the Slack install. A failed rules read falls back to
 * general wording; a failed Slack read leaves the Slack step open rather than done.
 */
const loadChecklist = async () => {
  const [state, rules, slack] = await Promise.all([
    dashboardApi.getOnboarding(),
    gatewayRequest<RulesResponse>('/v1/dashboard/rules').catch(() => null),
    slackApi.getStatus().catch(() => null),
  ]);
  return { state, rules, slack };
};

const readFlag = (key: string) => {
  try {
    return window.localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
};

/** A per-browser yes/no, kept in localStorage when it's available and in memory otherwise. */
function useStoredFlag(key: string): [boolean, () => void] {
  const [value, setValue] = useState(() => readFlag(key));
  const set = useCallback(() => {
    setValue(true);
    try {
      window.localStorage.setItem(key, '1');
    } catch {
      // Private mode or blocked storage: it stays set until the page reloads.
    }
  }, [key]);
  return [value, set];
}

const StepAction: React.FC<{ step: OnboardingStep; onReviewRules: () => void }> = ({ step, onReviewRules }) => {
  const { action } = step;
  if (!action) return null;
  const variant = step.status === 'current' ? 'primary' : 'secondary';
  const place = 'max-[560px]:col-start-2 max-[560px]:justify-self-start';

  if (action.kind === 'href') {
    const Icon = step.id === 'slack' ? Hash : Mail;
    return (
      <Button asChild size="sm" variant={variant} className={place}>
        <a href={action.href}>
          <Icon aria-hidden="true" />
          {action.label}
        </a>
      </Button>
    );
  }
  return (
    <Button asChild size="sm" variant={variant} className={place}>
      <Link to={action.to} onClick={step.id === 'rules' ? onReviewRules : undefined}>
        {action.label}
        <ArrowRight aria-hidden="true" />
      </Link>
    </Button>
  );
};

const StepRow: React.FC<{ step: OnboardingStep; index: number; onReviewRules: () => void }> = ({
  step,
  index,
  onReviewRules,
}) => {
  const done = step.status === 'done';
  const current = step.status === 'current';
  return (
    <li
      data-step={step.id}
      className={cx(
        'grid grid-cols-[34px_minmax(0,1fr)_auto] items-center gap-3.5 rounded-[14px] px-3 py-3.5 max-[560px]:grid-cols-[30px_minmax(0,1fr)]',
        current && 'border border-gp-primary/25 bg-gp-primary/[0.07]',
      )}
    >
      <span
        className={cx(
          'grid h-[30px] w-[30px] place-items-center rounded-full border-[1.5px] text-[13px] font-semibold',
          done && 'border-gp-allow-tint/30 bg-gp-allow-tint/10 text-gp-allow',
          current && 'border-gp-primary text-gp-primary',
          !done && !current && 'border-white/15 text-gray-500',
        )}
      >
        {done ? <Check className="h-4 w-4" strokeWidth={2.5} aria-hidden="true" /> : index + 1}
      </span>
      <div>
        <div className={cx('text-base font-semibold', done ? 'text-gray-400' : 'text-white')}>
          {step.title}
          <span className="sr-only">{done ? ' (done)' : ' (not done yet)'}</span>
        </div>
        <div className="mt-0.5 text-sm/normal text-gray-500">{step.help}</div>
      </div>
      <StepAction step={step} onReviewRules={onReviewRules} />
    </li>
  );
};

/** `scope` keeps one workspace's "reviewed" and "hidden" flags apart from another's in this browser. */
const OnboardingChecklist: React.FC<{ scope: string }> = ({ scope }) => {
  const onboarding = useResource(loadChecklist);
  const [rulesReviewed, markRulesReviewed] = useStoredFlag(`gatepoint.onboarding.${scope}.rulesReviewed`);
  const [dismissed, dismiss] = useStoredFlag(`gatepoint.onboarding.${scope}.dismissed`);

  if (onboarding.status !== 'ready') {
    // Hidden before: stay hidden while loading, instead of flashing a skeleton.
    if (dismissed) return null;
    return (
      <Card glow aria-busy={onboarding.status === 'loading'} className="p-6">
        {onboarding.status === 'error' ? (
          <p className="text-sm/normal text-gp-block">Couldn't load your setup steps: {onboarding.error.message}</p>
        ) : (
          <div className="flex flex-col gap-3">
            <Skeleton className="h-5 w-48" />
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-12 w-full" />
          </div>
        )}
      </Card>
    );
  }

  const steps = onboardingSteps({
    state: onboarding.data.state,
    rulesReviewed,
    rules: onboarding.data.rules,
    gmailConnectUrl: consentApi.googleConnectUrl('/home'),
    slack: onboarding.data.slack,
    slackInstallUrl: slackInstallUrl(),
  });
  const doneCount = steps.filter((s) => s.status === 'done').length;
  const total = steps.length;
  const complete = doneCount === total;
  const left = total - doneCount;
  // "Hide" lasts only while every step stays done: a disconnected Gmail or a revoked grant brings it back.
  if (dismissed && complete) return null;

  return (
    <section aria-labelledby="setup-title">
      <Card glow className="relative overflow-hidden">
        <div className="flex flex-wrap items-start justify-between gap-5 px-6 pb-2 pt-6">
          <div>
            <p className="mt-1.5 text-xs/normal font-medium uppercase tracking-[0.3em] text-gray-400">
              Getting started
            </p>
            <h2 id="setup-title" className="mt-1.5 text-balance text-xl/normal font-semibold leading-tight text-white">
              {complete ? "You're all set" : 'Finish setting up Gatepoint'}
            </h2>
            <p className="mt-1.5 max-w-[52ch] text-gray-400">
              {complete
                ? 'Your agents can work on their own now. Anything risky waits for you.'
                : `${left} ${left === 1 ? 'step' : 'steps'} left. Then your agents can work safely on their own, and anything risky waits for you.`}
            </p>
          </div>
          <div className="flex items-center gap-3">
            <div
              className="grid h-16 w-16 shrink-0 place-items-center rounded-full"
              style={{ background: `conic-gradient(#3a8cff ${(doneCount / total) * 100}%, #1f1f1f 0)` }}
              role="img"
              aria-label={`${doneCount} of ${total} steps done`}
            >
              <span className="grid h-[52px] w-[52px] place-items-center rounded-full bg-[#0e0e0e] text-[13px] font-semibold tabular-nums">
                {doneCount}/{total}
              </span>
            </div>
            {complete ? (
              <Button size="sm" variant="secondary" onClick={dismiss}>
                <X aria-hidden="true" />
                Hide
              </Button>
            ) : null}
          </div>
        </div>
        <ol className="flex flex-col gap-1 px-3 pb-3.5 pt-3">
          {steps.map((step, i) => (
            <StepRow key={step.id} step={step} index={i} onReviewRules={markRulesReviewed} />
          ))}
        </ol>
      </Card>
    </section>
  );
};

export default OnboardingChecklist;
