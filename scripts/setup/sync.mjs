// Copies the agent setup guide to the web UI, which serves it at /setup.md.
// guide.test.mjs fails in CI when the two copies differ.
import { copyFileSync } from "node:fs";
import { GUIDE, SERVED_GUIDE } from "./paths.mjs";

copyFileSync(GUIDE, SERVED_GUIDE);
console.log("Copied docs/setup/AGENT_SETUP.md to web-ui/public/setup.md");
