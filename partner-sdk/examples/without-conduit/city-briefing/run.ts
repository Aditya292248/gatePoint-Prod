import { CityBriefingAgent } from './agent.js';

const requireEnv = (key: string): string => {
  const value = process.env[key];
  if (!value) {
    throw new Error(`Missing env var: ${key}`);
  }
  return value;
};

const agent = new CityBriefingAgent({
  openAIApiKey: requireEnv('OPENAI_API_KEY'),
  openAIModel: process.env.OPENAI_MODEL,
  defaultCountry: process.env.DEFAULT_COUNTRY,
  defaultWebhookUrl: process.env.DEFAULT_WEBHOOK_URL,
});

const city = process.env.CITY ?? 'San Francisco';
const country = process.env.COUNTRY || undefined;
const webhook = process.env.WEBHOOK_URL || undefined;

const result = await agent.run(city, country, webhook);
console.log(JSON.stringify(result, null, 2));
