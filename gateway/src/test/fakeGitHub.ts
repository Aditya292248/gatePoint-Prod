// A local HTTP stand-in for the GitHub endpoints "Connect GitHub" uses: the OAuth token endpoint
// (code exchange and refresh), GET /user, GET /user/installations,
// DELETE /applications/{client_id}/grant and GET /repos/{owner}/{repo} (for the real client's 401 retry). Tests drive the real gateway code over the network
// through GITHUB_WEB_URL and GITHUB_API_URL instead of mocking modules.
//
// The test plays GitHub's pages: it reads the state and code_challenge from the URL the gateway
// redirects to, then calls issueCode() for the user it wants. Like GitHub, the token endpoint
// answers OAuth errors with 200 and an `error` field, checks the client credentials, the redirect
// URI and the PKCE verifier, and treats refresh tokens as single-use.
import { createHash, randomBytes } from "crypto";
import { createServer, type IncomingMessage, type Server } from "http";
import type { AddressInfo } from "net";

export interface FakeGitHubUser {
  id: number;
  login: string;
}

export interface FakeInstallation {
  id: number;
  permissions: Record<string, string>;
}

export interface IssueCodeOptions {
  user: FakeGitHubUser;
  /** The authorize step's code_challenge; null for a code from the install page (no PKCE). */
  codeChallenge: string | null;
  /** Leave out refresh_token and expires_in (an app with token expiry turned off). */
  nonExpiring?: boolean;
}

export interface RecordedRequest {
  method: string;
  path: string;
  params: Record<string, string>;
  authorization?: string;
}

interface Grant {
  user: FakeGitHubUser;
}

async function readBody(req: IncomingMessage): Promise<Record<string, string>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString("utf8");
  if (!text) return {};
  if ((req.headers["content-type"] ?? "").includes("application/json")) {
    return JSON.parse(text) as Record<string, string>;
  }
  return Object.fromEntries(new URLSearchParams(text));
}

export class FakeGitHub {
  readonly requests: RecordedRequest[] = [];
  /** GET /repos answers 401 to every token, even a freshly refreshed one (the app was uninstalled). */
  refuseRepoReads = false;
  /** Every code and token this fake handed out, so tests can check none leaked anywhere. */
  readonly issuedSecrets: string[] = [];
  /** Users whose grant was deleted through DELETE /applications/{client_id}/grant. */
  readonly revokedGrants: number[] = [];
  /** Seconds an access token lives (GitHub: 8 hours). Tests lower it to force a refresh. */
  accessTokenLifetimeSec = 28_800;

  private server: Server | undefined;
  private readonly codes = new Map<string, IssueCodeOptions>();
  private readonly accessTokens = new Map<string, Grant>();
  private readonly refreshTokens = new Map<string, Grant>();
  private readonly installations = new Map<number, FakeInstallation[]>();

  constructor(
    readonly clientId: string,
    readonly clientSecret: string,
    readonly redirectUri: string,
  ) {}

  get baseUrl(): string {
    const address = this.server?.address() as AddressInfo | undefined;
    if (!address) throw new Error("FakeGitHub is not listening.");
    return `http://127.0.0.1:${address.port}`;
  }

  async listen(): Promise<void> {
    this.server = createServer((req, res) => {
      void this.handle(req)
        .then(({ status, body }) => {
          if (body === undefined) {
            res.writeHead(status);
            res.end();
            return;
          }
          res.writeHead(status, { "Content-Type": "application/json" });
          res.end(JSON.stringify(body));
        })
        .catch((error: unknown) => {
          res.writeHead(500, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ message: String(error) }));
        });
    });
    await new Promise<void>((resolve) => this.server!.listen(0, "127.0.0.1", resolve));
  }

  async close(): Promise<void> {
    await new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
  }

  /** The app installed for this user (on their account or an organization they can reach). */
  install(userId: number, installation: FakeInstallation): void {
    this.installations.set(userId, [...(this.installations.get(userId) ?? []), installation]);
  }

  /** What GitHub does when the user approves: an authorization code for the callback. */
  issueCode(options: IssueCodeOptions): string {
    const code = `fake-gh-code-${randomBytes(12).toString("hex")}`;
    this.codes.set(code, options);
    this.issuedSecrets.push(code);
    return code;
  }

  /** Makes this refresh token fail with bad_refresh_token (the user revoked the app). */
  rejectRefreshToken(refreshToken: string): void {
    this.refreshTokens.delete(refreshToken);
  }

  /** Makes this access token fail with 401 before it expires (GitHub revoked it). */
  rejectAccessToken(accessToken: string): void {
    this.accessTokens.delete(accessToken);
  }

  isLiveAccessToken(token: string): boolean {
    return this.accessTokens.has(token);
  }

  isLiveRefreshToken(token: string): boolean {
    return this.refreshTokens.has(token);
  }

  requestsTo(path: string, grantType?: string): RecordedRequest[] {
    return this.requests.filter(
      (request) => request.path === path && (grantType === undefined || request.params.grant_type === grantType),
    );
  }

  private issueTokens(grant: Grant, nonExpiring = false): Record<string, unknown> {
    const accessToken = `ghu_fake${randomBytes(16).toString("hex")}`;
    this.accessTokens.set(accessToken, grant);
    this.issuedSecrets.push(accessToken);
    if (nonExpiring) {
      return { access_token: accessToken, scope: "", token_type: "bearer" };
    }
    const refreshToken = `ghr_fake${randomBytes(16).toString("hex")}`;
    this.refreshTokens.set(refreshToken, grant);
    this.issuedSecrets.push(refreshToken);
    return {
      access_token: accessToken,
      expires_in: this.accessTokenLifetimeSec,
      refresh_token: refreshToken,
      refresh_token_expires_in: 15_897_600,
      scope: "",
      token_type: "bearer",
    };
  }

  private async handle(req: IncomingMessage): Promise<{ status: number; body: unknown }> {
    const url = new URL(req.url ?? "/", "http://fake");
    const params = req.method === "GET" ? {} : await readBody(req);
    const authorization = req.headers.authorization;
    this.requests.push({ method: req.method ?? "GET", path: url.pathname, params, authorization });

    if (req.method === "POST" && url.pathname === "/login/oauth/access_token") {
      return this.token(params);
    }
    if (req.method === "GET" && (url.pathname === "/user" || url.pathname === "/user/installations")) {
      const grant = this.accessTokens.get(authorization?.replace(/^Bearer /, "") ?? "");
      if (!grant) return { status: 401, body: { message: "Bad credentials" } };
      if (url.pathname === "/user") return { status: 200, body: { id: grant.user.id, login: grant.user.login } };
      const installations = this.installations.get(grant.user.id) ?? [];
      return {
        status: 200,
        body: {
          total_count: installations.length,
          installations: installations.map((each) => ({
            ...each,
            client_id: this.clientId,
            repository_selection: "selected",
          })),
        },
      };
    }
    // GET /repos/{owner}/{repo}: any repository exists, private, with main as its default branch.
    const repo = /^\/repos\/([^/]+)\/([^/]+)$/.exec(url.pathname);
    if (req.method === "GET" && repo) {
      if (this.refuseRepoReads || !this.accessTokens.has(authorization?.replace(/^Bearer /, "") ?? "")) {
        return { status: 401, body: { message: "Bad credentials" } };
      }
      const [, owner, name] = repo;
      return {
        status: 200,
        body: {
          name,
          full_name: `${owner}/${name}`,
          owner: { login: owner },
          default_branch: "main",
          private: true,
          visibility: "private",
          html_url: `https://github.test/${owner}/${name}`,
        },
      };
    }
    if (req.method === "DELETE" && url.pathname === `/applications/${this.clientId}/grant`) {
      const expected = `Basic ${Buffer.from(`${this.clientId}:${this.clientSecret}`).toString("base64")}`;
      if (authorization !== expected) return { status: 401, body: { message: "Requires authentication" } };
      const grant = this.accessTokens.get(params.access_token);
      if (!grant) return { status: 404, body: { message: "Not Found" } };
      // Deleting the grant revokes every token the app holds for the user.
      for (const tokens of [this.accessTokens, this.refreshTokens]) {
        for (const [token, each] of tokens) if (each.user.id === grant.user.id) tokens.delete(token);
      }
      this.revokedGrants.push(grant.user.id);
      return { status: 204, body: undefined };
    }
    return { status: 404, body: { message: "Not Found" } };
  }

  private token(params: Record<string, string>): { status: number; body: unknown } {
    if (params.client_id !== this.clientId || params.client_secret !== this.clientSecret) {
      return { status: 200, body: { error: "incorrect_client_credentials" } };
    }
    if (params.grant_type === "refresh_token") {
      const grant = this.refreshTokens.get(params.refresh_token);
      if (!grant) return { status: 200, body: { error: "bad_refresh_token" } };
      // Single-use: the old refresh token and every access token from it stop working.
      this.refreshTokens.delete(params.refresh_token);
      return { status: 200, body: this.issueTokens(grant) };
    }
    if (params.grant_type !== undefined) {
      return { status: 200, body: { error: "unsupported_grant_type" } };
    }

    const issued = this.codes.get(params.code);
    this.codes.delete(params.code);
    if (!issued) return { status: 200, body: { error: "bad_verification_code" } };
    if (params.redirect_uri !== undefined && params.redirect_uri !== this.redirectUri) {
      return { status: 200, body: { error: "redirect_uri_mismatch" } };
    }
    const challenge = params.code_verifier
      ? createHash("sha256").update(params.code_verifier).digest("base64url")
      : null;
    if (challenge !== issued.codeChallenge) {
      return { status: 200, body: { error: "bad_verification_code" } };
    }
    return { status: 200, body: this.issueTokens({ user: issued.user }, issued.nonExpiring) };
  }
}
