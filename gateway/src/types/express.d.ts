import "express";

declare module "express-serve-static-core" {
  interface Request {
    auth?: {
      agentId: string;
      tenantId: string;
      tokenNonce: string;
    };
    rawBody?: string;
  }
}
