import 'dotenv/config';
import { promises as fs } from 'node:fs';
import { ConduitAgent } from '@conduit/partner-sdk';

async function main() {
  const privateKey = (await fs.readFile(process.env.AGENT_PRIVATE_KEY_PATH!, 'utf8')).trim();

  const agent = new ConduitAgent({
    baseUrl: process.env.BASE_URL!,
    tenantId: process.env.TENANT_ID!,
    agentId: process.env.AGENT_ID!,
    agentPrivateKey: privateKey,
    tenantApiKey: process.env.TENANT_API_KEY!,
  });

  await agent.ready();

  const result = await agent.http('https://example.org');
  const response = result.data.response;

  if (!response) {
    console.log(`HTTP response unavailable (call status: ${result.status})`);
  } else {
    console.log('HTTP status:', response.status);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
