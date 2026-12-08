// Settings > API tokens: personal access tokens (GET/POST /v1/dashboard/personal-access-tokens,
// POST .../:id/revoke) for scripts that call the dashboard API as you. A token acts with your role in
// the workspace, lasts at most 24 hours (the gateway's limit) and is shown once, in the dialog that
// created it. Revoking asks first. Only workspace admins can list or create tokens (the gateway
// answers 403 to anyone else), and the panel says so instead of showing an error.
import React, { useState } from 'react';
import { KeyRound } from 'lucide-react';
import { Link } from 'react-router-dom';
import {
  dashboardApi,
  type IssuePersonalAccessTokenResponse,
  type PersonalAccessTokenMetadata,
} from '../../../services/dashboardApi';
import { Button, Dialog, DialogClose, EmptyState, Skeleton, useToast } from '../../../ui';
import { useReloadableResource } from '../../data/useReloadableResource';
import CopyField from '../../ui/CopyField';
import { LoadError, Panel, PanelRow, Select, Status } from '../../ui/kit';
import { cx, fieldControl, textLink } from '../../ui/styles';

/** The lifetimes the gateway accepts (5 minutes to 24 hours), in minutes. */
const EXPIRY_OPTIONS = [
  { minutes: 60, label: '1 hour' },
  { minutes: 8 * 60, label: '8 hours' },
  { minutes: 24 * 60, label: '24 hours' },
];

const dateTime = (value: string) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
};

const messageOf = (error: unknown, fallback: string) =>
  error instanceof Error && error.message ? error.message : fallback;

/** The gateway answers 403 to members who are not admins. */
const isForbidden = (error: unknown) => error instanceof Error && /\b403\b/.test(error.message);

const ADMINS_ONLY = 'Only workspace admins can create and use personal API tokens.';

/** "read approvals" from "approvals:read". */
const scopeWords = (scope: string) => {
  const [resource, verb] = scope.split(':');
  return verb ? `${verb.replace(/_/g, ' ')} ${resource.replace(/_/g, ' ')}` : scope.replace(/[_:]/g, ' ');
};

/** What a token can do, in words. Tokens carry no scopes now: they act with their user's role. */
const scopeText = (scopes: string[]) =>
  scopes.length === 0 ? 'Same access as you in this workspace' : `Limited to: ${scopes.map(scopeWords).join(', ')}`;

// Module-level so the hook loads once, not on every render. Revoked tokens are not worth listing.
const loadTokens = async () =>
  (await dashboardApi.listPersonalAccessTokens()).tokens.filter((token) => !token.revoked_at);

/** Name and lifetime, then the new token, shown once, with what to do with it. */
const CreateTokenDialog: React.FC<{ onCreated: () => Promise<void> }> = ({ onCreated }) => {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [minutes, setMinutes] = useState(EXPIRY_OPTIONS[0].minutes);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [issued, setIssued] = useState<IssuePersonalAccessTokenResponse | null>(null);

  const reset = () => {
    setName('');
    setMinutes(EXPIRY_OPTIONS[0].minutes);
    setError(null);
    setIssued(null);
  };

  const create = async (event?: React.FormEvent) => {
    event?.preventDefault();
    setCreating(true);
    setError(null);
    try {
      setIssued(
        await dashboardApi.createPersonalAccessToken({
          label: name.trim() || undefined,
          expires_in_minutes: minutes,
        }),
      );
      await onCreated();
    } catch (failure) {
      setError(isForbidden(failure) ? ADMINS_ONLY : messageOf(failure, 'Could not create a token.'));
    } finally {
      setCreating(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        // The token is shown once: closing the dialog forgets it.
        if (!next) reset();
      }}
      trigger={
        <Button variant="primary" size="sm">
          Create token
        </Button>
      }
      title={issued ? 'Copy your new token' : 'Create token'}
      description={
        issued
          ? `${issued.name} · expires ${dateTime(issued.expires_at)}`
          : 'For a script that calls the Gatepoint dashboard API as you.'
      }
      footer={
        issued ? (
          <DialogClose asChild>
            <Button variant="primary">Done</Button>
          </DialogClose>
        ) : (
          <>
            <DialogClose asChild>
              <Button variant="ghost">Cancel</Button>
            </DialogClose>
            <Button variant="primary" type="submit" form="create-token" loading={creating}>
              Create token
            </Button>
          </>
        )
      }
    >
      {issued ? (
        <div className="flex flex-col gap-3">
          <CopyField value={issued.personal_access_token} label="Copy the new token" />
          <p className="text-sm/normal text-gp-fg-1" data-testid="token-guidance">
            <b className="font-semibold">Shown once.</b> Store it in a secret manager; anyone with it acts as you.
          </p>
          <p className="text-sm/normal text-gp-fg-2">
            Scripts send it in the <code className="font-mono text-[13px] text-gp-fg-1">X-Root-Admin-Token</code>{' '}
            header. If it leaks, revoke it here.
          </p>
        </div>
      ) : (
        <form id="create-token" className="flex flex-col gap-4" onSubmit={(event) => void create(event)}>
          <div className="flex flex-col gap-1.5">
            <label htmlFor="token-name" className="text-[15px]/normal font-semibold text-gp-fg-1">
              Token name
            </label>
            <input
              id="token-name"
              value={name}
              maxLength={64}
              onChange={(event) => setName(event.target.value)}
              placeholder="Reporting script"
              aria-describedby="token-name-help"
              className={cx(fieldControl, 'w-full')}
            />
            <p id="token-name-help" className="text-[13px]/normal text-gp-fg-2">
              So you can tell your tokens apart. Optional.
            </p>
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor="token-expiry" className="text-[15px]/normal font-semibold text-gp-fg-1">
              Expires after
            </label>
            <Select
              id="token-expiry"
              value={String(minutes)}
              onChange={(event) => setMinutes(Number(event.target.value))}
              aria-describedby="token-expiry-help"
            >
              {EXPIRY_OPTIONS.map((option) => (
                <option key={option.minutes} value={option.minutes}>
                  {option.label}
                </option>
              ))}
            </Select>
            <p id="token-expiry-help" className="text-[13px]/normal text-gp-fg-2">
              Tokens last at most 24 hours. Create a new one when it runs out.
            </p>
          </div>
          {error ? (
            <p role="alert" className="text-sm/normal text-gp-block">
              {error}
            </p>
          ) : null}
        </form>
      )}
    </Dialog>
  );
};

/** One token: what it is, what it can do, when it expires and was last used; revoke asks first. */
const TokenRow: React.FC<{ token: PersonalAccessTokenMetadata; now: number; onRevoked: () => Promise<void> }> = ({
  token,
  now,
  onRevoked,
}) => {
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const name = token.name || 'Untitled token';
  const expired = Date.parse(token.expires_at) <= now;

  const revoke = async () => {
    setRevoking(true);
    setError(null);
    try {
      await dashboardApi.revokePersonalAccessToken(token.id);
      setOpen(false);
      toast({ title: `${name} revoked`, description: 'Scripts using it can no longer call the API.', tone: 'success' });
      await onRevoked();
    } catch (failure) {
      setError(messageOf(failure, 'Could not revoke the token.'));
    } finally {
      setRevoking(false);
    }
  };

  return (
    <PanelRow
      title={
        <>
          {name} <span className="font-mono text-[13px] font-normal text-gp-fg-2">{token.prefix}…</span>
        </>
      }
      description={
        <>
          <span className="block">{scopeText(token.scopes)}</span>
          <span className="block">
            {expired ? 'Expired' : 'Expires'} {dateTime(token.expires_at)} · Last used{' '}
            {token.last_used_at ? dateTime(token.last_used_at) : 'never'}
          </span>
        </>
      }
    >
      {expired ? <Status tone="neutral">Expired</Status> : null}
      <Dialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setError(null);
        }}
        trigger={
          <Button variant="secondary" size="sm" aria-label={`Revoke ${name}`}>
            Revoke
          </Button>
        }
        title={`Revoke ${name}?`}
        description="Scripts using this token stop working at once. This can't be undone."
        footer={
          <>
            <DialogClose asChild>
              <Button variant="ghost">Cancel</Button>
            </DialogClose>
            <Button variant="danger" loading={revoking} onClick={() => void revoke()}>
              Revoke token
            </Button>
          </>
        }
      >
        {error ? (
          <p role="alert" className="text-sm/normal text-gp-block">
            {error}
          </p>
        ) : null}
      </Dialog>
    </PanelRow>
  );
};

const AccessTokensCard: React.FC = () => {
  const [list, load] = useReloadableResource(loadTokens);
  const forbidden = list.status === 'error' && isForbidden(list.error);
  // When the page opened: enough to mark a token that had already expired.
  const [now] = useState(() => Date.now());

  let body: React.ReactNode;
  if (list.status === 'loading') {
    body = (
      <div aria-busy="true" aria-label="Loading your tokens" className="flex flex-col gap-2 px-5 py-4">
        <Skeleton className="h-4 w-48" />
        <Skeleton className="h-3.5 w-72" />
      </div>
    );
  } else if (forbidden) {
    body = <p className="px-5 py-4 text-sm/normal text-gp-fg-2 max-md:px-4">{ADMINS_ONLY}</p>;
  } else if (list.status === 'error') {
    body = <LoadError what="your tokens" error={list.error} onRetry={() => void load()} />;
  } else if (list.data.length === 0) {
    body = (
      <EmptyState
        icon={KeyRound}
        title="No API tokens"
        description="Create one when a script needs to call the dashboard API as you."
      />
    );
  } else {
    body = (
      <div>
        {list.data.map((token) => (
          <TokenRow key={token.id} token={token} now={now} onRevoked={load} />
        ))}
      </div>
    );
  }

  return (
    <>
      <Panel
        title="Personal API tokens"
        headingId="pat-title"
        actions={forbidden ? null : <CreateTokenDialog onCreated={load} />}
      >
        <p className="border-b border-gp-line px-5 py-3 text-sm/normal text-gp-fg-2 max-md:px-4">
          For scripts that call the Gatepoint dashboard API as you. A token has your access in this workspace and stops
          working when it expires or you revoke it.
        </p>
        {body}
      </Panel>
      <p className="text-sm/normal text-gp-fg-2">
        Connecting an AI client?{' '}
        <Link to="/connect" className={textLink}>
          Add an agent
        </Link>
        .
      </p>
    </>
  );
};

export default AccessTokensCard;
