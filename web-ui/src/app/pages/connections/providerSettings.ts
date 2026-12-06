// GET, PUT and DELETE /v1/admin/providers: the OAuth apps behind Connect account and Slack approvals
// (Google, GitHub, Slack), as an instance admin sets them. Each provider's form is generated from the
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
  configured: boolean;
  source: CredentialSource;
  /** Non-secret fields by key (null when unset); secret fields as whether they are set. */
  values: Record<string, string | null>;
  secretsSet: Record<string, boolean>;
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
  status: { configured: boolean; source: CredentialSource };
  values: Record<string, string | null | { set: boolean }>;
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
    configured: provider.status.configured,
    source: provider.status.source,
    values,
    secretsSet,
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

/** Saves a provider's values. A secret left empty keeps the saved one. */
export async function saveProviderSettings(id: string, values: Record<string, string>): Promise<ProviderSettings> {
  const body = await gatewayRequest<{ provider: WireProvider }>(`/v1/admin/providers/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: JSON.stringify({ values }),
  });
  return fromWire(body.provider);
}

/** Removes the values saved in the dashboard (the environment's, if any, are untouched). */
export async function clearProviderSettings(id: string): Promise<ProviderSettings> {
  const body = await gatewayRequest<{ provider: WireProvider }>(`/v1/admin/providers/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
  return fromWire(body.provider);
}
