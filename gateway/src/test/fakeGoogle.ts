// A local HTTP stand-in for Google's OAuth token, revocation and JWKS endpoints, for tests that
// drive the real "Connect Gmail" and "Sign in with Google" code over the network instead of
// mocking modules.
//
// The test plays the consent screen: it reads the state and code_challenge from the URL the
// gateway redirects to, then calls issueCode() for the Google account and grant it wants.
// POST /token then behaves like Google's: it checks the client credentials, the redirect URI
// and the PKCE verifier, and returns an id_token signed (RS256) with a key published at /certs.
import { createHash, randomBytes } from "crypto";
import { SignJWT, exportJWK, generateKeyPair, type JWK } from "jose";
import { createServer, type IncomingMessage, type Server } from "http";
import type { AddressInfo } from "net";

export interface IssueCodeOptions {
  codeChallenge: string;
  sub: string;
  email: string;
  /** Space-separated granted scopes, as Google's token response reports them. */
  scope: string;
  /** Leave the refresh token out of the token response. */
  omitRefreshToken?: boolean;
  /** The nonce from the authorization request, echoed in the id_token like Google does. */
  nonce?: string;
  /** Override id_token claims (e.g. a wrong `aud`). */
  idTokenClaims?: Record<string, unknown>;
  /** Sign the id_token with a key that is not published at /certs (a forged token). */
  signWithUnpublishedKey?: boolean;
}

type SigningKey = { privateKey: CryptoKey; jwk: JWK };

async function newSigningKey(kid: string): Promise<SigningKey> {
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  return { privateKey, jwk: { ...(await exportJWK(publicKey)), kid, alg: "RS256", use: "sig" } };
}

export interface RecordedRequest {
  path: string;
  params: Record<string, string>;
}

async function readForm(req: IncomingMessage): Promise<Record<string, string>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(chunk as Buffer);
  }
  return Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString("utf8")));
}

export class FakeGoogle {
  readonly requests: RecordedRequest[] = [];
  /** Every token and code this fake handed out, so tests can check none leaked anywhere. */
  readonly issuedSecrets: string[] = [];
  /** Tokens POSTed to /revoke. */
  readonly revoked: string[] = [];

  private server: Server | undefined;
  private signingKey: SigningKey | undefined;
  private unpublishedKey: SigningKey | undefined;
  private readonly codes = new Map<string, IssueCodeOptions>();
  // refresh token -> granted scope
  private readonly refreshTokens = new Map<string, string>();
  private readonly rejectedRefreshTokens = new Set<string>();

  constructor(
    readonly clientId: string,
    readonly clientSecret: string,
    readonly redirectUri: string,
  ) {}

  get baseUrl(): string {
    const address = this.server?.address() as AddressInfo | undefined;
    if (!address) {
      throw new Error("FakeGoogle is not listening.");
    }
    return `http://127.0.0.1:${address.port}`;
  }

  async listen(): Promise<void> {
    this.signingKey = await newSigningKey("fake-google-key");
    this.unpublishedKey = await newSigningKey("fake-google-key");
    this.server = createServer((req, res) => {
      void this.handle(req)
        .then(({ status, body }) => {
          res.writeHead(status, { "Content-Type": "application/json" });
          res.end(JSON.stringify(body));
        })
        .catch((error: unknown) => {
          res.writeHead(500, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "fake_failure", error_description: String(error) }));
        });
    });
    await new Promise<void>((resolve) => this.server!.listen(0, "127.0.0.1", resolve));
  }

  async close(): Promise<void> {
    await new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
  }

  /** What Google does when the user approves the consent screen: an authorization code. */
  issueCode(options: IssueCodeOptions): string {
    const code = `fake-code-${randomBytes(12).toString("hex")}`;
    this.codes.set(code, options);
    this.issuedSecrets.push(code);
    return code;
  }

  /**
   * A refresh token as if a user had already connected with `scope` (space-separated), for
   * tests that start from a stored connection instead of running the consent flow.
   */
  issueRefreshToken(scope: string): string {
    const refreshToken = `fake-refresh-${randomBytes(16).toString("hex")}`;
    this.refreshTokens.set(refreshToken, scope);
    this.issuedSecrets.push(refreshToken);
    return refreshToken;
  }

  /** Whether `token` is an access token this fake issued (the Gmail fake checks bearer tokens with it). */
  isAccessToken(token: string): boolean {
    return token.startsWith("fake-access-") && this.issuedSecrets.includes(token);
  }

  /** Makes later refreshes with this token fail with invalid_grant (the user revoked access). */
  rejectRefreshToken(refreshToken: string): void {
    this.rejectedRefreshTokens.add(refreshToken);
  }

  /** Refresh tokens issued so far, in order. */
  get refreshTokensIssued(): string[] {
    return [...this.refreshTokens.keys()];
  }

  requestsTo(path: string, grantType?: string): RecordedRequest[] {
    return this.requests.filter(
      (request) => request.path === path && (grantType === undefined || request.params.grant_type === grantType),
    );
  }

  private async handle(req: IncomingMessage): Promise<{ status: number; body: unknown }> {
    const path = new URL(req.url ?? "/", "http://fake").pathname;
    const params = req.method === "POST" ? await readForm(req) : {};
    this.requests.push({ path, params });

    if (path === "/certs") {
      return { status: 200, body: { keys: [this.signingKey!.jwk] } };
    }
    if (path === "/revoke") {
      this.revoked.push(params.token);
      this.refreshTokens.delete(params.token);
      return { status: 200, body: {} };
    }
    if (path !== "/token") {
      return { status: 404, body: { error: "not_found" } };
    }
    if (params.client_id !== this.clientId || params.client_secret !== this.clientSecret) {
      return { status: 401, body: { error: "invalid_client" } };
    }
    if (params.grant_type === "authorization_code") {
      return this.exchange(params);
    }
    if (params.grant_type === "refresh_token") {
      return this.refresh(params);
    }
    return { status: 400, body: { error: "unsupported_grant_type" } };
  }

  private async exchange(params: Record<string, string>): Promise<{ status: number; body: unknown }> {
    const grant = this.codes.get(params.code);
    // Codes work once, like Google's.
    this.codes.delete(params.code);
    const challenge = params.code_verifier
      ? createHash("sha256").update(params.code_verifier).digest("base64url")
      : undefined;
    if (!grant || params.redirect_uri !== this.redirectUri || challenge !== grant.codeChallenge) {
      return { status: 400, body: { error: "invalid_grant", error_description: "Bad Request" } };
    }

    const accessToken = `fake-access-${randomBytes(16).toString("hex")}`;
    this.issuedSecrets.push(accessToken);
    const now = Math.floor(Date.now() / 1000);
    const key = grant.signWithUnpublishedKey ? this.unpublishedKey! : this.signingKey!;
    const idToken = await new SignJWT({
      iss: "https://accounts.google.com",
      aud: this.clientId,
      azp: this.clientId,
      sub: grant.sub,
      email: grant.email,
      email_verified: true,
      iat: now,
      exp: now + 3600,
      ...(grant.nonce === undefined ? {} : { nonce: grant.nonce }),
      ...grant.idTokenClaims,
    })
      .setProtectedHeader({ alg: "RS256", typ: "JWT", kid: key.jwk.kid })
      .sign(key.privateKey);

    const body: Record<string, unknown> = {
      access_token: accessToken,
      expires_in: 3599,
      scope: grant.scope,
      token_type: "Bearer",
      id_token: idToken,
    };
    if (!grant.omitRefreshToken) {
      const refreshToken = `fake-refresh-${randomBytes(16).toString("hex")}`;
      this.refreshTokens.set(refreshToken, grant.scope);
      this.issuedSecrets.push(refreshToken);
      body.refresh_token = refreshToken;
    }
    return { status: 200, body };
  }

  private refresh(params: Record<string, string>): { status: number; body: unknown } {
    const scope = this.refreshTokens.get(params.refresh_token);
    if (scope === undefined || this.rejectedRefreshTokens.has(params.refresh_token)) {
      return { status: 400, body: { error: "invalid_grant", error_description: "Token has been expired or revoked." } };
    }
    const accessToken = `fake-access-${randomBytes(16).toString("hex")}`;
    this.issuedSecrets.push(accessToken);
    return { status: 200, body: { access_token: accessToken, expires_in: 3599, scope, token_type: "Bearer" } };
  }
}
