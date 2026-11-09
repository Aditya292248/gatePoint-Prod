import "express";

import type { TenantContext } from "../middleware/requireTenantRole";

declare module "express-serve-static-core" {
  interface Request {
    auth?: {
      agentId: string;
      tenantId: string;
      tokenNonce: string;
    };
    agentPublicKeyB64Url?: string;
    /** Set by authenticateTenantApiKey (agent registration). */
    apiKeyTenant?: {
      id: string;
      name: string;
    };
    /** Set by requireTenantRole (dashboard and audit routes). */
    tenant?: TenantContext;
    rawBody?: string;
  }
}
