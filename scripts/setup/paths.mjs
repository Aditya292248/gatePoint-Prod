import path from "node:path";
import { fileURLToPath } from "node:url";

/** The repository root. */
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
/** The guide's source. */
export const GUIDE = path.join(ROOT, "docs/setup/AGENT_SETUP.md");
/** The copy the web UI serves at /setup.md. */
export const SERVED_GUIDE = path.join(ROOT, "web-ui/public/setup.md");
