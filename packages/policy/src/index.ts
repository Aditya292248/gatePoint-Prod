// Public API of @gatepoint/policy. Everything here is pure: no database, no HTTP.
// The gateway loads policy rows from Prisma and hands them to toLoadedPolicies.
export {
  applyRedactionsToPayload,
  evaluatePolicies,
  toLoadedPolicies,
  type EvaluationResult,
  type LoadedPolicy,
  type PolicyEvaluationContext,
  type StoredPolicyRow,
} from "./engine.js";
export * from "./types.js";
