// Zod validators for identifiers that several route modules accept.
import { z } from "zod";

const tenantIdValidator = z
  .string()
  .min(3, "Tenant ID must be at least 3 characters")
  .max(128, "Tenant ID must be at most 128 characters")
  .regex(/^[a-zA-Z0-9_-]+$/, "Tenant ID must contain only alphanumeric characters, underscores, and hyphens")
  .refine((val) => !val.includes("..") && !val.includes("\\") && !val.includes("\0"), {
    message: "Tenant ID cannot contain path traversal patterns or null bytes",
  });

const tenantNameValidator = z
  .string()
  .min(3, "Tenant name must be at least 3 characters")
  .max(128, "Tenant name must be at most 128 characters");

const agentIdValidator = z
  .string()
  .min(3, "Agent ID must be at least 3 characters")
  .max(128, "Agent ID must be at most 128 characters")
  .regex(/^[a-zA-Z0-9_-]+$/, "Agent ID must contain only alphanumeric characters, underscores, and hyphens")
  .refine((val) => !val.includes("..") && !val.includes("\\") && !val.includes("\0"), {
    message: "Agent ID cannot contain path traversal patterns or null bytes",
  });

export { tenantIdValidator, tenantNameValidator, agentIdValidator };
