// The SDK's OAuth handlers call the provider without the Express request, so the audit context
// (client IP, user agent) of the current request is carried in AsyncLocalStorage instead.
import { AsyncLocalStorage } from "async_hooks";
import type { NextFunction, Request, Response } from "express";

import { extractAuditContext, type AuditLogContext } from "../services/auditLog";

const storage = new AsyncLocalStorage<AuditLogContext>();

export function withOAuthAuditContext(req: Request, _res: Response, next: NextFunction): void {
  storage.run(extractAuditContext(req), next);
}

export function currentAuditContext(): AuditLogContext {
  return storage.getStore() ?? {};
}
