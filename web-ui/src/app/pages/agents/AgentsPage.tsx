// /agents: the AI clients acting through Gatepoint. OAuth apps (Claude, ChatGPT) appear once someone
// signs in to them; token agents (made on /connect, under connection help) send a header token. The
// table shows each agent's client type, whether it has access and its last request; Manage opens a
// drawer with its grants (Create token, Revoke), links to its rules and to Activity, and Delete
// agent for workspace admins. Tokens are shown once, in TokenDialog.
import React, { useCallback, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Bot, Plus, Search } from 'lucide-react';
import { EmptyState, Skeleton, useToast } from '../../../ui';
import { dateText, lastUsedText } from '../../data/relativeTime';
import { useReloadableResource } from '../../data/useReloadableResource';
import PageHead from '../../shell/PageHead';
import { LoadError, Panel, Status } from '../../ui/kit';
import {
  button,
  cellSub,
  cellTitle,
  cx,
  fieldControl,
  rowHover,
  table,
  tableScroll,
  td,
  textLink,
  th,
} from '../../ui/styles';
import { fetchAgents, type AgentRow, type Grant } from './api';
import AgentDrawer from './AgentDrawer';
import { DeleteAgentDialog, RevokeDialog } from './AgentDialogs';
import { accessStatus, clientTypeLabel } from './agentText';
import TokenDialog from './TokenDialog';

const AgentTable: React.FC<{ agents: AgentRow[]; query: string; onManage: (agent: AgentRow) => void }> = ({
  agents,
  query,
  onManage,
}) => (
  <div className={tableScroll}>
    <table className={cx(table, 'min-w-[680px]')}>
      <thead>
        <tr>
          <th scope="col" className={th}>
            Agent
          </th>
          <th scope="col" className={th}>
            Client type
          </th>
          <th scope="col" className={th}>
            Access
          </th>
          <th scope="col" className={th}>
            Last request
          </th>
          <th scope="col" className={th}>
            <span className="sr-only">Actions</span>
          </th>
        </tr>
      </thead>
      <tbody>
        {agents.length === 0 ? (
          <tr>
            <td colSpan={5} className={cx(td, 'py-8 text-center text-gp-fg-2')}>
              No agents match &ldquo;{query}&rdquo;.
            </td>
          </tr>
        ) : (
          agents.map((agent) => {
            const status = accessStatus(agent);
            return (
              <tr key={agent.id} className={rowHover}>
                <th scope="row" className={cx(td, 'font-normal')}>
                  <span className={cx(cellTitle, 'break-all')}>{agent.name}</span>
                  <span className={cellSub}>Added {dateText(agent.createdAt)}</span>
                </th>
                <td className={cx(td, 'text-gp-fg-1')}>{clientTypeLabel(agent.type)}</td>
                <td className={td}>
                  <Status tone={status.tone}>{status.label}</Status>
                </td>
                <td className={cx(td, 'whitespace-nowrap text-gp-fg-2')}>{lastUsedText(agent.lastUsedAt)}</td>
                <td className={cx(td, 'text-right')}>
                  <button
                    type="button"
                    className={button('default', 'sm')}
                    onClick={() => onManage(agent)}
                    aria-label={`Manage ${agent.name}`}
                  >
                    Manage
                  </button>
                </td>
              </tr>
            );
          })
        )}
      </tbody>
    </table>
  </div>
);

const AgentsPage: React.FC = () => {
  const { toast } = useToast();
  const [resource, reload] = useReloadableResource(fetchAgents);
  const [query, setQuery] = useState('');
  const [managingId, setManagingId] = useState<string | null>(null);
  const [tokenFor, setTokenFor] = useState<{ id: string; name: string } | null>(null);
  const [revoking, setRevoking] = useState<{ agent: AgentRow; grant: Grant } | null>(null);
  const [deleting, setDeleting] = useState<AgentRow | null>(null);

  const data = resource.status === 'ready' ? resource.data : null;
  // Looked up on every load, so the drawer shows fresh grants after a revoke or a new token.
  const managing = data?.agents.find((agent) => agent.id === managingId) ?? null;

  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const agents = data?.agents ?? [];
    return needle ? agents.filter((agent) => agent.name.toLowerCase().includes(needle)) : agents;
  }, [data, query]);

  const onRevoked = useCallback(() => {
    setRevoking(null);
    toast({ title: 'Revoked', tone: 'success' });
    void reload();
  }, [reload, toast]);

  const onDeleted = useCallback(() => {
    setDeleting(null);
    setManagingId(null);
    toast({ title: 'Agent deleted', tone: 'success' });
    void reload();
  }, [reload, toast]);

  let body: React.ReactNode;
  if (resource.status === 'error') {
    body = (
      <Panel aria-label="Agents">
        <LoadError what="the agents" error={resource.error} onRetry={() => void reload()} />
      </Panel>
    );
  } else if (!data) {
    body = (
      <Panel aria-label="Agents" aria-busy="true">
        <div className="flex flex-col gap-3 p-5">
          <Skeleton className="h-5 w-1/3" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      </Panel>
    );
  } else if (data.agents.length === 0) {
    body = (
      <Panel aria-label="Agents">
        <EmptyState
          icon={Bot}
          headingLevel="h2"
          title="No agents yet"
          description="Connect Claude, ChatGPT or Claude Code with your Gatepoint server address. It shows up here once it signs in."
          action={
            <Link to="/connect" className={button('default')}>
              Add agent
            </Link>
          }
        />
      </Panel>
    );
  } else {
    body = (
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="relative w-full max-w-xs max-md:max-w-none">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gp-fg-3"
            />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search agents"
              aria-label="Search agents"
              autoComplete="off"
              className={cx(fieldControl, 'w-full pl-9')}
            />
          </div>
          <p className="text-sm/normal text-gp-fg-2">{data.agents.length} connected</p>
        </div>
        <Panel aria-label="Agents">
          <AgentTable agents={shown} query={query.trim()} onManage={(agent) => setManagingId(agent.id)} />
        </Panel>
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 text-[13px]/normal text-gp-fg-2">
          <p>Each agent uses workspace defaults unless you add an exception.</p>
          <Link to="/permissions" className={textLink}>
            Manage permissions
          </Link>
        </div>
      </div>
    );
  }

  return (
    <>
      <PageHead
        title="Agents"
        lede="Manage the AI clients acting through Gatepoint."
        actions={
          <Link to="/connect" className={button('primary')}>
            <Plus aria-hidden="true" />
            Add agent
          </Link>
        }
      />

      {body}

      <AgentDrawer
        agent={managing}
        isAdmin={data?.isAdmin ?? false}
        onClose={() => setManagingId(null)}
        onCreateToken={(agent) => setTokenFor({ id: agent.id, name: agent.name })}
        onRevoke={(agent, grant) => setRevoking({ agent, grant })}
        onDelete={setDeleting}
        onRetry={() => void reload()}
      />
      {/* Mounted only while open, so the token it shows is gone when it closes. */}
      {tokenFor ? (
        <TokenDialog
          key={tokenFor.id}
          agentId={tokenFor.id}
          agentName={tokenFor.name}
          onClose={() => setTokenFor(null)}
          onCreated={() => void reload()}
        />
      ) : null}
      <RevokeDialog target={revoking} onClose={() => setRevoking(null)} onDone={onRevoked} />
      <DeleteAgentDialog target={deleting} onClose={() => setDeleting(null)} onDone={onDeleted} />
    </>
  );
};

export default AgentsPage;
