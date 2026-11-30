import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Info, Lock, Plus, X } from 'lucide-react';
import {
  ALL_AGENTS,
  type ConditionField,
  type Decision,
  type PermissionsData,
  type RuleCondition,
  type VerbId,
} from '../../data/types';
import { DECISIONS, DECISION_META } from '../../ui/decisions';
import { DecisionToggle, Switch, Tile } from '../../ui/primitives';
import { button, cx, fieldControl, iconButton, toneText } from '../../ui/styles';
import {
  EFFECT_LEAD,
  OPERATOR_WORDS,
  ORGANIZATION_FIELD,
  cellFields,
  cellPhrase,
  cellUpdates,
  conditionPhrase,
  conditionSentence,
  describeCondition,
  describeDecision,
  draftFromCondition,
  draftToCondition,
  fieldOf,
  fitsField,
  isListOperator,
  looserThan,
  newDraftRow,
  operatorsFor,
  ownConditions,
  resolveCell,
  ruleOf,
  sameAsSaved,
  sameCondition,
  withField,
  withOperator,
  addInputToEntries,
  commaParts,
  entryDomain,
  isAddress,
  withPasted,
  withoutEntry,
  type DraftRow,
} from './rules';
import RulePreviewSection from './RulePreviewSection';

export interface CellTarget {
  agentId: string;
  toolId: string;
  verb: VerbId;
}

/** What the drawer asks the page to save. */
export type CellSave =
  | { kind: 'save'; updates: ReturnType<typeof cellUpdates> }
  | { kind: 'clear'; actionIds: string[] }
  | { kind: 'remove'; policyIds: string[] };

/** The gateway keeps at most this many condition rows per rule. */
const MAX_ROWS = 25;

const note = 'flex items-start gap-2.5 rounded-xl border px-3.5 py-3 text-sm/normal';

/** How each row's effect continues the rule's sentence: "..., but asks you first when ...". */
const CLAUSE: Record<Decision, string> = {
  ask: 'asks you first when',
  block: 'is blocked when',
  allow: 'goes ahead without asking when',
};

/** A condition row the builder does not edit (from All agents, or saved some other way), in words. */
const ConditionLine: React.FC<{
  condition: RuleCondition;
  field: ConditionField | undefined;
  looser?: boolean;
  onRemove?: () => void;
}> = ({ condition, field, looser, onRemove }) => {
  const known = fitsField(condition, field);
  const text = known ? conditionSentence(condition, field) : describeCondition(condition);
  return (
    <li
      className={cx(
        'flex items-start justify-between gap-3 rounded-lg border bg-gp-well px-3 py-2',
        looser ? 'border-gp-ask-tint/40' : 'border-gp-muted/60',
      )}
    >
      <span className={cx('text-sm/normal', known ? 'text-gray-200' : 'font-mono text-xs/normal text-gray-300')}>
        {text}
        {looser ? (
          <span className="mt-0.5 block font-sans text-xs/normal text-gp-ask">Looser than this rule</span>
        ) : null}
      </span>
      <span className="flex shrink-0 items-center gap-2">
        <span className={cx('text-xs/normal font-semibold', toneText[condition.decision])}>
          {DECISION_META[condition.decision].label}
        </span>
        {onRemove ? (
          <button
            type="button"
            className={cx(iconButton, '!h-[26px] !w-[26px]')}
            aria-label={`Remove condition ${text}`}
            onClick={onRemove}
          >
            <X aria-hidden="true" />
          </button>
        ) : null}
      </span>
    </li>
  );
};

/** The value of a field's option in the "what to check" select; a boolean field has one per reading. */
const fieldOption = (field: string, truth: boolean) => `${field}::${truth ? 'true' : 'false'}`;

const placeholderFor = (field: ConditionField, operator: string, entries: number) => {
  if (field.kind === 'number') return '0';
  if (field.kind === 'domains') return entries ? 'Add a domain' : 'acme.com';
  if (operator === 'contains_any') return entries ? 'Add a word or phrase' : 'A word or phrase, then Enter';
  return 'Text to look for';
};

/**
 * One condition row in the builder: "[Ask me] when [Recipient domains] [include one outside]
 * [acme.com]", with the row as a sentence underneath. Native selects and inputs, so it works with
 * the keyboard and screen readers as they are.
 */
const ConditionRowEditor: React.FC<{
  index: number;
  row: DraftRow;
  fields: ConditionField[];
  organizationDomains: string[];
  /** What the user has to fix, once they tried to save. */
  error: string | null;
  /** Shown under the sentence, e.g. that the row is looser than the rule. */
  notes: string[];
  readOnly: boolean;
  onChange: (row: DraftRow) => void;
  onRemove: () => void;
}> = ({ index, row, fields, organizationDomains, error, notes, readOnly, onChange, onRemove }) => {
  const field = fields.find((f) => f.field === row.field) ?? fields[0];
  const n = index + 1;
  const errorId = `condition-${row.key}-error`;
  const hintId = `condition-${row.key}-hint`;
  const draft = draftToCondition(row, fields);
  const list = isListOperator(row.operator);
  // Text with a comma may be one phrase or several: the row asks instead of guessing.
  const parts = list ? commaParts(row, field.kind) : null;
  // What a screen reader hears after an entry is added or removed.
  const [announcement, setAnnouncement] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const entryList = useRef<HTMLUListElement>(null);
  // After a removal: the index whose remove button should take focus (see the effect below).
  const focusAfterRemove = useRef<number | null>(null);
  useEffect(() => {
    const index = focusAfterRemove.current;
    if (index === null) return;
    focusAfterRemove.current = null;
    // The entry that took its place, else the one before it, else the box.
    const buttons = entryList.current?.querySelectorAll<HTMLButtonElement>('button') ?? [];
    (buttons[index] ?? buttons[index - 1] ?? input.current)?.focus();
  });

  const quote = (entries: readonly string[]) => entries.map((entry) => `“${entry}”`).join(', ');
  const changeEntries = (next: DraftRow) => {
    const added = next.entries.slice(row.entries.length);
    if (added.length) setAnnouncement(`Added ${quote(added)}.`);
    onChange(next);
  };
  const removeEntry = (index: number) => {
    setAnnouncement(`Removed ${quote([row.entries[index]])}.`);
    focusAfterRemove.current = index;
    onChange(withoutEntry(row, index));
  };

  // Enter adds what is typed (a list) instead of submitting anything. Not the Enter that confirms
  // an input method's composition (Japanese, Chinese), which would add half a word.
  const addTyped = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!list || e.key !== 'Enter' || e.nativeEvent.isComposing) return;
    e.preventDefault();
    if (parts) {
      setAnnouncement(`It has a comma: choose Add as ${parts.length} entries or Keep as one entry.`);
      return;
    }
    changeEntries(addInputToEntries(row, field.kind));
  };
  // A paste of several lines adds each line as an entry; one line goes into the box as usual.
  const pasteLines = (e: React.ClipboardEvent<HTMLInputElement>) => {
    if (!list) return;
    const next = withPasted(row, field.kind, e.clipboardData.getData('text'));
    if (!next) return;
    e.preventDefault();
    changeEntries(next);
  };
  const describedBy = [list ? hintId : null, error ? errorId : null].filter(Boolean).join(' ') || undefined;
  // Stable keys: an entry and how many equal ones come before it, so removing one keeps the rest.
  const entryKeys = row.entries.map((entry, i) =>
    JSON.stringify([entry, row.entries.slice(0, i).filter((other) => other === entry).length]),
  );
  const sentence =
    'condition' in draft
      ? conditionSentence(draft.condition, field)
      : `${EFFECT_LEAD[row.decision]} ${field.label.charAt(0).toLowerCase()}${field.label.slice(1)} ${OPERATOR_WORDS[field.kind][row.operator] ?? ''}…`;

  const chooseField = (value: string) => {
    const [name, truth] = value.split('::');
    const next = fields.find((f) => f.field === name);
    if (next) onChange(withField(row, next, truth !== 'false', organizationDomains));
  };

  return (
    <li
      data-row-key={row.key}
      aria-label={`Condition ${n}`}
      className={cx(
        'flex flex-col gap-2 rounded-xl border bg-gp-well p-3',
        error ? 'border-gp-block-tint/50' : 'border-gp-muted/60',
      )}
    >
      <div className="flex flex-wrap items-center gap-2">
        <select
          aria-label={`Condition ${n}: what happens`}
          className={cx(fieldControl, 'font-semibold', toneText[row.decision])}
          value={row.decision}
          disabled={readOnly}
          onChange={(e) => onChange({ ...row, decision: e.target.value as Decision })}
        >
          {DECISIONS.map((d) => (
            <option key={d} value={d}>
              {DECISION_META[d].label}
            </option>
          ))}
        </select>
        <span className="text-sm/normal text-gray-400">when</span>
        <select
          aria-label={`Condition ${n}: what to check`}
          className={cx(fieldControl, 'min-w-0 max-w-full flex-1')}
          value={fieldOption(field.field, field.kind === 'boolean' ? row.truth : true)}
          disabled={readOnly}
          onChange={(e) => chooseField(e.target.value)}
        >
          {fields.flatMap((f) =>
            f.kind === 'boolean'
              ? [
                  <option key={fieldOption(f.field, true)} value={fieldOption(f.field, true)}>
                    {f.label}
                  </option>,
                  <option key={fieldOption(f.field, false)} value={fieldOption(f.field, false)}>
                    {f.falseLabel ?? `Not: ${f.label}`}
                  </option>,
                ]
              : [
                  <option key={f.field} value={fieldOption(f.field, true)}>
                    {f.label}
                  </option>,
                ],
          )}
        </select>
        {readOnly ? null : (
          <button
            type="button"
            className={cx(iconButton, 'ml-auto !h-[30px] !w-[30px]')}
            aria-label={`Remove condition ${n}`}
            onClick={onRemove}
          >
            <X aria-hidden="true" />
          </button>
        )}
      </div>
      {field.kind !== 'boolean' ? (
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label={`Condition ${n}: how to compare`}
            className={fieldControl}
            value={row.operator}
            disabled={readOnly}
            onChange={(e) => onChange(withOperator(row, e.target.value))}
          >
            {operatorsFor(field).map((operator) => (
              <option key={operator} value={operator}>
                {OPERATOR_WORDS[field.kind][operator]}
              </option>
            ))}
          </select>
          <input
            aria-label={`Condition ${n}: value`}
            aria-invalid={error ? true : undefined}
            aria-describedby={describedBy}
            ref={input}
            className={cx(fieldControl, 'min-w-[140px] flex-1')}
            type="text"
            inputMode={field.kind === 'number' ? 'decimal' : undefined}
            value={row.input}
            placeholder={placeholderFor(field, row.operator, row.entries.length)}
            disabled={readOnly}
            onChange={(e) => onChange({ ...row, input: e.target.value })}
            onKeyDown={addTyped}
            onPaste={pasteLines}
          />
        </div>
      ) : null}
      {list ? (
        <>
          <span id={hintId} className="sr-only">
            Press Enter to add each entry.
          </span>
          <span className="sr-only" aria-live="polite">
            {announcement}
          </span>
        </>
      ) : null}
      {parts && !readOnly ? (
        <div className="flex flex-wrap items-center gap-2 text-sm/normal text-gray-300">
          <span>
            Is “{row.input.trim()}” one entry or {parts.length}?
          </span>
          <button
            type="button"
            className={button('default', 'sm')}
            onClick={() => changeEntries(addInputToEntries(row, field.kind, 'commas'))}
          >
            Add as {parts.length} entries
          </button>
          <button
            type="button"
            className={button('ghost', 'sm')}
            onClick={() => changeEntries(addInputToEntries(row, field.kind, 'whole'))}
          >
            Keep as one entry
          </button>
        </div>
      ) : null}
      {list && row.entries.length ? (
        <ul ref={entryList} aria-label={`Condition ${n}: entries`} className="flex flex-wrap gap-1.5">
          {row.entries.map((entry, i) => (
            <li
              key={entryKeys[i]}
              className="flex max-w-full items-center gap-1 rounded-md border border-white/10 bg-white/[0.04] py-0.5 pl-2 pr-0.5 text-sm/normal text-gray-200"
            >
              <span className="min-w-0 whitespace-pre-wrap break-words">
                {entry}
                {field.kind === 'domains' && isAddress(entry) ? (
                  <span className="text-gray-500"> · all of {entryDomain(entry)}</span>
                ) : null}
              </span>
              {readOnly ? null : (
                <button
                  type="button"
                  className={cx(iconButton, '!h-[22px] !w-[22px] shrink-0')}
                  aria-label={`Remove “${entry}” from condition ${n}`}
                  onClick={() => removeEntry(i)}
                >
                  <X aria-hidden="true" />
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : null}
      <p className="text-sm/normal text-gray-200">{sentence}</p>
      {error ? (
        <p id={errorId} className="text-xs/normal text-gp-block">
          {error}
        </p>
      ) : null}
      {notes.map((text) => (
        <p key={text} className="text-xs/normal text-gray-400">
          {text}
        </p>
      ))}
    </li>
  );
};

/** A button that removes hand-written policies, after the admin confirms what happens next. */
const RemoveAction: React.FC<{
  label: string;
  consequence: string;
  confirming: boolean;
  onAsk: () => void;
  onCancel: () => void;
  onConfirm: () => void;
}> = ({ label, consequence, confirming, onAsk, onCancel, onConfirm }) =>
  confirming ? (
    <span className="flex flex-col gap-2 pl-[26px]">
      <span className="text-sm/normal text-gray-200">{consequence} The change is recorded in the decision log.</span>
      <span className="flex gap-2">
        <button type="button" className={button('primary')} onClick={onConfirm}>
          Yes, {label.charAt(0).toLowerCase() + label.slice(1)}
        </button>
        <button type="button" className={button('ghost')} onClick={onCancel}>
          Keep it
        </button>
      </span>
    </span>
  ) : (
    <span className="pl-[26px]">
      <button type="button" className={button('ghost')} onClick={onAsk}>
        {label}
      </button>
    </span>
  );

/** The editor shown for one grid cell: its decision and its condition rows. */
const CellDrawerBody: React.FC<{
  data: PermissionsData;
  target: CellTarget;
  onClose: () => void;
  onSave: (save: CellSave) => void;
}> = ({ data, target, onClose, onSave }) => {
  const tool = data.tools.find((t) => t.id === target.toolId)!;
  const agent = data.agents.find((a) => a.id === target.agentId)!;
  const verb = data.verbs.find((v) => v.id === target.verb)!;
  const base = resolveCell(data, data.rules, target.agentId, target.toolId, target.verb);
  const fallback = resolveCell(data, data.rules, ALL_AGENTS, target.toolId, target.verb);
  const phrase = cellPhrase(base.actions, verb.label);
  const isDefaultRow = target.agentId === ALL_AGENTS;
  const fields = cellFields(base.actions);
  const fieldFor = (condition: RuleCondition) => fields.find((f) => f.field === condition.field);
  const own = ownConditions(base.perAction);
  // Rows saved some other way (an older API client) that the builder cannot show: kept unless removed.
  const others = own.filter((condition) => !fitsField(condition, fieldFor(condition)));
  const inheritedConditions = isDefaultRow
    ? []
    : base.perAction
        .flatMap((rule) => rule.inheritedConditions)
        .filter((condition, i, all) => all.findIndex((c) => sameCondition(c, condition)) === i);
  const readOnly = !data.canEdit || base.custom;
  const customPolicyIds = base.perAction.filter((rule) => rule.custom).map((rule) => rule.policyId);
  // Only the custom actions change when their rules are removed: each becomes this row's own Block.
  const customPhrase = cellPhrase(
    base.actions.filter((_, i) => base.perAction[i].custom),
    verb.label,
  );
  const removeConsequence = `${isDefaultRow ? 'Every agent without its own rule' : agent.name} then can't ${customPhrase} until you choose another rule here.`;
  // Which hand-written policies the admin asked to remove; nothing is sent until they confirm.
  const [confirmRemove, setConfirmRemove] = useState<'custom' | 'overriding' | null>(null);

  const [decision, setDecision] = useState<Decision>(base.decision ?? 'allow');
  const [inherit, setInherit] = useState(base.inherit);
  // Row keys: the saved rows take 0..n-1, rows added here count on from own.length.
  const nextKey = useRef(own.length);
  const [rows, setRows] = useState<DraftRow[]>(() =>
    own.flatMap((condition, i) => {
      const field = fieldFor(condition);
      return fitsField(condition, field) ? [draftFromCondition(i, condition, field)] : [];
    }),
  );
  // Rows the builder cannot show that the user chose to drop on save.
  const [removed, setRemoved] = useState<RuleCondition[]>([]);
  const keptOthers = others.filter((condition) => !removed.some((r) => sameCondition(r, condition)));
  // Errors show once the user tries to save, so a row being typed is not marked wrong.
  const [showErrors, setShowErrors] = useState(false);

  // Keyboard focus after adding a row (its first control) or removing one (the Add button).
  const list = useRef<HTMLUListElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  // Set by the handlers, applied once the change has rendered.
  const pendingFocus = useRef<{ key: number } | 'add' | null>(null);
  useEffect(() => {
    const focusTarget = pendingFocus.current;
    if (focusTarget === null) return;
    pendingFocus.current = null;
    if (focusTarget === 'add') addButton.current?.focus();
    else list.current?.querySelector<HTMLElement>(`[data-row-key="${focusTarget.key}"] select`)?.focus();
  });

  const drafts = rows.map((row) => draftToCondition(row, fields));
  const conditions = drafts.flatMap((draft) => ('condition' in draft ? [draft.condition] : []));
  const hasErrors = drafts.some((draft) => 'error' in draft);
  const updates = cellUpdates(base, decision, conditions, keptOthers);
  const unchanged = inherit === base.inherit && !base.mixed && (inherit || (!hasErrors && sameAsSaved(base, updates)));

  // Rows that give matching requests a looser result than `decision`: a matched condition applies
  // before the rule's own decision. Inherited rows only count once the agent has its own rule (when
  // it follows All agents, they are part of that rule). They cannot be changed here.
  const looserRows = looserThan([...conditions, ...keptOthers], decision);
  const looserInherited = inherit ? [] : looserThan(inheritedConditions, decision);
  const isLooser = (condition: RuleCondition) =>
    [...looserRows, ...looserInherited].some((c) => sameCondition(c, condition));

  // Any edit gives the agent its own rule, so Save keeps it.
  const chooseDecision = (next: Decision) => {
    setDecision(next);
    setInherit(false);
  };

  const toggleInherit = (next: boolean) => {
    setInherit(next);
    if (next) {
      setDecision(fallback.decision ?? 'allow');
      setRows([]);
      setRemoved(others);
    }
  };

  const addRow = () => {
    const row = newDraftRow(nextKey.current++, fields, decision, data.organizationDomains);
    setRows((list) => [...list, row]);
    setInherit(false);
    pendingFocus.current = { key: row.key };
  };

  const changeRow = (next: DraftRow) => {
    setRows((list) => list.map((row) => (row.key === next.key ? next : row)));
    setInherit(false);
  };

  const removeRow = (key: number) => {
    setRows((list) => list.filter((row) => row.key !== key));
    setInherit(false);
    pendingFocus.current = 'add';
  };

  const removeOther = (condition: RuleCondition) => {
    setRemoved((list) => [...list, condition]);
    setInherit(false);
  };

  const save = () => {
    if (unchanged) {
      onClose();
      return;
    }
    if (inherit && !isDefaultRow) {
      const ownActions = base.actions.filter(
        (action) => ruleOf(data.rules, target.agentId, action.id).source === 'own',
      );
      onSave({ kind: 'clear', actionIds: ownActions.map((action) => action.id) });
      return;
    }
    if (hasErrors) {
      setShowErrors(true);
      const first = rows[drafts.findIndex((draft) => 'error' in draft)];
      list.current?.querySelector<HTMLElement>(`[data-row-key="${first.key}"] input`)?.focus();
      return;
    }
    onSave({ kind: 'save', updates });
  };

  const clauses = conditions.map(
    (condition) => `${CLAUSE[condition.decision]} ${conditionPhrase(condition, fieldFor(condition))}`,
  );
  const sentence = describeDecision(decision, phrase) + (clauses.length ? `, but ${clauses.join(', and ')}` : '');

  const organization = data.organizationDomains.join(', ');
  const rowNotes = (row: DraftRow, index: number): string[] => {
    const notes: string[] = [];
    const draft = drafts[index];
    if ('condition' in draft && isLooser(draft.condition)) {
      notes.push(`Looser than this rule: a matching request gets ${DECISION_META[row.decision].label}.`);
    }
    if (!isDefaultRow && row.decision === decision) {
      notes.push(`This rule already gives ${DECISION_META[decision].label}, so this row changes nothing.`);
    }
    if (row.field === ORGANIZATION_FIELD) {
      notes.push(
        organization
          ? `My organization means your verified domains: ${organization}.`
          : 'Your workspace has no verified domains yet, so every recipient counts as outside and this always matches. To name your domains, choose Recipient domains instead.',
      );
    }
    return notes;
  };

  const showConditions =
    fields.length > 0 || rows.length > 0 || keptOthers.length > 0 || inheritedConditions.length > 0;

  return (
    <>
      <div className="flex items-start gap-3 border-b border-gp-muted/60 px-6 py-5">
        <Tile icon={tool.icon} size="md" />
        <div className="min-w-0 flex-1">
          <h2 id="cell-drawer-title" className="text-balance text-lg/normal font-semibold leading-tight text-white">
            {verb.label} in {tool.name}
          </h2>
          <p className="text-sm/normal text-gray-500">
            {isDefaultRow ? 'Default for all agents' : `For ${agent.name}`} · {phrase}
          </p>
        </div>
        <button type="button" className={iconButton} aria-label="Close" onClick={onClose}>
          <X aria-hidden="true" />
        </button>
      </div>

      <div className="flex flex-1 flex-col gap-6 overflow-y-auto p-6">
        {!data.canEdit ? (
          <p className={cx(note, 'border-gp-muted/60 text-gray-300')} role="note">
            <Lock className="mt-0.5 h-4 w-4 shrink-0 text-gray-500" aria-hidden="true" />
            You can see this rule, but only workspace admins can change it.
          </p>
        ) : base.custom ? (
          <div className={cx(note, 'flex-col border-gp-ask-tint/30 bg-gp-ask-tint/5 text-gray-200')} role="note">
            <span className="flex items-start gap-2.5">
              <Lock className="mt-0.5 h-4 w-4 shrink-0 text-gp-ask" aria-hidden="true" />
              <span>
                This rule was written as a JSON policy (
                <code className="font-mono text-xs/normal">{customPolicyIds.join(', ')}</code>), which the grid cannot
                edit. It stays in force until you remove it.
              </span>
            </span>
            <RemoveAction
              label="Remove custom rule"
              consequence={removeConsequence}
              confirming={confirmRemove === 'custom'}
              onAsk={() => setConfirmRemove('custom')}
              onCancel={() => setConfirmRemove(null)}
              onConfirm={() => onSave({ kind: 'remove', policyIds: customPolicyIds })}
            />
          </div>
        ) : null}

        {base.overriddenBy.length ? (
          <div className={cx(note, 'flex-col border-gp-muted/60 text-gray-300')} role="note">
            <span className="flex items-start gap-2.5">
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-gray-500" aria-hidden="true" />
              <span>
                A hand-written policy (<code className="font-mono text-xs/normal">{base.overriddenBy.join(', ')}</code>)
                decides this today, so a change here only takes effect once that policy no longer applies.
              </span>
            </span>
            {data.canEdit ? (
              <RemoveAction
                label={base.overriddenBy.length === 1 ? 'Remove that policy' : 'Remove those policies'}
                consequence="It stops applying to every agent and action it covers, and the grid's rules decide them instead."
                confirming={confirmRemove === 'overriding'}
                onAsk={() => setConfirmRemove('overriding')}
                onCancel={() => setConfirmRemove(null)}
                onConfirm={() => onSave({ kind: 'remove', policyIds: base.overriddenBy })}
              />
            ) : null}
          </div>
        ) : null}

        {base.actions.length > 1 ? (
          <div className="flex flex-col gap-2">
            <span className="text-sm/normal text-gray-300">This rule covers</span>
            <ul className="flex flex-col gap-1.5">
              {base.actions.map((action, i) => (
                <li key={action.id} className="flex items-center justify-between gap-3 text-sm/normal">
                  <span className="text-gray-200">{action.title}</span>
                  {base.mixed ? (
                    <span className={cx('text-xs/normal font-semibold', toneText[base.perAction[i].decision])}>
                      {DECISION_META[base.perAction[i].decision].label} now
                    </span>
                  ) : null}
                </li>
              ))}
            </ul>
            {base.mixed ? (
              <p className="text-xs/normal text-gray-500">These differ today. Saving gives them all the same rule.</p>
            ) : null}
          </div>
        ) : null}

        {!isDefaultRow ? (
          <div className="flex items-center justify-between gap-3 rounded-xl border border-gp-muted/60 px-3.5 py-3">
            <span className="text-sm/normal">
              <b>Same as All agents</b>
              <span className="block text-xs/normal text-gray-500">Turn off to give {agent.name} its own rule.</span>
            </span>
            <Switch checked={inherit} onChange={toggleInherit} label="Same as All agents" disabled={readOnly} />
          </div>
        ) : null}

        <div className="flex flex-col gap-2">
          <span className="text-sm/normal text-gray-300">
            When {isDefaultRow ? 'an agent' : 'this agent'} tries to {phrase}
          </span>
          <DecisionToggle value={decision} onChange={chooseDecision} large disabled={readOnly} />
          <p className="mt-1 text-sm/normal text-gray-400" aria-live="polite">
            {sentence}.
          </p>
          {looserRows.length || looserInherited.length ? (
            <p className={cx(note, 'mt-1 border-gp-ask-tint/30 bg-gp-ask-tint/5 text-gray-200')} role="note">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-gp-ask" aria-hidden="true" />
              <span>
                Not every request gets {DECISION_META[decision].label}: a request that matches a condition marked looser
                below gets that condition&apos;s result instead.
                {looserRows.length ? ' Change or remove those conditions to apply this rule to every request.' : ''}
                {looserInherited.length ? ' Conditions from All agents can only be changed on the All agents row.' : ''}
              </span>
            </p>
          ) : null}
        </div>

        {showConditions ? (
          <div className="flex flex-col gap-2">
            <span id="conditions-heading" className="text-sm/normal text-gray-300">
              Conditions
            </span>
            {rows.length ? (
              <ul ref={list} className="flex flex-col gap-2" aria-labelledby="conditions-heading">
                {rows.map((row, i) => (
                  <ConditionRowEditor
                    key={row.key}
                    index={i}
                    row={row}
                    fields={fields}
                    organizationDomains={data.organizationDomains}
                    error={showErrors && 'error' in drafts[i] ? drafts[i].error : null}
                    notes={rowNotes(row, i)}
                    readOnly={readOnly}
                    onChange={changeRow}
                    onRemove={() => removeRow(row.key)}
                  />
                ))}
              </ul>
            ) : fields.length && !readOnly ? (
              <p className="text-xs/normal text-gray-500">
                Add a condition to give some requests a different result, such as asking you when a recipient is outside
                your organization.
              </p>
            ) : null}
            {fields.length && !readOnly && rows.length < MAX_ROWS ? (
              <span>
                <button ref={addButton} type="button" className={button('default', 'sm')} onClick={addRow}>
                  <Plus aria-hidden="true" />
                  Add condition
                </button>
              </span>
            ) : null}
            {keptOthers.length ? (
              <>
                <span className="mt-1 text-xs/normal text-gray-500">
                  Set through the API in a form this page can&apos;t edit. Saving keeps them unless you remove them.
                </span>
                <ul className="flex flex-col gap-1.5" aria-label="Other conditions">
                  {keptOthers.map((condition) => (
                    <ConditionLine
                      key={describeCondition(condition) + condition.decision}
                      condition={condition}
                      field={fieldOf(base.actions, condition)}
                      looser={isLooser(condition)}
                      onRemove={readOnly ? undefined : () => removeOther(condition)}
                    />
                  ))}
                </ul>
              </>
            ) : null}
            {inheritedConditions.length ? (
              <>
                <span className="mt-1 text-xs/normal text-gray-500">
                  From All agents, these apply to {agent.name} too:
                </span>
                <ul className="flex flex-col gap-1.5" aria-label="Conditions from All agents">
                  {inheritedConditions.map((condition) => (
                    <ConditionLine
                      key={describeCondition(condition) + condition.decision}
                      condition={condition}
                      field={fieldOf(base.actions, condition)}
                      looser={isLooser(condition)}
                    />
                  ))}
                </ul>
              </>
            ) : null}
          </div>
        ) : null}

        {readOnly ? null : (
          <RulePreviewSection
            agentId={target.agentId}
            updates={updates}
            actions={base.actions}
            phrase={phrase}
            unavailable={
              inherit && !isDefaultRow
                ? `${agent.name} follows All agents, so it has no rule of its own to preview. Change the rule above to try one out.`
                : hasErrors
                  ? 'Finish the condition rows above to preview this rule.'
                  : null
            }
          />
        )}
      </div>

      <div className="flex items-center gap-3 border-t border-gp-muted/60 px-6 pb-[max(16px,env(safe-area-inset-bottom,0px))] pt-4">
        {readOnly ? (
          <button type="button" className={cx(button('ghost'), 'ml-auto')} onClick={onClose}>
            Close
          </button>
        ) : (
          <>
            <span className="mr-auto text-xs/normal text-gray-500">Applies to new requests right away.</span>
            <button type="button" className={button('ghost')} onClick={onClose}>
              Cancel
            </button>
            <button type="button" className={button('primary')} onClick={save}>
              Save rule
            </button>
          </>
        )}
      </div>
    </>
  );
};

export default CellDrawerBody;
