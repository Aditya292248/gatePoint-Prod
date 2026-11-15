import "express";

import type { TenantContext } from "../middleware/requireTenantRole";

declare module "express-serve-static-core" {
  interface Request {
    /** Set by requireTenantRole (dashboard and audit routes). */
    tenant?: TenantContext;
    rawBody?: string;
  }
}
