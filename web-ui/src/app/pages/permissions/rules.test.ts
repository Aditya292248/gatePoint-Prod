// The grid logic on its own: a verb cell stands for every action of the verb, a change to the All
// agents row shows on agents that follow it (not on those with their own rule), and saving keeps
// conditions set through the API.
import { describe, expect, it } from 'vitest';

import { toPermissionsData } from '../../data/api';
import { ALL_AGENTS } from '../../data/types';
import { CHATGPT, OPENCLAW, rulesResponse } from '../../../test/rulesFixture';
import {
  applyUpdates,
  cellActions,
  cellFields,
  cellUpdates,
  conditionSentence,
  cycledUpdates,
  describePreviewChange,
  draftFromCondition,
  draftToCondition,
  fitsField,
  newDraftRow,
  operatorsFor,
  ownConditions,
  resolveCell,
  withOperator,
  withTypedEntries,
  withoutEntry,
  type DraftRow,
} from './rules';
import type { ConditionField, Decision, RuleCondition } from '../../data/types';

describe('permission grid rules', () => {
  it('groups actions by tool and verb, and shows the strictest decision when they differ', () => {
    const data = toPermissionsData(
      rulesResponse({ cells: { [`${OPENCLAW} gmail.get_message`]: { effect: 'ASK', source: 'cell' } } }),
    );

    const read = resolveCell(data, data.rules, OPENCLAW, 'gmail', 'read');
    expect(read.actions.map((action) => action.id)).toEqual(['gmail.search_messages', 'gmail.get_message']);
    expect(read).toMatchObject({ decision: 'ask', mixed: true, inherit: false });
    expect(resolveCell(data, data.rules, OPENCLAW, 'gmail', 'delete')).toMatchObject({ decision: null, actions: [] });
  });

  it('gives every action of the verb the new decision', () => {
    const data = toPermissionsData(rulesResponse());
    const updates = cycledUpdates(resolveCell(data, data.rules, ALL_AGENTS, 'gmail', 'read'));

    expect(updates).toEqual([
      { actionId: 'gmail.search_messages', decision: 'ask', conditions: [] },
      { actionId: 'gmail.get_message', decision: 'ask', conditions: [] },
    ]);
  });

  it('shows a change to All agents on agents that follow it, not on agents with their own rule', () => {
    const data = toPermissionsData(rulesResponse());
    const rules = applyUpdates(data.rules, ALL_AGENTS, [
      { actionId: 'gmail.forward', decision: 'block', conditions: [] },
    ]);

    expect(resolveCell(data, rules, ALL_AGENTS, 'gmail', 'send').decision).toBe('block');
    expect(resolveCell(data, rules, OPENCLAW, 'gmail', 'send')).toMatchObject({ decision: 'block', inherit: true });
    expect(resolveCell(data, rules, CHATGPT, 'gmail', 'send')).toMatchObject({ decision: 'allow', inherit: false });
    // The input grid is unchanged.
    expect(resolveCell(data, data.rules, OPENCLAW, 'gmail', 'send').decision).toBe('ask');
  });

  it('saves the builder rows on every action, and keeps rows it cannot show on the actions that had them', () => {
    const presence = { field: 'args.note', operator: 'exists', decision: 'block' as const };
    const external = {
      field: 'derived.external_recipients',
      operator: 'equals',
      value: true,
      decision: 'ask' as const,
    };
    const data = toPermissionsData(rulesResponse());
    const cell = resolveCell(data, data.rules, CHATGPT, 'gmail', 'send');
    cell.perAction[0] = { ...cell.perAction[0], conditions: [presence] };

    expect(cellUpdates(cell, 'allow', [external], [presence])[0].conditions).toEqual([external, presence]);
    expect(cellUpdates(cell, 'allow', [external])[0].conditions).toEqual([external]);
  });
});

describe('condition builder', () => {
  const data = toPermissionsData(rulesResponse());
  const send = cellFields(cellActions(data, 'gmail', 'send'));
  const field = (name: string) => send.find((f) => f.field === name);

  it.each([
    [
      { field: 'derived.external_recipients', operator: 'equals', value: true },
      'Ask me when any recipient is outside my organization',
    ],
    [
      { field: 'derived.external_recipients', operator: 'equals', value: false },
      'Ask me when every recipient is in my organization',
    ],
    [
      { field: 'derived.recipient_domains', operator: 'any_domain_not_in', value: ['acme.com'] },
      'Ask me when any recipient is outside acme.com',
    ],
    [
      { field: 'derived.recipient_domains', operator: 'any_domain_in', value: ['a.com', 'b.com'] },
      'Ask me when any recipient is at a.com or b.com',
    ],
    [
      { field: 'derived.recipient_count', operator: 'greater_than', value: 10 },
      'Ask me when number of recipients is more than 10',
    ],
    [
      { field: 'args.note', operator: 'contains_any', value: ['wire', 'urgent'] },
      'Ask me when note contains any of “wire” or “urgent”',
    ],
  ])('reads %j in plain words', (row, sentence) => {
    expect(conditionSentence({ ...row, decision: 'ask' }, field(row.field))).toBe(sentence);
  });

  it('falls back to the raw row for anything that does not fit its field', () => {
    const presence = { field: 'args.note', operator: 'exists', decision: 'block' as const };
    expect(fitsField(presence, field('args.note'))).toBe(false);
    expect(conditionSentence(presence, field('args.note'))).toBe('Block when args.note exists');
  });

  it('turns a draft into a condition, or says what to fix', () => {
    const row = newDraftRow(1, send, 'allow', ['acme.com']);
    expect(draftToCondition(row, send)).toEqual({
      condition: { field: 'derived.external_recipients', operator: 'equals', value: true, decision: 'ask' },
    });

    // Typed domains may be pasted several at once: a domain cannot contain a comma or a space.
    const domains = {
      ...row,
      field: 'derived.recipient_domains',
      operator: 'any_domain_not_in',
      entries: [],
      input: 'Acme.com; acme.com, b.io',
    };
    expect(draftToCondition(domains, send)).toEqual({
      condition: {
        field: 'derived.recipient_domains',
        operator: 'any_domain_not_in',
        value: ['acme.com', 'b.io'],
        decision: 'ask',
      },
    });
    expect(draftToCondition({ ...domains, input: 'acme' }, send)).toEqual({
      error: expect.stringMatching(/not a domain/),
    });

    const count = { ...row, field: 'derived.recipient_count', operator: 'greater_than', input: '-1' };
    expect(draftToCondition(count, send)).toEqual({ error: 'Enter a number of 0 or more.' });
    expect(draftToCondition({ ...count, input: ' 3 ' }, send)).toMatchObject({ condition: { value: 3 } });

    const note = { ...row, field: 'args.note', operator: 'contains', input: '   ' };
    expect(draftToCondition(note, send)).toEqual({ error: 'Enter the text to look for.' });
  });

  it('starts a new row one step stricter than the rule', () => {
    expect(newDraftRow(1, send, 'allow', []).decision).toBe('ask');
    expect(newDraftRow(1, send, 'ask', []).decision).toBe('block');
    expect(newDraftRow(1, send, 'block', []).decision).toBe('ask');
  });

  it('only offers operators the gateway allows and the page has words for', () => {
    expect(operatorsFor({ ...field('derived.recipient_domains')!, operators: ['any_domain_in', 'regex'] })).toEqual([
      'any_domain_in',
    ]);
  });

  it('says a preview change in plain words, singular and plural', () => {
    const change = { actionId: 'gmail.forward', from: 'allow', to: 'ask', count: 3 } as const;
    expect(describePreviewChange(change, 'Forward an email')).toBe(
      '3 requests to forward an email that were allowed would now ask you first',
    );
    expect(describePreviewChange({ ...change, count: 1 }, 'Forward an email')).toBe(
      '1 request to forward an email that was allowed would now ask you first',
    );
    expect(describePreviewChange({ ...change, from: 'ask', to: 'block' }, 'Read an email')).toBe(
      '3 requests to read an email that asked you first would now be blocked',
    );
    expect(describePreviewChange({ ...change, from: 'block', to: 'allow', count: 2 }, 'Create a draft')).toBe(
      '2 requests to create a draft that were blocked would now go ahead without asking',
    );
  });
});

// Audit #7: a list is kept as its entries from load to save. It used to be edited as one
// comma-joined text and split again on save, so "Acme, Inc." came back as "Acme" and "Inc." (which
// match far more) as soon as anything else on the cell was saved.
describe('condition lists keep their entries', () => {
  const data = toPermissionsData(rulesResponse());
  const send = cellFields(cellActions(data, 'gmail', 'send'));
  const fieldFor = (condition: RuleCondition) => send.find((f) => f.field === condition.field) as ConditionField;
  const load = (condition: RuleCondition, key = 0) => draftFromCondition(key, condition, fieldFor(condition));
  const save = (row: DraftRow) => {
    const result = draftToCondition(row, send);
    if (!('condition' in result)) throw new Error(result.error);
    return result.condition;
  };

  const PUNCTUATED = ['Acme, Inc.', 'say "hi"; then bye', "O'Brien & Sons", 'a,b;c\nd'];

  const saved: Array<[string, RuleCondition]> = [
    ['note contains any of', { field: 'args.note', operator: 'contains_any', value: PUNCTUATED, decision: 'allow' }],
    ['note is exactly', { field: 'args.note', operator: 'equals', value: ' Acme, Inc. ', decision: 'allow' }],
    ['note contains', { field: 'args.note', operator: 'contains', value: 'Re: "Q3"; final', decision: 'block' }],
    [
      'recipients at',
      {
        field: 'derived.recipient_domains',
        operator: 'any_domain_in',
        value: ['Acme.com', 'bob@b.io'],
        decision: 'allow',
      },
    ],
    [
      'recipients outside',
      { field: 'derived.recipient_domains', operator: 'any_domain_not_in', value: ['acme.com'], decision: 'ask' },
    ],
    ['recipient count', { field: 'derived.recipient_count', operator: 'greater_than', value: 10, decision: 'ask' }],
    [
      'outside organization',
      { field: 'derived.external_recipients', operator: 'equals', value: false, decision: 'ask' },
    ],
  ];

  it.each(saved)('%s: save, load and save again gives the same row', (_, condition) => {
    expect(fitsField(condition, fieldFor(condition))).toBe(true);
    expect(save(load(condition))).toEqual(condition);
    // And again: what was saved loads and saves unchanged.
    expect(save(load(save(load(condition))))).toEqual(condition);
  });

  it.each(saved)("%s: changing the row's effect keeps its value exactly", (_, condition) => {
    expect(save({ ...load(condition), decision: 'block' })).toEqual({ ...condition, decision: 'block' });
  });

  it('shows each entry on its own and never splits one on punctuation', () => {
    const row = load(saved[0][1]);
    expect(row.entries).toEqual(PUNCTUATED);
    expect(row.input).toBe('');
  });

  it('adds what is typed as one entry, commas and all, and removes one entry at a time', () => {
    let row = load(saved[0][1]);
    row = withTypedEntries({ ...row, input: '  Globex, LLC  ' }, 'text');
    expect(row.entries).toEqual([...PUNCTUATED, 'Globex, LLC']);
    expect(row.input).toBe('');
    // Text still in the box when saving counts as one more entry.
    expect(save({ ...row, input: 'Initech; Ltd' }).value).toEqual([...PUNCTUATED, 'Globex, LLC', 'Initech; Ltd']);
    // An entry it already has is not added twice.
    expect(withTypedEntries({ ...row, input: 'Acme, Inc.' }, 'text').entries).toEqual(row.entries);
    expect(save(withoutEntry(row, 0)).value).toEqual([...PUNCTUATED.slice(1), 'Globex, LLC']);
  });

  it('separates typed domains, which cannot contain punctuation, but keeps saved ones as they were', () => {
    const row = withTypedEntries({ ...load(saved[3][1]), input: 'C.io, d.io;e.io f.io' }, 'domains');
    expect(row.entries).toEqual(['Acme.com', 'bob@b.io', 'c.io', 'd.io', 'e.io', 'f.io']);
  });

  it('refuses a typed entry that is not a domain', () => {
    expect(draftToCondition({ ...load(saved[3][1]), input: 'Acme, Inc.' }, send)).toEqual({
      error: '“acme” is not a domain. Enter domains such as acme.com.',
    });
  });

  it('keeps the value when switching between one text and a list of them', () => {
    expect(save(withOperator(load(saved[0][1]), 'contains'))).toMatchObject({
      operator: 'contains',
      value: 'Acme, Inc.',
    });
    expect(save(withOperator(load(saved[2][1]), 'contains_any'))).toMatchObject({
      operator: 'contains_any',
      value: ['Re: "Q3"; final'],
    });
  });

  it('needs at least one entry', () => {
    const row = { ...load(saved[0][1]), entries: [] };
    expect(draftToCondition(row, send)).toEqual({ error: 'Enter at least one word or phrase.' });
    expect(draftToCondition({ ...row, input: '   ' }, send)).toEqual({ error: 'Enter at least one word or phrase.' });
  });

  // Negative case: an edit to something else on the cell never drops or loosens a saved row. The
  // cell blocks forwarding but allows notes naming "Acme, Inc."; if that row were split, the Block
  // would let through every note that merely mentions "Acme".
  describe('an edit elsewhere on the cell keeps the other rows exactly', () => {
    const acme: RuleCondition = {
      field: 'args.note',
      operator: 'contains_any',
      value: ['Acme, Inc.', 'say "hi"; then bye'],
      decision: 'allow',
    };
    const external: RuleCondition = {
      field: 'derived.external_recipients',
      operator: 'equals',
      value: true,
      decision: 'ask',
    };
    const partners: RuleCondition = {
      field: 'derived.recipient_domains',
      operator: 'any_domain_in',
      value: ['Partner.com'],
      decision: 'allow',
    };
    const WIRE_EFFECT = { allow: 'ALLOW', ask: 'ASK', block: 'BLOCK' } as const;
    const cellData = toPermissionsData(
      rulesResponse({
        cells: {
          [`${CHATGPT} gmail.forward`]: {
            source: 'cell',
            effect: 'BLOCK',
            conditions: [acme, external, partners].map(({ decision, ...rest }) => ({
              ...rest,
              effect: WIRE_EFFECT[decision],
            })),
          },
        },
      }),
    );
    const cell = resolveCell(cellData, cellData.rules, CHATGPT, 'gmail', 'send');

    type Edit = (rows: DraftRow[]) => { decision: Decision; rows: DraftRow[] };
    const edits: Array<[string, Edit]> = [
      ['nothing', (rows) => ({ decision: 'block', rows })],
      ['the rule, Block to Ask', (rows) => ({ decision: 'ask', rows })],
      ['the rule, Block to Allow', (rows) => ({ decision: 'allow', rows })],
      [
        "another row's effect, Ask to Allow",
        (rows) => ({ decision: 'block', rows: rows.map((r, i) => (i === 1 ? { ...r, decision: 'allow' } : r)) }),
      ],
      [
        "another row's domains",
        (rows) => ({
          decision: 'block',
          rows: rows.map((r, i) => (i === 2 ? withTypedEntries({ ...r, input: 'other.com' }, 'domains') : r)),
        }),
      ],
      ['away another row', (rows) => ({ decision: 'block', rows: rows.filter((_, i) => i !== 1) })],
      [
        'in a new row',
        (rows) => ({
          decision: 'block',
          rows: [...rows, newDraftRow(9, send, 'block', cellData.organizationDomains)],
        }),
      ],
    ];

    it.each(edits)('editing %s', (_, edit) => {
      const own = ownConditions(cell.perAction);
      expect(own).toEqual([acme, external, partners]);
      const { decision, rows } = edit(own.map((condition, i) => load(condition, i)));
      const updates = cellUpdates(cell, decision, rows.map(save));

      for (const update of updates) {
        // The Allow row is still there, entry for entry, with its own effect, and nothing else tests the note.
        expect(update.conditions.filter((c) => c.field === 'args.note')).toEqual([acme]);
      }
    });
  });
});
