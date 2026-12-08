// The live credential checks (providers/verify.ts) run by verifyProviderValues, against a local HTTP
// server standing in for Google's token endpoint and GitHub's web and API hosts (GOOGLE_TOKEN_URL,
// GITHUB_WEB_URL and GITHUB_API_URL point at it, as they would at any stand-in). The answers it
// gives are the ones the real endpoints gave for the same requests.
//
// Negative cases: an unknown client id and a wrong secret are provider_rejected with the field to
// fix; a GitHub slug whose app has another App ID is refused; and an unreachable provider, one that
// does not answer in time, and an answer that settles nothing (a 500) are provider_unreachable,
// never "rejected".
import { randomBytes } from "crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "http";
import type { AddressInfo } from "net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

process.env.DATABASE_URL = "postgresql://unused:unused@localhost:5432/unused";
process.env.ROOT_ADMIN_TOKEN = "test-root-token";
process.env.OPENAI_API_KEY = "test-openai-key";
process.env.VAULT_KEK_V1 = randomBytes(32).toString("base64");
process.env.CONNECTOR_MODE = "real";
process.env.PUBLIC_BASE_URL = "https://gatepoint.example.test";
for (const name of [
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "GOOGLE_REDIRECT_URI",
  "GITHUB_APP_ID",
  "GITHUB_APP_CLIENT_ID",
  "GITHUB_APP_CLIENT_SECRET",
  "GITHUB_APP_SLUG",
  "SLACK_CLIENT_ID",
  "SLACK_CLIENT_SECRET",
  "SLACK_SIGNING_SECRET",
]) {
  process.env[name] = "";
}

const { verifyProviderValues } = await import("./credentials");
const { VERIFY_DUMMY_CODE } = await import("./verify");
const { createLogger } = await import("../lib/logger");
const log = createLogger({ level: "silent" });

const GOOGLE = { clientId: "real-client.apps.googleusercontent.com", clientSecret: "real-google-secret" };
const GITHUB = { appId: "4242", clientId: "Iv23liRealClient", clientSecret: "real-gh-secret", slug: "my-gatepoint" };

type Handler = (req: IncomingMessage, body: URLSearchParams, res: ServerResponse) => void;

const sendJson = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
};

/** Answers like Google's token endpoint and GitHub's /login/oauth/access_token and /apps/<slug>. */
const REAL_ANSWERS: Record<string, Handler> = {
  "POST /google/token": (_req, body, res) => {
    if (body.get("client_id") !== GOOGLE.clientId) {
      return sendJson(res, 401, { error: "invalid_client", error_description: "The OAuth client was not found." });
    }
    if (body.get("client_secret") !== GOOGLE.clientSecret) {
      return sendJson(res, 401, {
        error: "invalid_client",
        error_description: "The provided client secret is invalid.",
      });
    }
    sendJson(res, 400, { error: "invalid_grant", error_description: "Malformed auth code." });
  },
  "POST /github/login/oauth/access_token": (_req, body, res) => {
    if (body.get("client_id") !== GITHUB.clientId) return sendJson(res, 404, { error: "Not Found" });
    if (body.get("client_secret") !== GITHUB.clientSecret) {
      return sendJson(res, 200, { error: "incorrect_client_credentials" });
    }
    sendJson(res, 200, { error: "bad_verification_code" });
  },
  "GET /api/apps/my-gatepoint": (_req, _body, res) =>
    sendJson(res, 200, { id: 4242, client_id: GITHUB.clientId, slug: GITHUB.slug }),
  "GET /api/apps/someone-elses-app": (_req, _body, res) =>
    sendJson(res, 200, { id: 9999, client_id: GITHUB.clientId, slug: "someone-elses-app" }),
};

let server: Server;
let base = "";
let handlers: Record<string, Handler> = {};
const requests: Array<{ route: string; body: URLSearchParams; accept?: string }> = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk: Buffer) => (raw += chunk.toString("utf8")));
    req.on("end", () => {
      const route = `${req.method} ${req.url}`;
      const body = new URLSearchParams(raw);
      requests.push({ route, body, accept: req.headers.accept });
      const handler = handlers[route];
      if (handler) handler(req, body, res);
      else sendJson(res, 404, { error: "Not Found" });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.GOOGLE_TOKEN_URL = `${base}/google/token`;
  process.env.GITHUB_WEB_URL = `${base}/github`;
  process.env.GITHUB_API_URL = `${base}/api`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

beforeEach(() => {
  handlers = { ...REAL_ANSWERS };
  requests.length = 0;
});

const verify = (id: string, values: Record<string, string>, timeoutMs?: number) =>
  verifyProviderValues(id, values, { log, timeoutMs });

describe("Google", () => {
  it("accepts a client Google authenticates, asking with a code that cannot exist", async () => {
    expect(await verify("google", GOOGLE)).toEqual({ ok: true, checked: true });
    expect(requests).toHaveLength(1);
    const { body } = requests[0];
    expect(Object.fromEntries(body)).toEqual({
      grant_type: "authorization_code",
      code: VERIFY_DUMMY_CODE,
      client_id: GOOGLE.clientId,
      client_secret: GOOGLE.clientSecret,
      redirect_uri: "https://gatepoint.example.test/v1/connections/google/callback",
    });
  });

  it("refuses an unknown client id and a wrong secret, naming the field (negative case)", async () => {
    expect(await verify("google", { ...GOOGLE, clientId: "random123.apps.googleusercontent.com" })).toEqual({
      ok: false,
      code: "provider_rejected",
      fields: ["clientId"],
      message: "Google has no OAuth client with this client ID.",
    });
    expect(await verify("google", { ...GOOGLE, clientSecret: "asdf1234" })).toEqual({
      ok: false,
      code: "provider_rejected",
      fields: ["clientSecret"],
      message: "Google rejected this client secret.",
    });
  });

  it("calls an answer that settles nothing unreachable, not invalid (negative case)", async () => {
    handlers["POST /google/token"] = (_req, _body, res) => sendJson(res, 500, { error: "internal_failure" });
    expect(await verify("google", GOOGLE)).toMatchObject({
      ok: false,
      code: "provider_unreachable",
      message: expect.stringContaining('Google answered "internal_failure" (HTTP 500)'),
    });
  });
});

describe("GitHub", () => {
  it("accepts an app whose client, secret, App ID and slug all match", async () => {
    expect(await verify("github", GITHUB)).toEqual({ ok: true, checked: true });
    expect(requests.map((request) => request.route)).toEqual([
      "POST /github/login/oauth/access_token",
      "GET /api/apps/my-gatepoint",
    ]);
    expect(requests[0].accept).toBe("application/json");
    expect(requests[0].body.get("code")).toBe(VERIFY_DUMMY_CODE);
  });

  it("refuses random letters and numbers, as typed into the form (negative case)", async () => {
    const random = { appId: "12345", clientId: "asdfqwer", clientSecret: "zxcv5678", slug: "qwerty" };
    expect(await verify("github", random)).toEqual({
      ok: false,
      code: "provider_rejected",
      fields: ["clientId"],
      message: "GitHub has no app with this client ID.",
    });
    expect(await verify("github", { ...GITHUB, clientSecret: "zxcv5678" })).toEqual({
      ok: false,
      code: "provider_rejected",
      fields: ["clientId", "clientSecret"],
      message: "GitHub rejected this client ID and secret.",
    });
  });

  it("refuses an App ID that is not the slug's app (negative case)", async () => {
    expect(await verify("github", { ...GITHUB, slug: "someone-elses-app" })).toEqual({
      ok: false,
      code: "provider_rejected",
      fields: ["appId"],
      message: 'The app "someone-elses-app" has App ID 9999, not 4242.',
    });
  });

  it("leaves the slug unchecked when GitHub hides the app (a private app answers 404)", async () => {
    delete handlers["GET /api/apps/my-gatepoint"];
    expect(await verify("github", GITHUB)).toEqual({ ok: true, checked: true });
  });

  it("leaves the slug unchecked when the API host can't be reached, once the client is proven", async () => {
    process.env.GITHUB_API_URL = "http://127.0.0.1:1/api";
    try {
      expect(await verify("github", GITHUB)).toEqual({ ok: true, checked: true });
    } finally {
      process.env.GITHUB_API_URL = `${base}/api`;
    }
  });
});

describe("a provider that cannot be reached", () => {
  it("is unreachable, not invalid, when nothing listens (negative case)", async () => {
    process.env.GOOGLE_TOKEN_URL = "http://127.0.0.1:1/token";
    try {
      expect(await verify("google", GOOGLE)).toEqual({
        ok: false,
        code: "provider_unreachable",
        message: "Couldn't reach Google to check these credentials, so they were not saved. Try again in a minute.",
      });
    } finally {
      process.env.GOOGLE_TOKEN_URL = `${base}/google/token`;
    }
  });

  it("is unreachable when it does not answer before the timeout (negative case)", async () => {
    handlers["POST /github/login/oauth/access_token"] = () => {
      // Never answers.
    };
    const started = Date.now();
    expect(await verify("github", GITHUB, 200)).toMatchObject({ ok: false, code: "provider_unreachable" });
    expect(Date.now() - started).toBeLessThan(3_000);
  });
});

it("reports a provider with no live check as accepted but not checked (Slack)", async () => {
  const slack = { clientId: "1234.5678", clientSecret: "slack-secret", signingSecret: "slack-signing" };
  expect(await verify("slack", slack)).toEqual({ ok: true, checked: false });
  expect(requests).toHaveLength(0);
});
