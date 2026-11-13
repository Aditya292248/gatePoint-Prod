// Names starting with "Conduit" (and createConduitAgent) are deprecated
// aliases of the Gatepoint* exports, kept for code written before the rename.
export {
  GatepointClient,
  type GatepointClientOptions,
  type PolicyDocument,
  type PolicyRecord,
  type PolicyRule,
  type PolicyRuleMatchCondition,
  type PolicyRuleRedaction,
  type PolicyRuleOperator,
  type PolicyRuleEffect,
  type PolicyRulePhase,
  type PolicyScope,
  type ListPoliciesResponse,
  type ListPoliciesOptions,
  GatepointHttpError,
  ConduitClient,
  type ConduitClientOptions,
  ConduitHttpError,
} from "./client.js";
export {
  GatepointAgent,
  createGatepointAgent,
  type GatepointAgentOptions,
  ConduitAgent,
  createConduitAgent,
  type ConduitAgentOptions,
} from "./agent.js";
export {
  generateEd25519KeyPair,
  decodePrivateKey,
  decodePublicKey,
  derivePublicKeyB64Url,
  type Ed25519KeyPair,
} from "./crypto.js";
