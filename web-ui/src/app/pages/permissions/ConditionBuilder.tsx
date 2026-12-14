// The Permissions panel's condition builder: one editable condition row ("[Ask for approval] when
// [Recipient domains] [include one outside] [acme.com]") and the confirm-then-remove action for
// hand-written policies. List values keep each entry exactly as saved (see rules.ts, LIST_OPERATORS),
// so editing one row never splits another's entries.
import React, { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { DECISIONS, DECISION_LABEL, DECISION_TEXT } from '../../../ui';
import type { ConditionField, Decision } from '../../data/types';
import { button, cx, fieldControl, iconButton } from '../../ui/styles';
import {
  EFFECT_LEAD,
  OPERATOR_WORDS,
  addInputToEntries,
  commaParts,
  conditionSentence,
  draftToCondition,
  entryDomain,
  isAddress,
  isListOperator,
  lowerFirst,
  operatorsFor,
  withField,
  withOperator,
  withPasted,
  withRepositoryEntries,
  withoutEntry,
  type DraftRow,
} from './rules';

/** The value of a field's option in the "what to check" select; a boolean field has one per reading. */
const fieldOption = (field: string, truth: boolean) => `${field}::${truth ? 'true' : 'false'}`;

const placeholderFor = (field: ConditionField, operator: string, entries: number) => {
  if (field.kind === 'number') return '0';
  if (field.kind === 'domains') return entries ? 'Add a domain' : 'acme.com';
  if (field.format === 'repository') return entries ? 'Add a repository' : 'owner/name, such as acme/web';
  if (isListOperator(operator)) return entries ? 'Add a word or phrase' : 'A word or phrase, then Enter';
  return 'Text to look for';
};

/**
 * One condition row in the builder: "[Ask for approval] when [Recipient domains] [include one
 * outside] [acme.com]", with the row as a sentence underneath. Native selects and inputs, so it
 * works with the keyboard and screen readers as they are.
 */
export const ConditionRowEditor: React.FC<{
  index: number;
  row: DraftRow;
  fields: ConditionField[];
  organizationDomains: string[];
  /** What the user has to fix, once they tried to save. */
  error: string | null;
  onChange: (row: DraftRow) => void;
  onRemove: () => void;
}> = ({ index, row, fields, organizationDomains, error, onChange, onRemove }) => {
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
  const changeEntries = (typed: DraftRow) => {
    // A repository entry shows as it is saved (Acme/Web/ -> acme/web), so the chip is what the rule matches.
    const next = field.format === 'repository' ? withRepositoryEntries(typed) : typed;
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
      : `${EFFECT_LEAD[row.decision]} ${lowerFirst(field.label)} ${OPERATOR_WORDS[field.kind][row.operator] ?? ''}…`;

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
        'flex flex-col gap-2.5 rounded-md border bg-gp-well p-3',
        error ? 'border-gp-block-tint/50' : 'border-gp-line',
      )}
    >
      <div className="flex flex-wrap items-center gap-2">
        <select
          aria-label={`Condition ${n}: what happens`}
          className={cx(fieldControl, 'font-semibold', DECISION_TEXT[row.decision])}
          value={row.decision}
          onChange={(e) => onChange({ ...row, decision: e.target.value as Decision })}
        >
          {DECISIONS.map((d) => (
            <option key={d} value={d}>
              {DECISION_LABEL[d]}
            </option>
          ))}
        </select>
        <span className="text-sm/normal text-gp-fg-2">when</span>
        <select
          aria-label={`Condition ${n}: what to check`}
          className={cx(fieldControl, 'min-w-0 flex-1 basis-48')}
          value={fieldOption(field.field, field.kind === 'boolean' ? row.truth : true)}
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
        <button type="button" className={iconButton} aria-label={`Remove condition ${n}`} onClick={onRemove}>
          <X aria-hidden="true" />
        </button>
      </div>
      {field.kind !== 'boolean' ? (
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label={`Condition ${n}: how to compare`}
            className={cx(fieldControl, 'max-md:w-full')}
            value={row.operator}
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
      {parts ? (
        <div className="flex flex-wrap items-center gap-2 text-sm/normal text-gp-fg-2">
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
              className="flex max-w-full items-center gap-1 rounded border border-gp-fg-1/[0.14] bg-gp-raised py-0.5 pl-2 pr-0.5 text-sm/normal text-gp-fg-1"
            >
              <span className="min-w-0 whitespace-pre-wrap break-words">
                {entry}
                {field.kind === 'domains' && isAddress(entry) ? (
                  <span className="text-gp-fg-2"> · all of {entryDomain(entry)}</span>
                ) : null}
              </span>
              <button
                type="button"
                className={cx(iconButton, '!h-7 !w-7 max-md:!h-9 max-md:!w-9')}
                aria-label={`Remove “${entry}” from condition ${n}`}
                onClick={() => removeEntry(i)}
              >
                <X aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <p className="text-sm/normal text-gp-fg-1">{sentence}</p>
      {error ? (
        <p id={errorId} className="text-[13px]/normal text-gp-block">
          {error}
        </p>
      ) : null}
    </li>
  );
};

/** A button that removes hand-written policies, after the admin confirms what happens next. */
export const RemoveAction: React.FC<{
  label: string;
  consequence: string;
  confirming: boolean;
  onAsk: () => void;
  onCancel: () => void;
  onConfirm: () => void;
}> = ({ label, consequence, confirming, onAsk, onCancel, onConfirm }) =>
  confirming ? (
    <span className="flex flex-col gap-2 pl-7">
      <span className="text-sm/normal text-gp-fg-1">{consequence} The change is recorded in the decision log.</span>
      <span className="flex flex-wrap gap-2">
        <button type="button" className={button('danger', 'sm')} onClick={onConfirm}>
          Yes, {lowerFirst(label)}
        </button>
        <button type="button" className={button('ghost', 'sm')} onClick={onCancel}>
          Keep it
        </button>
      </span>
    </span>
  ) : (
    <span className="pl-7">
      <button type="button" className={button('default', 'sm')} onClick={onAsk}>
        {label}
      </button>
    </span>
  );
