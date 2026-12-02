// The Gmail manifest as the gateway and the rule grid will read it.
import { GRID_KIND_OPERATORS, GRID_LIST_OPERATORS } from "@gatepoint/policy";
import { describe, expect, it } from "vitest";

import { GITHUB_PERMISSIONS } from "./github/client.js";
import { FakeGitHubClient } from "./github/fake.js";
import { githubConnector } from "./github/manifest.js";
import { demoRepos } from "./github/seed.js";
import { GMAIL_SCOPES } from "./gmail/client.js";
import { gmailConnector } from "./gmail/manifest.js";
import {
  actionInputSchema,
  actionOutputSchema,
  CONNECT_PROVIDERS,
  conditionFields,
  defineAction,
  deriveFacts,
  findAction,
  mcpToolName,
  RISK_TIERS,
  VERBS,
} from "./types.js";

describe("gmail manifest", () => {
  it("lists the four release-1 actions with their verbs and tiers", () => {
    expect(gmailConnector.actions.map((a) => [a.id, a.verb, a.riskTier])).toEqual([
      ["gmail.search_messages", "read", "READ"],
      ["gmail.get_message", "read", "READ"],
      ["gmail.create_draft", "create", "WRITE"],
      ["gmail.forward", "send", "WRITE"],
    ]);
  });

  it("asks for the documented Google scopes", () => {
    const scopes = Object.fromEntries(gmailConnector.actions.map((a) => [a.id, [...a.scopes].sort()]));
    expect(scopes).toEqual({
      "gmail.search_messages": [GMAIL_SCOPES.readonly],
      "gmail.get_message": [GMAIL_SCOPES.readonly],
      "gmail.create_draft": [GMAIL_SCOPES.compose],
      "gmail.forward": [GMAIL_SCOPES.readonly, GMAIL_SCOPES.send].sort(),
    });
  });

  it.each(gmailConnector.actions.map((a) => [a.id, a] as const))("%s is well formed", (_id, action) => {
    expect(action.connectorId).toBe("gmail");
    expect(action.id.startsWith("gmail.")).toBe(true);
    expect(VERBS).toContain(action.verb);
    expect(RISK_TIERS).toContain(action.riskTier);
    expect(action.title).not.toBe("");
    expect(action.description.length).toBeGreaterThan(20);
    expect(action.annotations.readOnlyHint).toBe(action.verb === "read");
    expect(action.annotations.destructiveHint).toBe(false);
    expect(mcpToolName(action)).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
  });

  it("only the forward description mentions approval for external recipients", () => {
    expect(findAction(gmailConnector, "gmail.forward")?.description).toBe(
      "Forward an email, with its attachments, to new recipients. May need your approval for external recipients.",
    );
    expect(mcpToolName({ id: "gmail.forward" })).toBe("gmail_forward");
    expect(findAction(gmailConnector, "gmail.nope")).toBeUndefined();
  });
});

describe("JSON Schema export", () => {
  it.each(gmailConnector.actions.map((a) => [a.id, a] as const))(
    "%s exports input and output schemas",
    (_id, action) => {
      const input = actionInputSchema(action);
      expect(input).toMatchObject({ type: "object", additionalProperties: false });
      expect(input).not.toHaveProperty("$schema");
      expect(JSON.stringify(input)).not.toContain("$ref");
      expect(Object.keys(input.properties as object).length).toBeGreaterThan(0);
      expect(actionOutputSchema(action)).toMatchObject({ type: "object" });
    },
  );

  it("marks required fields and defaults the way an MCP client needs them", () => {
    const forward = actionInputSchema(findAction(gmailConnector, "gmail.forward")!);
    expect(forward.required).toEqual(["messageId", "to"]);
    expect(forward.properties).toMatchObject({
      to: { type: "array", minItems: 1, maxItems: 100, items: { type: "string", maxLength: 320 } },
      cc: { type: "array", default: [] },
      note: { type: "string", maxLength: 10000 },
    });

    const search = actionInputSchema(findAction(gmailConnector, "gmail.search_messages")!);
    expect(search.required).toBeUndefined();
    expect(search.properties).toMatchObject({
      maxResults: { type: "integer", minimum: 1, maximum: 50, default: 10 },
    });
  });
});

// Arguments that make every action's derive run (recipients, attachments).
const SAMPLE_ARGS: Record<string, unknown> = {
  "gmail.search_messages": {},
  "gmail.get_message": { messageId: "m1" },
  "gmail.create_draft": {
    to: ["a@acme.com"],
    subject: "Hi",
    body: "",
    attachments: [{ filename: "a.txt", mimeType: "text/plain", contentBase64: "aGk=" }],
  },
  "gmail.forward": { messageId: "m1", to: ["a@acme.com"] },
};

describe("condition fields", () => {
  it.each(gmailConnector.actions.map((a) => [a.id, a] as const))(
    "%s declares exactly the facts derive returns",
    (id, action) => {
      const facts = action.derive(action.args.parse(SAMPLE_ARGS[id]), { tenantVerifiedDomains: ["acme.com"] });
      expect(Object.keys(facts).sort()).toEqual(Object.keys(action.facts).sort());
      for (const [name, fact] of Object.entries(action.facts)) {
        const value = facts[name];
        const expected = { boolean: "boolean", number: "number", text: "string", domains: "object" }[fact.kind];
        expect(typeof value, `${id} derived.${name}`).toBe(expected);
      }
      // Every field the builder offers resolves to a kind (conditionFields throws otherwise).
      expect(() => conditionFields(action)).not.toThrow();
    },
  );

  it("lists gmail.forward's fields: derived facts first, then the note", () => {
    expect(conditionFields(findAction(gmailConnector, "gmail.forward")!)).toEqual([
      {
        field: "derived.external_recipients",
        kind: "boolean",
        label: "Any recipient is outside my organization",
        falseLabel: "Every recipient is in my organization",
      },
      { field: "derived.recipient_domains", kind: "domains", label: "Recipient domains" },
      { field: "derived.recipient_count", kind: "number", label: "Number of recipients" },
      { field: "args.note", kind: "text", label: "Note" },
    ]);
  });

  it("refuses an argument the schema does not have or cannot compare", () => {
    const draft = findAction(gmailConnector, "gmail.create_draft")!;
    expect(() => conditionFields({ ...draft, conditionArgs: { amount: "Amount" } })).toThrow(/amount/);
    expect(() => conditionFields({ ...draft, conditionArgs: { attachments: "Files" } })).toThrow(/attachments/);
  });
});

describe("defineAction", () => {
  it("rejects an id outside its connector", () => {
    const gmailForward = findAction(gmailConnector, "gmail.forward")!;
    expect(() => defineAction({ ...gmailForward, connectorId: "slack" })).toThrow(/must start with "slack\."/);
  });
});

describe("connector manifests describe themselves for the dashboard", () => {
  it.each([gmailConnector, githubConnector])(
    "$id names only verbs it has, and connects through a gateway path",
    (manifest) => {
      const verbs = new Set(manifest.actions.map((action) => action.verb));
      for (const verb of Object.keys(manifest.verbLabels ?? {})) expect(verbs).toContain(verb);
      if (manifest.connect) expect(manifest.connect.path).toMatch(/^\/v1\//);
      expect(manifest.description?.length ?? 1).toBeGreaterThan(0);
    },
  );
});

describe("github manifest", () => {
  it("lists the eight actions with their verbs and tiers", () => {
    expect(githubConnector.actions.map((a) => [a.id, a.verb, a.riskTier])).toEqual([
      ["github.list_repos", "read", "READ"],
      ["github.get_file", "read", "READ"],
      ["github.search_issues", "read", "READ"],
      ["github.create_issue", "create", "WRITE"],
      ["github.comment_issue", "create", "WRITE"],
      ["github.create_pull_request", "create", "WRITE"],
      ["github.commit_file", "send", "WRITE"],
      ["github.delete_branch", "delete", "DESTRUCTIVE"],
    ]);
  });

  it("asks for the GitHub App permissions each action needs", () => {
    const { metadataRead, contentsRead, contentsWrite, issuesRead, issuesWrite, pullRequestsWrite } =
      GITHUB_PERMISSIONS;
    const permissions = Object.fromEntries(githubConnector.actions.map((a) => [a.id, [...a.scopes].sort()]));
    expect(permissions).toEqual({
      "github.list_repos": [metadataRead],
      "github.get_file": [contentsRead, metadataRead],
      "github.search_issues": [issuesRead, metadataRead],
      "github.create_issue": [issuesWrite, metadataRead],
      "github.comment_issue": [issuesWrite, metadataRead],
      "github.create_pull_request": [metadataRead, pullRequestsWrite],
      "github.commit_file": [contentsWrite, metadataRead],
      "github.delete_branch": [contentsWrite, metadataRead],
    });
    for (const scope of Object.values(permissions).flat()) expect(scope).toMatch(/^[a-z_]+:(read|write)$/);
  });

  it.each(githubConnector.actions.map((a) => [a.id, a] as const))("%s is well formed", (_id, action) => {
    expect(action.connectorId).toBe("github");
    expect(action.id.startsWith("github.")).toBe(true);
    expect(action.title).not.toBe("");
    expect(action.description.length).toBeGreaterThan(20);
    expect(action.annotations.readOnlyHint).toBe(action.verb === "read");
    expect(action.annotations.destructiveHint).toBe(action.riskTier === "DESTRUCTIVE");
    expect(mcpToolName(action)).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    // Every action that names a repository and has facts reads the repository from GitHub first.
    if (Object.keys(action.facts).length > 0) expect(action.lookup).toBeTypeOf("function");
  });

  it("connects through the github provider", () => {
    expect(CONNECT_PROVIDERS).toContain("github");
    expect(githubConnector.connect).toEqual({ provider: "github", path: "/v1/connections/github/start" });
  });

  it("MCP tool names are unique across connectors", () => {
    const names = [...gmailConnector.actions, ...githubConnector.actions].map(mcpToolName);
    expect(new Set(names).size).toBe(names.length);
  });

  it.each(githubConnector.actions.map((a) => [a.id, a] as const))(
    "%s exports strict input and output schemas",
    (_id, action) => {
      const input = actionInputSchema(action);
      expect(input).toMatchObject({ type: "object", additionalProperties: false });
      expect(JSON.stringify(input)).not.toContain("$ref");
      expect(actionOutputSchema(action)).toMatchObject({ type: "object" });
    },
  );

  it("commit_file's branch is optional and described as the default branch when omitted", () => {
    const input = actionInputSchema(findAction(githubConnector, "github.commit_file")!);
    expect(input.required).toEqual(["repo", "path", "content", "message"]);
    expect(input.properties).toMatchObject({
      branch: { type: "string", description: "Branch to commit to. Omit for the default branch." },
    });
  });
});

const GITHUB_SAMPLE_ARGS: Record<string, unknown> = {
  "github.list_repos": {},
  "github.get_file": { repo: "acme/web", path: "README.md" },
  "github.search_issues": {},
  "github.create_issue": { repo: "acme/web", title: "Hi" },
  "github.comment_issue": { repo: "acme/web", issueNumber: 42, body: "Hi" },
  "github.create_pull_request": { repo: "acme/web", title: "Hi", head: "release" },
  "github.commit_file": { repo: "acme/web", path: "a.md", content: "", message: "m" },
  "github.delete_branch": { repo: "acme/web", branch: "release" },
};

describe("github condition fields", () => {
  it.each(githubConnector.actions.map((a) => [a.id, a] as const))(
    "%s declares exactly the facts derive returns",
    async (id, action) => {
      const client = new FakeGitHubClient({ repos: demoRepos() });
      const facts = await deriveFacts(action, action.args.parse(GITHUB_SAMPLE_ARGS[id]), {
        client,
        tenantVerifiedDomains: [],
      });
      expect(Object.keys(facts).sort()).toEqual(Object.keys(action.facts).sort());
      for (const [name, fact] of Object.entries(action.facts)) {
        const expected = { boolean: "boolean", number: "number", text: "string", domains: "object" }[fact.kind];
        expect(typeof facts[name], `${id} derived.${name}`).toBe(expected);
      }
      expect(() => conditionFields(action)).not.toThrow();
    },
  );

  it("lists github.commit_file's fields: derived facts first, then path and message", () => {
    expect(conditionFields(findAction(githubConnector, "github.commit_file")!).map((f) => [f.field, f.kind])).toEqual([
      ["derived.repo", "text"],
      ["derived.repo_visibility", "text"],
      ["derived.target_branch", "text"],
      ["derived.is_default_branch", "boolean"],
      ["derived.touches_workflows", "boolean"],
      ["args.path", "text"],
      ["args.message", "text"],
    ]);
  });
});

describe("condition presets", () => {
  const actions = [...gmailConnector.actions, ...githubConnector.actions];
  const withPresets = actions.flatMap((action) =>
    (action.presets ?? []).map((preset) => [action.id, preset.id, action, preset] as const),
  );

  it.each(withPresets)("%s preset %s fits one of the action's fields", (_id, _preset, action, preset) => {
    const field = conditionFields(action).find((candidate) => candidate.field === preset.field);
    expect(field).toBeDefined();
    expect(GRID_KIND_OPERATORS[field!.kind] as readonly string[]).toContain(preset.operator);
    // A list preset takes the admin's entries; any other preset has a fixed value of the field's kind.
    if (GRID_LIST_OPERATORS.has(preset.operator)) {
      expect(preset.value).toBeUndefined();
      expect(preset.entryLabel).toBeTruthy();
      expect(Object.values(preset.sentences).every((sentence) => sentence.includes("{values}"))).toBe(true);
    } else {
      expect(field!.kind).toBe("boolean");
      expect(typeof preset.value).toBe("boolean");
    }
  });

  it("gives each preset a unique id within its action", () => {
    for (const action of actions) {
      const ids = (action.presets ?? []).map((preset) => preset.id);
      expect(new Set(ids).size).toBe(ids.length);
    }
  });
});
