// /connect, "Connect an agent" (in the sidebar; "Add agent" buttons elsewhere open it): how to connect
// ChatGPT, Claude, Claude Code or any other MCP client. Client tabs across the top; below them the
// gateway's /mcp URL (from GET /v1/dashboard/onboarding, built from PUBLIC_BASE_URL), a warning when
// that URL is local or plain http (ChatGPT and Claude need public HTTPS), and the chosen client's steps (Claude's
// with a short tutorial video from public/videos/), with requirements, token setup (a token agent, workspace admins) and other
// help folded into "Requirements and connection help". The chosen client lives in ?client=, so links
// like /connect?client=claude-code open it. The OAuth consent screen those clients open lives at
// /connect/consent, outside the signed-in shell.
import React, { useCallback, useId, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { AlertTriangle, ArrowLeft, ArrowRight, ExternalLink, PlayCircle, Plus } from 'lucide-react';
import { dashboardApi } from '../../../services/dashboardApi';
import { Button, Skeleton } from '../../../ui';
import { useReloadableResource } from '../../data/useReloadableResource';
import { fetchWorkspaceAccess } from '../../data/workspace';
import PageHead from '../../shell/PageHead';
import CopyField from '../../ui/CopyField';
import { LoadError, Notice, Panel, Tabs, type TabItem } from '../../ui/kit';
import { button, cardPad, cardTitle, cx, textLink } from '../../ui/styles';
import NewAgentDialog from '../agents/NewAgentDialog';
import TokenDialog from '../agents/TokenDialog';
import ClientSteps from './ClientSteps';
import {
  CONNECT_CHOICES,
  TUNNEL_DOCS_URL,
  clientGuides,
  customGuide,
  publicHttpsProblem,
  type ClientGuide,
  type ClientVideo,
  type ConnectChoice,
} from './clients';

const CHOICE_IDS: readonly ConnectChoice[] = [...CONNECT_CHOICES.map((choice) => choice.id), 'custom'];
const isChoice = (value: string | null): value is ConnectChoice =>
  value !== null && (CHOICE_IDS as readonly string[]).includes(value);

const load = async () => {
  const [onboarding, access] = await Promise.all([dashboardApi.getOnboarding(), fetchWorkspaceAccess()]);
  return {
    mcpUrl: onboarding.mcp_url,
    isAdmin: access.isAdmin,
    // The tools this gateway governs, for the "switch off the client's own connector" advice.
    toolNames: access.connectors.map((connector) => connector.name),
  };
};

const helpTitle = 'text-[15px]/snug font-semibold text-gp-fg-1';
const helpText = 'mt-1 max-w-[62ch] text-sm/normal text-gp-fg-2';

/** The client tabs across the top of the panel: the guided clients, then any other MCP client. */
const CLIENT_TABS: TabItem<ConnectChoice>[] = [
  ...CONNECT_CHOICES.map((choice) => ({ id: choice.id, label: choice.name })),
  { id: 'custom', label: 'Custom client' },
];

/**
 * The server address is this machine or plain http, so ChatGPT and Claude (which connect from their
 * own servers) can't reach it. Points at the README's tunnel steps; it starts nothing itself.
 */
const PublicHttpsWarning: React.FC<{ problem: 'local' | 'http' }> = ({ problem }) => (
  <Notice
    role="note"
    tone="warning"
    icon={AlertTriangle}
    className="mb-5"
    title="ChatGPT and Claude need a public HTTPS address"
    action={
      <Button asChild size="sm">
        <a href={TUNNEL_DOCS_URL} target="_blank" rel="noreferrer">
          <ExternalLink aria-hidden="true" />
          Set up a tunnel
          <span className="sr-only"> (opens in a new tab)</span>
        </a>
      </Button>
    }
  >
    {problem === 'local' ? 'This address only works on this computer. ' : 'This address is plain http, not HTTPS. '}
    They connect from their own servers, so put Gatepoint behind a tunnel or deploy it, and set PUBLIC_BASE_URL to that
    HTTPS URL. Claude Code on this computer works as it is.
  </Notice>
);

/**
 * A silent screen recording of the client's setup, under the steps. Muted and never autoplayed; only
 * its metadata loads until someone presses play. The captions are in the picture, so no text track.
 */
const GuideVideo: React.FC<{ video: ClientVideo }> = ({ video }) => {
  const labelId = useId();
  return (
    <figure className="mt-6 max-w-3xl" aria-labelledby={labelId}>
      <figcaption id={labelId} className="mb-2 flex items-center gap-2 text-sm/normal font-medium text-gp-fg-1">
        <PlayCircle aria-hidden="true" className="h-4 w-4 shrink-0 text-gp-link" />
        {video.label}
      </figcaption>
      <video
        className="block aspect-video w-full rounded-md border border-gp-line bg-gp-well"
        src={video.src}
        poster={video.poster}
        aria-labelledby={labelId}
        controls
        muted
        playsInline
        preload="metadata"
      />
    </figure>
  );
};

/** "Requirements and connection help": the detail that only some people need. */
const ConnectionHelp: React.FC<{
  guide: ClientGuide;
  isAdmin: boolean;
  toolNames: string[];
  onNewTokenAgent: () => void;
}> = ({ guide, isAdmin, toolNames, onNewTokenAgent }) => (
  <details className="group mt-6 border-t border-gp-line pt-4">
    <summary className="flex min-h-[44px] cursor-pointer list-none items-center gap-2 rounded-sm text-[15px]/normal font-semibold text-gp-link [&::-webkit-details-marker]:hidden">
      <ArrowRight aria-hidden="true" className="h-4 w-4 transition-transform group-open:rotate-90" />
      Requirements and connection help
    </summary>
    <div className="mt-3 flex flex-col gap-6 pl-6 max-md:pl-0">
      <section aria-labelledby="connect-requirements">
        <h3 id="connect-requirements" className={helpTitle}>
          Requirements
        </h3>
        <ul className="mt-1 flex list-disc flex-col gap-1 pl-5 text-sm/normal text-gp-fg-2 marker:text-gp-fg-3">
          {guide.requirements.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </section>

      {guide.tokenCommand ? (
        <section aria-labelledby="connect-token">
          <h3 id="connect-token" className={helpTitle}>
            Use a token instead of signing in
          </h3>
          <p className={helpText}>
            For CI, scripts or a client that can&apos;t sign in: send a token agent&apos;s token as a header. Keep the
            token in your secrets manager.
          </p>
          <CopyField value={guide.tokenCommand.value} label={guide.tokenCommand.label} className="mt-3" />
          {isAdmin ? (
            <div className="mt-3 flex flex-col items-start gap-2">
              <Button variant="secondary" size="sm" onClick={onNewTokenAgent}>
                <Plus aria-hidden="true" />
                New token agent
              </Button>
              <p className="text-[13px]/normal text-gp-fg-2">
                Creates the agent, then its token. To add a token to an existing token agent, open Manage in{' '}
                <Link to="/agents" className={textLink}>
                  Agents
                </Link>
                .
              </p>
            </div>
          ) : (
            <p className={helpText}>
              Only workspace admins can create a token agent. Ask one to create it; you can then create your own token
              for it from Manage in{' '}
              <Link to="/agents" className={textLink}>
                Agents
              </Link>
              .
            </p>
          )}
        </section>
      ) : null}

      <section aria-labelledby="connect-own-connectors">
        <h3 id="connect-own-connectors" className={helpTitle}>
          Switch off the client&apos;s own connectors
        </h3>
        <p className={helpText}>
          If the client has its own connector for {toolNames.length ? toolNames.join(', ') : 'a tool Gatepoint governs'}{' '}
          turned on, it can use that account without going through Gatepoint. Turn it off so your rules apply to every
          request.
        </p>
      </section>

      <section aria-labelledby="connect-needs-you">
        <h3 id="connect-needs-you" className={helpTitle}>
          When a request needs you
        </h3>
        <p className={helpText}>
          If a rule says Ask for approval, the request waits in Approvals until you approve or deny it, and the client
          is told it is waiting. Requests nobody answers expire. Approval cards in Slack aren&apos;t available yet.
        </p>
        <Link to="/approvals" className={cx(textLink, 'mt-2 inline-block')}>
          Open Approvals
        </Link>
      </section>
    </div>
  </details>
);

const ConnectPage: React.FC = () => {
  const [resource, reload] = useReloadableResource(load);
  // The URL is the only state, so a link to /connect?client=… switches clients even while this page is open.
  const [params, setParams] = useSearchParams();
  const requested = params.get('client');
  const choice: ConnectChoice = isChoice(requested) ? requested : CONNECT_CHOICES[0].id;
  const [creatingAgent, setCreatingAgent] = useState(false);
  const [tokenFor, setTokenFor] = useState<{ id: string; name: string } | null>(null);

  const data = resource.status === 'ready' ? resource.data : null;
  const guide = useMemo(
    () =>
      data ? (choice === 'custom' ? customGuide() : clientGuides(data.mcpUrl).find((g) => g.id === choice)) : null,
    [data, choice],
  );
  const name = choice === 'custom' ? 'a custom client' : CONNECT_CHOICES.find((c) => c.id === choice)?.name;
  // Claude Code runs on this machine, so a local address is fine there; every other client needs public HTTPS.
  const httpsProblem = data && choice !== 'claude-code' ? publicHttpsProblem(data.mcpUrl) : null;

  const choose = useCallback(
    (next: ConnectChoice) =>
      setParams(
        (prev) => {
          const updated = new URLSearchParams(prev);
          updated.set('client', next);
          return updated;
        },
        { replace: true },
      ),
    [setParams],
  );

  const onAgentCreated = useCallback((agent: { id: string; name: string }) => {
    setCreatingAgent(false);
    // On to its token: that is what a new token agent is for.
    setTokenFor(agent);
  }, []);

  return (
    <>
      <PageHead
        title="Connect an agent"
        lede="Connect a client using your Gatepoint server address."
        actions={
          <Link to="/agents" className={button('default')}>
            <ArrowLeft aria-hidden="true" />
            Back to agents
          </Link>
        }
      />

      <Panel aria-label="Connect a client">
        {/* The client to set up, as tabs; its instructions open below. */}
        <div className="border-b border-gp-line px-5 pt-2 max-md:px-4">
          <Tabs<ConnectChoice>
            label="Choose a client"
            panelId="connect-client"
            value={choice}
            onChange={choose}
            items={CLIENT_TABS}
          />
        </div>

        <div id="connect-client" role="tabpanel" aria-labelledby="connect-client-title">
          <div className="border-b border-gp-line px-5 py-4 max-md:px-4">
            <h2 id="connect-client-title" className={cardTitle}>
              Connect {name}
            </h2>
            {guide ? <p className="mt-1 text-sm/normal text-gp-fg-2">{guide.summary}</p> : null}
          </div>

          {resource.status === 'error' ? (
            <LoadError what="your server address" error={resource.error} onRetry={() => void reload()} />
          ) : guide && data ? (
            <div className={cardPad}>
              {httpsProblem ? <PublicHttpsWarning problem={httpsProblem} /> : null}
              <p className="mb-2 text-sm/normal font-medium text-gp-fg-1">Server address</p>
              <CopyField value={data.mcpUrl} label="Copy the server address" primary />
              <div className="mt-6">
                <ClientSteps steps={guide.steps} />
              </div>
              {guide.video ? <GuideVideo video={guide.video} /> : null}
              <ConnectionHelp
                guide={guide}
                isAdmin={data.isAdmin}
                toolNames={data.toolNames}
                onNewTokenAgent={() => setCreatingAgent(true)}
              />
            </div>
          ) : (
            <div className={cx(cardPad, 'flex flex-col gap-4')} aria-busy="true">
              <Skeleton className="h-11 w-full" />
              <Skeleton className="h-5 w-2/3" />
              <Skeleton className="h-5 w-1/2" />
            </div>
          )}
        </div>
      </Panel>

      <NewAgentDialog open={creatingAgent} onClose={() => setCreatingAgent(false)} onCreated={onAgentCreated} />
      {/* Mounted only while open, so the token it shows is gone when it closes. */}
      {tokenFor ? (
        <TokenDialog
          key={tokenFor.id}
          agentId={tokenFor.id}
          agentName={tokenFor.name}
          onClose={() => setTokenFor(null)}
          onCreated={() => undefined}
        />
      ) : null}
    </>
  );
};

export default ConnectPage;
