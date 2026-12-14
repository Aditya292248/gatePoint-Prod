#!/usr/bin/env node

// Writes a new ROOT_ADMIN_TOKEN into gateway/.env (creating the file, or replacing an existing token).
// Usage: node scripts/generate-admin-token.js
import { randomBytes } from "crypto";
import { existsSync, readFileSync, writeFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

const envPath = join(dirname(fileURLToPath(import.meta.url)), "..", ".env");
const token = randomBytes(64).toString("base64url");
const line = `ROOT_ADMIN_TOKEN=${token}`;

if (!existsSync(envPath)) {
  writeFileSync(envPath, `${line}\n`);
  console.log(`Created ${envPath} with a new ROOT_ADMIN_TOKEN.`);
} else {
  const content = readFileSync(envPath, "utf8");
  if (/^ROOT_ADMIN_TOKEN=/m.test(content)) {
    writeFileSync(envPath, content.replace(/^ROOT_ADMIN_TOKEN=.*$/m, line));
    console.log(`Replaced ROOT_ADMIN_TOKEN in ${envPath}.`);
  } else {
    writeFileSync(envPath, `${content}${content.endsWith("\n") || content === "" ? "" : "\n"}${line}\n`);
    console.log(`Added ROOT_ADMIN_TOKEN to ${envPath}.`);
  }
}

console.log("");
console.log(line);
console.log("");
console.log("Keep it secret: it is the gateway's admin credential. Never commit .env.");
