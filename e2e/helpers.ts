// Small helpers for staging.spec.ts: an MCP client that signs in over OAuth through the browser's
// consent page, the GitHub REST calls that check and clean up the test repository, and the GitHub
// authorize redirect.
import { randomBytes } from "node:crypto";
import { expect, type Page } from "@playwright/test";
import { auth, type OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type {
  OAuthClientInformationMixed,
  OAuthClientMetadata,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";

export const MCP_CLIENT_NAME = "Gatepoint e2e smoke";

// Nothing listens here: the browser's navigation to it is intercepted (page.route) to read the code.
const REDIRECT_URL = "http://127.0.0.1:47613/callback";

/** Keeps the OAuth client's registration, PKCE verifier and tokens in memory for one run. */
class MemoryOAuthProvider implements OAuthClientProvider {
  readonly redirectUrl = REDIRECT_URL;
  readonly clientMetadata: OAuthClientMetadata = {
    client_name: MCP_CLIENT_NAME,
    redirect_uris: [REDIRECT_URL],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  };
  readonly expectedState = randomBytes(16).toString("hex");
  authorizationUrl?: URL;
  private information?: OAuthClientInformationMixed;
  private saved?: OAuthTokens;
  private verifier = "";

  state() {
    return this.expectedState;
  }
  clientInformation() {
    return this.information;
  }
  saveClientInformation(information: OAuthClientInformationMixed) {
    this.information = information;
  }
  tokens() {
    return this.saved;
  }
  saveTokens(tokens: OAuthTokens) {
    this.saved = tokens;
  }
  redirectToAuthorization(url: URL) {
    this.authorizationUrl = url;
  }
  saveCodeVerifier(verifier: string) {
    this.verifier = verifier;
  }
  codeVerifier() {
    return this.verifier;
  }
}

/**
 * Connects an MCP client to <base>/mcp the way Claude or ChatGPT does: discovery, dynamic client
 * registration, /authorize, the consent page (Allow, in the signed-in browser), then the token.
 */
export async function connectMcpClient(page: Page, baseURL: string): Promise<Client> {
  const serverUrl = `${baseURL}/mcp`;
  const provider = new MemoryOAuthProvider();
  expect(await auth(provider, { serverUrl })).toBe("REDIRECT");

  const redirect = new URL(REDIRECT_URL);
  const callback = new Promise<URL>((resolveCallback) => {
    void page.route(
      (url) => url.origin === redirect.origin && url.pathname === redirect.pathname,
      async (route) => {
        resolveCallback(new URL(route.request().url()));
        await route.fulfill({ contentType: "text/plain", body: "Gatepoint e2e: authorization received." });
      },
    );
  });
  await page.goto(provider.authorizationUrl!.href);
  await expect(page.getByText(MCP_CLIENT_NAME).first()).toBeVisible();
  await page.getByRole("button", { name: "Allow", exact: true }).click();

  const returned = await callback;
  expect(returned.searchParams.get("error")).toBeNull();
  expect(returned.searchParams.get("state")).toBe(provider.expectedState);
  const code = returned.searchParams.get("code");
  expect(code, "the authorization code").toBeTruthy();
  expect(await auth(provider, { serverUrl, authorizationCode: code! })).toBe("AUTHORIZED");

  const client = new Client({ name: "gatepoint-e2e", version: "0.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(serverUrl), { authProvider: provider }));
  return client;
}

/**
 * After the Connect link: GitHub either sends the browser straight back (the app was authorized
 * before) or shows its Authorize page once. Anything else needs the one-time setup in e2e/README.md.
 */
export async function finishGitHubAuthorize(page: Page, baseURL: string): Promise<void> {
  const origin = new URL(baseURL).origin;
  // The callback lands on the Connections page with ?connected=<tool> or ?error=<code>; the page the
  // Connect link was clicked on has neither, so this never matches before the navigation starts.
  const back = (url: URL) =>
    url.origin === origin &&
    url.pathname.startsWith("/connections") &&
    (url.searchParams.has("connected") || url.searchParams.has("error"));
  await page.waitForURL((url) => back(url) || url.hostname === "github.com", { timeout: 60_000 });
  if (back(new URL(page.url()))) return;

  const path = new URL(page.url()).pathname;
  if (path.includes("/installations/")) {
    throw new Error("The GitHub App is not installed for the test account: install it on the test repository first.");
  }
  if (!path.startsWith("/login/oauth/authorize")) {
    throw new Error(
      `GitHub stopped at ${path}: the saved session has expired or needs a check. Run \`pnpm e2e:github-login\` again.`,
    );
  }
  await page.locator('button[name="authorize"]').click();
  await page.waitForURL(back, { timeout: 60_000 });
}

interface GitHubIssue {
  number: number;
  title: string;
  state: string;
  pull_request?: unknown;
}

/** The GitHub REST API as the test account, with E2E_GITHUB_TOKEN (never sent to Gatepoint). */
export function githubApi(token: string, repo: string) {
  const request = async (path: string, init: RequestInit = {}) => {
    const response = await fetch(`https://api.github.com/repos/${repo}${path}`, {
      ...init,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "gatepoint-e2e",
        ...(init.body ? { "Content-Type": "application/json" } : {}),
      },
    });
    if (!response.ok) throw new Error(`GitHub ${init.method ?? "GET"} ${path} answered ${response.status}`);
    return response.json() as Promise<unknown>;
  };
  return {
    /** Issues (not pull requests) in the repository with exactly this title, open or closed. */
    async issuesTitled(title: string): Promise<GitHubIssue[]> {
      const issues = (await request("/issues?state=all&sort=created&direction=desc&per_page=100")) as GitHubIssue[];
      return issues.filter((issue) => !issue.pull_request && issue.title === title);
    },
    async closeIssue(issueNumber: number): Promise<void> {
      await request(`/issues/${issueNumber}`, {
        method: "PATCH",
        body: JSON.stringify({ state: "closed", state_reason: "completed" }),
      });
    },
  };
}

/** Presses `button` in the dialog called `dialogName` if the page opens it within a moment. */
export async function answerIfAsked(page: Page, dialogName: string, button: string): Promise<void> {
  const dialog = page.getByRole("dialog", { name: dialogName });
  const shown = await dialog.waitFor({ state: "visible", timeout: 1_500 }).then(
    () => true,
    () => false,
  );
  if (shown) await dialog.getByRole("button", { name: button, exact: true }).click();
}
