// The shape every connector action has. The gateway lists actions as MCP tools, validates the agent's
// arguments with `args`, computes policy facts with `derive`, evaluates policy, and only then calls
// `execute`. Nothing here touches a database, a token vault or HTTP routes.
import {
  GRID_LIST_OPERATORS,
  gridConditionFormatProblem,
  gridConditionKindProblem,
  gridConditionSchema,
  normalizeRepositoryName,
  type GridCondition,
  type GridConditionField,
  type GridConditionOperator,
  type GridEffect,
  type GridFieldKind,
  type GridValueFormat,
} from "@gatepoint/policy";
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
  // For a text fact derived in a canonical form (a lowercased owner/name): conditions on it must
  // use that form, and the gateway refuses any other spelling.
  format?: GridValueFormat;
  // Why a rule on this fact asks the reviewer, completing "Your rule asks you before it can forward
  // an email ...": "when it is addressed to someone outside your workspace".
  askReason?: string;
  // For a number fact that changes as time passes with nothing else changing ("Hours until it
  // starts", in whole hours, goes down by one every hour): the length of one step, in ms. When an
  // approved call is checked again before it runs, the gateway accepts exactly the drift the time
  // since the request explains (factDriftExplained); any other difference is a real change upstream
  // and needs a fresh approval (facts_changed). Without it, any difference does.
  countsDownEveryMs?: number;
  // For a text fact that is "" when the call is not narrowed to one value (a search of every
  // project): such a call can reach any value, so a Block or Ask rule naming values of the fact also
  // applies to it, and an Allow rule never does (see compileGridCell in the gateway).
  emptyMeansAll?: true;
  // Another fact of the same action, of the same kind and format, that a rule on this one must hold
  // for too: a move's source folder and the folder it moves into. A Block or Ask rule applies when
  // either matches, an Allow rule only when both do.
  alsoChecks?: string;
}

// Clock difference between the request and the check that factDriftExplained tolerates.
export const FACT_DRIFT_SKEW_MS = 60_000;

// Whether a counting-down fact went from `approved` to `current` in `elapsedMs` by time alone. With
// whole steps rounded down, after d steps (fractional) the value is between approved - ceil(d) and
// approved - floor(d); FACT_DRIFT_SKEW_MS widens d either way for the two clocks.
export function factDriftExplained(
  declaration: Pick<FactDeclaration, "countsDownEveryMs">,
  approved: FactValue | undefined,
  current: FactValue | undefined,
  elapsedMs: number,
): boolean {
  const step = declaration.countsDownEveryMs;
  if (!step || step <= 0 || typeof approved !== "number" || typeof current !== "number") return false;
  const most = (Math.max(0, elapsedMs) + FACT_DRIFT_SKEW_MS) / step;
  const least = Math.max(0, elapsedMs - FACT_DRIFT_SKEW_MS) / step;
  return current >= approved - Math.ceil(most) && current <= approved - Math.floor(least);
}

// A condition row the builder offers by name ("Only these repos"), on top of the generic field,
// operator and value controls. Choosing one adds an ordinary row, so it is saved, validated and
// compiled like any other; a saved row that matches a preset reads as the preset's sentence.
export interface ConditionPreset {
  // Stable within the action, e.g. "only_repos".
  id: string;
  // The builder's button, e.g. "Only these repos".
  label: string;
  // One line under the button.
  description: string;
  // One of the action's condition fields, e.g. "derived.repo".
  field: string;
  operator: GridConditionOperator;
  // The fixed value of a preset on a boolean fact. Omitted for a list operator: the admin enters it.
  value?: boolean;
  // The effect the row starts with; the admin may change it.
  effect: GridEffect;
  // For a list preset: what each entry is, e.g. "Repositories (owner/name)".
  entryLabel?: string;
  // The row as one plain sentence per effect, said of the agent. "{values}" stands for a list
  // preset's entries ("acme/web or acme/docs").
  sentences: Readonly<Record<GridEffect, string>>;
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

// The concrete thing a call acts on, as the facts policy decided with describe it: for a GitHub commit,
// the repository and branch, with an omitted branch already resolved to the default branch `lookup` read.
// Values are display-safe strings, so the gateway can record them for reviewers.
export type ActionTarget = Readonly<Record<string, string>>;

// What `execute` gets: the derive context plus an upstream client for this connector.
export interface ActionContext<TClient> extends DeriveContext {
  client: TClient;
  // Set for an action with a `target`, to the one resolved when policy decided (derivePolicyInputs).
  // execute writes there and resolves nothing again, so what runs is what policy decided on.
  target?: ActionTarget;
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
  // Optional, for an action whose args can leave part of its target to upstream state (a branch that
  // defaults to the repository's default branch): the concrete target, from the same args and
  // ctx.upstream `derive` saw. execute then gets it as ctx.target and must throw when it is missing.
  target?(args: z.output<TArgs>, ctx: DeriveContext): ActionTarget;
  // Every fact `derive` returns, by name. The grid offers each one as a condition field.
  facts: Readonly<Record<string, FactDeclaration>>;
  // The top-level arguments worth a condition, by name, with their label ("Subject"). Their kind
  // comes from the args JSON Schema (string -> text, number -> number, boolean -> boolean).
  conditionArgs: Readonly<Record<string, string>>;
  // Named condition rows for this action's fields, in the order the builder lists them.
  presets?: readonly ConditionPreset[];
  // Arguments that run against the connector's fake (manifest.fake), for the shared conformance
  // suite (conformance.test.ts) and the docs. Required for every exported connector.
  example?: z.input<TArgs>;
  // How the dashboard words this action (approvals, activity, rule preview). Every field has a
  // default built from the title, so a connector without wording still reads sensibly.
  wording?: ActionWording;
  // The All agents cell every workspace starts with, for an action whose risk depends on its facts
  // (a SQL query is a read or a DROP TABLE): its effect and condition rows, saved like any rows an
  // admin adds, so they can be changed on the Permissions page. Without it the cell is the risk
  // tier's effect with no rows (defaultEffectFor). The conformance suite checks the rows fit the
  // action's fields.
  defaultCell?: DefaultGridCell;
  execute(ctx: ActionContext<TClient>, args: z.output<TArgs>): Promise<z.input<TResult>>;
}

export interface DefaultGridCell {
  effect: GridEffect;
  conditions: readonly GridCondition[];
}

// How the dashboard words one action. Everything an agent sent is untrusted: pass each argument
// through displayText (wording.ts) before it goes into a sentence.
export interface ActionWording {
  // "<agent> asked to <phrase>" on the Activity page: "forward an email". Default: the title with a
  // lowercase first letter.
  phrase?: string;
  // The action's short name in other Activity lines ("Gmail forward ran in 212 ms"). Default: the title.
  noun?: string;
  // An argument the Activity line quotes after the phrase (create_draft's subject). Default: none.
  quotedArg?: string;
  // The reviewer's one sentence about a held call, from its validated args and the target policy
  // decided on (null when none was recorded). Default: the title.
  summary?(args: Readonly<Record<string, unknown>>, target: ActionTarget | null): string;
  // The rule preview's line, from the derived facts alone (a preview never shows args). Default: the title.
  preview?(derived: DerivedFacts): string;
  // Warnings the reviewer sees beside the sentence, from the derived facts ("External recipient").
  flags?(derived: DerivedFacts): readonly ApprovalFlag[];
}

// A warning on a held call. `code` is stable for the web app ("external_recipient"); `label` is shown.
export interface ApprovalFlag {
  code: string;
  label: string;
}

// Any action of a connector whose client type is TClient. `any` keeps the args and result schemas
// open so actions with different schemas fit in one list; each action is still typed where defined.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyActionDefinition<TClient = any> = ActionDefinition<any, any, TClient>;

// How a person connects an account for a connector from the dashboard: which provider signs
// them in, and the gateway route that starts it (a browser navigation that returns to the web app
// with ?connected=<connector id> or ?error=<code>&connector=<connector id>). A connector without one
// is listed in the dashboard but cannot be connected there yet.
export const CONNECT_PROVIDERS = [
  "google",
  "github",
  "microsoft",
  "notion",
  "linear",
  "slack",
  "atlassian",
  "dropbox",
  "hubspot",
  "supabase",
] as const;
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
  // The dashboard icon, by name (CONNECTOR_ICONS). Default "plug".
  icon?: ConnectorIcon;
  // "beta": the connector is listed and runs, but has not been tested against the real service yet;
  // the dashboard marks it. Omitted for a connector that has been.
  status?: ConnectorStatus;
  // What the tools return that other people wrote, for the MCP instructions' untrusted-content line
  // ("emails", "event descriptions").
  untrustedContent?: string;
  // A fresh in-process stand-in seeded with demo data: CONNECTOR_MODE=fake, tests, and the
  // conformance suite, which runs every action's `example` against it. Required for every exported
  // connector. `settings` as ConnectorClientOptions.settings, so the fake keeps the same limits.
  fake?(settings?: Readonly<Record<string, string | number>>): TClient;
  // The real upstream client, for a gateway that runs this connector without a hand-written adapter.
  client?: ConnectorClientKit<TClient>;
}

export const CONNECTOR_STATUSES = ["beta"] as const;
export type ConnectorStatus = (typeof CONNECTOR_STATUSES)[number];

// Icon names the dashboard knows. A connector picks one; an unknown name shows "plug".
export const CONNECTOR_ICONS = [
  "mail",
  "calendar",
  "hard-drive",
  "github",
  "file-text",
  "table",
  "list",
  "database",
  "plug",
] as const;
export type ConnectorIcon = (typeof CONNECTOR_ICONS)[number];

export interface ConnectorClientOptions {
  // A current access token for the connection, from the gateway's credential vault. forceRefresh:
  // the upstream refused the last one, so fetch a new one rather than the cached token.
  getAccessToken(options?: { forceRefresh?: boolean }): Promise<string>;
  // The connection's account id at the provider (Connection.externalAccountId), for a client that
  // must stay on what the connection was made for (Jira: its site).
  accountId?(): Promise<string>;
  // The gateway's settings for this connector's provider (an API address, result limits), by name,
  // from its configuration; a client keeps its own defaults for anything missing.
  settings?: Readonly<Record<string, string | number>>;
}

// What an error a connector's client threw means for the call. "unauthorized" is a 401: the gateway
// refreshes the token and retries the request once, then treats the connection as broken.
export type UpstreamErrorKind = "unauthorized" | "timeout" | "rate_limited" | "network" | "http";

export interface ConnectorClientKit<TClient> {
  // The client for one connection. The gateway gives it tokens; it never sees a refresh token.
  create(options: ConnectorClientOptions): TClient;
  // How to read an error the client threw; undefined when it is not one of the client's own.
  errorKind(error: unknown): UpstreamErrorKind | undefined;
}

// errorKind for a client whose errors are one class with `status` and `kind` (CalendarApiError, ...).
export function apiErrorKind(
  ErrorClass: abstract new (...args: never[]) => Error & { status: number; kind?: string },
): (error: unknown) => UpstreamErrorKind | undefined {
  return (error) => {
    if (!(error instanceof ErrorClass)) return undefined;
    if (error.status === 401) return "unauthorized";
    const kind = error.kind;
    return kind === "timeout" || kind === "rate_limited" || kind === "network" ? kind : "http";
  };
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

/** defineAction with the client fixed, so `lookup` and `execute` get a typed ctx.client. */
export function actionDefiner<TClient>() {
  return <TArgs extends z.ZodTypeAny, TResult extends z.ZodTypeAny>(
    action: ActionDefinition<TArgs, TResult, TClient>,
  ): ActionDefinition<TArgs, TResult, TClient> => defineAction(action);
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
    ...(fact.format ? { format: fact.format } : {}),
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

// What policy decides with, from one upstream read: the facts, and for an action with a `target`, the
// concrete target those facts describe.
export interface PolicyInputs {
  facts: DerivedFacts;
  target?: ActionTarget;
}

// Runs the action's `lookup`, if it has one, then `derive` and `target` on its result. Callers holding
// an upstream client use this rather than calling derive directly, and pass `target` on to execute.
export async function derivePolicyInputs<TClient>(
  action: AnyActionDefinition<TClient>,
  args: unknown,
  ctx: ActionContext<TClient>,
): Promise<PolicyInputs> {
  const deriveCtx: DeriveContext = { tenantVerifiedDomains: ctx.tenantVerifiedDomains };
  if (action.lookup) deriveCtx.upstream = await action.lookup(ctx, args);
  const facts = action.derive(args, deriveCtx);
  return action.target ? { facts, target: action.target(args, deriveCtx) } : { facts };
}

// The facts policy sees for validated arguments (derivePolicyInputs without the target).
export async function deriveFacts<TClient>(
  action: AnyActionDefinition<TClient>,
  args: unknown,
  ctx: ActionContext<TClient>,
): Promise<DerivedFacts> {
  return (await derivePolicyInputs(action, args, ctx)).facts;
}

// Validates raw arguments, derives facts and executes, with no policy step in between. The gateway's
// executeAction adds policy evaluation between derive and execute; tests and the fake use this.
export async function runAction<TClient>(
  action: AnyActionDefinition<TClient>,
  ctx: ActionContext<TClient>,
  rawArgs: unknown,
): Promise<{ facts: DerivedFacts; target?: ActionTarget; result: unknown }> {
  const args = action.args.parse(rawArgs);
  const { facts, target } = await derivePolicyInputs(action, args, ctx);
  const result = action.result.parse(await action.execute(target ? { ...ctx, target } : ctx, args));
  return target ? { facts, target, result } : { facts, result };
}

// ---- Condition presets ---------------------------------------------------------------------------

// Whether a saved row is the preset's: same field and operator, and for a boolean preset, the same
// value. The effect may differ (the sentence follows it); a list preset matches any entries.
export function presetMatches(preset: ConditionPreset, condition: GridCondition): boolean {
  if (condition.field !== preset.field || condition.operator !== preset.operator) return false;
  return preset.value === undefined ? Array.isArray(condition.value) : condition.value === preset.value;
}

// The action's preset a saved row matches, if any.
export function presetFor(action: AnyActionDefinition, condition: GridCondition): ConditionPreset | undefined {
  return action.presets?.find((preset) => presetMatches(preset, condition));
}

// "acme/web", "acme/web or acme/docs", "a, b or c".
export function joinOr(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} or ${items[items.length - 1]}`;
}

// A saved row of the preset as its plain sentence, e.g. "Can only use acme/web".
export function presetSentence(preset: ConditionPreset, condition: GridCondition): string {
  const values = Array.isArray(condition.value) ? condition.value.map(String) : [];
  return preset.sentences[condition.effect].replace("{values}", joinOr(values));
}

// Every row on an action that matches one of its presets, as plain sentences, without repeats.
export function presetSentences(action: AnyActionDefinition, conditions: readonly GridCondition[]): string[] {
  const sentences = new Set<string>();
  for (const condition of conditions) {
    const preset = presetFor(action, condition);
    if (preset) sentences.add(presetSentence(preset, condition));
  }
  return [...sentences];
}

export interface PresetInput {
  // For a list preset: the entries as typed. Entries of a formatted field are put in canonical form
  // ("Acme/Web/" -> "acme/web"); duplicates are dropped.
  values?: readonly string[];
  effect?: GridEffect;
}

export class PresetInputError extends Error {}

// The condition row a preset stands for, validated as the gateway validates a saved row (schema,
// field kind and value format). Throws PresetInputError for input it cannot use.
export function presetCondition(action: AnyActionDefinition, presetId: string, input: PresetInput = {}): GridCondition {
  const preset = action.presets?.find((candidate) => candidate.id === presetId);
  if (!preset) throw new PresetInputError(`${action.id} has no preset "${presetId}"`);
  const field = conditionFields(action).find((candidate) => candidate.field === preset.field);
  if (!field) throw new Error(`${action.id}: preset ${preset.id} tests ${preset.field}, which is not a field of it`);

  let value: GridCondition["value"];
  if (GRID_LIST_OPERATORS.has(preset.operator)) {
    const typed = (input.values ?? []).map((entry) => entry.trim()).filter((entry) => entry !== "");
    const entries = typed.map((entry) =>
      field.format === "repository"
        ? normalizeRepositoryName(entry)
        : field.format === "upper_case"
          ? entry.toUpperCase()
          : field.format === "lower_case"
            ? entry.toLowerCase()
            : entry,
    );
    value = [...new Set(entries)];
    if (value.length === 0) throw new PresetInputError(`${preset.label}: enter at least one entry`);
  } else {
    if (input.values?.length) throw new PresetInputError(`${preset.label} takes no entries`);
    value = preset.value;
  }

  const parsed = gridConditionSchema.safeParse({
    field: preset.field,
    operator: preset.operator,
    value,
    effect: input.effect ?? preset.effect,
  });
  if (!parsed.success) {
    throw new PresetInputError(`${preset.label}: ${parsed.error.issues.map((issue) => issue.message).join("; ")}`);
  }
  const problem =
    gridConditionKindProblem(parsed.data, field.kind) ??
    (field.format ? gridConditionFormatProblem(parsed.data, field.format) : null);
  if (problem) throw new PresetInputError(`${preset.label}: ${problem}`);
  return parsed.data;
}
