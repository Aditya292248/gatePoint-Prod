import { config } from "dotenv";
import { z } from "zod";

config();

const envSchema = z.object({
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  JWT_SECRET: z.string().min(1, "JWT_SECRET is required"),
  PORT: z.string().optional(),
  GW_CA_ED25519_PRIVATE_B64: z.string().optional(),
  GW_CA_ED25519_PUBLIC_B64: z.string().optional(),
  ROOT_ADMIN_TOKEN: z.string().min(1, "ROOT_ADMIN_TOKEN is required for tenant creation"),
  OPENAI_API_KEY: z.string().min(1, "OPENAI_API_KEY is required for dashboard summaries"),
  ELEVEN_LABS_API_KEY: z.string().min(1, "ELEVEN_LABS_API_KEY is required for speech synthesis"),
  WEBHOOK_URL: z.string().url().optional(),
  WEBHOOK_SECRET: z.string().optional(),
});

export const env = envSchema.parse(process.env);

export const port = env.PORT ? Number(env.PORT) : 3000;

if (Number.isNaN(port)) {
  throw new Error("PORT must be a number");
}
