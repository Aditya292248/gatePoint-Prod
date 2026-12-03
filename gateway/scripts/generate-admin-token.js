#!/usr/bin/env node

/**
 * Script to generate a secure root admin token for tenant creation
 * Usage: node scripts/generate-admin-token.js
 */

import { randomBytes } from "crypto";
import { readFileSync, writeFileSync, existsSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const envPath = join(__dirname, "..", ".env");

function fixEnvFormatting(content) {
  // Only fix the specific PORT=3000ROOT_ADMIN_TOKEN= issue
  return content.replace(/(PORT=\d+)(ROOT_ADMIN_TOKEN=)/g, "$1\n$2");
}

function generateRootAdminToken() {
  const tokenBytes = randomBytes(64);
  const token = tokenBytes.toString("base64url");

  console.log("🔐 Root Admin Token Generated");
  console.log("=====================================");
  console.log("");

  // Check if .env file exists
  if (!existsSync(envPath)) {
    console.log("📝 Creating .env file...");
    writeFileSync(envPath, `ROOT_ADMIN_TOKEN=${token}\n`);
    console.log("✅ Token added to .env file");
  } else {
    // Read existing .env file
    let envContent = readFileSync(envPath, "utf8");

    // Fix the specific formatting issue
    const originalContent = envContent;
    envContent = fixEnvFormatting(envContent);

    if (originalContent !== envContent) {
      console.log("🔧 Fixed PORT/ROOT_ADMIN_TOKEN concatenation issue");
    }

    // Check if ROOT_ADMIN_TOKEN already exists
    if (envContent.includes("ROOT_ADMIN_TOKEN=")) {
      console.log("⚠️  ROOT_ADMIN_TOKEN already exists in .env file");
      console.log("   Updating with new token...");

      // Replace existing token (handle multiline tokens)
      const updatedContent = envContent.replace(/ROOT_ADMIN_TOKEN=.*?(?=\n|$)/, `ROOT_ADMIN_TOKEN=${token}`);
      writeFileSync(envPath, updatedContent);
      console.log("✅ Token updated in .env file");
    } else {
      console.log("📝 Adding token to .env file...");
      // Ensure content ends with newline before adding token
      const contentToWrite = envContent.endsWith("\n") ? envContent : envContent + "\n";
      writeFileSync(envPath, contentToWrite + `ROOT_ADMIN_TOKEN=${token}\n`);
      console.log("✅ Token added to .env file");
    }
  }

  ensureVaultKey();

  console.log("");
  console.log("🔑 Generated Token:");
  console.log(`ROOT_ADMIN_TOKEN=${token}`);
  console.log("");
  console.log("⚠️  IMPORTANT SECURITY NOTES:");
  console.log("- Token has been saved to .env file");
  console.log("- Never commit .env to version control");
  console.log("- Use it only for tenant creation");
  console.log("- Consider rotating it periodically");
  console.log("");
  console.log("🚀 Ready to test! Run: pnpm dev");
  console.log("");
}

/**
 * The gateway does not start without VAULT_KEK_V1 (the key that encrypts stored OAuth
 * credentials). Fill it when it is empty or missing, never replace one: a new key would make
 * every credential sealed with the old one unreadable. Unlike the root token above,
 * which this script shows once, it is never printed.
 */
function ensureVaultKey() {
  const content = readFileSync(envPath, "utf8");
  const current = /^VAULT_KEK_V1=(.*)$/m.exec(content);
  if (current && current[1].trim() !== "") return;
  const key = randomBytes(32).toString("base64");
  const updated = current
    ? content.replace(/^VAULT_KEK_V1=.*$/m, `VAULT_KEK_V1=${key}`)
    : `${content.endsWith("\n") ? content : `${content}\n`}VAULT_KEK_V1=${key}\n`;
  writeFileSync(envPath, updated);
  console.log(
    "✅ VAULT_KEK_V1 generated into .env (not shown). Keep a copy outside the database and its backups: without it, stored credentials cannot be read.",
  );
}

generateRootAdminToken();
