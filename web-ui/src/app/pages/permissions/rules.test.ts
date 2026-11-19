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
  draftToCondition,
  fitsField,
  newDraftRow,
  operatorsFor,
  resolveCell,
} from './rules';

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

    const domains = {
      ...row,
      field: 'derived.recipient_domains',
      operator: 'any_domain_not_in',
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
