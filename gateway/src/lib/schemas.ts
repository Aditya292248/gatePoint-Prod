// Zod validators for identifiers that several route modules accept.
import { z } from "zod";

/** A tenant or agent id: 3 to 128 of [A-Za-z0-9_-]. */
function identifierValidator(label: string) {
  return z
    .string()
    .min(3, `${label} must be at least 3 characters`)
    .max(128, `${label} must be at most 128 characters`)
    .regex(/^[a-zA-Z0-9_-]+$/, `${label} must contain only alphanumeric characters, underscores, and hyphens`)
    .refine((val) => !val.includes("..") && !val.includes("\\") && !val.includes("\0"), {
      message: `${label} cannot contain path traversal patterns or null bytes`,
    });
}

const tenantIdValidator = identifierValidator("Tenant ID");
const agentIdValidator = identifierValidator("Agent ID");

const tenantNameValidator = z
  .string()
  .min(3, "Tenant name must be at least 3 characters")
  .max(128, "Tenant name must be at most 128 characters");

export { tenantIdValidator, tenantNameValidator, agentIdValidator };
