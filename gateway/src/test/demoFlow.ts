// Helpers for tests of the hosted demo (src/demo): a visitor's browser (redeem an invitation, keep
// its cookies) and the visitor's chat client (Dynamic Client Registration, /authorize, the consent
// screen's API, the PKCE token exchange). Real HTTP against createApp(); nothing is mocked.
import { createHash, randomBytes } from "crypto";
import type { Express } from "express";
import request from "supertest";

export const CSRF_HEADER = "X-CSRF-Token";

/** A browser's demo key, as the welcome page generates it. */
export const newBrowserKey = () => randomBytes(32).toString("base64url");

/** The secret in an invitation link (<origin>/demo#invite=<secret>). */
export function secretFromLink(link: string): string {
  const match = /#invite=([^&\s]+)$/.exec(link);
  if (!match) throw new Error(`Not an invitation link: ${link}`);
  return match[1];
}

/** A signed-in browser: its gp_session and gp_csrf cookies. */
export interface BrowserSession {
  session: string;
  csrf: string;
  cookie: string;
}

/** The portal cookies a response set, or null when it set none. */
export function sessionFrom(setCookie: string[] | string | undefined): BrowserSession | null {
  const cookies = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  const value = (name: string) =>
    cookies.map((cookie) => new RegExp(`^${name}=([^;]*)`).exec(cookie)?.[1]).find((found) => found);
  const session = value("gp_session");
  const csrf = value("gp_csrf");
  if (!session || !csrf) return null;
  return { session, csrf, cookie: `gp_session=${session}; gp_csrf=${csrf}` };
}

export function redeem(app: Express, body: { invitation: string; browser_key: string; client?: "claude" | "chatgpt" }) {
  return request(app)
    .post("/v1/demo/redeem")
    .send({ client: "claude", ...body });
}

/** Redeems and returns the browser's cookies, asserting the redemption succeeded. */
export async function redeemOk(
  app: Express,
  body: { invitation: string; browser_key: string; client?: "claude" | "chatgpt" },
): Promise<{ browser: BrowserSession; body: Record<string, string> }> {
  const response = await redeem(app, body);
  if (response.status !== 201 && response.status !== 200) {
    throw new Error(`redeem answered ${response.status}: ${JSON.stringify(response.body)}`);
  }
  const browser = sessionFrom(response.headers["set-cookie"]);
  if (!browser) throw new Error("redeem set no session cookies");
  return { browser, body: response.body };
}

/** Dynamic Client Registration of a public client; returns its client_id. */
async function registerClient(app: Express, clientName: string, redirectUri: string): Promise<string> {
  const registered = await request(app)
    .post("/register")
    .send({ client_name: clientName, redirect_uris: [redirectUri], token_endpoint_auth_method: "none" });
  if (registered.status !== 201) throw new Error(`register answered ${registered.status}`);
  return registered.body.client_id as string;
}

function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

export interface AuthorizedClient {
  clientId: string;
  accessToken: string;
  refreshToken: string;
  agentId: string;
  grantId: string;
}

/**
 * What Claude or ChatGPT does when the visitor adds Gatepoint as a connector, with the visitor's
 * browser answering the consent screen: register (DCR), or identify by a Client ID Metadata Document
 * URL (metadataDocumentUrl, whose document must list redirectUri), then /authorize, approve on the
 * consent API, exchange the code with PKCE. The tokens are the client's own, not a grant token.
 */
export async function authorizeClient(
  app: Express,
  options: {
    browser: BrowserSession;
    resource: string;
    clientName?: string;
    redirectUri?: string;
    metadataDocumentUrl?: string;
  },
): Promise<AuthorizedClient> {
  const redirect = options.redirectUri ?? "https://client.example.test/oauth/callback";
  const clientId = options.metadataDocumentUrl ?? (await registerClient(app, options.clientName ?? "Claude", redirect));

  const { verifier, challenge } = pkce();
  const authorized = await request(app).get("/authorize").query({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirect,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "demo-state",
    resource: options.resource,
  });
  if (authorized.status !== 302) throw new Error(`authorize answered ${authorized.status}`);
  const requestId = new URL(authorized.headers.location as string).searchParams.get("request")!;

  const decided = await request(app)
    .post(`/v1/oauth/consent/${requestId}`)
    .set("Cookie", options.browser.cookie)
    .set(CSRF_HEADER, options.browser.csrf)
    .send({ decision: "approve" });
  if (decided.status !== 200) throw new Error(`consent answered ${decided.status}: ${JSON.stringify(decided.body)}`);
  const code = new URL(decided.body.redirect_to as string).searchParams.get("code")!;

  const exchanged = await request(app).post("/token").type("form").send({
    grant_type: "authorization_code",
    client_id: clientId,
    code,
    code_verifier: verifier,
    redirect_uri: redirect,
    resource: options.resource,
  });
  if (exchanged.status !== 200) throw new Error(`token answered ${exchanged.status}`);
  return {
    clientId,
    accessToken: exchanged.body.access_token as string,
    refreshToken: exchanged.body.refresh_token as string,
    agentId: decided.body.agent_id as string,
    grantId: decided.body.grant_id as string,
  };
}
