import 'dotenv/config';
import { promises as fs } from 'node:fs';

async function main() {
  const privateKey = (await fs.readFile(process.env.AGENT_PRIVATE_KEY_PATH!, 'utf8')).trim();

  process.env.AGENT_PRIVATE_KEY_B64URL = privateKey;
  await import('@conduit/partner-sdk/fetch-auto');

  const response = await fetch('https://example.org');
  console.log('HTTP status:', response.status);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
