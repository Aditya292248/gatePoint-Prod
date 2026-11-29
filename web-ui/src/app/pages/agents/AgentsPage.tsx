// /agents: the workspace's agents. OAuth apps (Claude, ChatGPT) appear once someone signs in to
// them; token agents are made here and used with a header token (Claude Code). Each links to its
// row in Permissions. Tokens are created in TokenDialog and shown once; grants can be revoked, and a
// workspace admin can delete an agent (this replaced the old /agents/:id/settings page).
import React, { useCallback, useState } from 'react';
import { Link } from 'react-router-dom';
import { Bot, KeyRound, MessageCircle, Plus, ShieldCheck, Terminal, Trash2 } from 'lucide-react';
import { Badge, Button, Card, Dialog, DialogClose, EmptyState, Skeleton, useToast } from '../../../ui';
import { dateText, lastUsedText } from '../../data/relativeTime';
import { useReloadableResource } from '../../data/useReloadableResource';
import PageHead from '../../shell/PageHead';
import { fieldControl } from '../../ui/styles';
import { Tile } from '../../ui/primitives';
import { createAgent, deleteAgent, fetchAgents, revokeGrant, type AgentRow, type Grant } from './api';
import TokenDialog from './TokenDialog';

const NAME_MAX = 128;

const grantLabel = (grant: Grant) => (grant.tokenPrefix ? `Token gp_agt_${grant.tokenPrefix}…` : 'App sign-in');

const GrantList: React.FC<{ agent: AgentRow; onRevoke: (agent: AgentRow, grant: Grant) => void }> = ({
  agent,
  onRevoke,
}) => {
  if (agent.grants === null) {
    return <p className="text-sm/normal text-gray-500">Couldn&apos;t load the tokens for this agent.</p>;
  }
  if (agent.grants.length === 0) {
    return (
      <p className="text-sm/normal text-gray-500">
        {agent.type === 'token' ? 'No tokens yet.' : 'Nobody has signed in with this app yet.'}
      </p>
    );
  }
  return (
    <ul
      aria-label={`Access for ${agent.name}`}
      className="divide-y divide-gp-muted/60 rounded-xl border border-gp-muted/60"
    >
      {agent.grants.map((grant) => (
        <li key={grant.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2.5">
          <span className="min-w-0 flex-1 basis-48 break-all font-mono text-[13px]/normal text-gray-200">
            {grantLabel(grant)}
          </span>
          <span className="text-xs/normal text-gray-400">
            Created {dateText(grant.createdAt)} · Last used {lastUsedText(grant.lastUsedAt).toLowerCase()}
          </span>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => onRevoke(agent, grant)}
            aria-label={`Revoke ${grantLabel(grant)} for ${agent.name}`}
          >
            Revoke
          </Button>
        </li>
      ))}
    </ul>
  );
};

const AgentCard: React.FC<{
  agent: AgentRow;
  onCreateToken: (agent: AgentRow) => void;
  onRevoke: (agent: AgentRow, grant: Grant) => void;
  /** Set for workspace admins only. */
  onDelete?: (agent: AgentRow) => void;
}> = ({ agent, onCreateToken, onRevoke, onDelete }) => (
  <li>
    <Card padded className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start gap-4">
        <Tile icon={agent.type === 'oauth' ? MessageCircle : Terminal} />
        <div className="min-w-0 flex-1 basis-56">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="break-all text-base/normal font-semibold text-white">{agent.name}</h2>
            <Badge tone="neutral">{agent.type === 'oauth' ? 'App you signed in to' : 'Token agent'}</Badge>
          </div>
          <p className="mt-1 text-sm/normal text-gray-400">
            Created {dateText(agent.createdAt)} · Last used {lastUsedText(agent.lastUsedAt).toLowerCase()}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button asChild variant="ghost" size="sm">
            <Link
              to={`/permissions#agent-${encodeURIComponent(agent.id)}`}
              aria-label={`Permissions for ${agent.name}`}
            >
              <ShieldCheck aria-hidden="true" />
              Permissions
            </Link>
          </Button>
          {agent.type === 'token' ? (
            <Button
              variant="primary"
              size="sm"
              onClick={() => onCreateToken(agent)}
              aria-label={`Create token for ${agent.name}`}
            >
              <KeyRound aria-hidden="true" />
              Create token
            </Button>
          ) : null}
          {onDelete ? (
            <Button variant="ghost" size="sm" onClick={() => onDelete(agent)} aria-label={`Delete ${agent.name}`}>
              <Trash2 aria-hidden="true" />
              Delete
            </Button>
          ) : null}
        </div>
      </div>
      <GrantList agent={agent} onRevoke={onRevoke} />
    </Card>
  </li>
);

const NewAgentDialog: React.FC<{
  open: boolean;
  onClose: () => void;
  onCreated: (agent: { id: string; name: string }) => void;
}> = ({ open, onClose, onCreated }) => {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const agent = await createAgent(name);
      setName('');
      onCreated(agent);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not create the agent.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) onClose();
      }}
      title="New token agent"
      description="For a command-line agent such as Claude Code. You'll create its token next."
      footer={
        <>
          <DialogClose asChild>
            <Button variant="secondary" disabled={busy}>
              Cancel
            </Button>
          </DialogClose>
          <Button type="submit" form="new-agent-form" variant="primary" loading={busy}>
            Create agent
          </Button>
        </>
      }
    >
      <form id="new-agent-form" onSubmit={submit} className="flex flex-col gap-2">
        <label htmlFor="new-agent-name" className="font-medium text-white">
          Name
        </label>
        <input
          id="new-agent-name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          maxLength={NAME_MAX}
          placeholder="Claude Code on my laptop"
          autoComplete="off"
          className={fieldControl}
        />
        {error ? (
          <p role="alert" className="text-gp-block">
            {error}
          </p>
        ) : null}
      </form>
    </Dialog>
  );
};

const RevokeDialog: React.FC<{
  target: { agent: AgentRow; grant: Grant } | null;
  onClose: () => void;
  onDone: () => void;
}> = ({ target, onClose, onDone }) => {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const confirm = async () => {
    if (!target) return;
    setBusy(true);
    setError(null);
    try {
      await revokeGrant(target.agent.id, target.grant.id);
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not revoke it. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const isToken = !!target?.grant.tokenPrefix;
  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open && !busy) {
          setError(null);
          onClose();
        }
      }}
      title={target ? `Revoke ${grantLabel(target.grant)}?` : 'Revoke'}
      description={
        isToken
          ? `Anything using this token for ${target?.agent.name} stops working straight away.`
          : `${target?.agent.name} is signed out and has to be connected again.`
      }
      footer={
        <>
          <DialogClose asChild>
            <Button variant="secondary" disabled={busy}>
              Cancel
            </Button>
          </DialogClose>
          <Button variant="danger" onClick={confirm} loading={busy}>
            Revoke
          </Button>
        </>
      }
    >
      <p>This can&apos;t be undone. {isToken ? 'You can create a new token whenever you like.' : null}</p>
      {error ? (
        <p role="alert" className="mt-3 text-gp-block">
          {error}
        </p>
      ) : null}
    </Dialog>
  );
};

const DeleteAgentDialog: React.FC<{
  target: AgentRow | null;
  onClose: () => void;
  onDone: () => void;
}> = ({ target, onClose, onDone }) => {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const confirm = async () => {
    if (!target) return;
    setBusy(true);
    setError(null);
    try {
      await deleteAgent(target.id);
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not delete the agent. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open && !busy) {
          setError(null);
          onClose();
        }
      }}
      title={target ? `Delete ${target.name}?` : 'Delete agent'}
      description={
        target?.type === 'oauth'
          ? 'Everyone signed in to this app through Gatepoint is signed out. It comes back as a new agent if someone connects it again.'
          : 'Anything using its tokens stops working straight away.'
      }
      footer={
        <>
          <DialogClose asChild>
            <Button variant="secondary" disabled={busy}>
              Cancel
            </Button>
          </DialogClose>
          <Button variant="danger" onClick={confirm} loading={busy}>
            Delete agent
          </Button>
        </>
      }
    >
      <p>
        This removes the agent, its tokens and its own rules. Its past requests stay in Activity. This can&apos;t be
        undone.
      </p>
      {error ? (
        <p role="alert" className="mt-3 text-gp-block">
          {error}
        </p>
      ) : null}
    </Dialog>
  );
};

const AgentsPage: React.FC = () => {
  const { toast } = useToast();
  const [resource, reload] = useReloadableResource(fetchAgents);
  const [tokenFor, setTokenFor] = useState<{ id: string; name: string } | null>(null);
  const [revoking, setRevoking] = useState<{ agent: AgentRow; grant: Grant } | null>(null);
  const [creatingAgent, setCreatingAgent] = useState(false);
  const [deleting, setDeleting] = useState<AgentRow | null>(null);

  const data = resource.status === 'ready' ? resource.data : null;

  const onAgentCreated = useCallback(
    (agent: { id: string; name: string }) => {
      setCreatingAgent(false);
      void reload();
      // On to its token: that is what a new agent is for.
      setTokenFor(agent);
    },
    [reload],
  );

  const onRevoked = useCallback(() => {
    setRevoking(null);
    toast({ title: 'Revoked', tone: 'success' });
    void reload();
  }, [reload, toast]);

  const onDeleted = useCallback(() => {
    setDeleting(null);
    toast({ title: 'Agent deleted', tone: 'success' });
    void reload();
  }, [reload, toast]);

  return (
    <>
      <PageHead
        title="Agents"
        lede="The AI apps and tools that act for you. Each one is held to your permissions, whichever way it connects."
        actions={
          <>
            {data?.isAdmin ? (
              <Button variant="secondary" onClick={() => setCreatingAgent(true)}>
                <Plus aria-hidden="true" />
                New token agent
              </Button>
            ) : null}
            <Button asChild variant="primary">
              <Link to="/connect">
                <Bot aria-hidden="true" />
                Connect an agent
              </Link>
            </Button>
          </>
        }
      />

      {resource.status === 'error' ? (
        <p role="alert" className="text-sm/normal text-gp-block">
          Could not load the agents: {resource.error.message}
        </p>
      ) : data ? (
        data.agents.length === 0 ? (
          <EmptyState
            icon={Bot}
            title="No agents yet"
            description="Add Gatepoint to Claude or ChatGPT and it shows up here once you sign in. For Claude Code, ask a workspace admin for a token agent."
            action={
              <Button asChild variant="primary">
                <Link to="/connect">Connect an agent</Link>
              </Button>
            }
          />
        ) : (
          <ul aria-label="Agents" className="flex flex-col gap-4">
            {data.agents.map((agent) => (
              <AgentCard
                key={agent.id}
                agent={agent}
                onCreateToken={(a) => setTokenFor({ id: a.id, name: a.name })}
                onRevoke={(a, grant) => setRevoking({ agent: a, grant })}
                onDelete={data.isAdmin ? setDeleting : undefined}
              />
            ))}
          </ul>
        )
      ) : (
        <Card padded aria-busy="true">
          <Skeleton className="h-16 w-full rounded-xl" />
        </Card>
      )}

      <NewAgentDialog open={creatingAgent} onClose={() => setCreatingAgent(false)} onCreated={onAgentCreated} />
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
