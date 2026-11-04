// Names starting with "Conduit" (and createConduitAgent, resetConduitFetch) are deprecated
// aliases of the Gatepoint* exports, kept for code written before the rename.
export { GatepointClient, GatepointHttpError, deriveToolIdFromFunctionName, ConduitClient, ConduitHttpError, } from "./client.js";
export { GatepointAgent, createGatepointAgent, ConduitAgent, createConduitAgent, } from "./agent.js";
export { decorateGlobalFetch, getOriginalFetch, resetGatepointFetch, isFetchDecorated, GatepointFetchError, resetConduitFetch, ConduitFetchError, } from "./fetch/decorator.js";
export { createFunctionProxy, registerFunctionProxy, GatepointFunctionError, ConduitFunctionError, } from "./function/decorator.js";
export { generateEd25519KeyPair, decodePrivateKey, decodePublicKey, derivePublicKeyB64Url, } from "./crypto.js";
