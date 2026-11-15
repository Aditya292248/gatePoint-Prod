// Public API of @gatepoint/policy. Everything here is pure: no database, no HTTP.
// The gateway loads policy rows from Prisma and hands them to toLoadedPolicies.
export {
  applyRedactionsToPayload,
  evaluatePolicies,
  summarizeRequestPolicies,
  toLoadedPolicies,
  type EvaluationResult,
  type LoadedPolicy,
  type PolicyEvaluationContext,
  type RequestPolicySummary,
  type StoredPolicyRow,
} from "./engine.js";
export * from "./types.js";
// Recipient parsing shared with @gatepoint/connectors, so the facts a connector derives and the
// any_domain_* operators normalize domains the same way.
export { domainSet, recipientDomains, UNRECOGNIZED, type RecipientDomain } from "./domains.js";
// The permission grid's cell effects and condition rows. Also published as "@gatepoint/policy/grid",
// which has no engine code, for the web UI.
export * from "./grid.js";
