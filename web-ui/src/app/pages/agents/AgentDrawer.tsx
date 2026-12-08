// The Manage drawer on /agents: one agent's access (its grants: tokens or app sign-ins, with Revoke,
// and Create token for token agents), links to its rules and its activity, and Delete agent for
// workspace admins. The confirmations and the token itself live in dialogs the page owns.
import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, KeyRound, Trash2 } from 'lucide-react';
import { Button, Drawer } from '../../../ui';
import { dateText, lastUsedText } from '../../data/relativeTime';
import { Status } from '../../ui/kit';
import { button } from '../../ui/styles';
import type { AgentRow, Grant } from './api';
import { accessStatus, clientTypeLabel, grantLabel } from './agentText';

const sectionTitle = 'text-base/snug font-semibold text-gp-fg-1';
const sectionText = 'mt-1 text-sm/normal text-gp-fg-2';

const GrantList: React.FC<{ agent: AgentRow; onRevoke: (grant: Grant) => void; onRetry: () => void }> = ({
  agent,
  onRevoke,
  onRetry,
}) => {
  if (agent.grants === null) {
    return (
      <div className="mt-3 flex flex-wrap items-center gap-3 text-sm/normal">
        <p className="text-gp-block">Couldn&apos;t load the tokens for this agent.</p>
        <button type="button" onClick={onRetry} className="rounded-sm font-semibold text-gp-link hover:underline">
          Try again
        </button>
      </div>
    );
  }
  if (agent.grants.length === 0) {
    return (
      <p className={sectionText}>
        {agent.type === 'token'
          ? 'No tokens yet. Create one to let a client use this agent.'
          : 'Nobody is signed in with this app. It gets access again when someone connects it.'}
      </p>
    );
  }
  return (
    <ul
      aria-label={`Access for ${agent.name}`}
      className="mt-3 divide-y divide-gp-line rounded-md border border-gp-line"
    >
      {agent.grants.map((grant) => (
        <li key={grant.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
          <div className="min-w-0 flex-1 basis-48">
            <span className="block break-all font-mono text-[13px]/normal text-gp-fg-1">{grantLabel(grant)}</span>
            <span className="mt-0.5 block text-[13px]/normal text-gp-fg-2">
              Created {dateText(grant.createdAt)} · Last used {lastUsedText(grant.lastUsedAt).toLowerCase()}
            </span>
          </div>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => onRevoke(grant)}
            aria-label={`Revoke ${grantLabel(grant)} for ${agent.name}`}
          >
            Revoke
          </Button>
        </li>
      ))}
    </ul>
  );
};

const AgentDrawer: React.FC<{
  /** The agent being managed; null closes the drawer. */
  agent: AgentRow | null;
  isAdmin: boolean;
  onClose: () => void;
  onCreateToken: (agent: AgentRow) => void;
  onRevoke: (agent: AgentRow, grant: Grant) => void;
  onDelete: (agent: AgentRow) => void;
  onRetry: () => void;
}> = ({ agent: current, isAdmin, onClose, onCreateToken, onRevoke, onDelete, onRetry }) => {
  // Keep showing the last agent while the drawer animates closed.
  const [last, setLast] = useState(current);
  if (current && current !== last) setLast(current);
  const agent = current ?? last;
  const status = agent ? accessStatus(agent) : null;
  return (
    <Drawer
      open={current !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={agent?.name ?? 'Agent'}
      description={agent ? `${clientTypeLabel(agent.type)} · Added ${dateText(agent.createdAt)}` : undefined}
    >
      {agent && status ? (
        <div className="flex flex-col divide-y divide-gp-line">
          <section aria-labelledby="agent-access-title" className="pb-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h3 id="agent-access-title" className={sectionTitle}>
                Access
              </h3>
              <Status tone={status.tone}>{status.label}</Status>
            </div>
            <p className={sectionText}>
              {agent.type === 'token'
                ? 'Each token lets a client act as the person who created it. Revoking one stops that client straight away.'
                : 'Each sign-in is one person who connected this app. Revoking one signs that person out of it.'}
            </p>
            <GrantList agent={agent} onRevoke={(grant) => onRevoke(agent, grant)} onRetry={onRetry} />
            {agent.type === 'token' ? (
              <Button
                variant="secondary"
                size="sm"
                className="mt-3"
                onClick={() => onCreateToken(agent)}
                aria-label={`Create token for ${agent.name}`}
              >
                <KeyRound aria-hidden="true" />
                Create token
              </Button>
            ) : null}
          </section>

          <section aria-labelledby="agent-permissions-title" className="py-6">
            <h3 id="agent-permissions-title" className={sectionTitle}>
              Permissions
            </h3>
            <p className={sectionText}>Uses the workspace defaults unless you add an exception for this agent.</p>
            <Link
              to={`/permissions#agent-${encodeURIComponent(agent.id)}`}
              className={button('default', 'sm') + ' mt-3'}
              onClick={onClose}
            >
              Review permissions
              <ArrowRight aria-hidden="true" />
            </Link>
          </section>

          <section aria-labelledby="agent-activity-title" className="py-6">
            <h3 id="agent-activity-title" className={sectionTitle}>
              Requests
            </h3>
            <p className={sectionText}>Every request from your agents, with its decision and what happened.</p>
            <Link to="/activity" className={button('default', 'sm') + ' mt-3'} onClick={onClose}>
              View activity
              <ArrowRight aria-hidden="true" />
            </Link>
          </section>

          <section aria-labelledby="agent-delete-title" className="pt-6">
            <h3 id="agent-delete-title" className={sectionTitle}>
              Delete agent
            </h3>
            {isAdmin ? (
              <>
                <p className={sectionText}>
                  Removes the agent, its tokens and its own rules. Its past requests stay in Activity.
                </p>
                <Button
                  variant="danger"
                  size="sm"
                  className="mt-3"
                  onClick={() => onDelete(agent)}
                  aria-label={`Delete ${agent.name}`}
                >
                  <Trash2 aria-hidden="true" />
                  Delete agent
                </Button>
              </>
            ) : (
              <p className={sectionText}>Only workspace admins can delete an agent.</p>
            )}
          </section>
        </div>
      ) : null}
    </Drawer>
  );
};

export default AgentDrawer;
