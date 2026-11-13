import js from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import prettier from "eslint-config-prettier/flat";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import globals from "globals";
import tseslint from "typescript-eslint";

// Options from the Vite preset, reused below when downgrading the rule to a warning.
const [, ...onlyExportComponentsOptions] = reactRefresh.configs.vite.rules["react-refresh/only-export-components"];

export default defineConfig(
  // `.claude/` holds local agent worktrees (full repo copies) and settings; never lint them.
  globalIgnores([
    "**/dist/",
    "**/node_modules/",
    "**/.turbo/",
    "**/coverage/",
    "gateway/prisma/migrations/",
    ".claude/",
  ]),

  js.configs.recommended,
  tseslint.configs.recommended,

  {
    name: "gatepoint/linter-options",
    linterOptions: { reportUnusedDisableDirectives: "error" },
    rules: {
      // Allow `let x; const f = () => x; x = ...;` (closure reads before the single assignment).
      "prefer-const": ["error", { ignoreReadBeforeAssign: true }],
    },
  },

  // Legacy code trips these often. They are warnings for now; tighten later.
  {
    name: "gatepoint/legacy-warnings",
    rules: {
      "@typescript-eslint/no-explicit-any": "warn",
      "@typescript-eslint/no-unused-vars": [
        "warn",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrorsIgnorePattern: "^_", ignoreRestSiblings: true },
      ],
      "no-useless-assignment": "warn",
      "preserve-caught-error": "warn",
    },
  },

  {
    name: "gatepoint/node",
    files: ["gateway/**", "packages/**", "partner-sdk/**", "create-gatepoint-app/**", "examples/**", "*.{js,mjs,cjs}"],
    languageOptions: { globals: globals.node },
  },

  // Helpers the agent setup guide runs (docs/setup/AGENT_SETUP.md).
  {
    name: "gatepoint/setup-scripts",
    files: ["scripts/**"],
    languageOptions: { globals: globals.node },
  },

  // The policy engine stays pure: no database, no HTTP framework, no gateway code.
  {
    name: "gatepoint/policy-boundary",
    files: ["packages/policy/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            { group: ["@prisma/*", "prisma"], message: "@gatepoint/policy must not touch the database." },
            { group: ["express", "express-*"], message: "@gatepoint/policy must not depend on the HTTP layer." },
            {
              group: ["@gatepoint/gateway", "**/gateway/**"],
              message: "@gatepoint/policy must not import gateway code.",
            },
          ],
        },
      ],
    },
  },

  // Connector definitions stay free of the database, the HTTP layer and gateway code; the gateway
  // supplies the upstream client and the vault-backed tokens.
  {
    name: "gatepoint/connectors-boundary",
    files: ["packages/connectors/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            { group: ["@prisma/*", "prisma"], message: "@gatepoint/connectors must not touch the database." },
            { group: ["express", "express-*"], message: "@gatepoint/connectors must not depend on the HTTP layer." },
            {
              group: ["@gatepoint/gateway", "**/gateway/**"],
              message: "@gatepoint/connectors must not import gateway code.",
            },
          ],
        },
      ],
    },
  },

  {
    name: "gatepoint/web-ui",
    files: ["web-ui/**/*.{js,jsx,ts,tsx}"],
    ignores: ["web-ui/*.config.js"],
    extends: [reactHooks.configs.flat.recommended, reactRefresh.configs.vite],
    languageOptions: { globals: globals.browser },
    rules: {
      // React Compiler rules from react-hooks v7; legacy components trip them. Tighten later.
      "react-hooks/set-state-in-effect": "warn",
      "react-hooks/immutability": "warn",
      // Context modules export their hook next to the provider.
      "react-refresh/only-export-components": ["warn", ...onlyExportComponentsOptions],
    },
  },
  {
    name: "gatepoint/web-ui-config",
    files: ["web-ui/*.config.js"],
    languageOptions: { globals: globals.node },
  },

  // Must stay last: turns off rules that conflict with Prettier.
  prettier,
);
