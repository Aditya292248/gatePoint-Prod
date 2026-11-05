import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const BASE_ENTRIES = ['node_modules/', 'dist/'];
const SECRET_ENTRIES = ['.env', '.env.*', '!.env.example', '*.ed25519'];

// Keeps the agent private key and .env (tenant API key) out of version control.
// A new .gitignore gets the full set; an existing one only gets the missing secret entries.
export async function ensureGitignore(targetDir, keyPath) {
  const gitignorePath = path.join(targetDir, '.gitignore');
  const secretEntries = [...SECRET_ENTRIES];

  const relativeKeyPath = path.relative(targetDir, path.resolve(targetDir, keyPath));
  if (relativeKeyPath && !relativeKeyPath.startsWith('..') && !path.isAbsolute(relativeKeyPath)) {
    secretEntries.push(`/${relativeKeyPath.replace(/\\/g, '/')}`);
  }

  let existing = null;
  try {
    existing = await readFile(gitignorePath, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') {
      throw error;
    }
  }

  if (existing === null) {
    await writeFile(gitignorePath, `${[...BASE_ENTRIES, ...secretEntries].join('\n')}\n`);
    return;
  }

  const present = new Set(existing.split(/\r?\n/).map((line) => line.trim()));
  const missing = secretEntries.filter((entry) => !present.has(entry));
  if (missing.length === 0) {
    return;
  }

  const separator = existing.length === 0 || existing.endsWith('\n') ? '' : '\n';
  await writeFile(gitignorePath, `${existing}${separator}\n# Agent secrets\n${missing.join('\n')}\n`);
}
