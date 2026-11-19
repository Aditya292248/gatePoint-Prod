// "Create token" for an agent. The token is shown once: it lives only in this component's state,
// which goes away when the dialog closes. It is never put in the address, local storage, a log or
// anything the page above keeps; the page only learns that a grant was created (to refresh its list).
import React, { useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { Button, Dialog, DialogClose } from '../../../ui';
import CopyField from '../../ui/CopyField';
import { createGrant, type NewToken } from './api';

type Phase = { step: 'confirm'; error?: string } | { step: 'creating' } | { step: 'shown'; created: NewToken };

const TokenDialog: React.FC<{
  agentName: string;
  agentId: string;
  onClose: () => void;
  /** A grant now exists (the page reloads its list). It is not given the token. */
  onCreated: () => void;
}> = ({ agentName, agentId, onClose, onCreated }) => {
  const [phase, setPhase] = useState<Phase>({ step: 'confirm' });

  const create = async () => {
    setPhase({ step: 'creating' });
    try {
      const created = await createGrant(agentId);
      setPhase({ step: 'shown', created });
      onCreated();
    } catch (error) {
      setPhase({ step: 'confirm', error: error instanceof Error ? error.message : 'Could not create the token.' });
    }
  };

  const close = () => {
    // Drop the token before anything else, then tell the page.
    setPhase({ step: 'confirm' });
    onClose();
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && phase.step !== 'creating') close();
      }}
      title={phase.step === 'shown' ? `Token for ${agentName}` : `Create a token for ${agentName}`}
      description={
        phase.step === 'shown'
          ? 'Copy it now. This is the only time Gatepoint shows it.'
          : 'A token lets a command-line agent such as Claude Code use Gatepoint as you, under your rules.'
      }
      footer={
        phase.step === 'shown' ? (
          <DialogClose asChild>
            <Button variant="primary">Done</Button>
          </DialogClose>
        ) : (
          <>
            <DialogClose asChild>
              <Button variant="secondary" disabled={phase.step === 'creating'}>
                Cancel
              </Button>
            </DialogClose>
            <Button variant="primary" onClick={create} loading={phase.step === 'creating'}>
              Create token
            </Button>
          </>
        )
      }
    >
      {phase.step === 'shown' ? (
        <div className="flex flex-col gap-4">
          <p
            role="note"
            className="flex items-start gap-2 rounded-lg border border-gp-ask-tint/30 bg-gp-ask-tint/10 px-3 py-2 text-gp-ask"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>You won&apos;t see this token again. If you lose it, revoke it and create a new one.</span>
          </p>
          <div>
            <p className="mb-1.5 font-medium text-white">Token</p>
            <CopyField value={phase.created.token} label="Copy the token" primary />
          </div>
          <div>
            <p className="mb-1.5 font-medium text-white">Add it to Claude Code</p>
            <CopyField value={phase.created.claudeCodeCommand} label="Copy the Claude Code command" />
            <p className="mt-1.5 text-xs/normal text-gray-500">Run this in your terminal. It contains the token.</p>
          </div>
        </div>
      ) : (
        <>
          <p>
            You&apos;ll see the token once, right after you create it. Gatepoint only keeps a fingerprint of it, so it
            can&apos;t show it again.
          </p>
          {phase.step === 'confirm' && phase.error ? (
            <p role="alert" className="mt-3 text-gp-block">
              {phase.error}
            </p>
          ) : null}
        </>
      )}
    </Dialog>
  );
};

export default TokenDialog;
