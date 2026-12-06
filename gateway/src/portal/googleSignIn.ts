/**
 * "Sign in with Google" for the portal (OpenID Connect, authorization code + PKCE S256).
 *
 * This is identity only: scopes `openid email profile`, no refresh token, nothing vaulted.
 * Gmail access is a separate, later consent ("Connect Gmail", connections/google.ts); both
 * use the same Google OAuth client (GOOGLE_CLIENT_ID/SECRET) with their own redirect URIs.
 *
 * startGoogleSignIn() stores a single-use state row (sha256(state) -> nonce, PKCE verifier,
 * return path) and returns Google's authorization URL; the route also binds the state to the
 * browser with a short-lived cookie, so a callback URL from someone else's attempt cannot sign
 * this browser in to their account (login CSRF). completeGoogleSignIn() consumes the state,
 * exchanges the code, verifies the id_token's signature (Google's JWKS), issuer, audience,
 * expiry and nonce, then finds or creates the portal user:
 *
 *   1. a user already linked to this Google account (googleSub) signs in;
 *   2. else, only if Google says the email is verified, a new user and workspace are created
 *      like /v1/portal/signup does;
 *   3. an existing account with that email is never taken over: a password account is refused
 *      (account_conflict), because open password sign-up does not verify email ownership (only
 *      a gateway with SIGNUP_ALLOWED_EMAILS asks for an invitation), so whoever created it may
 *      not own the address and their password would keep working. Only an account with neither
 *      a password nor a Google link is linked;
 *   4. an unverified email never links to, creates, or signs in to anything;
 *   5. a new account is only created for an email SIGNUP_ALLOWED_EMAILS allows
 *      (signup_not_allowed otherwise, with an ops audit entry). With the list set, Google must
 *      also still vouch for the address (audit #8): a Gmail address, or an account the
 *      address's own domain manages in Google Workspace (the id_token's `hd` claim). A personal
 *      Google account made with a company address stays "verified" after that mailbox is gone,
 *      so it gets invitation_required (audited) and signs up with the invitation link instead
 *      (googleVouchesForAddress in accounts.ts, signupInvitations.ts). Steps 1 and 3 are
 *      existing accounts and are not gated. Google has verified the visitor owns the address,
 *      so answering account_conflict before this check tells them nothing about someone else.
 *
 * With GOOGLE_SIGNIN_FAKE=true and no Google client, Google is not called at all: /start
 * redirects straight to the callback and the callback signs in as FAKE_GOOGLE_IDENTITY, so
 * tests and the offline docker compose demo work. Every visitor then shares that one demo
 * account, so it needs its own explicit switch. The state checks still run.
 */
import { createHash, randomBytes } from "crypto";
import { Prisma, type MembershipRole, type PortalUser } from "@prisma/client";
import { createRemoteJWKSet, errors as joseErrors, jwtVerify, type JWTVerifyGetKey } from "jose";
import { z } from "zod";

import { GOOGLE_SIGNIN_CALLBACK_PATH, getConfig, type GoogleOAuthConfig } from "../config";
import { providerConfig } from "../providers/credentials";
import { HttpError } from "../lib/errors";
import { logger as defaultLogger, type Logger } from "../lib/logger";
import { safeReturnPath } from "../lib/returnPath";
import { expiredStateSweepCutoff } from "../lib/stateSweep";
import { prisma } from "../prisma";
import type { AuditLogContext } from "../services/auditLog";
import { normalizeAccountEmail } from "../utils/accountEmail";
import { createPortalAccount, googleVouchesForAddress } from "./accounts";
import { SIGNUP_NOT_ALLOWED_MESSAGE, auditRefusedSignup, isSignupAllowed } from "./signupGate";
import { INVITATION_REQUIRED, signupNeedsInvitation } from "./signupInvitations";

export const GOOGLE_SIGNIN_SCOPES = ["openid", "email", "profile"] as const;

/** Why a Google account that is not Gmail or Workspace-managed gets no account on a gated gateway. */
export const GOOGLE_INVITATION_REQUIRED_MESSAGE =
  "Google can't confirm this address is still yours (it isn't managed by its domain's Google Workspace). Sign up with the invitation link you were sent.";

/** How long a "Continue with Google" click stays valid. */
export const SIGNIN_STATE_TTL_MS = 10 * 60 * 1000;

const HTTP_TIMEOUT_MS = 10_000;
const GOOGLE_ISSUERS = ["https://accounts.google.com", "accounts.google.com"];
const CLOCK_TOLERANCE_SECONDS = 60;

/**
 * The Google account every fake sign-in uses. `.invalid` cannot be anyone's real address, and
 * fake mode never links by email, so it cannot reach an existing account.
 */
export const FAKE_GOOGLE_IDENTITY: Readonly<GoogleIdentity> = Object.freeze({
  sub: "fake-google-sub-demo",
  email: "demo@gatepoint.invalid",
  emailVerified: true,
  hostedDomain: null,
  name: "Demo User",
});

export type GoogleSignInMode = "google" | "fake";

export type GoogleSignInErrorCode =
  | "invalid_state"
  | "state_expired"
  | "access_denied"
  | "google_error"
  | "token_exchange_failed"
  | "invalid_id_token"
  | "email_not_verified"
  | "account_conflict"
  | "no_membership"
  | "signup_not_allowed"
  | "invitation_required"
  | "server_error";

/**
 * Why the callback did not sign anyone in. The route sends the browser to the sign-in page
 * with `?google_error=<code>`; no session was created. `returnPath` is set only once the state
 * was found and bound to this browser, so a forged state never picks where the browser goes.
 */
export class GoogleSignInError extends Error {
  returnPath: string | null = null;

  constructor(
    readonly code: GoogleSignInErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "GoogleSignInError";
  }
}

export interface GoogleIdentity {
  sub: string;
  email: string;
  emailVerified: boolean;
  /** The `hd` claim: the Google Workspace domain that manages this account, null for a personal one. */
  hostedDomain: string | null;
  name: string | null;
}

/**
 * "google" with a Google client, "fake" with GOOGLE_SIGNIN_FAKE=true and no client, otherwise
 * 503 google_oauth_not_configured. CONNECTOR_MODE=fake alone does not enable fake sign-in.
 */
export function googleSignInMode(): GoogleSignInMode {
  const config = getConfig();
  if (providerConfig("google")) return "google";
  if (config.googleSignInFake) return "fake";
  throw new HttpError(
    503,
    "google_oauth_not_configured",
    "Google sign-in is not configured on this gateway: set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.",
  );
}

const hashState = (state: string) => createHash("sha256").update(state).digest("hex");

/**
 * Starts a sign-in: stores the state row and returns where to send the browser (Google's
 * authorization URL, or in fake mode the callback itself, as a relative URL so it stays on the
 * origin the browser used) and the state, which the route binds to the browser.
 * `returnPath` must be a same-origin relative path (400 invalid_return_to otherwise).
 */
export async function startGoogleSignIn(input: { returnPath?: string }): Promise<{ url: string; state: string }> {
  const mode = googleSignInMode();
  const returnPath = input.returnPath === undefined ? null : safeReturnPath(input.returnPath);
  if (returnPath === undefined) {
    throw new HttpError(400, "invalid_return_to", "return_to must be a relative path in the web app.");
  }

  const state = randomBytes(32).toString("base64url");
  const nonce = randomBytes(32).toString("base64url");
  const codeVerifier = randomBytes(48).toString("base64url");
  const codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url");
  const now = Date.now();

  // Abandoned attempts leave rows behind; sweep them here rather than on a timer. Only rows past the
  // grace go (lib/stateSweep.ts), so a just-expired state still answers state_expired.
  await prisma.portalLoginState.deleteMany({ where: { expiresAt: { lt: expiredStateSweepCutoff(now) } } });
  await prisma.portalLoginState.create({
    data: {
      stateHash: hashState(state),
      nonce,
      codeVerifier,
      returnPath,
      createdAt: new Date(now),
      expiresAt: new Date(now + SIGNIN_STATE_TTL_MS),
    },
  });

  if (mode === "fake") {
    const params = new URLSearchParams({ state, code: "fake" });
    return { url: `${GOOGLE_SIGNIN_CALLBACK_PATH}?${params.toString()}`, state };
  }

  const google = providerConfig("google")!;
  const url = new URL(google.authUrl);
  url.search = new URLSearchParams({
    client_id: google.clientId,
    redirect_uri: google.signInRedirectUri,
    response_type: "code",
    scope: GOOGLE_SIGNIN_SCOPES.join(" "),
    state,
    nonce,
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
    // Let people pick which Google account, rather than silently reusing the last one.
    prompt: "select_account",
  }).toString();
  return { url: url.toString(), state };
}

interface ConsumedState {
  nonce: string;
  codeVerifier: string;
  returnPath: string | null;
}

/**
 * Checks that this browser started the attempt (`boundState`, from the route's cookie), then
 * deletes the state row (so it works once, even for a failing attempt) and checks it has not
 * expired. The binding is checked first, so a state value seen elsewhere (logs, a Referer)
 * cannot be used to cancel someone else's sign-in.
 */
async function consumeState(state: string | undefined, boundState: string | undefined): Promise<ConsumedState> {
  if (!state || state.length > 256) {
    throw new GoogleSignInError("invalid_state", "The sign-in state is missing.");
  }
  if (!boundState || boundState !== state) {
    throw new GoogleSignInError("invalid_state", "This sign-in was started in a different browser.");
  }

  const stateHash = hashState(state);
  const row = await prisma.portalLoginState.findUnique({ where: { stateHash } });
  // deleteMany's count tells whether this request removed it; a concurrent replay gets 0.
  const { count } = row ? await prisma.portalLoginState.deleteMany({ where: { stateHash } }) : { count: 0 };
  if (!row || count === 0) {
    throw new GoogleSignInError("invalid_state", "The sign-in state is unknown or was already used.");
  }

  // Checked again here: the column is only ever written by startGoogleSignIn.
  const returnPath = row.returnPath === null ? null : (safeReturnPath(row.returnPath) ?? null);
  if (row.expiresAt.getTime() <= Date.now()) {
    const error = new GoogleSignInError("state_expired", "The sign-in took too long; start again.");
    error.returnPath = returnPath;
    throw error;
  }
  return { nonce: row.nonce, codeVerifier: row.codeVerifier, returnPath };
}

const tokenResponseSchema = z.object({ id_token: z.string().min(1) });

const idTokenClaimsSchema = z.object({
  sub: z.string().min(1).max(255),
  nonce: z.string(),
  aud: z.union([z.string(), z.array(z.string())]),
  azp: z.string().optional(),
  email: z.string().email().max(320),
  email_verified: z.union([z.boolean(), z.enum(["true", "false"])]).optional(),
  name: z.string().max(256).optional(),
  hd: z.string().max(253).optional(),
});

// One key set per JWKS URL: jose caches the keys and refetches when it sees an unknown kid.
const keySets = new Map<string, JWTVerifyGetKey>();

function googleKeys(jwksUrl: string): JWTVerifyGetKey {
  let keys = keySets.get(jwksUrl);
  if (!keys) {
    keys = createRemoteJWKSet(new URL(jwksUrl), { timeoutDuration: HTTP_TIMEOUT_MS });
    keySets.set(jwksUrl, keys);
  }
  return keys;
}

/**
 * Verifies a sign-in id_token: RS256 signature with one of Google's keys, issuer, audience
 * (and azp when there are several), expiry, and that its nonce is the one this attempt stored.
 */
export async function verifyGoogleIdToken(
  idToken: string,
  google: Pick<GoogleOAuthConfig, "clientId" | "jwksUrl">,
  expectedNonce: string,
): Promise<GoogleIdentity> {
  let payload: unknown;
  try {
    ({ payload } = await jwtVerify(idToken, googleKeys(google.jwksUrl), {
      issuer: GOOGLE_ISSUERS,
      audience: google.clientId,
      algorithms: ["RS256"],
      clockTolerance: CLOCK_TOLERANCE_SECONDS,
      requiredClaims: ["exp", "iat", "sub"],
    }));
  } catch (error) {
    const reason = error instanceof joseErrors.JOSEError ? error.code : "unknown";
    throw new GoogleSignInError("invalid_id_token", `Google's id_token did not verify (${reason}).`);
  }

  const claims = idTokenClaimsSchema.safeParse(payload);
  if (!claims.success) {
    throw new GoogleSignInError("invalid_id_token", "Google's id_token is missing required claims.");
  }
  const { sub, nonce, aud, azp, email, email_verified, name, hd } = claims.data;
  if (Array.isArray(aud) && aud.length > 1 && azp !== google.clientId) {
    throw new GoogleSignInError("invalid_id_token", "The id_token was issued to a different client.");
  }
  if (nonce !== expectedNonce) {
    throw new GoogleSignInError("invalid_id_token", "The id_token's nonce does not match this sign-in.");
  }
  return {
    sub,
    email: normalizeAccountEmail(email),
    emailVerified: email_verified === true || email_verified === "true",
    hostedDomain: hd?.trim() || null,
    name: name?.trim() || null,
  };
}

async function exchangeCode(
  google: GoogleOAuthConfig,
  code: string,
  codeVerifier: string,
  log: Logger,
): Promise<string> {
  let status: number;
  let body: unknown;
  try {
    const response = await fetch(google.tokenUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        code_verifier: codeVerifier,
        redirect_uri: google.signInRedirectUri,
        client_id: google.clientId,
        client_secret: google.clientSecret,
      }),
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
    status = response.status;
    body = await response.json().catch(() => null);
  } catch (error) {
    log.warn({ err: error instanceof Error ? error.name : "unknown" }, "Google sign-in code exchange failed");
    throw new GoogleSignInError("token_exchange_failed", "Could not reach Google's token endpoint.");
  }

  // Only the id_token is used; the access token from this exchange is dropped unread.
  const tokens = tokenResponseSchema.safeParse(body);
  if (status !== 200 || !tokens.success) {
    const oauthError = z.object({ error: z.string() }).safeParse(body);
    log.warn(
      { status, oauthError: oauthError.success ? oauthError.data.error.slice(0, 64) : undefined },
      "Google sign-in code exchange failed",
    );
    throw new GoogleSignInError("token_exchange_failed", `Google's token endpoint answered ${status}.`);
  }
  return tokens.data.id_token;
}

export interface GoogleSignInQuery {
  code?: string;
  state?: string;
  error?: string;
}

export interface CompletedGoogleSignIn {
  user: PortalUser;
  tenantId: string;
  role: MembershipRole;
  /** "existing": already linked; "linked": an email match was linked now; "created": a new account. */
  outcome: "existing" | "linked" | "created";
  returnPath: string | null;
}

/**
 * Finishes a sign-in (see the module comment). Throws GoogleSignInError, with no session and
 * no account change, when any step fails; once the state is known to be this browser's, the
 * error carries its return path.
 */
export async function completeGoogleSignIn(input: {
  query: GoogleSignInQuery;
  boundState: string | undefined;
  log?: Logger;
  /** Where the request came from, for the audit entry of a refused sign-up. */
  auditContext?: AuditLogContext;
}): Promise<CompletedGoogleSignIn> {
  const mode = googleSignInMode();
  const log = (input.log ?? defaultLogger).child({ component: "google-signin" });
  const { nonce, codeVerifier, returnPath } = await consumeState(input.query.state, input.boundState);

  try {
    const identity = await identify(mode, input.query, nonce, codeVerifier, log);
    const account = await resolveAccount(identity, {
      allowEmailLink: mode === "google",
      auditContext: input.auditContext ?? {},
    });
    return { ...account, returnPath };
  } catch (error) {
    if (error instanceof GoogleSignInError) error.returnPath = returnPath;
    throw error;
  }
}

async function identify(
  mode: GoogleSignInMode,
  query: GoogleSignInQuery,
  nonce: string,
  codeVerifier: string,
  log: Logger,
): Promise<GoogleIdentity> {
  if (query.error) {
    const code = query.error === "access_denied" ? "access_denied" : "google_error";
    throw new GoogleSignInError(code, `Google returned an error: ${query.error.slice(0, 64)}.`);
  }
  if (!query.code) {
    throw new GoogleSignInError("google_error", "Google's callback has no authorization code.");
  }
  if (mode === "fake") {
    return { ...FAKE_GOOGLE_IDENTITY };
  }
  const google = providerConfig("google")!;
  const idToken = await exchangeCode(google, query.code, codeVerifier, log);
  return verifyGoogleIdToken(idToken, google, nonce);
}

async function firstMembership(userId: string): Promise<{ tenantId: string; role: MembershipRole }> {
  const membership = await prisma.tenantMembership.findFirst({
    where: { userId },
    orderBy: { createdAt: "asc" },
    select: { tenantId: true, role: true },
  });
  if (!membership) {
    throw new GoogleSignInError("no_membership", "This account is not a member of any workspace.");
  }
  return membership;
}

/** "<name>'s workspace", with a short suffix when that tenant name is taken. */
async function freeTenantName(identity: GoogleIdentity): Promise<string> {
  const owner = (identity.name ?? identity.email.split("@")[0]).slice(0, 100);
  const base = `${owner}'s workspace`;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const name = attempt === 0 ? base : `${base} ${randomBytes(3).toString("hex")}`;
    if (!(await prisma.tenant.findUnique({ where: { name }, select: { id: true } }))) return name;
  }
  return `${base} ${randomBytes(8).toString("hex")}`;
}

/** Attempts at creating the account when a concurrent sign-in takes the user or tenant name. */
const CREATE_ATTEMPTS = 3;

async function resolveAccount(
  identity: GoogleIdentity,
  options: { allowEmailLink: boolean; auditContext: AuditLogContext },
  attempt = 1,
): Promise<Omit<CompletedGoogleSignIn, "returnPath">> {
  const linked = await prisma.portalUser.findUnique({ where: { googleSub: identity.sub } });
  if (linked) {
    return { user: linked, ...(await firstMembership(linked.id)), outcome: "existing" };
  }

  // Everything below gives this Google account an identity in Gatepoint by its email, which is
  // only safe when Google vouches for that email.
  if (!identity.emailVerified) {
    throw new GoogleSignInError("email_not_verified", "Google has not verified this account's email address.");
  }

  const byEmail = await prisma.portalUser.findUnique({ where: { email: identity.email } });
  if (byEmail) {
    // A password account may have been created by someone who does not own the address
    // (signup does not verify it); linking would hand its owner an account whose password
    // someone else knows. A future signed-in "link Google" step can cover these accounts.
    if (!options.allowEmailLink || byEmail.googleSub !== null || byEmail.passwordHash !== null) {
      throw new GoogleSignInError(
        "account_conflict",
        "A Gatepoint account with this email exists and is not linked to this Google account.",
      );
    }
    // Only if still unlinked and password-less: a concurrent change wins and this one fails.
    const { count } = await prisma.portalUser.updateMany({
      where: { id: byEmail.id, googleSub: null, passwordHash: null },
      data: { googleSub: identity.sub },
    });
    if (count === 0) {
      throw new GoogleSignInError("account_conflict", "This account was just linked to another Google account.");
    }
    const user = await prisma.portalUser.findUniqueOrThrow({ where: { id: byEmail.id } });
    return { user, ...(await firstMembership(user.id)), outcome: "linked" };
  }

  if (!isSignupAllowed(identity.email)) {
    await auditRefusedSignup(identity.email, "google", options.auditContext);
    throw new GoogleSignInError("signup_not_allowed", SIGNUP_NOT_ALLOWED_MESSAGE);
  }
  if (signupNeedsInvitation() && !googleVouchesForAddress(identity.email, identity.hostedDomain)) {
    await auditRefusedSignup(identity.email, "google", options.auditContext, INVITATION_REQUIRED);
    throw new GoogleSignInError("invitation_required", GOOGLE_INVITATION_REQUIRED_MESSAGE);
  }

  try {
    const { tenant, user } = await createPortalAccount(
      {
        tenantName: await freeTenantName(identity),
        email: identity.email,
        passwordHash: null,
        displayName: identity.name,
        googleSub: identity.sub,
      },
      // The id_token was verified and emailVerified checked above: an unverified email never gets this far.
      { kind: "google", hostedDomain: identity.hostedDomain },
    );
    return { user, tenantId: tenant.id, role: "ADMIN", outcome: "created" };
  } catch (error) {
    // A concurrent sign-in (a double click) created the user, or another sign-up took the
    // tenant name, between the checks above and the insert. Start over: the next pass finds
    // the user, or picks another name.
    if (attempt < CREATE_ATTEMPTS && error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return resolveAccount(identity, options, attempt + 1);
    }
    throw error;
  }
}
