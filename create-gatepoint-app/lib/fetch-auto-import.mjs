// Adds the `@gatepoint/sdk/fetch-auto` side-effect import after a file's last import.

// Also matches the pre-rename `conduit/fetch-auto` specifier, so a project integrated
// before the rename does not get a second import.
const FETCH_AUTO_IMPORT_PATTERN =
  /import\s+['"](?:@gatepoint\/sdk|conduit)\/fetch-auto['"];?|from\s+['"](?:@gatepoint\/sdk|conduit)\/fetch-auto['"]/u;

export function insertFetchAutoImport(content) {
  if (FETCH_AUTO_IMPORT_PATTERN.test(content)) {
    return { changed: false, updated: content };
  }

  const lines = content.split(/\r?\n/u);
  let lastImportIndex = -1;

  for (let index = 0; index < lines.length; index += 1) {
    if (/^\s*import\s/u.test(lines[index])) {
      lastImportIndex = index;
    }
  }

  const statement = "import '@gatepoint/sdk/fetch-auto';";

  if (lastImportIndex === -1) {
    return { changed: true, updated: `${statement}\n${content}` };
  }

  const before = lines.slice(0, lastImportIndex + 1);
  const after = lines.slice(lastImportIndex + 1);
  const updated = `${before.join('\n')}\n${statement}\n${after.join('\n')}`;

  return { changed: true, updated };
}
