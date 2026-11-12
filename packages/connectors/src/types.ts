// The shape every connector action has. The gateway lists actions as MCP tools, validates the agent's
// arguments with `args`, computes policy facts with `derive`, evaluates policy, and only then calls
// `execute`. Nothing here touches a database, a token vault or HTTP routes.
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

// What `derive` may read: the validated arguments plus tenant settings. No upstream calls.
export interface DeriveContext {
  // Domains the tenant has verified as its own. A recipient outside them is external.
  tenantVerifiedDomains: readonly string[];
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
  // Upstream OAuth scopes the action needs.
  scopes: readonly string[];
  derive(args: z.output<TArgs>, ctx: DeriveContext): DerivedFacts;
  execute(ctx: ActionContext<TClient>, args: z.output<TArgs>): Promise<z.input<TResult>>;
}

// Any action of a connector whose client type is TClient. `any` keeps the args and result schemas
// open so actions with different schemas fit in one list; each action is still typed where defined.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyActionDefinition<TClient = any> = ActionDefinition<any, any, TClient>;

export interface ConnectorManifest<TClient = unknown> {
  id: string;
  name: string;
  actions: readonly AnyActionDefinition<TClient>[];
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

// Validates raw arguments, derives facts and executes, with no policy step in between. The gateway's
// executeAction adds policy evaluation between derive and execute; tests and the fake use this.
export async function runAction<TClient>(
  action: AnyActionDefinition<TClient>,
  ctx: ActionContext<TClient>,
  rawArgs: unknown,
): Promise<{ facts: DerivedFacts; result: unknown }> {
  const args = action.args.parse(rawArgs);
  const facts = action.derive(args, { tenantVerifiedDomains: ctx.tenantVerifiedDomains });
  const result = action.result.parse(await action.execute(ctx, args));
  return { facts, result };
}
