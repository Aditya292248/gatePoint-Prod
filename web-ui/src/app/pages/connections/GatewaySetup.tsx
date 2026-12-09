// Gateway setup on the Connections page, for instance admins (admins of the workspace that owns this
// Gatepoint server): one form per provider, generated from the setup spec the gateway sends with GET
// /v1/admin/providers. Nothing here knows Google, GitHub or Slack: a provider added to the gateway
// gets its form, callback URLs and status with no change to this file.
//
// - The environment wins: a provider it sets shows its values read-only, with the variable names.
// - Saved setup stays editable: non-secret fields (client ID, App ID, slug...) show their current
//   values in place, and saving an edit runs the same live check with the provider as a first save.
// - Secrets never come back from the gateway. A saved one shows as "•••• set · last updated <time>"
//   with a Replace button; left alone, saving keeps it. Remove provider clears the saved setup.
// - Each provider says where it stands: not set up, set up but not yet connected, connected, or its
//   last connect attempt never came back (usually a callback URL the provider does not have).
// - Saving applies at once (Connect account uses the new values on the next request).
// - These are an OAuth app's credentials, not a sign-in: browsers and password managers must not fill the
//   user's saved Gatepoint login into them (Chrome put the workspace name in GitHub's App ID and the account
//   password in its Client secret). Secrets ask for a new password, which Chrome never fills with a saved one;
//   every field and the form carry the opt-outs 1Password, LastPass and Dashlane read.
import React, { useEffect, useId, useRef, useState } from 'react';
import { ExternalLink, KeyRound } from 'lucide-react';
import { Button, useToast } from '../../../ui';
import { lastUsedText } from '../../data/relativeTime';
import type { Tool } from '../../data/types';
import CopyField from '../../ui/CopyField';
import { Notice, Status, type StatusTone } from '../../ui/kit';
import { card, cx, fieldControl, textLink } from '../../ui/styles';
import {
  clearProviderSettings,
  rejectedFields,
  saveProviderSettings,
  type ProviderSettings,
  type ProviderSettingsList,
} from './providerSettings';

/** Where a provider stands: not set up, set up (connected or not yet), or its last connect never came back. */
function statusOf(provider: ProviderSettings): { tone: StatusTone; label: string } {
  if (!provider.configured) return { tone: 'block', label: 'Not set up' };
  // An older gateway says nothing about connecting.
  if (!provider.connect) return { tone: 'done', label: 'Set up' };
  if (provider.connect.lastAttemptUnfinishedAt) return { tone: 'wait', label: "Last connect attempt didn't finish" };
  return provider.connect.connected
    ? { tone: 'done', label: 'Set up — connected' }
    : { tone: 'info', label: 'Set up — not yet connected' };
}

/** "•••• set · last updated 4 min ago", or "•••• set" when the time is unknown (the environment's). */
const secretSetText = (provider: ProviderSettings) =>
  provider.updatedAt ? `•••• set · last updated ${lastUsedText(provider.updatedAt)}` : '•••• set';

const mono = 'font-mono text-[13px] text-gp-fg-1';

/** The provider's values as the environment sets them: read only. */
const EnvironmentValues: React.FC<{ provider: ProviderSettings }> = ({ provider }) => (
  <div>
    <p className="font-semibold text-gp-fg-1">Set by environment (read-only)</p>
    <p className="mt-1">
      This server&apos;s environment sets {provider.name}, and it overrides the dashboard. Change the values there and
      restart, or unset them to manage {provider.name} here.
    </p>
    <dl className="mt-3 grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1.5">
      {provider.fields.map((field) => (
        <React.Fragment key={field.key}>
          <dt>
            {field.label} <code className={mono}>{field.env}</code>
          </dt>
          <dd className="min-w-0 break-all text-gp-fg-1">
            {field.secret
              ? provider.secretsSet[field.key]
                ? '•••• set'
                : 'not set'
              : (provider.values[field.key] ?? 'not set')}
          </dd>
        </React.Fragment>
      ))}
    </dl>
  </div>
);

/** The form for a provider the environment does not set. */
const ProviderForm: React.FC<{
  provider: ProviderSettings;
  vaultConfigured: boolean;
  onSaved: () => void;
  onRemoved: () => void;
}> = ({ provider, vaultConfigured, onSaved, onRemoved }) => {
  const { toast } = useToast();
  // The same provider's form can be on the page twice (Gateway setup and a tool's setup dialog).
  const formId = useId();
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      provider.fields.map((field) => [field.key, field.secret ? '' : (provider.values[field.key] ?? '')]),
    ),
  );
  const [replacing, setReplacing] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState<'save' | 'clear' | null>(null);
  // Remove provider asks once more: Connect stops for everyone until it is set up again.
  const [confirmRemove, setConfirmRemove] = useState(false);
  // Focus follows the confirm step: to its Cancel when it opens, back to Remove provider when it closes.
  const removeRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const confirmShown = useRef(false);
  useEffect(() => {
    if (confirmRemove) cancelRef.current?.focus();
    else if (confirmShown.current) removeRef.current?.focus();
    confirmShown.current = confirmRemove;
  }, [confirmRemove]);
  const [error, setError] = useState<string | null>(null);
  // The fields the provider refused on the last save, marked invalid and pointed at the message.
  const [refused, setRefused] = useState<string[]>([]);
  const errorId = `provider-${provider.id}-error`;

  const editable = (key: string) => !provider.secretsSet[key] || replacing.has(key);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy('save');
    setError(null);
    setRefused([]);
    try {
      // A saved secret left alone is not sent, and the gateway keeps it.
      const body = Object.fromEntries(
        provider.fields.filter((field) => editable(field.key)).map((field) => [field.key, values[field.key]]),
      );
      await saveProviderSettings(provider.id, body);
      toast({ title: `${provider.name} saved`, description: 'It applies now, with no restart.', tone: 'success' });
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save. Try again.');
      setRefused(rejectedFields(e));
    } finally {
      setBusy(null);
    }
  };

  const clear = async () => {
    setBusy('clear');
    setError(null);
    try {
      await clearProviderSettings(provider.id);
      toast({ title: `${provider.name} removed`, description: 'Its saved setup is gone.', tone: 'success' });
      onRemoved();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not remove them. Try again.');
    } finally {
      setBusy(null);
    }
  };

  return (
    <form
      onSubmit={submit}
      aria-label={`${provider.name} credentials`}
      autoComplete="off"
      data-form-type="other"
      className="flex flex-col gap-3"
    >
      {provider.fields.map((field) => {
        const id = `${formId}-${provider.id}-${field.key}`;
        return (
          <div key={field.key} className="flex flex-col gap-1.5">
            <label htmlFor={id} className="font-medium text-gp-fg-1">
              {field.label} <code className="font-mono text-[12px] text-gp-fg-3">{field.env}</code>
            </label>
            {editable(field.key) ? (
              <input
                id={id}
                className={cx(fieldControl, 'font-mono text-[14px]')}
                name={id}
                type={field.secret ? 'password' : 'text'}
                autoComplete={field.secret ? 'new-password' : 'off'}
                data-1p-ignore=""
                data-lpignore="true"
                data-form-type="other"
                spellCheck={false}
                value={values[field.key]}
                onChange={(event) => setValues((current) => ({ ...current, [field.key]: event.target.value }))}
                aria-invalid={refused.includes(field.key) || undefined}
                aria-describedby={refused.includes(field.key) ? errorId : undefined}
              />
            ) : (
              <div className="flex items-center gap-3">
                <span id={id} className="text-gp-fg-1">
                  {secretSetText(provider)}
                </span>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => setReplacing((current) => new Set(current).add(field.key))}
                >
                  Replace<span className="sr-only"> {field.label}</span>
                </Button>
              </div>
            )}
          </div>
        );
      })}
      {error ? (
        <p id={errorId} role="alert" className="text-gp-block">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          variant="primary"
          size="sm"
          loading={busy === 'save'}
          disabled={!vaultConfigured || busy !== null}
        >
          {/* The gateway asks the provider before it stores anything, which can take a few seconds. */}
          {busy === 'save' && provider.verifies ? `Checking with ${provider.name}…` : `Save ${provider.name}`}
        </Button>
        {provider.source === 'dashboard' && !confirmRemove ? (
          <Button
            ref={removeRef}
            type="button"
            variant="secondary"
            size="sm"
            disabled={busy !== null}
            onClick={() => setConfirmRemove(true)}
          >
            Remove provider
          </Button>
        ) : null}
      </div>
      {provider.source === 'dashboard' && confirmRemove ? (
        <div role="group" aria-label={`Remove ${provider.name}`} className="flex flex-wrap items-center gap-2">
          <p className="text-gp-fg-1">
            Remove {provider.name}&apos;s saved setup? No one can connect through {provider.name}, and accounts already
            connected through it stop working, until it is set up again.
          </p>
          <Button
            type="button"
            variant="danger"
            size="sm"
            loading={busy === 'clear'}
            disabled={busy !== null}
            onClick={clear}
          >
            Remove {provider.name}
          </Button>
          <Button
            ref={cancelRef}
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy !== null}
            onClick={() => setConfirmRemove(false)}
          >
            Cancel
          </Button>
        </div>
      ) : null}
    </form>
  );
};

/** One provider's setup: its status, where to create the app, the callback URLs, and its form. */
export const ProviderSetup: React.FC<{
  provider: ProviderSettings;
  vaultConfigured: boolean;
  /** The tools that connect through this provider. */
  tools: Tool[];
  onSaved: () => void;
  /** After Remove provider; onSaved when left out. */
  onRemoved?: () => void;
  /** Leave out the name and status row, for a dialog whose title already names the provider. */
  bare?: boolean;
}> = ({ provider, vaultConfigured, tools, onSaved, onRemoved, bare = false }) => {
  const status = statusOf(provider);
  return (
    <section
      aria-label={`${provider.name} setup`}
      className={bare ? undefined : 'border-t border-gp-line first:border-t-0'}
    >
      {bare ? null : (
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 px-5 py-4 max-md:px-4">
          <div className="min-w-0 flex-1 basis-64">
            <h3 className="text-base/snug font-semibold text-gp-fg-1">{provider.name}</h3>
            <p className="mt-1 text-sm/normal text-gp-fg-2">
              {provider.purpose}
              {tools.length ? ` Used by ${tools.map((tool) => tool.name).join(', ')}.` : ''}
            </p>
          </div>
          <Status tone={status.tone}>{status.label}</Status>
        </div>
      )}
      <div
        className={cx(
          'flex flex-col gap-4 text-sm/normal text-gp-fg-2',
          bare ? undefined : 'border-t border-gp-line px-5 py-4 max-md:px-4',
        )}
      >
        {bare && !vaultConfigured ? <VaultNotice /> : null}
        <div className="flex flex-col gap-2">
          <p>
            Create the app at{' '}
            <a href={provider.docsUrl} target="_blank" rel="noreferrer" className={textLink}>
              {provider.docsUrl.replace(/^https:\/\//, '')}
              <ExternalLink className="ml-1 inline h-3.5 w-3.5" aria-hidden="true" />
            </a>{' '}
            with {provider.callbackUrls.length > 1 ? 'these callback URLs' : 'this callback URL'}:
          </p>
          {provider.callbackUrls.map((url) => (
            <CopyField key={url} value={url} label={`Copy the ${provider.name} callback URL ${url}`} />
          ))}
        </div>
        {provider.source === 'env' ? (
          <EnvironmentValues provider={provider} />
        ) : (
          <ProviderForm
            // A fresh form after each save (a replaced secret changes only updatedAt), so it shows what the
            // gateway now holds and no typed secret lingers.
            key={`${provider.source}:${provider.updatedAt}:${JSON.stringify(provider.values)}:${JSON.stringify(provider.secretsSet)}`}
            provider={provider}
            vaultConfigured={vaultConfigured}
            onSaved={onSaved}
            onRemoved={onRemoved ?? onSaved}
          />
        )}
      </div>
    </section>
  );
};

const VaultNotice: React.FC<{ className?: string }> = ({ className }) => (
  <Notice icon={KeyRound} tone="warning" title="The credential vault has no key" className={className}>
    Set <code className={mono}>VAULT_KEK_V1</code> on the gateway (32 random bytes, base64:{' '}
    <code className={mono}>openssl rand -base64 32</code>) and restart it. It encrypts the credentials saved here and
    the accounts people connect.
  </Notice>
);

/** The gateway settings behind each provider, generated from the gateway's setup specs. */
const GatewaySetup = React.forwardRef<
  HTMLDetailsElement,
  { settings: ProviderSettingsList; usedBy: Record<string, Tool[]>; onSaved: () => void }
>(({ settings, usedBy, onSaved }, ref) => (
  <details ref={ref} className="group border-t border-gp-line pt-4">
    <summary className="inline-flex min-h-[44px] cursor-pointer items-center rounded-sm text-[15px]/normal font-semibold text-gp-link">
      Gateway setup
    </summary>
    {!settings.vaultConfigured ? <VaultNotice className="mt-3" /> : null}
    <div className={cx(card, 'mt-3')}>
      {settings.providers.map((provider) => (
        <ProviderSetup
          key={provider.id}
          provider={provider}
          vaultConfigured={settings.vaultConfigured}
          tools={usedBy[provider.id] ?? []}
          onSaved={onSaved}
        />
      ))}
    </div>
  </details>
));
GatewaySetup.displayName = 'GatewaySetup';

export default GatewaySetup;
