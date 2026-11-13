// The generated .gitignore keeps agent tokens (.env files) and private keys out of git.

const BASE_ENTRIES = ['node_modules/', 'dist/'];
export const SECRET_ENTRIES = ['.env*', '!.env.example', '*.ed25519'];

export function gitignoreContent() {
  return `${[...BASE_ENTRIES, '', '# Gatepoint agent secrets', ...SECRET_ENTRIES].join('\n')}\n`;
}

/**
 * Returns the .gitignore text to write: the full file when there is none, otherwise the
 * existing text plus any missing secret entries (null when nothing is missing). An
 * existing .gitignore is only ever appended to.
 */
export function mergeGitignore(existing) {
  if (existing === null || existing === undefined) {
    return gitignoreContent();
  }

  const present = new Set(existing.split(/\r?\n/u).map((line) => line.trim()));
  // A later `.env*` overrides an earlier `!.env.example`, so the negation is repeated
  // whenever `.env*` is appended.
  const missing = SECRET_ENTRIES.filter(
    (entry) => !present.has(entry) || (entry === '!.env.example' && !present.has('.env*')),
  );
  if (missing.length === 0) {
    return null;
  }

  const separator = existing.length === 0 || existing.endsWith('\n') ? '' : '\n';
  return `${existing}${separator}\n# Gatepoint agent secrets\n${missing.join('\n')}\n`;
}
