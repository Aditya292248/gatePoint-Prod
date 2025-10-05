import { promises as fs } from "fs";
import path from "path";

export type PolicyDocument = {
  identifier: string;
  name?: string;
  description?: string;
  file: string;
  payload: unknown;
};

type CachedPolicies = {
  expiresAt: number;
  documents: PolicyDocument[];
};

let cachedPolicies: CachedPolicies | null = null;

const CACHE_TTL_MS = 60_000;

export async function loadPolicyDocuments(): Promise<PolicyDocument[]> {
  const now = Date.now();
  if (cachedPolicies && cachedPolicies.expiresAt > now) {
    return cachedPolicies.documents;
  }

  const policyDir = path.resolve(process.cwd(), "policies");
  let documents: PolicyDocument[] = [];

  try {
    const entries = await fs.readdir(policyDir, { withFileTypes: true });
    const jsonFiles = entries.filter((entry) => entry.isFile() && entry.name.endsWith(".json"));

    documents = await Promise.all(
      jsonFiles.map(async (entry) => {
        const absolutePath = path.join(policyDir, entry.name);
        try {
          const contents = await fs.readFile(absolutePath, "utf8");
          const payload = JSON.parse(contents) as Record<string, unknown>;
          const identifier =
            (typeof payload?.policyIdentifier === "string" && payload.policyIdentifier.length > 0
              ? payload.policyIdentifier
              : typeof payload?.identifier === "string" && payload.identifier.length > 0
              ? payload.identifier
              : path.basename(entry.name, ".json"));

          return {
            identifier,
            name: typeof payload?.name === "string" ? payload.name : undefined,
            description: typeof payload?.description === "string" ? payload.description : undefined,
            file: entry.name,
            payload,
          } satisfies PolicyDocument;
        } catch (error) {
          console.error(`Failed to parse policy file ${absolutePath}`, error);
          return {
            identifier: path.basename(entry.name, ".json"),
            file: entry.name,
            payload: null,
          } satisfies PolicyDocument;
        }
      })
    );
  } catch (error) {
    const err = error as NodeJS.ErrnoException;
    if (err.code !== "ENOENT") {
      console.error("Failed to load policy documents", error);
    }
    documents = [];
  }

  cachedPolicies = {
    expiresAt: now + CACHE_TTL_MS,
    documents,
  };

  return documents;
}
