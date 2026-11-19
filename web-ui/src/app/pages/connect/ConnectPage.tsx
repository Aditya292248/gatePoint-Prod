// /connect: where people get Gatepoint into ChatGPT, Claude or Claude Code. Shows the gateway's
// /mcp URL (from GET /v1/dashboard/onboarding) and three steps per app. The OAuth consent screen
// those apps open lives at /connect/consent, outside the signed-in shell.
import React, { useMemo, useRef } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowRight, Check, ExternalLink, MailX } from 'lucide-react';
import { dashboardApi } from '../../../services/dashboardApi';
import { Button, Card, CardBody, CardDescription, CardHeader, CardTitle, Skeleton, cx } from '../../../ui';
import { useResource } from '../../data/useResource';
import PageHead from '../../shell/PageHead';
import CopyField from '../../ui/CopyField';
import { clientGuides, type ClientGuide, type ClientId } from './clients';

const tabId = (id: ClientId) => `connect-tab-${id}`;
const panelId = (id: ClientId) => `connect-panel-${id}`;

const ClientPanel: React.FC<{ guide: ClientGuide; hidden: boolean }> = ({ guide, hidden }) => (
  <section
    id={panelId(guide.id)}
    role="tabpanel"
    aria-labelledby={tabId(guide.id)}
    hidden={hidden}
    tabIndex={0}
    className="rounded-2xl focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gp-focus"
  >
    <Card>
      <CardHeader className="flex-col !items-stretch">
        <CardTitle>{guide.title}</CardTitle>
        <CardDescription>{guide.lead}</CardDescription>
      </CardHeader>
      <CardBody>
        <ol className="mt-2 flex flex-col gap-5">
          {guide.steps.map((step, i) => (
            <li key={step.title} className="grid grid-cols-[34px_minmax(0,1fr)] gap-3.5">
              <span
                aria-hidden="true"
                className="grid h-[30px] w-[30px] place-items-center rounded-full border-[1.5px] border-gp-primary/60 text-[13px] font-semibold text-gp-primary"
              >
                {i + 1}
              </span>
              <div className="min-w-0">
                <h3 className="text-base/normal font-semibold text-white">{step.title}</h3>
                <p className="mt-0.5 text-sm/normal text-gray-400">{step.body}</p>
                {step.commands?.map((command) => (
                  <CopyField key={command.value} value={command.value} label={command.label} className="mt-3" />
                ))}
                {step.link || step.internal ? (
                  <div className="mt-3 flex flex-wrap gap-2">
                    {step.link ? (
                      <Button asChild size="sm">
                        <a href={step.link.href} target="_blank" rel="noreferrer">
                          <ExternalLink aria-hidden="true" />
                          {step.link.label}
                          <span className="sr-only"> (opens in a new tab)</span>
                        </a>
                      </Button>
                    ) : null}
                    {step.internal ? (
                      <Button asChild size="sm" variant="ghost">
                        <Link to={step.internal.to}>
                          {step.internal.label}
                          <ArrowRight aria-hidden="true" />
                        </Link>
                      </Button>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </li>
          ))}
        </ol>
      </CardBody>
    </Card>
  </section>
);

/** Tabs for the three apps, with arrow, Home and End keys (WAI-ARIA tabs, automatic activation). */
const ClientTabs: React.FC<{ guides: ClientGuide[] }> = ({ guides }) => {
  // The URL is the only state, so a link to /connect?client=… switches tabs even while this page is open.
  const [params, setParams] = useSearchParams();
  const selected: ClientId = guides.find((g) => g.id === params.get('client'))?.id ?? guides[0].id;
  const tabs = useRef<Array<HTMLButtonElement | null>>([]);

  const select = (index: number) => {
    const guide = guides[(index + guides.length) % guides.length];
    tabs.current[guides.indexOf(guide)]?.focus();
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set('client', guide.id);
        return next;
      },
      { replace: true },
    );
  };

  const onKeyDown = (event: React.KeyboardEvent, index: number) => {
    const moves: Record<string, number> = {
      ArrowRight: index + 1,
      ArrowLeft: index - 1,
      Home: 0,
      End: guides.length - 1,
    };
    if (event.key in moves) {
      event.preventDefault();
      select(moves[event.key]);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <div role="tablist" aria-label="Choose your AI app" className="grid gap-3 sm:grid-cols-3">
        {guides.map((guide, i) => {
          const active = guide.id === selected;
          const Icon = guide.icon;
          return (
            <button
              key={guide.id}
              ref={(el) => {
                tabs.current[i] = el;
              }}
              id={tabId(guide.id)}
              type="button"
              role="tab"
              aria-selected={active}
              aria-controls={panelId(guide.id)}
              tabIndex={active ? 0 : -1}
              onClick={() => select(i)}
              onKeyDown={(event) => onKeyDown(event, i)}
              className={cx(
                'flex items-center gap-3 rounded-xl border px-4 py-3 text-left transition-colors duration-gp-base',
                'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gp-focus',
                active
                  ? 'border-gp-primary/60 bg-gp-primary/10 text-white'
                  : 'border-gp-muted/60 bg-gp-card/90 text-gray-300 hover:border-gp-primary/40 hover:text-white',
              )}
            >
              <span
                className={cx(
                  'shrink-0 rounded-lg p-2',
                  active ? 'bg-gp-primary/20 text-gp-primary' : 'bg-[#070707] text-gp-primary/70',
                )}
              >
                <Icon className="h-5 w-5" aria-hidden="true" />
              </span>
              <span className="min-w-0">
                <span className="block text-sm/normal font-semibold">{guide.tab}</span>
                <span className="block text-xs/normal text-gray-500">{guide.tabHint}</span>
              </span>
              {active ? <Check className="ml-auto h-4 w-4 shrink-0 text-gp-primary" aria-hidden="true" /> : null}
            </button>
          );
        })}
      </div>
      {guides.map((guide) => (
        <ClientPanel key={guide.id} guide={guide} hidden={guide.id !== selected} />
      ))}
    </div>
  );
};

const ConnectPage: React.FC = () => {
  const onboarding = useResource(dashboardApi.getOnboarding);
  const mcpUrl = onboarding.status === 'ready' ? onboarding.data.mcp_url : null;
  const guides = useMemo(() => (mcpUrl ? clientGuides(mcpUrl) : null), [mcpUrl]);

  return (
    <>
      <PageHead
        title="Connect ChatGPT or Claude"
        lede="Gatepoint works through one link. Add it to the AI app you use and sign in as yourself. From then on, every Gmail request goes through your rules."
      />

      <Card glow>
        <CardHeader className="flex-col !items-stretch">
          <CardTitle>Your Gatepoint link</CardTitle>
          <CardDescription>
            Paste this into ChatGPT or Claude. It's the same link for everyone on your team.
          </CardDescription>
        </CardHeader>
        <CardBody aria-busy={onboarding.status === 'loading'}>
          {mcpUrl ? (
            <CopyField value={mcpUrl} label="Copy your Gatepoint link" primary />
          ) : onboarding.status === 'error' ? (
            <p className="text-sm/normal text-gp-block">Couldn't load your link: {onboarding.error.message}</p>
          ) : (
            <Skeleton className="h-11 w-full rounded-xl" />
          )}
        </CardBody>
      </Card>

      {guides ? <ClientTabs guides={guides} /> : null}

      <Card padded className="flex items-start gap-3.5">
        <span className="shrink-0 rounded-lg bg-gp-ask-tint/10 p-2 text-gp-ask">
          <MailX className="h-5 w-5" aria-hidden="true" />
        </span>
        <div className="text-sm/normal">
          <h2 className="font-semibold text-white">Switch off the built-in Gmail connector</h2>
          <p className="mt-1 text-gray-400">
            ChatGPT and Claude each have their own Gmail connector. If it's on, they can read and send your email
            without going through Gatepoint. Turn it off in the same Connectors settings so Gatepoint is the only way
            in, and your rules apply to every request.
          </p>
        </div>
      </Card>
    </>
  );
};

export default ConnectPage;
