// The grid logic on its own: a verb cell stands for every action of the verb, a change to the All
// agents row shows on agents that follow it (not on those with their own rule), and saving keeps
// conditions set through the API.
import { describe, expect, it } from 'vitest';

import { toPermissionsData } from '../../data/api';
import { ALL_AGENTS } from '../../data/types';
import { CHATGPT, OPENCLAW, rulesResponse } from '../../../test/rulesFixture';
import { applyUpdates, cellUpdates, cycledUpdates, resolveCell } from './rules';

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

  it('keeps conditions no preset stands for, and adds a preset only with its decision', () => {
    const bulk = { field: 'derived.recipient_count', operator: 'greater_than', value: 10, decision: 'block' as const };
    const data = toPermissionsData(rulesResponse());
    const cell = resolveCell(data, data.rules, CHATGPT, 'gmail', 'send');
    cell.perAction[0] = { ...cell.perAction[0], conditions: [...cell.perAction[0].conditions, bulk] };

    expect(cellUpdates(cell, 'allow', ['external-ask'], true)[0].conditions).toEqual([
      bulk,
      { field: 'derived.external_recipients', operator: 'equals', value: true, decision: 'ask' },
    ]);
    expect(cellUpdates(cell, 'block', ['external-ask'], true)[0].conditions).toEqual([bulk]);
  });
});
