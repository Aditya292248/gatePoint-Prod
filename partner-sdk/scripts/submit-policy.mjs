import "./load-env.mjs";

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { canonicalize } from "json-canonicalize";
import { hashes as edHashes, sign as edSign, verify as edVerify } from "@noble/ed25519";

import { ConduitClient } from "../dist/src/client.js";
import { decodePrivateKey, derivePublicKeyB64Url } from "../dist/src/crypto.js";
import { fromBase64Url, toBase64Url } from "../dist/src/utils/base64.js";
	edHashes.sha512 = (message) => {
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

const requireEnv = (key) => {
  const value = process.env[key];

  if (!value) {
    throw new Error(`Missing ${key}`);
  }

  return value;
};

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const defaultPolicyPath = resolve(__dirname, "../../policies/city-briefing-policy.json");

const args = process.argv.slice(2);
let policyPath = defaultPolicyPath;

for (let index = 0; index < args.length; index += 1) {
  const arg = args[index];

  if (arg === "--policy") {
    const next = args[index + 1];

    if (!next) {
      throw new Error("--policy flag requires a file path");
    }

    policyPath = resolve(process.cwd(), next);
    index += 1;
    continue;
  }

  if (arg.startsWith("--policy=")) {
    const [, candidate] = arg.split("=", 2);

    if (!candidate) {
      throw new Error("--policy flag requires a file path");
    }

    policyPath = resolve(process.cwd(), candidate);
    continue;
  }
}

// If no policy path was specified via flags, check for positional argument
if (policyPath === defaultPolicyPath && args.length > 0) {
  const firstArg = args[0];
  if (!firstArg.startsWith("--")) {
    policyPath = resolve(process.cwd(), firstArg);
  }
}

console.log("Using policy document at", policyPath);

const policy = JSON.parse(readFileSync(policyPath, "utf8"));

// Ensure the policy has the correct tenant_id from environment
const tenantId = requireEnv("TENANT_ID");
if (policy.scope && policy.scope.tenant_id !== tenantId) {
  console.log(`Updating policy tenant_id from '${policy.scope.tenant_id}' to '${tenantId}'`);
  policy.scope.tenant_id = tenantId;
}

const client = new ConduitClient({
  baseUrl: requireEnv("BASE_URL"),
  tenantId: requireEnv("TENANT_ID"),
  agentId: requireEnv("AGENT_ID"),
  agentPrivateKey: requireEnv("AGENT_PRIVATE_KEY_B64URL"),
  tenantApiKey: requireEnv("TENANT_API_KEY"),
});

const certificateState = await client.getAgentCertificate();
console.log("Certificate subject:", certificateState.certificate.subject_pubkey_b64url);

const canonicalPolicy = canonicalize(policy);
const bytes = new TextEncoder().encode(canonicalPolicy);
const privateKey = decodePrivateKey(requireEnv("AGENT_PRIVATE_KEY_B64URL"));
const signature = await edSign(bytes, privateKey);

const derivedKey = fromBase64Url(await derivePublicKeyB64Url(requireEnv("AGENT_PRIVATE_KEY_B64URL")));
const subjectKey = fromBase64Url(certificateState.certificate.subject_pubkey_b64url);
console.log("Derived matches certificate subject:", Buffer.from(derivedKey).equals(Buffer.from(subjectKey)));
console.log("Local signature verify:", await edVerify(signature, bytes, subjectKey));

try {
  const response = await client.submitPolicy(policy, { isEnabled: true });
  console.log("Policy submitted successfully:", response);
} catch (error) {
  console.error("Failed to submit policy:");
  console.error("Error:", error.message);
  if (error.status) {
    console.error("Status:", error.status);
  }
  if (error.body) {
    console.error("Response body:", JSON.stringify(error.body, null, 2));
  }
  process.exit(1);
}
