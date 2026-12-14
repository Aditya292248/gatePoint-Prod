// GET, PUT and DELETE /v1/admin/providers: the OAuth apps behind Connect account and Slack approvals
// (Google, GitHub, Slack, and any connector-kit provider), as an instance admin sets them and edits them later. Each provider's form is generated from the
// setup spec the gateway sends (its fields, callback URLs and where to create the app), so a provider
// added to the gateway gets its form here with no change. Secrets never come back: only { set }.
import { GatewayError, gatewayRequest } from '../../data/api';

export type CredentialSource = 'env' | 'dashboard' | 'none';

export interface ProviderField {
  key: string;
  label: string;
  /** The environment variable that sets it instead, e.g. GOOGLE_CLIENT_ID. */
  env: string;
  secret: boolean;
}

export interface ProviderSettings {
  id: string;
  name: string;
  purpose: string;
  fields: ProviderField[];
  callbackUrls: string[];
  docsUrl: string;
  createApp: string | null;
  /** Saving asks the provider to accept the values first ("Checking with GitHub…"). */
  verifies: boolean;
  configured: boolean;
  source: CredentialSource;
  /** Non-secret fields by key (null when unset); secret fields as whether they are set. */
  values: Record<string, string | null>;
  secretsSet: Record<string, boolean>;
  /** When the dashboard's values were last saved (ISO), or null when it holds none. */
  updatedAt: string | null;
  /**
   * Whether connecting through this provider has worked since its setup was saved, and whether the
   * newest attempt never came back; null from a gateway that does not report it (nothing is known).
   */
  connect: { connected: boolean; lastAttemptUnfinishedAt: string | null } | null;
}

export interface ProviderSettingsList {
  vaultConfigured: boolean;
  providers: ProviderSettings[];
}

interface WireProvider {
  id: string;
  name: string;
  purpose: string;
  fields: ProviderField[];
  callback_urls: string[];
  docs_url: string;
  create_app: string | null;
  verifies?: boolean;
  status: { configured: boolean; source: CredentialSource };
  values: Record<string, string | null | { set: boolean }>;
  updated_at?: string | null;
  connect?: { connected: boolean; last_attempt_unfinished_at: string | null };
}

function fromWire(provider: WireProvider): ProviderSettings {
  const values: Record<string, string | null> = {};
  const secretsSet: Record<string, boolean> = {};
  for (const field of provider.fields) {
    const value = provider.values[field.key];
    if (field.secret) secretsSet[field.key] = typeof value === 'object' && value !== null && value.set === true;
    else values[field.key] = typeof value === 'string' ? value : null;
  }
  return {
    id: provider.id,
    name: provider.name,
    purpose: provider.purpose,
    fields: provider.fields,
    callbackUrls: provider.callback_urls,
    docsUrl: provider.docs_url,
    createApp: provider.create_app,
    verifies: provider.verifies === true,
    configured: provider.status.configured,
    source: provider.status.source,
    values,
    secretsSet,
    updatedAt: provider.updated_at ?? null,
    // A gateway from before connect status: nothing known, so nothing is claimed (and no pre-flight).
    connect: provider.connect
      ? {
          connected: provider.connect.connected === true,
          lastAttemptUnfinishedAt: provider.connect.last_attempt_unfinished_at ?? null,
        }
      : null,
  };
}

/**
 * The providers and their settings, or null when this person is not an instance admin (an admin of
 * the workspace that owns the server) or the gateway predates provider settings.
 */
export async function fetchProviderSettings(): Promise<ProviderSettingsList | null> {
  try {
    const body = await gatewayRequest<{ vault_configured: boolean; providers: WireProvider[] }>('/v1/admin/providers');
    return { vaultConfigured: body.vault_configured, providers: body.providers.map(fromWire) };
  } catch (error) {
    if (error instanceof GatewayError && [401, 403, 404].includes(error.status)) return null;
    throw error;
  }
}

/**
 * Saves a provider's values. A secret left empty keeps the saved one. The gateway asks the provider
 * first: 422 provider_rejected (with the refused fields, see rejectedFields) or 502
 * provider_unreachable, and nothing is saved.
 */
export async function saveProviderSettings(id: string, values: Record<string, string>): Promise<ProviderSettings> {
  const body = await gatewayRequest<{ provider: WireProvider }>(`/v1/admin/providers/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: JSON.stringify({ values }),
  });
  return fromWire(body.provider);
}

/** The fields a provider refused, from a save's 422 provider_rejected; empty for any other error. */
export function rejectedFields(error: unknown): string[] {
  if (!(error instanceof GatewayError) || error.code !== 'provider_rejected') return [];
  const fields = (error.details as { fields?: unknown } | undefined)?.fields;
  return Array.isArray(fields) ? fields.filter((field): field is string => typeof field === 'string') : [];
}

/** Removes the values saved in the dashboard (the environment's, if any, are untouched). */
export async function clearProviderSettings(id: string): Promise<ProviderSettings> {
  const body = await gatewayRequest<{ provider: WireProvider }>(`/v1/admin/providers/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
  return fromWire(body.provider);
}
