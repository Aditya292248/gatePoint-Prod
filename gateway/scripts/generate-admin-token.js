#!/usr/bin/env node

/**
 * Script to generate a secure root admin token for tenant creation
 * Usage: node scripts/generate-admin-token.js
 */

import { randomBytes } from 'crypto';
import { readFileSync, writeFileSync, existsSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const envPath = join(__dirname, '..', '.env');

function fixEnvFormatting(content) {
  // Only fix the specific PORT=3000ROOT_ADMIN_TOKEN= issue
  return content.replace(/(PORT=\d+)(ROOT_ADMIN_TOKEN=)/g, '$1\n$2');
}

function generateRootAdminToken() {
  const tokenBytes = randomBytes(64);
  const token = tokenBytes.toString('base64url');
  
  console.log('🔐 Root Admin Token Generated');
  console.log('=====================================');
  console.log('');
  
  // Check if .env file exists
  if (!existsSync(envPath)) {
    console.log('📝 Creating .env file...');
    writeFileSync(envPath, `ROOT_ADMIN_TOKEN=${token}\n`);
    console.log('✅ Token added to .env file');
  } else {
    // Read existing .env file
    let envContent = readFileSync(envPath, 'utf8');
    
    // Fix the specific formatting issue
    const originalContent = envContent;
    envContent = fixEnvFormatting(envContent);
    
    if (originalContent !== envContent) {
      console.log('🔧 Fixed PORT/ROOT_ADMIN_TOKEN concatenation issue');
    }
    
    // Check if ROOT_ADMIN_TOKEN already exists
    if (envContent.includes('ROOT_ADMIN_TOKEN=')) {
      console.log('⚠️  ROOT_ADMIN_TOKEN already exists in .env file');
      console.log('   Updating with new token...');
      
      // Replace existing token (handle multiline tokens)
      const updatedContent = envContent.replace(
        /ROOT_ADMIN_TOKEN=.*?(?=\n|$)/,
        `ROOT_ADMIN_TOKEN=${token}`
      );
      writeFileSync(envPath, updatedContent);
      console.log('✅ Token updated in .env file');
    } else {
      console.log('📝 Adding token to .env file...');
      // Ensure content ends with newline before adding token
      const contentToWrite = envContent.endsWith('\n') ? envContent : envContent + '\n';
      writeFileSync(envPath, contentToWrite + `ROOT_ADMIN_TOKEN=${token}\n`);
      console.log('✅ Token added to .env file');
    }
  }
  
  console.log('');
  console.log('🔑 Generated Token:');
  console.log(`ROOT_ADMIN_TOKEN=${token}`);
  console.log('');
  console.log('⚠️  IMPORTANT SECURITY NOTES:');
  console.log('- Token has been saved to .env file');
  console.log('- Never commit .env to version control');
  console.log('- Use it only for tenant creation');
  console.log('- Consider rotating it periodically');
  console.log('');
  console.log('🚀 Ready to test! Run: npm run dev');
  console.log('');
}

generateRootAdminToken();
