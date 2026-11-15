/**
 * The few Slack Web API calls the install and user linking need, behind one interface with two
 * implementations:
 * - createSlackRestApi: slack.com (OAuth v2 authorize URL, oauth.v2.access, auth.revoke,
 *   conversations.list and conversations.info; for "Sign in with Slack", the OpenID Connect
 *   authorize URL, openid.connect.token and Slack's signing keys);
 * - FakeSlackApi (CONNECTOR_MODE=fake): an in-process stand-in workspace. Its authorize URLs
 *   point straight back at the gateway's callbacks with a one-time code, and it signs its own ID
 *   tokens, so tests, CI and the docker compose demo can install Slack and link users without a
 *   Slack app.
 *
 * Tokens are sent only in request bodies or the Authorization header, never in URLs, and never
 * appear in error messages.
 */
import { randomBytes } from "crypto";
import {
  SignJWT,
  createLocalJWKSet,
  createRemoteJWKSet,
  exportJWK,
  generateKeyPair,
  type CryptoKey,
  type JSONWebKeySet,
  type JWTPayload,
  type JWTVerifyGetKey,
} from "jose";
import { z } from "zod";

import { SLACK_CALLBACK_PATH, SLACK_LINK_CALLBACK_PATH, getConfig, type SlackConfig } from "../config";

const HTTP_TIMEOUT_MS = 10_000;
/** conversations.list pages of 200; stop after this many (1000 channels) rather than loop forever. */
const MAX_CHANNEL_PAGES = 5;

export interface SlackOAuthResult {
  /** The bot token (xoxb-...). Vault it; never log or return it. */
  botToken: string;
  teamId: string;
  teamName: string | null;
  botUserId: string | null;
  /** The bot scopes Slack granted. */
  scopes: string[];
}

export interface SlackChannel {
  id: string;
  name: string;
  isPrivate: boolean;
  /** Whether the bot is in the channel (it must be, to post with chat:write). */
  isMember: boolean;
  isArchived: boolean;
}

/**
 * A Slack call failed. `code` is Slack's `error` string (invalid_code, invalid_auth,
 * channel_not_found, ...), or http_<status> / network_error / invalid_response.
 */
export class SlackApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "SlackApiError";
  }
}

/** The `iss` of every Sign in with Slack ID token. */
export const SLACK_OIDC_ISSUER = "https://slack.com";

/** Claims Slack puts in Sign in with Slack ID tokens under its own namespace. */
export const SLACK_CLAIMS = Object.freeze({
  userId: "https://slack.com/user_id",
  teamId: "https://slack.com/team_id",
  teamName: "https://slack.com/team_name",
});

export interface SlackApi {
  /** Where to send the browser to approve the install. */
  authorizeUrl(input: { state: string; scopes: readonly string[] }): string;
  /** Exchanges the callback's code for the bot token (oauth.v2.access). */
  exchangeCode(code: string): Promise<SlackOAuthResult>;
  /** Revokes a token (auth.revoke). Resolves false when Slack refuses; throws on transport errors. */
  revokeToken(token: string): Promise<boolean>;
  /** Public channels the bot can see, archived ones excluded (conversations.list). */
  listChannels(token: string): Promise<SlackChannel[]>;
  /** One channel, or null when it does not exist or the bot cannot see it (conversations.info). */
  getChannel(token: string, channelId: string): Promise<SlackChannel | null>;
  /**
   * Where to send the browser for "Sign in with Slack" (OpenID Connect). `teamId` asks Slack to
   * sign in to that workspace; the ID token's team is still checked, since a user can pick another.
   */
  oidcAuthorizeUrl(input: { state: string; nonce: string; scopes: readonly string[]; teamId: string }): string;
  /** Exchanges a Sign in with Slack code for its ID token (openid.connect.token). The access token is dropped. */
  exchangeOidcCode(code: string): Promise<string>;
  /** The keys Slack signs ID tokens with. */
  oidcKeys(): JWTVerifyGetKey;
}

const slackErrorSchema = z.object({ ok: z.literal(false), error: z.string() });

const oauthAccessSchema = z.object({
  ok: z.literal(true),
  access_token: z.string().min(1),
  token_type: z.string().optional(),
  scope: z.string().default(""),
  bot_user_id: z.string().optional(),
  team: z.object({ id: z.string().min(1), name: z.string().optional() }),
});

const channelSchema = z.object({
  id: z.string().min(1),
  name: z.string().default(""),
  is_private: z.boolean().optional(),
  is_member: z.boolean().optional(),
  is_archived: z.boolean().optional(),
});

const channelListSchema = z.object({
  ok: z.literal(true),
  channels: z.array(channelSchema),
  response_metadata: z.object({ next_cursor: z.string().optional() }).optional(),
});

const channelInfoSchema = z.object({ ok: z.literal(true), channel: channelSchema });

const revokeSchema = z.object({ ok: z.literal(true), revoked: z.boolean().optional() });

const oidcTokenSchema = z.object({ ok: z.literal(true), id_token: z.string().min(1) });

function toChannel(channel: z.infer<typeof channelSchema>): SlackChannel {
  return {
    id: channel.id,
    name: channel.name,
    isPrivate: channel.is_private ?? false,
    isMember: channel.is_member ?? false,
    isArchived: channel.is_archived ?? false,
  };
}

const splitScopes = (scope: string) => [...new Set(scope.split(/[\s,]+/).filter(Boolean))].sort();

/** The slack.com implementation. */
export function createSlackRestApi(config: SlackConfig): SlackApi {
  // jose caches the keys and refetches when it sees an unknown kid.
  const keys = createRemoteJWKSet(new URL(config.jwksUrl), { timeoutDuration: HTTP_TIMEOUT_MS });

  async function call(method: string, params: Record<string, string>, token?: string): Promise<unknown> {
    let response: globalThis.Response;
    try {
      response = await fetch(`${config.apiUrl}/${method}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: new URLSearchParams(params),
        signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
      });
    } catch (error) {
      throw new SlackApiError(
        "network_error",
        `Slack ${method} failed: ${error instanceof Error ? error.name : "error"}.`,
      );
    }
    if (response.status === 429) {
      throw new SlackApiError("ratelimited", `Slack ${method} is rate limited.`);
    }
    if (!response.ok) {
      throw new SlackApiError(`http_${response.status}`, `Slack ${method} answered ${response.status}.`);
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new SlackApiError("invalid_response", `Slack ${method} did not answer JSON.`);
    }
    const failure = slackErrorSchema.safeParse(body);
    if (failure.success) {
      const code = failure.data.error.slice(0, 64);
      throw new SlackApiError(code, `Slack ${method} failed: ${code}.`);
    }
    return body;
  }

  function parse<S extends z.ZodTypeAny>(schema: S, body: unknown, method: string): z.output<S> {
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      throw new SlackApiError("invalid_response", `Slack ${method} answered an unexpected shape.`);
    }
    return parsed.data;
  }

  return {
    authorizeUrl({ state, scopes }) {
      const url = new URL(config.authorizeUrl);
      url.search = new URLSearchParams({
        client_id: config.clientId,
        scope: scopes.join(","),
        redirect_uri: config.redirectUri,
        state,
      }).toString();
      return url.href;
    },

    async exchangeCode(code) {
      const body = parse(
        oauthAccessSchema,
        await call("oauth.v2.access", {
          code,
          redirect_uri: config.redirectUri,
          client_id: config.clientId,
          client_secret: config.clientSecret,
        }),
        "oauth.v2.access",
      );
      return {
        botToken: body.access_token,
        teamId: body.team.id,
        teamName: body.team.name ?? null,
        botUserId: body.bot_user_id ?? null,
        scopes: splitScopes(body.scope),
      };
    },

    async revokeToken(token) {
      try {
        const body = parse(revokeSchema, await call("auth.revoke", {}, token), "auth.revoke");
        return body.revoked !== false;
      } catch (error) {
        // Already revoked or uninstalled from the Slack side: nothing left to revoke.
        if (
          error instanceof SlackApiError &&
          ["invalid_auth", "token_revoked", "account_inactive"].includes(error.code)
        ) {
          return false;
        }
        throw error;
      }
    },

    async listChannels(token) {
      const channels: SlackChannel[] = [];
      let cursor = "";
      for (let page = 0; page < MAX_CHANNEL_PAGES; page += 1) {
        const body = parse(
          channelListSchema,
          await call(
            "conversations.list",
            { types: "public_channel", exclude_archived: "true", limit: "200", ...(cursor ? { cursor } : {}) },
            token,
          ),
          "conversations.list",
        );
        channels.push(...body.channels.map(toChannel));
        cursor = body.response_metadata?.next_cursor ?? "";
        if (!cursor) break;
      }
      return channels;
    },

    async getChannel(token, channelId) {
      try {
        const body = parse(
          channelInfoSchema,
          await call("conversations.info", { channel: channelId }, token),
          "conversations.info",
        );
        return toChannel(body.channel);
      } catch (error) {
        if (error instanceof SlackApiError && error.code === "channel_not_found") {
          return null;
        }
        throw error;
      }
    },

    oidcAuthorizeUrl({ state, nonce, scopes, teamId }) {
      const url = new URL(config.oidcAuthorizeUrl);
      url.search = new URLSearchParams({
        response_type: "code",
        client_id: config.clientId,
        scope: scopes.join(" "),
        redirect_uri: config.linkRedirectUri,
        state,
        nonce,
        team: teamId,
      }).toString();
      return url.href;
    },

    async exchangeOidcCode(code) {
      const body = parse(
        oidcTokenSchema,
        await call("openid.connect.token", {
          grant_type: "authorization_code",
          code,
          redirect_uri: config.linkRedirectUri,
          client_id: config.clientId,
          client_secret: config.clientSecret,
        }),
        "openid.connect.token",
      );
      return body.id_token;
    },

    oidcKeys() {
      return keys;
    },
  };
}

export const FAKE_SLACK_TEAM = Object.freeze({ id: "T0FAKETEAM", name: "Gatepoint Demo Workspace" });
export const FAKE_SLACK_BOT_USER_ID = "U0FAKEBOT";

const FAKE_CHANNELS: readonly SlackChannel[] = Object.freeze([
  { id: "C0FAKEAPPR", name: "gatepoint-approvals", isPrivate: false, isMember: true, isArchived: false },
  { id: "C0FAKEGENL", name: "general", isPrivate: false, isMember: false, isArchived: false },
  { id: "C0FAKEOLDX", name: "old-approvals", isPrivate: false, isMember: false, isArchived: true },
]);

/** A private channel: like Slack, the fake answers missing_scope (the app has no groups:read). */
export const FAKE_PRIVATE_CHANNEL_ID = "C0FAKEPRIV";

/** The Slack user every fake "Sign in with Slack" signs in as, unless a test picks another. */
export const FAKE_SLACK_USER = Object.freeze({ id: "U0FAKEUSER", name: "demo.user" });

const FAKE_KEY_ID = "fake-slack-oidc-key";
const FAKE_ID_TOKEN_TTL_SECONDS = 300;

/** Changes a test makes to the next ID token the fake issues, to exercise the checks on it. */
export interface FakeIdTokenTamper {
  /** Claims to set (or, with undefined, remove). */
  claims?: Record<string, unknown>;
  /** Sign with a key that is not in the fake's key set (a forged token). */
  foreignKey?: boolean;
}

/**
 * CONNECTOR_MODE=fake: a demo workspace in process memory. Codes come from authorizeUrl and
 * work once; tokens it issued work until revoked. Tests read issuedTokens and revokedTokens.
 */
export class FakeSlackApi implements SlackApi {
  readonly issuedTokens: string[] = [];
  readonly revokedTokens = new Set<string>();
  /** ID tokens the fake issued, so tests can check none of them is logged. */
  readonly issuedIdTokens: string[] = [];
  /** The workspace the next exchange installs into, or signs in to. Tests point it at another team. */
  team: { id: string; name: string } = { ...FAKE_SLACK_TEAM };
  /** Who the next Sign in with Slack signs in as. */
  user: { id: string; name: string } = { ...FAKE_SLACK_USER };
  /** Applied to the next ID token only, then cleared. */
  tamperNextIdToken: FakeIdTokenTamper | null = null;
  private readonly pendingCodes = new Map<string, readonly string[]>();
  /** Sign in with Slack codes, each with the nonce its authorize URL carried. */
  private readonly pendingOidcCodes = new Map<string, string>();
  private readonly linkRedirectUri: string;
  private readonly clientId: string;
  private signingKeys?: Promise<{ privateKey: CryptoKey; foreignKey: CryptoKey; jwks: JSONWebKeySet }>;

  constructor(
    private readonly redirectUri: string,
    options: { linkRedirectUri?: string; clientId?: string } = {},
  ) {
    this.linkRedirectUri = options.linkRedirectUri ?? new URL(SLACK_LINK_CALLBACK_PATH, redirectUri).href;
    this.clientId = options.clientId ?? "fake-slack-client-id";
  }

  authorizeUrl({ state, scopes }: { state: string; scopes: readonly string[] }): string {
    const code = `fake-slack-code-${randomBytes(16).toString("hex")}`;
    this.pendingCodes.set(code, [...scopes]);
    const url = new URL(this.redirectUri);
    url.searchParams.set("code", code);
    url.searchParams.set("state", state);
    return url.href;
  }

  async exchangeCode(code: string): Promise<SlackOAuthResult> {
    const scopes = this.pendingCodes.get(code);
    if (!scopes) {
      throw new SlackApiError("invalid_code", "Slack oauth.v2.access failed: invalid_code.");
    }
    this.pendingCodes.delete(code);
    const botToken = `xoxb-fake-${randomBytes(20).toString("hex")}`;
    this.issuedTokens.push(botToken);
    return {
      botToken,
      teamId: this.team.id,
      teamName: this.team.name,
      botUserId: FAKE_SLACK_BOT_USER_ID,
      scopes: [...scopes].sort(),
    };
  }

  async revokeToken(token: string): Promise<boolean> {
    if (!this.isLive(token)) return false;
    this.revokedTokens.add(token);
    return true;
  }

  async listChannels(token: string): Promise<SlackChannel[]> {
    this.assertLive(token);
    return FAKE_CHANNELS.filter((channel) => !channel.isArchived).map((channel) => ({ ...channel }));
  }

  async getChannel(token: string, channelId: string): Promise<SlackChannel | null> {
    this.assertLive(token);
    if (channelId === FAKE_PRIVATE_CHANNEL_ID) {
      throw new SlackApiError("missing_scope", "Slack conversations.info failed: missing_scope.");
    }
    const channel = FAKE_CHANNELS.find((candidate) => candidate.id === channelId);
    return channel ? { ...channel } : null;
  }

  oidcAuthorizeUrl({ state, nonce }: { state: string; nonce: string }): string {
    const code = `fake-slack-oidc-code-${randomBytes(16).toString("hex")}`;
    this.pendingOidcCodes.set(code, nonce);
    const url = new URL(this.linkRedirectUri);
    url.searchParams.set("code", code);
    url.searchParams.set("state", state);
    return url.href;
  }

  /**
   * An ID token shaped like Slack's, for the current team and user and the nonce the authorize
   * URL carried, signed with the fake's key. The claims are deterministic apart from the times.
   */
  async exchangeOidcCode(code: string): Promise<string> {
    const nonce = this.pendingOidcCodes.get(code);
    if (nonce === undefined) {
      throw new SlackApiError("invalid_code", "Slack openid.connect.token failed: invalid_code.");
    }
    this.pendingOidcCodes.delete(code);
    const tamper = this.tamperNextIdToken;
    this.tamperNextIdToken = null;

    const now = Math.floor(Date.now() / 1000);
    const claims: JWTPayload = {
      iss: SLACK_OIDC_ISSUER,
      aud: this.clientId,
      sub: this.user.id,
      iat: now,
      exp: now + FAKE_ID_TOKEN_TTL_SECONDS,
      auth_time: now,
      nonce,
      name: this.user.name,
      [SLACK_CLAIMS.userId]: this.user.id,
      [SLACK_CLAIMS.teamId]: this.team.id,
      [SLACK_CLAIMS.teamName]: this.team.name,
    };
    for (const [name, value] of Object.entries(tamper?.claims ?? {})) {
      if (value === undefined) delete claims[name];
      else claims[name] = value;
    }

    const keys = await this.keys();
    const idToken = await new SignJWT(claims)
      .setProtectedHeader({ alg: "RS256", kid: FAKE_KEY_ID, typ: "JWT" })
      .sign(tamper?.foreignKey ? keys.foreignKey : keys.privateKey);
    this.issuedIdTokens.push(idToken);
    return idToken;
  }

  oidcKeys(): JWTVerifyGetKey {
    return async (header, token) => createLocalJWKSet((await this.keys()).jwks)(header, token);
  }

  /** The fake's signing key (published in its key set) and a second key it never publishes. */
  private keys() {
    this.signingKeys ??= (async () => {
      const [signing, foreign] = await Promise.all([generateKeyPair("RS256"), generateKeyPair("RS256")]);
      const publicJwk = await exportJWK(signing.publicKey);
      return {
        privateKey: signing.privateKey,
        foreignKey: foreign.privateKey,
        jwks: { keys: [{ ...publicJwk, kid: FAKE_KEY_ID, alg: "RS256", use: "sig" }] },
      };
    })();
    return this.signingKeys;
  }

  private isLive(token: string): boolean {
    return this.issuedTokens.includes(token) && !this.revokedTokens.has(token);
  }

  private assertLive(token: string): void {
    if (!this.isLive(token)) {
      throw new SlackApiError("invalid_auth", "Slack call failed: invalid_auth.");
    }
  }
}

let fake: FakeSlackApi | undefined;
let rest: { config: SlackConfig; api: SlackApi } | undefined;

/** The process's fake workspace (CONNECTOR_MODE=fake), created on first use. */
export function fakeSlackApi(): FakeSlackApi {
  const config = getConfig();
  fake ??= new FakeSlackApi(config.slack?.redirectUri ?? `${config.oauth.publicBaseUrl}${SLACK_CALLBACK_PATH}`, {
    linkRedirectUri: config.slack?.linkRedirectUri,
    clientId: config.slack?.clientId,
  });
  return fake;
}

/** The Slack API for the configured mode. Callers check getConfig().slack first. */
export function slackApi(config: SlackConfig): SlackApi {
  if (config.mode === "fake") {
    return fakeSlackApi();
  }
  if (rest?.config !== config) {
    rest = { config, api: createSlackRestApi(config) };
  }
  return rest.api;
}
