// A way back when Connect account runs into a provider app that is set up wrong. Providers show
// their own error page for a callback URL that is not registered (Google's "redirect_uri_mismatch",
// GitHub's "The redirect_uri is not associated with this application") and never send the browser
// back, so every later Connect lands on the same page. Three things here, for every provider alike:
//
// - Pre-flight: an instance admin's Connect, until connecting through that provider has worked since
//   its setup was last saved (and again whenever an attempt never came back), first shows the callback
//   URLs to register, with copy buttons, the provider's console, "Continue to <provider>" and "Edit setup".
//   A gateway that does not report connect status gets none.
// - Didn't finish: GET /v1/dashboard/connect-attempts lists this person's attempts whose callback never
//   fired (the gateway still holds their one-time state), and the tool's page it was for says so, with
//   the fix. Dismissing it holds for that attempt (localStorage); a newer attempt shows again.
// - The provider did come back with an error that means the setup is wrong (?error=redirect_uri_mismatch
//   or invalid_client): the page shows the same fix next to the message.
//
// The callback URLs come from GET /v1/admin/providers, which lists exactly the redirect URIs the gateway
// sends, so only instance admins see them; everyone else is told who can fix it. The data and the
// Connect gate live in ./connectAttempts.ts.
import React, { useState } from 'react';
import { AlertTriangle, ExternalLink, Settings } from 'lucide-react';
import { Button, Dialog, DialogClose } from '../../../ui';
import { lastUsedText } from '../../data/relativeTime';
import type { Tool } from '../../data/types';
import CopyField from '../../ui/CopyField';
import { Notice } from '../../ui/kit';
import { textLink } from '../../ui/styles';
import { unfinishedConnectMessage } from './messages';
import type { ProviderSettings } from './providerSettings';
import type { UnfinishedAttempt } from './connectAttempts';

/** The provider's settings page, from its setup spec ("console.cloud.google.com/apis/credentials"). */
const consoleLabel = (setting: ProviderSettings) => `Open ${setting.name} settings`;

/** The fix for a provider app that refuses Gatepoint: the callback URLs to register, its console, and Edit setup. */
export const SetupFix: React.FC<{
  setting: ProviderSettings;
  onEditSetup?: () => void;
  /** Say what the URLs are for, above them. */
  lead?: React.ReactNode;
}> = ({ setting, onEditSetup, lead }) => (
  <div className="flex flex-col gap-2">
    {lead ? <p>{lead}</p> : null}
    {setting.callbackUrls.map((url) => (
      <CopyField key={url} value={url} label={`Copy the ${setting.name} callback URL ${url}`} />
    ))}
    <div className="flex flex-wrap items-center gap-2 pt-1">
      <Button asChild variant="secondary" size="sm">
        <a href={setting.docsUrl} target="_blank" rel="noreferrer">
          <ExternalLink aria-hidden="true" />
          {consoleLabel(setting)}
        </a>
      </Button>
      {onEditSetup ? (
        <Button variant="secondary" size="sm" onClick={onEditSetup}>
          <Settings aria-hidden="true" />
          Edit setup
        </Button>
      ) : null}
    </div>
  </div>
);

/** What the pre-flight is open for. */
export interface Preflight {
  tool: Tool;
  href: string;
  setting: ProviderSettings;
  unfinished?: UnfinishedAttempt;
}

/** Before an instance admin leaves for the provider: is the callback URL registered there? */
export const PreflightDialog: React.FC<{
  preflight: Preflight | null;
  onEditSetup: (tool: Tool) => void;
  onClose: () => void;
}> = ({ preflight, onEditSetup, onClose }) => {
  const setting = preflight?.setting;
  const stuck = !!preflight?.unfinished || !!setting?.connect?.lastAttemptUnfinishedAt;
  return (
    <Dialog
      className="!max-w-2xl"
      open={!!preflight}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={setting ? `Before you connect ${preflight?.tool.name}` : 'Before you connect'}
      description={
        setting
          ? stuck
            ? `The last attempt to connect through ${setting.name} didn't come back to Gatepoint. That usually means ${setting.name} refused the callback URL.`
            : `${setting.name} sends you back to Gatepoint only if the callback URL Gatepoint sends is registered on the ${setting.name} app, character for character.`
          : undefined
      }
      footer={
        preflight ? (
          <>
            <DialogClose asChild>
              <Button variant="secondary">Cancel</Button>
            </DialogClose>
            <Button asChild variant="primary">
              <a href={preflight.href}>Continue to {preflight.setting.name}</a>
            </Button>
          </>
        ) : undefined
      }
    >
      {preflight && setting ? (
        <div className="text-sm/normal text-gp-fg-2">
          <SetupFix
            setting={setting}
            lead={`Make sure ${setting.callbackUrls.length > 1 ? 'these callback URLs are' : 'this callback URL is'} registered at ${setting.name}:`}
            onEditSetup={() => {
              onClose();
              onEditSetup(preflight.tool);
            }}
          />
        </div>
      ) : null}
    </Dialog>
  );
};

// A dismissed banner stays dismissed for that attempt (across reloads and visits); a newer attempt shows again.
const dismissedKey = (attempt: UnfinishedAttempt) => `gatepoint.connectAttemptDismissed.${attempt.provider}`;

function isDismissed(attempt: UnfinishedAttempt): boolean {
  try {
    return window.localStorage.getItem(dismissedKey(attempt)) === attempt.startedAt;
  } catch {
    return false;
  }
}

function rememberDismissed(attempt: UnfinishedAttempt): void {
  try {
    window.localStorage.setItem(dismissedKey(attempt), attempt.startedAt);
  } catch {
    // Storage refused (private mode): dismissed for this page view only.
  }
}

/** "Connecting Google didn't finish", on a tool's page, with the fix. */
export const UnfinishedBanner: React.FC<{
  attempt: UnfinishedAttempt;
  providerName: string;
  /** The provider's settings, for an instance admin; null for everyone else. */
  setting: ProviderSettings | null;
  onEditSetup?: () => void;
  /** Where Connect goes, to try again. */
  retryHref: string | null;
  onRetry?: (event: React.MouseEvent) => void;
}> = ({ attempt, providerName, setting, onEditSetup, retryHref, onRetry }) => {
  const [dismissed, setDismissed] = useState(() => isDismissed(attempt));
  if (dismissed) return null;
  return (
    <Notice
      icon={AlertTriangle}
      tone="warning"
      title={`Connecting ${providerName} didn't finish.`}
      action={
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            rememberDismissed(attempt);
            setDismissed(true);
          }}
        >
          Dismiss
        </Button>
      }
    >
      <div className="flex flex-col gap-2">
        <p>
          Started {lastUsedText(attempt.startedAt)}.{' '}
          {unfinishedConnectMessage(providerName, setting?.callbackUrls.length ?? 0)}
        </p>
        {setting ? <SetupFix setting={setting} onEditSetup={onEditSetup} /> : null}
        {retryHref ? (
          <p>
            <a href={retryHref} onClick={onRetry} className={textLink}>
              Try connecting again
            </a>
          </p>
        ) : null}
      </div>
    </Notice>
  );
};
