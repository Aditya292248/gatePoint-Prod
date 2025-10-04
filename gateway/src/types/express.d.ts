import "express";

declare module "express-serve-static-core" {
  interface Request {
    auth?: {
      agentId: string;
      tenantId: string;
      tokenNonce: string;
    };
    agentPublicKeyB64Url?: string;
    tenant?: {
      id: string;
      name: string;
    };
    rawBody?: string;
  }
}
