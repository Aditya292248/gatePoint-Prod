// The shape every connector action has. The gateway lists actions as MCP tools, validates the agent's
// arguments with `args`, computes policy facts with `derive`, evaluates policy, and only then calls
// `execute`. Nothing here touches a database, a token vault or HTTP routes.
import type { GridConditionField, GridFieldKind } from "@gatepoint/policy";
import type { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";

// Every action maps onto one of five verbs, so the rule grid can show one column per verb.
export const VERBS = ["read", "create", "update", "send", "delete"] as const;
export type Verb = (typeof VERBS)[number];

export const RISK_TIERS = ["READ", "WRITE", "DESTRUCTIVE"] as const;
export type RiskTier = (typeof RISK_TIERS)[number];

// MCP tool annotations, so clients show the right confirmation UI.
export interface ActionAnnotations {
  readOnlyHint: boolean;
  destructiveHint: boolean;
}

// Facts the gateway computes from validated arguments. Policies key on these (as `$.derived.*`),
// never on anything the agent sends about itself.
export type FactValue = string | number | boolean | string[];
export type DerivedFacts = Record<string, FactValue>;

// A fact `derive` computes, as the permission grid's condition builder offers it.
export interface FactDeclaration {
  kind: GridFieldKind;
  // How it reads in a sentence, e.g. "Any recipient is outside my organization".
  label: string;
  // For a boolean fact: how it reads when false.
  falseLabel?: string;
}

// Upstream state an action's `lookup` read before `derive` (a repository's real default branch, for
// example). Opaque here; the action that returns it validates it in `derive`.
export type UpstreamFacts = Readonly<Record<string, unknown>>;

// What `derive` may read: the validated arguments, tenant settings, and what `lookup` returned. derive
// itself makes no upstream calls.
export interface DeriveContext {
  // Domains the tenant has verified as its own. A recipient outside them is external.
  tenantVerifiedDomains: readonly string[];
  // Set only for an action with a `lookup`, to what it returned.
  upstream?: UpstreamFacts;
}

// What `execute` gets: the derive context plus an upstream client for this connector.
export interface ActionContext<TClient> extends DeriveContext {
  client: TClient;
}

export interface ActionDefinition<
  TArgs extends z.ZodTypeAny = z.ZodTypeAny,
  TResult extends z.ZodTypeAny = z.ZodTypeAny,
  TClient = unknown,
> {
  // "<connectorId>.<action>", e.g. "gmail.forward".
  id: string;
  connectorId: string;
  verb: Verb;
  riskTier: RiskTier;
  title: string;
  // Written for the model: what the tool does and when it may need approval.
  description: string;
  annotations: ActionAnnotations;
  args: TArgs;
  result: TResult;
  // Upstream OAuth scopes (or GitHub App permissions) the action needs.
  scopes: readonly string[];
  // Optional: reads upstream state that a fact depends on but the agent must not be trusted to state
  // (the repository's default branch, say), through the same client `execute` gets. deriveFacts runs it
  // and passes its result to `derive` as ctx.upstream. An action whose facts need it throws in derive
  // when ctx.upstream is missing, so a caller that skips lookup fails closed.
  lookup?(ctx: ActionContext<TClient>, args: z.output<TArgs>): Promise<UpstreamFacts>;
  derive(args: z.output<TArgs>, ctx: DeriveContext): DerivedFacts;
  // Every fact `derive` returns, by name. The grid offers each one as a condition field.
  facts: Readonly<Record<string, FactDeclaration>>;
  // The top-level arguments worth a condition, by name, with their label ("Subject"). Their kind
  // comes from the args JSON Schema (string -> text, number -> number, boolean -> boolean).
  conditionArgs: Readonly<Record<string, string>>;
  execute(ctx: ActionContext<TClient>, args: z.output<TArgs>): Promise<z.input<TResult>>;
}

// Any action of a connector whose client type is TClient. `any` keeps the args and result schemas
// open so actions with different schemas fit in one list; each action is still typed where defined.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyActionDefinition<TClient = any> = ActionDefinition<any, any, TClient>;

// How a person connects an account for a connector from the dashboard: which provider signs
// them in, and the gateway route that starts it (a browser navigation that returns to the web app
// with ?connected=<connector id> or ?error=<code>&connector=<connector id>). A connector without one
// is listed in the dashboard but cannot be connected there yet.
export const CONNECT_PROVIDERS = ["google", "github", "microsoft"] as const;
export type ConnectProvider = (typeof CONNECT_PROVIDERS)[number];

export interface ConnectorConnect {
  provider: ConnectProvider;
  // Gateway path, e.g. "/v1/connections/google/start"; the dashboard adds ?return_to=<path>.
  path: string;
}

export interface ConnectorManifest<TClient = unknown> {
  id: string;
  name: string;
  actions: readonly AnyActionDefinition<TClient>[];
  // What the dashboard shows for this connector, so a new connector needs no web UI change.
  // One sentence: what connecting an account lets agents do.
  description?: string;
  // The permission grid's column name for each verb this connector has, e.g. { read: "Read email" }.
  // A verb without one shows its generic name ("Read").
  verbLabels?: Partial<Record<Verb, string>>;
  connect?: ConnectorConnect;
}

// Keeps the literal types of an action's schemas while checking it against ActionDefinition.
export function defineAction<TArgs extends z.ZodTypeAny, TResult extends z.ZodTypeAny, TClient>(
  action: ActionDefinition<TArgs, TResult, TClient>,
): ActionDefinition<TArgs, TResult, TClient> {
  if (!action.id.startsWith(`${action.connectorId}.`)) {
    throw new Error(`Action id ${action.id} must start with "${action.connectorId}."`);
  }
  return action;
}

export type JsonSchema = Record<string, unknown>;

// JSON Schema (draft-07, no $refs) for a zod schema. Used for the MCP `inputSchema` and the grid's
// condition builder.
export function toJsonSchema(schema: z.ZodTypeAny): JsonSchema {
  // Called through a plain signature: zodToJsonSchema's generic overloads hit TypeScript's
  // instantiation depth limit on schemas this size.
  const convert = zodToJsonSchema as unknown as (schema: z.ZodTypeAny, options: object) => JsonSchema;
  const { $schema: _ignored, ...rest } = convert(schema, { target: "jsonSchema7", $refStrategy: "none" });
  return rest;
}

export function actionInputSchema(action: AnyActionDefinition): JsonSchema {
  return toJsonSchema(action.args);
}

export function actionOutputSchema(action: AnyActionDefinition): JsonSchema {
  return toJsonSchema(action.result);
}

function argKind(property: unknown): GridFieldKind | null {
  const type = (property as { type?: unknown } | undefined)?.type;
  if (type === "string") return "text";
  if (type === "number" || type === "integer") return "number";
  if (type === "boolean") return "boolean";
  return null;
}

// The fields a grid condition row may test on this action, in the order the builder lists them:
// derived facts first, then the arguments the action names in `conditionArgs`. Throws for an
// argument the schema does not have, or one whose type has no condition kind (a manifest bug).
export function conditionFields(action: AnyActionDefinition): GridConditionField[] {
  const properties = (actionInputSchema(action).properties as Record<string, unknown> | undefined) ?? {};
  const facts = Object.entries(action.facts).map(([name, fact]) => ({
    field: `derived.${name}`,
    kind: fact.kind,
    label: fact.label,
    ...(fact.falseLabel ? { falseLabel: fact.falseLabel } : {}),
  }));
  const args = Object.entries(action.conditionArgs).map(([name, label]) => {
    const kind = argKind(properties[name]);
    if (!kind) throw new Error(`${action.id}: argument ${name} cannot be a condition field`);
    return { field: `args.${name}`, kind, label };
  });
  return [...facts, ...args];
}

// MCP tool names allow [A-Za-z0-9_-], so "gmail.forward" is listed as "gmail_forward".
export function mcpToolName(action: Pick<AnyActionDefinition, "id">): string {
  return action.id.replace(/[^A-Za-z0-9_-]/g, "_");
}

export function findAction<TClient>(
  manifest: ConnectorManifest<TClient>,
  id: string,
): AnyActionDefinition<TClient> | undefined {
  return manifest.actions.find((action) => action.id === id);
}

// The facts policy sees for validated arguments: runs the action's `lookup`, if it has one, then
// `derive`. Callers holding an upstream client use this rather than calling derive directly.
export async function deriveFacts<TClient>(
  action: AnyActionDefinition<TClient>,
  args: unknown,
  ctx: ActionContext<TClient>,
): Promise<DerivedFacts> {
  const deriveCtx: DeriveContext = { tenantVerifiedDomains: ctx.tenantVerifiedDomains };
  if (action.lookup) deriveCtx.upstream = await action.lookup(ctx, args);
  return action.derive(args, deriveCtx);
}

// Validates raw arguments, derives facts and executes, with no policy step in between. The gateway's
// executeAction adds policy evaluation between derive and execute; tests and the fake use this.
export async function runAction<TClient>(
  action: AnyActionDefinition<TClient>,
  ctx: ActionContext<TClient>,
  rawArgs: unknown,
): Promise<{ facts: DerivedFacts; result: unknown }> {
  const args = action.args.parse(rawArgs);
  const facts = await deriveFacts(action, args, ctx);
  const result = action.result.parse(await action.execute(ctx, args));
  return { facts, result };
}
