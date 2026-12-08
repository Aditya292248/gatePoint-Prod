// Live checks that a provider accepts the OAuth app credentials an admin is saving
// (ProviderSetupSpec.verify, run by PUT /v1/admin/providers/:id before anything is stored).
//
// Each one asks the provider's token endpoint to exchange an authorization code that cannot exist.
// The provider authenticates the client before it looks at the code, so the error names which one
// it refused, and nothing is created or changed. Only answers the provider documents (and that were
// tried against it) decide: a wrong client is "rejected", a refused code means the client is fine,
// and anything else is "unverifiable", so an outage or an answer we do not know is never reported
// as wrong credentials. A provider that cannot be reached at all throws (credentials.ts reports it).
//
// No imports at run time: setup.ts imports this module, and must not pull in config or the vault.
import type { ProviderVerifyContext, ProviderVerifyResult } from "./setup";

/** The authorization code every check sends. No provider issues codes like it. */
export const VERIFY_DUMMY_CODE = "gatepoint-credential-check";

const OK: ProviderVerifyResult = { ok: true };

function rejected(fields: readonly string[], message: string): ProviderVerifyResult {
  return { ok: false, reason: "rejected", fields, message };
}

function unverifiable(provider: string, status: number, error: string | undefined): ProviderVerifyResult {
  const answer = error ? `"${error}" (HTTP ${status})` : `HTTP ${status}`;
  return {
    ok: false,
    reason: "unverifiable",
    message: `${provider} answered ${answer}, which doesn't say whether these credentials are right. Try again in a minute.`,
  };
}

/** The body's `error` when it is a JSON object that has one. */
async function errorOf(response: Response): Promise<{ error?: string; description?: string }> {
  const body: unknown = await response.json().catch(() => null);
  if (typeof body !== "object" || body === null) return {};
  const { error, error_description: description } = body as Record<string, unknown>;
  return {
    error: typeof error === "string" ? error : undefined,
    description: typeof description === "string" ? description : undefined,
  };
}

function form(values: Record<string, string>): RequestInit {
  return {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams(values).toString(),
  };
}

/**
 * Google: POST the token endpoint with the client and a made-up code. RFC 6749 section 5.2 errors:
 * invalid_client (HTTP 401) when the client is unknown ("The OAuth client was not found.") or the
 * secret is wrong ("The provided client secret is invalid."); invalid_grant once the client is
 * authenticated and only the code is refused.
 */
export async function verifyGoogleClient(
  values: Readonly<Record<string, string>>,
  ctx: ProviderVerifyContext,
): Promise<ProviderVerifyResult> {
  const tokenUrl = ctx.settings.tokenUrl ?? "https://oauth2.googleapis.com/token";
  const response = await ctx.fetch(
    tokenUrl,
    form({
      grant_type: "authorization_code",
      code: VERIFY_DUMMY_CODE,
      client_id: values.clientId ?? "",
      client_secret: values.clientSecret ?? "",
      redirect_uri: ctx.settings.redirectUri ?? "",
    }),
  );
  const { error, description = "" } = await errorOf(response);
  if (error === "invalid_client") {
    if (/not found/i.test(description)) {
      return rejected(["clientId"], "Google has no OAuth client with this client ID.");
    }
    if (/secret/i.test(description)) return rejected(["clientSecret"], "Google rejected this client secret.");
    return rejected(["clientId", "clientSecret"], "Google rejected this client ID and secret.");
  }
  // The client authenticated; only the made-up code (or the redirect URI that came with it) was refused.
  if (error === "invalid_grant" || error === "redirect_uri_mismatch") return OK;
  return unverifiable("Google", response.status, error);
}

/**
 * GitHub App: two checks.
 *
 * 1. POST https://github.com/login/oauth/access_token with the client and a made-up code. GitHub
 *    answers HTTP 200 with incorrect_client_credentials when the secret is wrong for the client id,
 *    bad_verification_code when they are right and only the code is refused, and HTTP 404 when no
 *    app has the client id.
 * 2. GET https://api.github.com/apps/<slug>, which needs no authentication for a public app, and
 *    compare its id and client_id with the App ID and client ID. A private app answers 404 without
 *    authentication, so a 404, a rate limit or no answer at all leaves the slug unchecked rather
 *    than refused.
 */
export async function verifyGitHubApp(
  values: Readonly<Record<string, string>>,
  ctx: ProviderVerifyContext,
): Promise<ProviderVerifyResult> {
  const webUrl = ctx.settings.webUrl ?? "https://github.com";
  const apiUrl = ctx.settings.apiUrl ?? "https://api.github.com";
  const { appId = "", clientId = "", clientSecret = "", slug = "" } = values;

  const token = await ctx.fetch(
    `${webUrl}/login/oauth/access_token`,
    form({ client_id: clientId, client_secret: clientSecret, code: VERIFY_DUMMY_CODE }),
  );
  if (token.status === 404) return rejected(["clientId"], "GitHub has no app with this client ID.");
  const { error } = await errorOf(token);
  if (error === "incorrect_client_credentials") {
    return rejected(["clientId", "clientSecret"], "GitHub rejected this client ID and secret.");
  }
  if (!token.ok || (error !== "bad_verification_code" && error !== "redirect_uri_mismatch")) {
    return unverifiable("GitHub", token.status, error);
  }

  // Best effort: the client and secret are already proven, so a slow or unreachable API host leaves
  // the slug unchecked rather than blocking the save.
  const app = await ctx
    .fetch(`${apiUrl}/apps/${encodeURIComponent(slug)}`, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "gatepoint" },
    })
    .catch(() => null);
  if (!app?.ok) return OK;
  const body = (await app.json().catch(() => null)) as { id?: unknown; client_id?: unknown } | null;
  if (body?.client_id !== undefined && String(body.client_id) !== clientId) {
    return rejected(["slug"], `The app "${slug}" has a different client ID: check the App slug.`);
  }
  if (body?.id !== undefined && String(body.id) !== appId) {
    return rejected(["appId"], `The app "${slug}" has App ID ${String(body.id)}, not ${appId}.`);
  }
  return OK;
}
