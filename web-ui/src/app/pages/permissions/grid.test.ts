// The Permissions overview's model: verb roll-ups, the checkbox mapping (unticked = BLOCK, ticked =
// ALLOW, ticked + Ask first = ASK), bulk toggles that keep conditions, resets, presets, risky-change
// sentences and the plain-English summary. Negative cases: a toggle never drops a condition without
// a warning, a custom (JSON) rule is never in a plan, and a change for one row never shows on
// another row it should not reach.
import { describe, expect, it } from 'vitest';

import { toPermissionsData, type RulesResponse } from '../../data/api';
import { ALL_AGENTS, type RuleCondition } from '../../data/types';
import { CHATGPT, EXTERNAL_ASK, OPENCLAW, rulesResponse, rulesWithGithubPresets } from '../../../test/rulesFixture';
import {
  affectedSentence,
  agentSummary,
  applyChanges,
  copyCondition,
  copyTargets,
  isBulk,
  currentPreset,
  decisionOf,
  draftChanges,
  draftOf,
  planPreset,
  planReset,
  planVerbToggle,
  riskSentence,
  stateOf,
  tickDecision,
  toolChanged,
  verbCell,
} from './grid';

type WireEffect = 'ALLOW' | 'ASK' | 'BLOCK';

const external = (effect: WireEffect) => ({ ...EXTERNAL_ASK, effect });
const asCondition = (effect: WireEffect, decision: RuleCondition['decision']): RuleCondition => ({
  field: EXTERNAL_ASK.field,
  operator: EXTERNAL_ASK.operator,
  value: EXTERNAL_ASK.value,
  decision,
});

const own = (effect: WireEffect, conditions: RulesResponse['cells'][number]['conditions'] = []) => ({
  effect,
  source: 'cell' as const,
  conditions,
});

describe('checkboxes and decisions', () => {
  it('maps unticked to BLOCK, ticked to ALLOW, ticked with Ask first to ASK, and back', () => {
    expect(decisionOf(false, false)).toBe('block');
    expect(decisionOf(false, true)).toBe('block');
    expect(decisionOf(true, false)).toBe('allow');
    expect(decisionOf(true, true)).toBe('ask');
    expect(stateOf('block')).toBe('off');
    expect(stateOf('allow')).toBe('allow');
    expect(stateOf('ask')).toBe('ask');
  });

  it('ticks send/share and delete-tier actions with Ask first, everything else as Allow', () => {
    const data = toPermissionsData(rulesResponse({ withGithub: true }));
    const byId = (id: string) => data.actions.find((action) => action.id === id)!;
    expect(tickDecision(byId('gmail.search_messages'))).toBe('allow');
    expect(tickDecision(byId('gmail.create_draft'))).toBe('allow');
    expect(tickDecision(byId('gmail.forward'))).toBe('ask');
    expect(tickDecision(byId('github.delete_branch'))).toBe('ask');
  });
});

describe('verb roll-ups', () => {
  it('rolls up off, allowed, ask, mixed and no actions, with the condition count', () => {
    const data = toPermissionsData(
      rulesResponse({
        withGithub: true,
        cells: {
          [`* gmail.forward`]: own('ASK', [external('BLOCK')]),
          [`${OPENCLAW} gmail.get_message`]: own('BLOCK'),
        },
      }),
    );
    const cell = (agent: string, tool: string, verb: Parameters<typeof verbCell>[4]) =>
      verbCell(data, data.rules, agent, tool, verb);

    expect(cell(ALL_AGENTS, 'gmail', 'read')).toMatchObject({ rollUp: 'allow', allTicked: true, conditionCount: 0 });
    expect(cell(ALL_AGENTS, 'gmail', 'send')).toMatchObject({ rollUp: 'ask', allTicked: true, conditionCount: 1 });
    expect(cell(ALL_AGENTS, 'gmail', 'update')).toMatchObject({ rollUp: 'none', allTicked: false });
    expect(cell(ALL_AGENTS, 'github', 'delete')).toMatchObject({ rollUp: 'off', allTicked: false });
    // OpenClaw: one Read action off of its own, the other still the default's Allow.
    expect(cell(OPENCLAW, 'gmail', 'read')).toMatchObject({ rollUp: 'mixed', allTicked: false, inherits: 'some' });
  });

  it('rolls up Allow next to Ask as Mixed: every action is on, but they decide differently', () => {
    const data = toPermissionsData(
      rulesResponse({
        cells: {
          [`${CHATGPT} gmail.search_messages`]: own('ALLOW'),
          [`${CHATGPT} gmail.get_message`]: own('ASK'),
        },
      }),
    );
    expect(verbCell(data, data.rules, CHATGPT, 'gmail', 'read')).toMatchObject({ rollUp: 'mixed', allTicked: true });
    // The workspace default is untouched and still reads Allowed.
    expect(verbCell(data, data.rules, ALL_AGENTS, 'gmail', 'read').rollUp).toBe('allow');
  });

  it('says whether an agent takes a cell from the workspace default, sets it, or partly sets it', () => {
    const data = toPermissionsData(rulesResponse());
    expect(verbCell(data, data.rules, OPENCLAW, 'gmail', 'send').inherits).toBe('all');
    expect(verbCell(data, data.rules, CHATGPT, 'gmail', 'send').inherits).toBe('none');
    // The workspace default never "inherits".
    expect(verbCell(data, data.rules, ALL_AGENTS, 'gmail', 'send').inherits).toBe('none');
  });
});

describe('clicking a verb cell', () => {
  it('turns a fully ticked cell off for every action under the verb', () => {
    const data = toPermissionsData(rulesResponse());
    const plan = planVerbToggle(data, ALL_AGENTS, verbCell(data, data.rules, ALL_AGENTS, 'gmail', 'read'));
    expect(plan).toEqual({
      changes: [
        { actionId: 'gmail.search_messages', decision: 'block', conditions: [] },
        { actionId: 'gmail.get_message', decision: 'block', conditions: [] },
      ],
      warnings: [],
      affected: [
        { actionId: 'gmail.search_messages', title: 'Search email', from: 'allow', to: 'block', keptConditions: 0 },
        { actionId: 'gmail.get_message', title: 'Read an email', from: 'allow', to: 'block', keptConditions: 0 },
      ],
    });
  });

  it("keeps each action's conditions when it turns them on", () => {
    const data = toPermissionsData(
      rulesResponse({ cells: { [`${CHATGPT} gmail.forward`]: own('BLOCK', [external('BLOCK')]) } }),
    );
    const plan = planVerbToggle(data, CHATGPT, verbCell(data, data.rules, CHATGPT, 'gmail', 'send'));
    // Forwarding is send/share, so ticking it asks first; the Block condition stays exactly as it was.
    expect(plan.changes).toEqual([
      { actionId: 'gmail.forward', decision: 'ask', conditions: [asCondition('BLOCK', 'block')] },
    ]);
    expect(plan.warnings).toEqual([]);
  });

  it('never drops a condition silently: one that would loosen Off is removed with a warning', () => {
    // ChatGPT: forward is Allow with "Ask for approval when any recipient is outside my organization".
    const data = toPermissionsData(rulesResponse());
    const plan = planVerbToggle(data, CHATGPT, verbCell(data, data.rules, CHATGPT, 'gmail', 'send'));
    expect(plan.changes).toEqual([{ actionId: 'gmail.forward', decision: 'block', conditions: [] }]);
    expect(plan.warnings).toEqual([
      'Removes the condition “Ask for approval when any recipient is outside my organization” from forward an email, since it would let some requests through.',
    ]);
  });

  it('keeps a stricter condition when turning a cell off, and the list entries exactly', () => {
    const acme = {
      field: 'args.note',
      operator: 'contains_any',
      value: ['Acme, Inc.', 'say "hi"; then bye'],
      effect: 'BLOCK' as const,
    };
    const data = toPermissionsData(rulesResponse({ cells: { [`* gmail.forward`]: own('ASK', [acme]) } }));
    const plan = planVerbToggle(data, ALL_AGENTS, verbCell(data, data.rules, ALL_AGENTS, 'gmail', 'send'));
    expect(plan.changes).toEqual([
      {
        actionId: 'gmail.forward',
        decision: 'block',
        conditions: [
          {
            field: 'args.note',
            operator: 'contains_any',
            value: ['Acme, Inc.', 'say "hi"; then bye'],
            decision: 'block',
          },
        ],
      },
    ]);
  });

  it('asks before changing a mixed cell, and only turns on the actions that are off', () => {
    const data = toPermissionsData(rulesResponse({ cells: { [`* gmail.get_message`]: own('BLOCK') } }));
    const plan = planVerbToggle(data, ALL_AGENTS, verbCell(data, data.rules, ALL_AGENTS, 'gmail', 'read'));
    expect(plan.changes).toEqual([{ actionId: 'gmail.get_message', decision: 'allow', conditions: [] }]);
    expect(plan.warnings[0]).toMatch(
      /^Gmail · Read is set differently per action \(Search email: Allowed, Read an email: Off\)/,
    );
  });

  it('gives an agent that follows the default its own rule, even where the decision stays', () => {
    const data = toPermissionsData(rulesResponse({ cells: { [`${OPENCLAW} gmail.get_message`]: own('BLOCK') } }));
    const plan = planVerbToggle(data, OPENCLAW, verbCell(data, data.rules, OPENCLAW, 'gmail', 'read'));
    expect(plan.changes.map((change) => change.actionId)).toEqual(['gmail.search_messages', 'gmail.get_message']);
  });

  it('warns that a workspace default condition still applies when an agent turns a cell off', () => {
    const data = toPermissionsData(rulesResponse({ cells: { [`* gmail.forward`]: own('BLOCK', [EXTERNAL_ASK]) } }));
    // OpenClaw follows the default; the default's rows show up as inherited conditions.
    data.rules[OPENCLAW]['gmail.forward'] = {
      ...data.rules[OPENCLAW]['gmail.forward'],
      decision: 'allow',
      inheritedConditions: [asCondition('ASK', 'ask')],
    };
    const plan = planVerbToggle(data, OPENCLAW, verbCell(data, data.rules, OPENCLAW, 'gmail', 'send'));
    expect(plan.warnings).toContain(
      "The workspace default's condition “Ask for approval when any recipient is outside my organization” still applies to OpenClaw · Sam for forward an email.",
    );
  });

  it('leaves a custom (JSON) rule out of the plan', () => {
    const data = toPermissionsData(rulesResponse());
    // OpenClaw's draft rule is custom.
    const plan = planVerbToggle(data, OPENCLAW, verbCell(data, data.rules, OPENCLAW, 'gmail', 'create'));
    expect(plan.changes).toEqual([]);
  });
});

describe('risky changes', () => {
  it('states the consequence of turning on a delete-tier action and of turning Ask first off for sending', () => {
    const data = toPermissionsData(rulesResponse({ withGithub: true }));
    const del = data.actions.find((action) => action.id === 'github.delete_branch')!;
    const fwd = data.actions.find((action) => action.id === 'gmail.forward')!;
    expect(riskSentence(data, CHATGPT, del, 'block', 'ask')).toBe(
      "ChatGPT · Priya will be able to delete a branch once you approve each request. Deleting can't be undone.",
    );
    expect(riskSentence(data, ALL_AGENTS, fwd, 'ask', 'allow')).toBe(
      'Every agent that follows the workspace default will forward an email without asking you first.',
    );
    // Safer changes need no confirmation.
    expect(riskSentence(data, CHATGPT, del, 'ask', 'block')).toBeNull();
    expect(riskSentence(data, CHATGPT, fwd, 'allow', 'ask')).toBeNull();
  });

  it('puts the delete-tier sentence on a verb toggle that turns Delete on', () => {
    const data = toPermissionsData(rulesResponse({ withGithub: true }));
    const plan = planVerbToggle(data, ALL_AGENTS, verbCell(data, data.rules, ALL_AGENTS, 'github', 'delete'));
    expect(plan.changes).toEqual([{ actionId: 'github.delete_branch', decision: 'ask', conditions: [] }]);
    expect(plan.warnings).toEqual([
      "Every agent that follows the workspace default will be able to delete a branch once you approve each request. Deleting can't be undone.",
    ]);
  });
});

describe('reset to default', () => {
  it("resets only the agent's own rules, and warns about the conditions that go with them", () => {
    const data = toPermissionsData(rulesResponse());
    const gmail = data.actions.filter((action) => action.toolId === 'gmail');
    const plan = planReset(data, data.rules, CHATGPT, gmail);
    expect(plan.changes).toEqual([{ actionId: 'gmail.forward', reset: true }]);
    expect(plan.warnings).toEqual([
      "Removes ChatGPT · Priya's own condition “Ask for approval when any recipient is outside my organization” from forward an email.",
    ]);
    // The workspace default has nothing to reset to.
    expect(planReset(data, data.rules, ALL_AGENTS, gmail).changes).toEqual([]);
  });

  it('shows a reset agent with the default again, and leaves the workspace default as it was', () => {
    const data = toPermissionsData(rulesResponse());
    const rules = applyChanges(data.rules, CHATGPT, [{ actionId: 'gmail.forward', reset: true }]);
    expect(rules[CHATGPT]['gmail.forward']).toMatchObject({ decision: 'ask', source: 'inherited', conditions: [] });
    expect(rules[ALL_AGENTS]['gmail.forward']).toEqual(data.rules[ALL_AGENTS]['gmail.forward']);
  });

  it('a change to an agent never changes the workspace default, and a default change reaches only agents that follow it', () => {
    const data = toPermissionsData(rulesResponse());
    const agentOnly = applyChanges(data.rules, OPENCLAW, [
      { actionId: 'gmail.forward', decision: 'block', conditions: [] },
    ]);
    expect(agentOnly[ALL_AGENTS]).toEqual(data.rules[ALL_AGENTS]);
    expect(agentOnly[CHATGPT]).toEqual(data.rules[CHATGPT]);

    const defaultOnly = applyChanges(data.rules, ALL_AGENTS, [
      { actionId: 'gmail.forward', decision: 'block', conditions: [] },
    ]);
    expect(defaultOnly[OPENCLAW]['gmail.forward'].decision).toBe('block');
    // ChatGPT has its own forward rule, so it keeps it.
    expect(defaultOnly[CHATGPT]['gmail.forward']).toMatchObject({ decision: 'allow', source: 'own' });
  });
});

describe('presets', () => {
  it('recognises the preset a row matches, else Custom', () => {
    const data = toPermissionsData(rulesResponse());
    // Workspace default: read Allow, draft Ask, forward Ask.
    expect(currentPreset(data, data.rules, ALL_AGENTS)).toBe('full-approvals');
    expect(currentPreset(data, data.rules, CHATGPT)).toBe('custom');
  });

  it('plans the whole row as one batch, pinning every action for an agent and skipping custom rules', () => {
    const data = toPermissionsData(rulesResponse());
    const plan = planPreset(data, data.rules, OPENCLAW, 'assistant');
    expect(plan.changes).toEqual([
      { actionId: 'gmail.search_messages', decision: 'allow', conditions: [] },
      { actionId: 'gmail.get_message', decision: 'allow', conditions: [] },
      { actionId: 'gmail.forward', decision: 'ask', conditions: [] },
    ]);
    expect(plan.warnings[0]).toBe(
      'OpenClaw · Sam: Read and Create are on. Update and Send / Share ask first. Delete is off.',
    );
    expect(plan.warnings).toContain(
      "Leaves Create a draft as they are: they are custom JSON policies this page can't change.",
    );
  });

  it('read-only drops a looser condition with a warning instead of keeping it', () => {
    const data = toPermissionsData(rulesResponse());
    const plan = planPreset(data, data.rules, CHATGPT, 'read-only');
    expect(plan.changes.find((change) => change.actionId === 'gmail.forward')).toEqual({
      actionId: 'gmail.forward',
      decision: 'block',
      conditions: [],
    });
    expect(plan.warnings.some((line) => line.startsWith('Removes the condition'))).toBe(true);
  });
});

describe('the side panel draft', () => {
  it('saves only changed actions, to the row being edited, with their conditions', () => {
    const data = toPermissionsData(rulesResponse());
    const gmail = data.actions.filter((action) => action.toolId === 'gmail');
    const drafts = Object.fromEntries(gmail.map((action) => [action.id, draftOf(data.rules, CHATGPT, action)]));
    expect(draftChanges(data.rules, CHATGPT, gmail, drafts)).toEqual([]);

    // Ask first on: ALLOW becomes ASK, and the condition stays.
    drafts['gmail.forward'] = { ...drafts['gmail.forward'], decision: decisionOf(true, true) };
    expect(draftChanges(data.rules, CHATGPT, gmail, drafts)).toEqual([
      { actionId: 'gmail.forward', decision: 'ask', conditions: [asCondition('ASK', 'ask')] },
    ]);
  });

  it('resets an action the agent no longer owns, and leaves actions that follow the default alone', () => {
    const data = toPermissionsData(rulesResponse());
    const gmail = data.actions.filter((action) => action.toolId === 'gmail');
    const drafts = Object.fromEntries(gmail.map((action) => [action.id, draftOf(data.rules, CHATGPT, action)]));
    drafts['gmail.forward'] = { decision: 'ask', conditions: [], own: false };
    expect(draftChanges(data.rules, CHATGPT, gmail, drafts)).toEqual([{ actionId: 'gmail.forward', reset: true }]);
  });

  it('never includes a custom rule', () => {
    const data = toPermissionsData(rulesResponse());
    const gmail = data.actions.filter((action) => action.toolId === 'gmail');
    const drafts = Object.fromEntries(gmail.map((action) => [action.id, draftOf(data.rules, OPENCLAW, action)]));
    drafts['gmail.create_draft'] = { decision: 'allow', conditions: [], own: true };
    expect(draftChanges(data.rules, OPENCLAW, gmail, drafts)).toEqual([]);
  });
});

describe('filters and the summary', () => {
  it('counts a connector as changed when an agent has a rule of its own, or the default differs from the built-in one', () => {
    const data = toPermissionsData(rulesResponse({ withGithub: true }));
    expect(toolChanged(data, data.rules, CHATGPT, 'gmail')).toBe(true);
    expect(toolChanged(data, data.rules, CHATGPT, 'github')).toBe(false);
    expect(toolChanged(data, data.rules, ALL_AGENTS, 'gmail')).toBe(false);
    const changed = applyChanges(data.rules, ALL_AGENTS, [
      { actionId: 'github.list_repos', decision: 'block', conditions: [] },
    ]);
    expect(toolChanged(data, changed, ALL_AGENTS, 'github')).toBe(true);
  });

  it('describes an agent in plain English, in the consent screen words', () => {
    const data = toPermissionsData(rulesResponse({ withGithub: true }));
    expect(agentSummary(data, data.rules, CHATGPT)).toBe(
      "ChatGPT · Priya can search email, read an email, forward an email and list repositories, will ask you before it can create a draft, forward an email when any recipient is outside my organization, open an issue and commit a file, and can't delete anything.",
    );
    expect(agentSummary(data, data.rules, ALL_AGENTS)).toMatch(/^By default, an agent can search email/);
  });
});

describe('bulk edits are explicit', () => {
  it('lists every action a verb toggle changes, with what it keeps', () => {
    const data = toPermissionsData(
      rulesResponse({ cells: { [`${CHATGPT} gmail.search_messages`]: own('BLOCK', [external('BLOCK')]) } }),
    );
    const plan = planVerbToggle(data, CHATGPT, verbCell(data, data.rules, CHATGPT, 'gmail', 'read'));
    expect(isBulk(plan)).toBe(true);
    expect(plan.affected.map(affectedSentence)).toEqual([
      'Search email: Off → Allowed, keeps 1 condition',
      // Followed the default before; gets a rule of its own now.
      'Read an email: workspace default → Allowed',
    ]);
  });

  it('is not bulk when one action changes', () => {
    const data = toPermissionsData(rulesResponse());
    const plan = planVerbToggle(data, ALL_AGENTS, verbCell(data, data.rules, ALL_AGENTS, 'gmail', 'send'));
    expect(plan.changes).toHaveLength(1);
    expect(isBulk(plan)).toBe(false);
  });
});

describe('copying a condition to other actions', () => {
  const onlyWeb: RuleCondition = { field: 'derived.repo', operator: 'not_in', value: ['acme/web'], decision: 'block' };
  const titleWip: RuleCondition = { field: 'args.title', operator: 'contains', value: 'wip', decision: 'block' };

  function setupGithub() {
    const data = toPermissionsData(
      rulesWithGithubPresets({
        ['* github.create_issue']: {
          effect: 'ASK',
          conditions: [{ field: 'args.title', operator: 'contains', value: 'wip', effect: 'BLOCK' }],
        },
      }),
    );
    const actions = data.actions.filter((action) => action.toolId === 'github');
    const drafts = Object.fromEntries(actions.map((action) => [action.id, draftOf(data.rules, ALL_AGENTS, action)]));
    drafts['github.get_file'] = { ...drafts['github.get_file'], conditions: [onlyWeb] };
    return { data, actions, drafts };
  }

  it('offers Only these repos only to actions with the repository fact', () => {
    const { data, actions, drafts } = setupGithub();
    const targets = copyTargets(data.rules, ALL_AGENTS, actions, drafts, 'github.get_file', onlyWeb);
    expect(Object.fromEntries(targets.map((target) => [target.action.id, target.status]))).toEqual({
      'github.list_repos': 'no-field',
      'github.search_issues': 'no-field',
      'github.create_issue': 'ready',
      'github.create_pull_request': 'ready',
    });
  });

  it('negative case: never adds it to a Read action without the fact, even when named, and keeps unrelated conditions', () => {
    const { data, actions, drafts } = setupGithub();
    const targets = copyTargets(data.rules, ALL_AGENTS, actions, drafts, 'github.get_file', onlyWeb);
    const next = copyCondition(
      drafts,
      targets,
      ['github.search_issues', 'github.list_repos', 'github.create_issue'],
      onlyWeb,
    );
    expect(next['github.search_issues']).toEqual(drafts['github.search_issues']);
    expect(next['github.list_repos']).toEqual(drafts['github.list_repos']);
    expect(next['github.create_issue']).toEqual({ decision: 'ask', own: true, conditions: [titleWip, onlyWeb] });
    expect(next['github.create_pull_request']).toEqual(drafts['github.create_pull_request']);
    // Saved, only the picked action changes, under its own id, for this one scope.
    expect(draftChanges(data.rules, ALL_AGENTS, actions, next)).toEqual([
      { actionId: 'github.get_file', decision: 'allow', conditions: [onlyWeb] },
      { actionId: 'github.create_issue', decision: 'ask', conditions: [titleWip, onlyWeb] },
    ]);
  });

  it('does not offer it twice', () => {
    const { data, actions, drafts } = setupGithub();
    drafts['github.create_issue'] = { ...drafts['github.create_issue'], conditions: [titleWip, onlyWeb] };
    const targets = copyTargets(data.rules, ALL_AGENTS, actions, drafts, 'github.get_file', onlyWeb);
    expect(targets.find((target) => target.action.id === 'github.create_issue')?.status).toBe('has-it');
  });
});
