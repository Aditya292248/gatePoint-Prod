// partner-sdk/examples/with-conduit/ecommerce/setup.js
import { generateKeyPair } from "../../../src/crypto.js";
import { utils } from "../../../src/utils/base64.js";

console.log("🔧 Setting up Ecommerce Demo Agent...\n");

// Generate agent key pair
const { privateKey, publicKey } = generateKeyPair();
const privateKeyB64url = utils.toBase64Url(privateKey);
const publicKeyB64url = utils.toBase64Url(publicKey);

console.log("Generated Agent Key Pair:");
console.log(`AGENT_PRIVATE_KEY_B64URL=${privateKeyB64url}`);
console.log(`AGENT_PUBLIC_KEY_B64URL=${publicKeyB64url}\n`);

console.log("📋 Next Steps:");
console.log("1. Copy the keys above to your .env file");
console.log("2. Register the agent with the gateway:");
console.log(`   curl -X POST http://localhost:3000/v1/agents/register \\`);
console.log(`     -H "Content-Type: application/json" \\`);
console.log(`     -H "X-Tenant-Api-Key: YOUR_TENANT_API_KEY" \\`);
console.log(`     -d '{"tenant_id": "demo-tenant", "agent_id": "ecommerce-demo", "pubkey_b64url": "${publicKeyB64url}"}'`);
console.log("\n3. Start the demo server:");
console.log("   node demo-server.js");
console.log("\n4. Open http://localhost:4000 in your browser");
console.log("\n🎉 Ready to test the ecommerce demo!");
