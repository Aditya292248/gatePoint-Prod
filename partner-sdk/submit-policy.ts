import "./load-env.js";

import { createHash } from "node:crypto";
import { TextEncoder } from "util";
import * as ed from "@noble/ed25519";
import { sign } from "@noble/ed25519";
import { canonicalize } from "json-canonicalize";

import { ConduitClient, type PolicyDocument } from "./src/client.ts";
import { decodePrivateKey, derivePublicKeyB64Url } from "./src/crypto.ts";
import { fromBase64Url, toBase64Url } from "./src/utils/base64.ts";
import policyJson from "../policies/city-briefing-policy.json" with { type: "json" };

ed.hashes.sha512 = (message: Uint8Array | Uint8Array[]) => {
  const hash = createHash("sha512");

  if (Array.isArray(message)) {
    for (const chunk of message) {
      hash.update(chunk);
    }
  } else {
    hash.update(message);
  }

  return new Uint8Array(hash.digest());
};

const requireEnv = (key: string): string => {
  const value = process.env[key];

  if (!value) {
    throw new Error(`Missing ${key}`);
  }

  return value;
};

const client = new ConduitClient({
  baseUrl: requireEnv("BASE_URL"),
  tenantId: requireEnv("TENANT_ID"),
  agentId: requireEnv("AGENT_ID"),
  agentPrivateKey: requireEnv("AGENT_PRIVATE_KEY_B64URL"),
  tenantApiKey: requireEnv("TENANT_API_KEY"),
});

const policy = policyJson as PolicyDocument;

const certificateState = await (client as unknown as { getAgentCertificate(): Promise<any> }).getAgentCertificate();

console.log("Certificate subject:", certificateState.certificate.subject_pubkey_b64url);

const canonicalPolicy = canonicalize(policy);
const bytes = new TextEncoder().encode(canonicalPolicy);
const privateKey = decodePrivateKey(requireEnv("AGENT_PRIVATE_KEY_B64URL"));
const signature = await sign(bytes, privateKey);

const subjectKey = fromBase64Url(certificateState.certificate.subject_pubkey_b64url);
const derivedKey = fromBase64Url(await derivePublicKeyB64Url(requireEnv("AGENT_PRIVATE_KEY_B64URL")));
console.log("Derived public key matches certificate subject:", Buffer.from(derivedKey).equals(Buffer.from(subjectKey)));

const verified = await ed.verify(signature, bytes, subjectKey);
console.log("Local ed25519 verify result:", verified);

const body = {
  policy,
  certificate: certificateState.certificate,
  certificate_signature_b64url: certificateState.signature,
  policy_signature_b64url: toBase64Url(signature),
  is_enabled: true,
};

const response = await (client as unknown as {
  signedJsonRequest<T>(path: string, body: unknown, options?: Record<string, unknown>): Promise<T>;
}).signedJsonRequest("/v1/policies/submit", body, { expectStatus: 201 });

console.log("Policy submitted:", response);
