// How the page reads and writes the rules table. The gateway keeps one rule per agent and action; a
// cell on this page is one tool and verb, so it stands for every action of that verb (Gmail "Read" is
// gmail.search_messages and gmail.get_message). A cell shows one decision and saving it applies
// that decision to all of its actions.
import {
  ALL_AGENTS,
  type ActionRule,
  type ActionRuleUpdate,
  type ConditionField,
  type ConditionFieldKind,
  type ConditionPreset,
  type Decision,
  type PermissionAction,
  type PermissionsData,
  type PreviewChange,
  type RemovedPolicy,
  type RuleCondition,
  type RuleSet,
  type VerbId,
} from '../../data/types';

/** Strictest first: what a cell shows when its actions disagree. */
const STRICTNESS: Record<Decision, number> = { block: 2, ask: 1, allow: 0 };

/** The actions behind one tool x verb cell, in the gateway's order. */
export const cellActions = (data: Pick<PermissionsData, 'actions'>, toolId: string, verb: VerbId) =>
  data.actions.filter((action) => action.toolId === toolId && action.verb === verb);

/** A rule the gateway did not send (it sends every agent x action): treat it as blocked, like the engine. */
const MISSING_RULE: ActionRule = {
  decision: 'block',
  source: 'none',
  conditions: [],
  inheritedConditions: [],
  custom: false,
  overriddenBy: null,
  policyId: '',
};

export const ruleOf = (rules: RuleSet, agentId: string, actionId: string): ActionRule =>
  rules[agentId]?.[actionId] ?? MISSING_RULE;

export interface ResolvedCell {
  actions: PermissionAction[];
  /** The rule of each action, in the same order. */
  perAction: ActionRule[];
  /** The decision shown: the actions' shared one, or the strictest when they differ. Null without actions. */
  decision: Decision | null;
  /** The actions do not all have the same decision. */
  mixed: boolean;
  /** An agent row with no rule of its own for any of these actions: it follows the workspace default. */
  inherit: boolean;
  /** Some action's rule was edited as JSON, so the cell is read-only. */
  custom: boolean;
  /** Hand-written policies that decide some of these actions instead of the rules table. */
  overriddenBy: string[];
  /** Condition rows across the actions (own, then inherited from the workspace default). */
  conditionCount: number;
  /** Condition rows this row has of its own, across the actions. */
  ownConditionCount: number;
}

export function resolveCell(
  data: Pick<PermissionsData, 'actions'>,
  rules: RuleSet,
  agentId: string,
  toolId: string,
  verb: VerbId,
): ResolvedCell {
  const actions = cellActions(data, toolId, verb);
  const perAction = actions.map((action) => ruleOf(rules, agentId, action.id));
  const decisions = [...new Set(perAction.map((rule) => rule.decision))];
  const strictest = decisions.sort((a, b) => STRICTNESS[b] - STRICTNESS[a])[0] ?? null;
  const conditionKeys = new Set(
    perAction.flatMap((rule) => [...rule.conditions, ...rule.inheritedConditions].map(conditionKey)),
  );
  return {
    actions,
    perAction,
    decision: strictest,
    mixed: decisions.length > 1,
    inherit: agentId !== ALL_AGENTS && perAction.length > 0 && perAction.every((rule) => rule.source !== 'own'),
    custom: perAction.some((rule) => rule.custom),
    overriddenBy: [...new Set(perAction.flatMap((rule) => (rule.overriddenBy ? [rule.overriddenBy] : [])))],
    conditionCount: conditionKeys.size,
    ownConditionCount: perAction.reduce((n, rule) => n + rule.conditions.length, 0),
  };
}

/** What an agent does in a cell, e.g. "search email and read an email". */
export const cellPhrase = (actions: PermissionAction[], fallback: string) => {
  const titles = actions.map((action) => action.title.charAt(0).toLowerCase() + action.title.slice(1));
  if (titles.length === 0) return fallback.toLowerCase();
  if (titles.length === 1) return titles[0];
  return `${titles.slice(0, -1).join(', ')} and ${titles[titles.length - 1]}`;
};

/** One sentence describing a decision, e.g. "Needs approval before it can forward an email". */
export function describeDecision(decision: Decision, phrase: string): string {
  if (decision === 'allow') return `Can ${phrase} without asking`;
  if (decision === 'ask') return `Needs approval before it can ${phrase}`;
  return `Can't ${phrase}`;
}

const NEXT: Record<Decision, Decision> = { allow: 'ask', ask: 'block', block: 'allow' };

const nextDecision = (decision: Decision) => NEXT[decision];

const conditionKey = (condition: RuleCondition) =>
  JSON.stringify([condition.field, condition.operator, condition.value ?? null, condition.decision]);

export const sameCondition = (a: RuleCondition, b: RuleCondition) => conditionKey(a) === conditionKey(b);

// ---------- Conditions ----------

/**
 * The fields a condition row may test on a cell: those every one of its actions has, with the same
 * kind, in the first action's order. They come from the gateway (each action's derived facts and
 * the arguments it offers), so a new connector action brings its own fields.
 */
export function cellFields(actions: readonly PermissionAction[]): ConditionField[] {
  if (!actions.length) return [];
  const [first, ...rest] = actions;
  return first.conditionFields.filter((field) =>
    rest.every((action) => action.conditionFields.some((f) => f.field === field.field && f.kind === field.kind)),
  );
}

/** Each operator in plain words, as it reads after the field ("Number of recipients is more than"). */
export const OPERATOR_WORDS: Record<ConditionFieldKind, Record<string, string>> = {
  boolean: { equals: 'is' },
  number: {
    greater_than: 'is more than',
    greater_than_or_equal: 'is at least',
    less_than: 'is less than',
    less_than_or_equal: 'is at most',
    equals: 'is exactly',
  },
  text: {
    contains: 'contains',
    contains_any: 'contains any of',
    equals: 'is exactly',
    prefix: 'starts with',
    suffix: 'ends with',
    in: 'is one of',
    not_in: 'is not one of',
  },
  domains: { any_domain_not_in: 'include one outside', any_domain_in: 'include one at' },
};

/** The operators the builder offers for a field: the gateway's, where the page has words for them. */
export const operatorsFor = (field: ConditionField) =>
  field.operators.filter((operator) => operator in OPERATOR_WORDS[field.kind]);

/** How a row's effect starts its sentence: "Ask for approval when any recipient is outside acme.com". */
export const EFFECT_LEAD: Record<Decision, string> = {
  ask: 'Ask for approval when',
  block: 'Block when',
  allow: 'Allow when',
};

/**
 * The one fact that depends on the workspace's verified domains (the gateway's
 * $.derived.external_recipients). The editor explains what "my organization" means next to it.
 */
export const ORGANIZATION_FIELD = 'derived.external_recipients';

const lower = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);

const asList = (value: RuleCondition['value']) =>
  (Array.isArray(value) ? value : value === undefined ? [] : [value]).map(String);

const joinWords = (items: string[], last: 'and' | 'or') =>
  items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} ${last} ${items[items.length - 1]}`;

/** Whether a stored row is one the builder can show and edit: a field of the cell, an operator and value of its kind. */
export function fitsField(condition: RuleCondition, field: ConditionField | undefined): field is ConditionField {
  if (!field || field.field !== condition.field || !operatorsFor(field).includes(condition.operator)) return false;
  const { value } = condition;
  switch (field.kind) {
    case 'boolean':
      return typeof value === 'boolean';
    case 'number':
      return typeof value === 'number' && value >= 0;
    case 'text':
      return isListOperator(condition.operator)
        ? Array.isArray(value) && value.length > 0 && value.every((v) => typeof v === 'string' && v.trim() !== '')
        : typeof value === 'string' && value.trim() !== '';
    case 'domains':
      return Array.isArray(value) && value.length > 0 && value.every((v) => typeof v === 'string');
  }
}

/** What a row tests, as the end of a sentence: "any recipient is outside acme.com". */
export function conditionPhrase(condition: RuleCondition, field: ConditionField | undefined): string {
  if (!fitsField(condition, field)) return describeCondition(condition);
  const words = OPERATOR_WORDS[field.kind][condition.operator];
  switch (field.kind) {
    case 'boolean':
      return condition.value === true ? lower(field.label) : lower(field.falseLabel ?? `not: ${field.label}`);
    case 'number':
      return `${lower(field.label)} ${words} ${String(condition.value)}`;
    case 'text': {
      const quoted = asList(condition.value).map((text) => `“${text}”`);
      return `${lower(field.label)} ${words} ${joinWords(quoted, 'or')}`;
    }
    case 'domains': {
      // An address (saved through the API) reads as its domain: that is what the rule matches.
      const domains = asList(condition.value).map((entry) => (isAddress(entry) ? entryDomain(entry) : entry));
      return condition.operator === 'any_domain_not_in'
        ? `any recipient is outside ${joinWords(domains, 'and')}`
        : `any recipient is at ${joinWords(domains, 'or')}`;
    }
  }
}

/** The field a stored row tests, looked up on the cell's actions (undefined when none has it). */
export const fieldOf = (actions: readonly PermissionAction[], condition: RuleCondition) =>
  actions.flatMap((action) => action.conditionFields).find((field) => field.field === condition.field);

/**
 * The field's preset a stored row matches: same field and operator, and for a boolean preset the same
 * value. The effect may differ (the preset has a sentence for each); a list preset takes any entries.
 */
export function presetOf(condition: RuleCondition, field: ConditionField | undefined): ConditionPreset | undefined {
  if (!fitsField(condition, field)) return undefined;
  return field.presets?.find(
    (preset) =>
      preset.operator === condition.operator &&
      (preset.value === null ? Array.isArray(condition.value) : condition.value === preset.value),
  );
}

/**
 * A row as one sentence, e.g. "Ask for approval when any recipient is outside my organization". A row
 * that matches a preset reads as the preset says: "Can only use acme/web".
 */
export function conditionSentence(condition: RuleCondition, field: ConditionField | undefined): string {
  const preset = presetOf(condition, field);
  if (preset) return preset.sentences[condition.decision].replace('{values}', joinWords(asList(condition.value), 'or'));
  return `${EFFECT_LEAD[condition.decision]} ${conditionPhrase(condition, field)}`;
}

/** The presets the builder offers on a cell: those of its fields (see cellFields), in field order. */
export const cellPresets = (fields: readonly ConditionField[]): ConditionPreset[] =>
  fields.flatMap((field) => field.presets ?? []);

/** Every distinct condition row on a cell (own, then those from the workspace default), each as a sentence. */
export function cellConditionSentences(cell: Pick<ResolvedCell, 'actions' | 'perAction'>): string[] {
  const seen = new Map<string, string>();
  for (const rule of cell.perAction) {
    for (const condition of [...rule.conditions, ...rule.inheritedConditions]) {
      seen.set(conditionKey(condition), conditionSentence(condition, fieldOf(cell.actions, condition)));
    }
  }
  return [...seen.values()];
}

/** The rule's own condition rows across its actions, without repeats. */
export const ownConditions = (perAction: readonly ActionRule[]) => {
  const seen = new Map<string, RuleCondition>();
  for (const rule of perAction) for (const condition of rule.conditions) seen.set(conditionKey(condition), condition);
  return [...seen.values()];
};

/**
 * Condition rows whose effect is looser than `decision`. The engine applies a matched condition
 * from any applicable policy before the rule's own decision (which only applies when nothing
 * matched), so these make some requests pass more easily than the decision says.
 */
export const looserThan = (conditions: readonly RuleCondition[], decision: Decision) =>
  conditions.filter((condition) => STRICTNESS[condition.decision] < STRICTNESS[decision]);

/** Plain text for a condition row the page has no wording for, e.g. "derived.recipient_count greater than 10". */
export function describeCondition(condition: RuleCondition): string {
  const operator = condition.operator.replace(/_/g, ' ');
  if (condition.value === undefined) return `${condition.field} ${operator}`;
  const value = Array.isArray(condition.value) ? condition.value.join(', ') : String(condition.value);
  return `${condition.field} ${operator} ${value}`;
}

// ---------- Condition builder rows ----------

/**
 * Operators whose value is a list. The builder keeps such a list as separate entries from load to
 * save and never joins them into one text: an entry such as “Acme, Inc.” stays one entry, so
 * editing anything else on the cell cannot split it into “Acme” and “Inc.” (which would match more).
 */
const LIST_OPERATORS: ReadonlySet<string> = new Set([
  'contains_any',
  'in',
  'not_in',
  'any_domain_in',
  'any_domain_not_in',
]);

export const isListOperator = (operator: string) => LIST_OPERATORS.has(operator);

/** One row being edited in the rule editor: what the user typed, not yet a condition. */
export interface DraftRow {
  key: number;
  field: string;
  operator: string;
  /** For a boolean field: whether the row tests the fact being true. */
  truth: boolean;
  /**
   * For number and text fields: the value as typed. For a list operator: the entry being typed,
   * which joins `entries` on Enter and on save (see addInputToEntries).
   */
  input: string;
  /** For a list operator: its entries, each exactly as saved or added. */
  entries: string[];
  decision: Decision;
  /** The stored row this draft was loaded from, so a value left alone is saved back exactly. */
  saved?: RuleCondition;
}

const startingEntries = (field: ConditionField, organizationDomains: readonly string[]) =>
  field.kind === 'domains' ? [...organizationDomains] : [];

/** The row "Add condition" starts with: the cell's first field, a stricter effect than the rule's. */
export function newDraftRow(
  key: number,
  fields: readonly ConditionField[],
  decision: Decision,
  organizationDomains: readonly string[],
): DraftRow {
  const field = fields[0];
  return {
    key,
    field: field.field,
    operator: operatorsFor(field)[0],
    truth: true,
    input: '',
    entries: startingEntries(field, organizationDomains),
    decision: decision === 'ask' ? 'block' : 'ask',
  };
}

/** The row a preset adds: its field, operator and effect, with no entries yet for a list preset. */
export function presetDraftRow(key: number, preset: ConditionPreset): DraftRow {
  return {
    key,
    field: preset.field,
    operator: preset.operator,
    truth: preset.value ?? true,
    input: '',
    entries: [],
    decision: preset.decision,
  };
}

// GitHub's rules, lowercased: owner/name. The gateway checks again (@gatepoint/policy isRepositoryName).
const REPOSITORY_NAME = /^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){0,38}\/(?!\.{1,2}$)[a-z0-9._-]{1,100}$/;

/**
 * A repository as typed ("Acme/Web", "acme/web/", "acme/web.git", "https://github.com/acme/web") as
 * the gateway derives it: lowercase owner/name. Any other spelling would never match.
 */
export function normalizeRepository(entry: string): string {
  return entry
    .trim()
    .replace(/^https?:\/\/(?:www\.)?github\.com\//i, '')
    .replace(/\/+$/, '')
    .replace(/\.git$/i, '')
    .toLowerCase();
}

export const isRepository = (entry: string) => REPOSITORY_NAME.test(entry);

/** The draft with its entries as repositories are saved: canonical, without repeats ("Acme/Web/" -> "acme/web"). */
export const withRepositoryEntries = (row: DraftRow): DraftRow => ({
  ...row,
  entries: [...new Set(row.entries.map(normalizeRepository).filter(Boolean))],
});

/** A stored row as a draft (only for rows that fit a field; see fitsField). */
export function draftFromCondition(key: number, condition: RuleCondition, field: ConditionField): DraftRow {
  const { value } = condition;
  return {
    key,
    field: condition.field,
    operator: condition.operator,
    truth: value === true,
    input: field.kind === 'boolean' || Array.isArray(value) ? '' : String(value ?? ''),
    entries: Array.isArray(value) ? value.map(String) : [],
    decision: condition.decision,
    saved: condition,
  };
}

/** A draft switched to another field: keeps the effect, starts the operator and value over. */
export function withField(
  row: DraftRow,
  field: ConditionField,
  truth: boolean,
  organizationDomains: readonly string[],
): DraftRow {
  if (row.field === field.field) return { ...row, truth };
  // Built afresh rather than spread: `saved` belongs to the old field and must not carry over.
  return {
    key: row.key,
    field: field.field,
    operator: operatorsFor(field)[0],
    truth,
    input: '',
    entries: startingEntries(field, organizationDomains),
    decision: row.decision,
  };
}

/**
 * A draft switched to another operator of the same field. Between a list and one value, what was
 * there carries over and nothing stays hidden: a list's first entry becomes the value (the other
 * entries go, visibly), and a value becomes the list's one entry, punctuation and all.
 */
export function withOperator(row: DraftRow, operator: string): DraftRow {
  const toList = isListOperator(operator);
  if (toList === isListOperator(row.operator)) return { ...row, operator };
  if (toList) {
    const text = row.input.trim();
    return { ...row, operator, input: '', entries: text ? [text] : [] };
  }
  return { ...row, operator, input: row.input.trim() ? row.input : (row.entries[0] ?? ''), entries: [] };
}

/**
 * The domain a domain entry matches: the engine reduces an address (bob@acme.com) to its domain,
 * after the same Unicode folding that turns a full-width at sign into "@".
 */
export function entryDomain(entry: string): string {
  const text = entry.normalize('NFKC').trim();
  return text.slice(text.lastIndexOf('@') + 1).toLowerCase();
}

/** Whether a domain entry is an address (bob@acme.com), which matches its whole domain. */
export const isAddress = (entry: string) => entry.normalize('NFKC').includes('@');

// A domain (acme.com) or an address at one (bob@acme.com). The gateway checks them again.
const DOMAIN_ENTRY = /^(?:[^\s@]+@)?(?:[^\s@.,;:/\\]+\.)+[^\s@.,;:/\\]+$/;

/** How domain entries compare, as the engine does: lowercase ASCII, so bücher.de is xn--bcher-kva.de. */
function domainKey(entry: string): string {
  const domain = entryDomain(entry);
  if (!DOMAIN_ENTRY.test(domain)) return domain;
  try {
    return new URL(`http://${domain}`).hostname;
  } catch {
    return domain;
  }
}

/**
 * `added` after `entries`, without one the list already has. Text compares exactly, because the
 * engine's contains-any is case-sensitive ("ACME" and "Acme" match different text); domains compare
 * as the engine compares them.
 */
function mergeEntries(entries: readonly string[], added: readonly string[], kind: ConditionFieldKind): string[] {
  const key = kind === 'domains' ? domainKey : (entry: string) => entry;
  const seen = new Set(entries.map(key));
  const merged = [...entries];
  for (const entry of added) {
    if (seen.has(key(entry))) continue;
    seen.add(key(entry));
    merged.push(entry);
  }
  return merged;
}

/**
 * Typed or pasted domains. A domain cannot contain commas, semicolons or spaces, so those separate
 * several; an address becomes its domain, which is what the rule matches.
 */
const typedDomains = (text: string) =>
  text
    .normalize('NFKC')
    .split(/[\s,;]+/)
    .filter(Boolean)
    .map(entryDomain);

/**
 * The parts of a text list's box when its text has a comma between two words, else null. Such text
 * may be one phrase ("Acme, Inc.") or two ("invoice, payment"), so the admin chooses: the builder
 * never splits it on its own.
 */
export function commaParts(row: Pick<DraftRow, 'input'>, kind: ConditionFieldKind): string[] | null {
  if (kind !== 'text') return null;
  const parts = row.input
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  return parts.length > 1 ? parts : null;
}

/**
 * The draft with the text in its box added to its entries. Enter calls it, and draftToCondition
 * applies it on save, so text left in the box still counts. For text with a comma (see commaParts),
 * `split` is the admin's choice; without one ('auto') the draft is returned unchanged.
 */
export function addInputToEntries(
  row: DraftRow,
  kind: ConditionFieldKind,
  split: 'auto' | 'commas' | 'whole' = 'auto',
): DraftRow {
  let added: string[];
  if (kind === 'domains') {
    added = typedDomains(row.input);
  } else {
    const parts = commaParts(row, kind);
    if (parts && split === 'auto') return row;
    const text = row.input.trim();
    added = parts && split === 'commas' ? parts : text ? [text] : [];
  }
  return { ...row, input: '', entries: mergeEntries(row.entries, added, kind) };
}

/**
 * The draft after pasting `text` into its box, when the text has several lines: each line is an
 * entry (commas and all, since the lines already separate them). Null for a one-line paste, which
 * goes into the box as usual.
 */
export function withPasted(row: DraftRow, kind: ConditionFieldKind, text: string): DraftRow | null {
  if (!/[\r\n]/.test(text)) return null;
  const added =
    kind === 'domains'
      ? typedDomains(text)
      : text
          .split(/\r\n|\r|\n/)
          .map((line) => line.trim())
          .filter(Boolean);
  return { ...row, entries: mergeEntries(row.entries, added, kind) };
}

/** The draft without its entry at `index`. */
export const withoutEntry = (row: DraftRow, index: number): DraftRow => ({
  ...row,
  entries: row.entries.filter((_, i) => i !== index),
});

const savedEntries = (row: DraftRow) => (Array.isArray(row.saved?.value) ? row.saved.value.map(String) : []);

/** The condition a draft stands for, or what the user has to fix first. */
export function draftToCondition(
  row: DraftRow,
  fields: readonly ConditionField[],
): { condition: RuleCondition } | { error: string } {
  const field = fields.find((f) => f.field === row.field);
  if (!field) return { error: 'Choose what to check.' };
  const base = { field: row.field, operator: row.operator, decision: row.decision };
  switch (field.kind) {
    case 'boolean':
      return { condition: { ...base, operator: 'equals', value: row.truth } };
    case 'number': {
      const text = row.input.trim();
      const value = Number(text);
      if (text === '' || !Number.isFinite(value) || value < 0) return { error: 'Enter a number of 0 or more.' };
      return { condition: { ...base, value } };
    }
    case 'text': {
      if (field.format === 'repository') return repositoryCondition(row, base);
      if (isListOperator(row.operator)) {
        const parts = commaParts(row, 'text');
        if (parts) {
          return {
            error: `“${row.input.trim()}” has a comma. Choose whether to add it as ${parts.length} entries or as one.`,
          };
        }
        const { entries } = addInputToEntries(row, 'text');
        return entries.length
          ? { condition: { ...base, value: entries } }
          : { error: 'Enter at least one word or phrase.' };
      }
      // A saved value comes back exactly as it was; only newly typed text is trimmed.
      const value = row.saved?.value === row.input ? row.input : row.input.trim();
      return value.trim() ? { condition: { ...base, value } } : { error: 'Enter the text to look for.' };
    }
    case 'domains': {
      const { entries } = addInputToEntries(row, 'domains');
      if (!entries.length) return { error: 'Enter at least one domain, such as acme.com.' };
      const saved = savedEntries(row);
      const bad = entries.find((entry) => !saved.includes(entry) && !DOMAIN_ENTRY.test(entry));
      if (bad) return { error: `“${bad}” is not a domain. Enter domains such as acme.com.` };
      return { condition: { ...base, value: entries } };
    }
  }
}

/**
 * A row on a repository field: entries (and what is left in the box, split on commas and spaces,
 * which a name cannot contain) put in canonical form, without repeats. Prefix, suffix and contains
 * rows keep part of a name ("acme/"), lowercased.
 */
function repositoryCondition(
  row: DraftRow,
  base: Pick<RuleCondition, 'field' | 'operator' | 'decision'>,
): { condition: RuleCondition } | { error: string } {
  const typed = [...row.entries, ...row.input.split(/[\s,;]+/)].map(normalizeRepository).filter(Boolean);
  if (isListOperator(row.operator) || row.operator === 'equals') {
    const bad = typed.find((entry) => !isRepository(entry));
    if (bad) return { error: `“${bad}” is not a repository. Enter repositories as owner/name, such as acme/web.` };
    const entries = [...new Set(typed)];
    if (!entries.length) return { error: 'Enter at least one repository, such as acme/web.' };
    if (isListOperator(row.operator)) return { condition: { ...base, value: entries } };
    if (entries.length > 1) return { error: 'Enter one repository, or choose “is one of”.' };
    return { condition: { ...base, value: entries[0] } };
  }
  const value = row.input.trim().toLowerCase();
  return value ? { condition: { ...base, value } } : { error: 'Enter the text to look for.' };
}

/**
 * The saves for a cell: every action gets `decision` and the builder's rows. Rows the builder
 * cannot show (`kept`, saved some other way) stay on the actions that had them.
 */
export function cellUpdates(
  cell: Pick<ResolvedCell, 'actions' | 'perAction'>,
  decision: Decision,
  rows: readonly RuleCondition[],
  kept: readonly RuleCondition[] = [],
): ActionRuleUpdate[] {
  return cell.actions.map((action, i) => {
    const own = cell.perAction[i].conditions.filter((condition) => kept.some((k) => sameCondition(k, condition)));
    return { actionId: action.id, decision, conditions: [...rows, ...own] };
  });
}

/** Whether these saves would change nothing about the cell. */
export const sameAsSaved = (cell: Pick<ResolvedCell, 'perAction'>, updates: readonly ActionRuleUpdate[]) =>
  updates.every((update, i) => {
    const rule = cell.perAction[i];
    return (
      rule.source === 'own' &&
      rule.decision === update.decision &&
      rule.conditions.length === update.conditions.length &&
      rule.conditions.every((condition, j) => sameCondition(condition, update.conditions[j]))
    );
  });

/**
 * The saves when Space moves a cell to its next decision. Only for cells with no condition rows of
 * their own: a condition is written for one decision (an Allow that asks for outside recipients),
 * so cycling past it could loosen the rule. The page opens the editor for those instead.
 */
export function cycledUpdates(cell: ResolvedCell): ActionRuleUpdate[] {
  if (cell.ownConditionCount > 0) throw new Error('A cell with conditions of its own is changed in the editor.');
  return cellUpdates(cell, nextDecision(cell.decision ?? 'allow'), []);
}

/**
 * The rules after hand-written policies were removed: a custom rule the gateway replaced is that
 * row's own Block now, and a removed policy no longer overrides anything. What a removed overriding
 * policy leaves behind (the table's own decision) is only known once the rules reload.
 */
export function applyRemoval(rules: RuleSet, removed: RemovedPolicy): RuleSet {
  const next: RuleSet = Object.fromEntries(
    Object.entries(rules).map(([id, row]) => [
      id,
      Object.fromEntries(
        Object.entries(row).map(([actionId, rule]) => [
          actionId,
          rule.overriddenBy === removed.policyId ? { ...rule, overriddenBy: null } : rule,
        ]),
      ),
    ]),
  );
  const target = removed.replacedBy;
  if (target) {
    const row = (next[target.agentId] ??= {});
    row[target.actionId] = {
      ...ruleOf(rules, target.agentId, target.actionId),
      decision: 'block',
      source: 'own',
      conditions: [],
      custom: false,
    };
  }
  return next;
}

/**
 * The rules as they will look once these saves land, for showing them before the gateway answers.
 * The gateway's answer replaces it. Clearing (decision null) makes the agent follow the workspace
 * default; a change to the workspace default row shows on every agent that follows it.
 */
export function applyUpdates(
  rules: RuleSet,
  agentId: string,
  updates: Array<{ actionId: string; decision: Decision | null; conditions: RuleCondition[] }>,
): RuleSet {
  const next: RuleSet = Object.fromEntries(Object.entries(rules).map(([id, row]) => [id, { ...row }]));
  for (const update of updates) {
    const row = (next[agentId] ??= {});
    const current = ruleOf(rules, agentId, update.actionId);
    const fallback = ruleOf(rules, ALL_AGENTS, update.actionId);
    row[update.actionId] =
      update.decision === null
        ? { ...current, decision: fallback.decision, source: 'inherited', conditions: [] }
        : { ...current, decision: update.decision, source: 'own', conditions: update.conditions };

    if (agentId === ALL_AGENTS && update.decision !== null) {
      for (const [id, other] of Object.entries(next)) {
        if (id === ALL_AGENTS) continue;
        const rule = other[update.actionId];
        if (!rule) continue;
        other[update.actionId] = {
          ...rule,
          ...(rule.source !== 'own' && !rule.overriddenBy ? { decision: update.decision, source: 'inherited' } : {}),
          inheritedConditions: update.conditions,
        };
      }
    }
  }
  return next;
}

// ---------- Preview ----------

const lowerFirst = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);

/** What a request got, as it reads after "that": "was allowed", "needed approval", "was blocked". */
const WAS: Record<Decision, (many: boolean) => string> = {
  allow: (many) => (many ? 'were allowed' : 'was allowed'),
  ask: () => 'needed approval',
  block: (many) => (many ? 'were blocked' : 'was blocked'),
};

/** What it would get now, as it reads after "would now": "need approval". */
const WOULD: Record<Decision, string> = { allow: 'go ahead without asking', ask: 'need approval', block: 'be blocked' };

/**
 * One kind of change in words: "3 requests to forward an email that were allowed would now need
 * approval". The count is requests, not emails or people, because a preview re-decides stored requests.
 */
export function describePreviewChange(change: PreviewChange, actionTitle: string): string {
  const many = change.count !== 1;
  const noun = many ? 'requests' : 'request';
  return `${change.count} ${noun} to ${lowerFirst(actionTitle)} that ${WAS[change.from](many)} would now ${WOULD[change.to]}`;
}
