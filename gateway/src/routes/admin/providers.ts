// /v1/admin/providers: the OAuth apps behind Connect account and Slack approvals (Google, GitHub,
// Slack), set by an instance admin in the dashboard instead of in .env. Each provider's form is
// generated from its setup spec (providers/setup.ts); the values are stored encrypted and used at once
// (providers/credentials.ts), with no restart.
//
// - GET lists every provider: its spec, whether it is configured and by what (env, dashboard or
//   none), its values with every secret replaced by { set }, and the callback URLs to register.
// - PUT /:id saves values. Refused with 409 set_by_environment while the environment supplies the
//   provider (the environment always wins, so a saved value would silently do nothing).
// - DELETE /:id clears the dashboard's values.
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
  providerConfig,
  providerCredentials,
  saveProviderSettings,
} from "../../providers/credentials";
import { providerSetup, type ProviderSetupSpec } from "../../providers/setup";
import { AUDIT_EVENTS, extractAuditContext, logAuditEvent } from "../../services/auditLog";

const router = express.Router();

const instanceAdmin = [
  authenticateRootAdmin,
  requireTenantRole("ADMIN", { actors: ["session"] }),
  requireInstanceAdmin,
] as const;

const putSchema = z.object({ values: z.record(z.unknown()) }).strict();

/** A field's value as the API shows it: the value, or for a secret only whether it is set. */
type FieldValue = string | null | { set: boolean };

/** One provider as GET lists it (and PUT/DELETE answer). Never contains a secret. */
export function providerJson(id: string, spec: ProviderSetupSpec) {
  const publicBaseUrl = getConfig().oauth.publicBaseUrl;
  const source = credentialSource(id);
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
    callback_urls: spec.callbackPaths.map((path) => `${publicBaseUrl}${path}`),
    docs_url: spec.docsUrl,
    create_app: spec.createApp ?? null,
    status: { configured: values !== null, source },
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
      providers: configurableProviders().map(({ id, spec }) => providerJson(id, spec)),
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
      throw new HttpError(400, "invalid_body", 'The body must be { "values": { <field>: <value> } }.');
    }
    const check = checkProviderValues(id, body.data.values, dashboardValues(id));
    if (!check.ok) throw new HttpError(400, check.code, check.message);

    const userId = userIdOf(req);
    await saveProviderSettings(prisma, id, check.values, userId, req.log);
    await logAuditEvent(
      AUDIT_EVENTS.PROVIDER_SETTINGS_UPDATED,
      { tenantId: "system", userId, success: true, metadata: { provider: id } },
      extractAuditContext(req),
    );
    res.set("Cache-Control", "no-store");
    res.json({ provider: providerJson(id, spec) });
  }),
);

router.delete(
  "/v1/admin/providers/:providerId",
  ...instanceAdmin,
  asyncHandler(async (req, res) => {
    const id = String(req.params.providerId);
    const spec = specOrNotFound(id);
    const userId = userIdOf(req);
    if (await deleteProviderSettings(prisma, id, req.log)) {
      await logAuditEvent(
        AUDIT_EVENTS.PROVIDER_SETTINGS_CLEARED,
        { tenantId: "system", userId, success: true, metadata: { provider: id } },
        extractAuditContext(req),
      );
    }
    res.set("Cache-Control", "no-store");
    res.json({ provider: providerJson(id, spec) });
  }),
);

export { router as adminProviderRoutes };
