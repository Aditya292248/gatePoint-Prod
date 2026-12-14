// Public API of @gatepoint/connectors. Connector manifests in code are the source of truth for the
// actions the gateway exposes; nothing here touches the database, the token vault or HTTP routes.
// A connector folder is one `export *` line below; listing its manifest in CONNECTORS (connectors.ts)
// wires it into the gateway.
export * from "./types.js";
export * from "./scopes.js";
export * from "./defaults.js";
export * from "./wording.js";
export * from "./connectors.js";
export * from "./gmail/index.js";
export * from "./github/index.js";
export * from "./calendar/index.js";
export * from "./slack/index.js";
export * from "./jira/index.js";
export * from "./dropbox/index.js";
export * from "./hubspot/index.js";
export * from "./drive/index.js";
export * from "./sheets/index.js";
export * from "./outlook-mail/index.js";
export * from "./outlook-calendar/index.js";
export * from "./notion/index.js";
export * from "./linear/index.js";
export * from "./supabase/index.js";
