import { CityBriefingAgent } from "./src/examples/cityBriefingAgent";
const requireEnv = (key) => {
    const value = process.env[key];
    if (!value) {
        throw new Error(`Missing required env var: ${key}`);
    }
    return value;
};
const agent = new CityBriefingAgent({
    baseUrl: requireEnv("BASE_URL"),
    tenantId: requireEnv("TENANT_ID"),
    agentId: requireEnv("AGENT_ID"),
    agentPrivateKey: requireEnv("AGENT_PRIVATE_KEY_B64URL"),
    tenantApiKey: requireEnv("TENANT_API_KEY"),
    openAIApiKey: requireEnv("OPENAI_API_KEY"),
    openAIModel: process.env.OPENAI_MODEL,
    toolId: process.env.TOOL_ID ?? process.env.HTTP_TOOL_ID ?? "http_fetch",
    defaultCountry: process.env.DEFAULT_COUNTRY,
    defaultWebhookUrl: process.env.DEFAULT_WEBHOOK_URL,
});
const city = process.env.CITY ?? "San Francisco";
const result = await agent.run(city);
console.log(JSON.stringify(result, null, 2));
