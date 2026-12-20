// /v1/admin/providers: the OAuth apps behind Connect account and Slack approvals, set by an
// instance admin in the dashboard instead of in .env. Each provider's form is
// generated from its setup spec (providers/setup.ts); the values are stored encrypted and used at once
// (providers/credentials.ts), with no restart.
//
// - GET lists every provider: its spec, whether it is configured and by what (env, dashboard or
//   none), its values with every secret replaced by { set } (non-secret values as they are, so they
//   can be edited in place), when the dashboard's values were last saved, the callback URLs to
//   register (exactly the redirect URIs its flows send: providerCallbackUrlList), and whether
//   connecting through it has worked and whether the last attempt never came back
//   (providers/connectStatus.ts).
// - PUT /:id saves values, for a first save and an edit alike: a field left out (or empty) keeps its
//   saved value, and the whole result is checked as on a first save. Refused with 409 set_by_environment while the environment supplies the
//   provider (the environment always wins, so a saved value would silently do nothing). Before
//   anything is stored the values are checked offline (checkProviderValues: every field set, the
//   shapes the provider guarantees) and then with the provider itself (its spec's verify): 422
//   provider_rejected, with the refused fields in error.details.fields, when the provider turns them
//   down; 502 provider_unreachable when it cannot be reached or its answer settles nothing. Nothing
//   is saved either way. { "skip_verification": true } saves without the live check (e.g. a gateway
//   that cannot reach the provider yet); the audit entry records that it was skipped.
// - DELETE /:id clears the dashboard's values (Remove provider). Connections made through it stay,
//   with their tokens in the vault, but stop working at once on this instance: their tool calls fail
//   with not_configured until the provider is set up again. Set up with a different app, each
//   connection's next refresh is refused and it is marked ERROR (client_changed), so its owner sees
//   Reconnect. Saving and clearing both drop the provider's cached access tokens.
//
// Instance admins only (an ADMIN session in the instance-owner workspace); cookie requests need the
// CSRF header like every dashboard mutation (authenticateRootAdmin). Saving and clearing write an ops
// audit entry naming the provider, never a value.
import express, { type Request } from "express";
import { z } from "zod";

import { getConfig } from "../../config";
import { asyncHandler } from "../../lib/asyncHandler";
import { HttpError } from "../../lib/errors";
import { authenticateRootAdmin } from "../../middleware/portalAuth";
import { requireInstanceAdmin } from "../../middleware/requireInstanceAdmin";
import { requireTenantRole, tenantOf } from "../../middleware/requireTenantRole";
import { prisma } from "../../prisma";
import {
  checkProviderValues,
  configurableProviders,
  credentialSource,
  dashboardValues,
  deleteProviderSettings,
  providerCallbackUrlList,
  providerConfig,
  providerCredentials,
  saveProviderSettings,
  verifyProviderValues,
} from "../../providers/credentials";
import { providerConnectStatus } from "../../providers/connectStatus";
import { clearGitHubAccessTokenCache } from "../../connections/github";
import { CONNECT_PROVIDER_REGISTRY } from "../../connections/providers";
import { providerSetup, type ProviderSetupSpec } from "../../providers/setup";
import { AUDIT_EVENTS, SYSTEM_AUDIT_TENANT, extractAuditContext, logAuditEvent } from "../../services/auditLog";

const router = express.Router();

const instanceAdmin = [
  authenticateRootAdmin,
  requireTenantRole("ADMIN", { actors: ["session"] }),
  requireInstanceAdmin,
] as const;

const putSchema = z.object({ values: z.record(z.unknown()), skip_verification: z.boolean().optional() }).strict();

/** A field's value as the API shows it: the value, or for a secret only whether it is set. */
type FieldValue = string | null | { set: boolean };

/**
 * Drops the access tokens this instance holds for the provider's connections, after its setup is saved
 * or removed: tool calls get their next token with the new values (or fail with not_configured) at
 * once rather than when the cached one runs out. Other instances pick up the change at their next
 * settings reload (PROVIDER_SETTINGS_REFRESH_MS) and keep a cached token until it runs out.
 */
function forgetAccessTokens(id: string): void {
  if (id === "github") clearGitHubAccessTokenCache();
  if (Object.prototype.hasOwnProperty.call(CONNECT_PROVIDER_REGISTRY, id)) {
    CONNECT_PROVIDER_REGISTRY[id as keyof typeof CONNECT_PROVIDER_REGISTRY]?.oauth2?.clearAccessTokenCache();
  }
}

/** One provider as GET lists it (and PUT/DELETE answer). Never contains a secret. */
async function providerJson(id: string, spec: ProviderSetupSpec) {
  const source = credentialSource(id);
  const [row, connect] = await Promise.all([
    prisma.providerSetting.findUnique({ where: { provider: id }, select: { updatedAt: true } }),
    providerConnectStatus(prisma, id),
  ]);
  const values = providerCredentials(id);
  return {
    id,
    name: spec.name,
    purpose: spec.purpose,
    fields: spec.fields.map((field) => ({
      key: field.key,
      label: field.label,
      env: field.env,
      secret: field.secret === true,
    })),
    callback_urls: providerCallbackUrlList(id),
    docs_url: spec.docsUrl,
    create_app: spec.createApp ?? null,
    /** Saving asks the provider to accept the values first. */
    verifies: spec.verify !== undefined,
    status: { configured: values !== null, source },
    /** When the dashboard's values were last saved (null when it holds none). */
    updated_at: row ? row.updatedAt.toISOString() : null,
    connect: {
      connected: connect.connected,
      last_attempt_unfinished_at: connect.lastAttemptUnfinishedAt?.toISOString() ?? null,
    },
    values: Object.fromEntries(
      spec.fields.map((field): [string, FieldValue] => {
        const value = values?.[field.key] || null;
        return [field.key, field.secret ? { set: value !== null } : value];
      }),
    ),
  };
}

/** Whether the provider is supplied by CONNECTOR_MODE=fake rather than by its own variables. */
function providerCredentialsFromFakeMode(id: string): boolean {
  return (id === "github" || id === "slack") && providerConfig(id)?.mode === "fake";
}

function specOrNotFound(id: string): ProviderSetupSpec {
  const spec = providerSetup(id);
  if (!spec) throw new HttpError(404, "unknown_provider", `This gateway has no provider "${id}" to configure.`);
  return spec;
}

function userIdOf(req: Request): string {
  const { actor } = tenantOf(req);
  if (actor.kind === "root") throw new Error("requireTenantRole(session) must run before this handler.");
  return actor.userId;
}

router.get(
  "/v1/admin/providers",
  ...instanceAdmin,
  asyncHandler(async (_req, res) => {
    res.set("Cache-Control", "no-store");
    res.json({
      vault_configured: getConfig().vault.configured,
      providers: await Promise.all(configurableProviders().map(({ id, spec }) => providerJson(id, spec))),
    });
  }),
);

router.put(
  "/v1/admin/providers/:providerId",
  ...instanceAdmin,
  asyncHandler(async (req, res) => {
    const id = String(req.params.providerId);
    const spec = specOrNotFound(id);
    if (credentialSource(id) === "env") {
      // CONNECTOR_MODE=fake supplies placeholders for GitHub and Slack, without their variables.
      const by = providerCredentialsFromFakeMode(id)
        ? "CONNECTOR_MODE=fake"
        : spec.fields.map((field) => field.env).join(", ");
      throw new HttpError(
        409,
        "set_by_environment",
        `${spec.name} is set by this server's environment (${by}), which overrides the dashboard. Change it there to manage ${spec.name} here.`,
      );
    }
    if (!getConfig().vault.configured) {
      throw new HttpError(
        503,
        "vault_not_configured",
        "The credential vault has no key, so provider credentials cannot be stored: set VAULT_KEK_V1.",
      );
    }
    const body = putSchema.safeParse(req.body);
    if (!body.success) {
      throw new HttpError(
        400,
        "invalid_body",
        'The body must be { "values": { <field>: <value> } }, optionally with "skip_verification": true.',
      );
    }
    const check = checkProviderValues(id, body.data.values, dashboardValues(id));
    if (!check.ok) throw new HttpError(400, check.code, check.message);

    let verification: "checked" | "skipped" | "none" = "skipped";
    if (body.data.skip_verification !== true) {
      const verified = await verifyProviderValues(id, check.values, { log: req.log });
      if (!verified.ok) {
        if (verified.code === "provider_rejected") {
          throw new HttpError(422, verified.code, verified.message, { fields: verified.fields });
        }
        throw new HttpError(502, verified.code, verified.message);
      }
      verification = verified.checked ? "checked" : "none";
    }

    const userId = userIdOf(req);
    await saveProviderSettings(prisma, id, check.values, userId, req.log);
    forgetAccessTokens(id);
    await logAuditEvent(
      AUDIT_EVENTS.PROVIDER_SETTINGS_UPDATED,
      { tenantId: SYSTEM_AUDIT_TENANT, userId, success: true, metadata: { provider: id, verification } },
      extractAuditContext(req),
    );
    res.set("Cache-Control", "no-store");
    res.json({ provider: await providerJson(id, spec) });
  }),
);

router.delete(
  "/v1/admin/providers/:providerId",
  ...instanceAdmin,
  asyncHandler(async (req, res) => {
    const id = String(req.params.providerId);
    const spec = specOrNotFound(id);
    const userId = userIdOf(req);
    const removed = await deleteProviderSettings(prisma, id, req.log);
    forgetAccessTokens(id);
    if (removed) {
      await logAuditEvent(
        AUDIT_EVENTS.PROVIDER_SETTINGS_CLEARED,
        { tenantId: SYSTEM_AUDIT_TENANT, userId, success: true, metadata: { provider: id } },
        extractAuditContext(req),
      );
    }
    res.set("Cache-Control", "no-store");
    res.json({ provider: await providerJson(id, spec) });
  }),
);

export { router as adminProviderRoutes };
