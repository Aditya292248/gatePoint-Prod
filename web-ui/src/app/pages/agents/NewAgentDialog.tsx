// "New token agent" (workspace admins): names an agent for a client that sends a header token instead
// of signing in, such as Claude Code in CI. Opened from the Add agent page's connection help; the
// caller goes on to TokenDialog for the new agent.
import React, { useState } from 'react';
import { Button, Dialog, DialogClose } from '../../../ui';
import { fieldControl } from '../../ui/styles';
import { createAgent } from './api';

const NAME_MAX = 128;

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
        if (!next && !busy) {
          setError(null);
          onClose();
        }
      }}
      title="New token agent"
      description="For a client that can't sign in, such as Claude Code in CI. You'll create its token next."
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
        <label htmlFor="new-agent-name" className="font-medium text-gp-fg-1">
          Name
        </label>
        <input
          id="new-agent-name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          maxLength={NAME_MAX}
          placeholder="Claude Code on the build server"
          autoComplete="off"
          aria-describedby="new-agent-name-help"
          className={fieldControl}
        />
        <p id="new-agent-name-help" className="text-[13px]/normal text-gp-fg-2">
          Shown in Agents, Permissions and Activity.
        </p>
        {error ? (
          <p role="alert" className="text-gp-block">
            {error}
          </p>
        ) : null}
      </form>
    </Dialog>
  );
};

export default NewAgentDialog;
