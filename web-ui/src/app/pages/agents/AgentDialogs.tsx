// The confirmations behind the Manage drawer on /agents: revoking one grant, and deleting an agent
// (workspace admins). Each one sends nothing until its danger button is pressed, and keeps the
// gateway's reason on screen when it refuses.
import React, { useState } from 'react';
import { Button, Dialog, DialogClose } from '../../../ui';
import { deleteAgent, revokeGrant, type AgentRow, type Grant } from './api';
import { grantLabel } from './agentText';

export const RevokeDialog: React.FC<{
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

export const DeleteAgentDialog: React.FC<{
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
