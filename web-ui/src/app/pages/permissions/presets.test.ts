// The builder's GitHub presets on the web side: a saved row that matches a preset reads as its
// sentence, a preset adds an ordinary row, and repositories are saved as the gateway derives them
// (lowercase owner/name). Negative cases: "Acme/Web/" is saved as "acme/web", never as typed (a Block
// row on the typed spelling would never match), and a non-repository is refused before saving.
import { describe, expect, it } from 'vitest';

import { toPermissionsData, type RulesResponse } from '../../data/api';
import type { ConditionField, RuleCondition } from '../../data/types';
import { rulesResponse } from '../../../test/rulesFixture';
import {
  cellFields,
  cellPresets,
  conditionSentence,
  draftToCondition,
  isRepository,
  normalizeRepository,
  presetDraftRow,
  presetOf,
  withRepositoryEntries,
} from './rules';

type WirePresets = NonNullable<RulesResponse['actions'][number]['condition_presets']>;

const PRESETS: WirePresets = [
  {
    id: 'only_repos',
    label: 'Only these repos',
    description: 'Any other repository is refused.',
    field: 'derived.repo',
    operator: 'not_in',
    value: null,
    effect: 'BLOCK',
    entry_label: 'Repositories (owner/name)',
    sentences: {
      BLOCK: 'Can only use {values}',
      ASK: 'Will ask you before using a repository other than {values}',
      ALLOW: 'Won’t ask before using a repository other than {values}',
    },
  },
  {
    id: 'never_default_branch',
    label: 'Ask before targeting the default branch',
    description: 'Holds a call that targets the default branch.',
    field: 'derived.is_default_branch',
    operator: 'equals',
    value: true,
    effect: 'ASK',
    entry_label: null,
    sentences: {
      ASK: 'Will ask you before committing to a default branch',
      BLOCK: 'Blocked from committing to a default branch',
      ALLOW: 'Won’t ask before committing to a default branch',
    },
  },
];

// The gateway's github.commit_file, with two of its fields and two presets.
function commitFileFields(): ConditionField[] {
  const response = rulesResponse();
  response.actions.push({
    id: 'github.commit_file',
    connector_id: 'gmail',
    verb: 'send',
    title: 'Commit a file',
    risk_tier: 'WRITE',
    default_effect: 'ASK',
    args: ['repo', 'path', 'branch'],
    condition_fields: [
      {
        field: 'derived.repo',
        kind: 'text',
        label: 'Repository (owner/name)',
        false_label: null,
        format: 'repository',
        operators: ['contains', 'contains_any', 'equals', 'prefix', 'suffix', 'in', 'not_in'],
      },
      {
        field: 'derived.is_default_branch',
        kind: 'boolean',
        label: 'It targets the default branch',
        false_label: 'It targets another branch',
        operators: ['equals'],
      },
    ],
    condition_presets: PRESETS,
  });
  const data = toPermissionsData(response);
  const action = data.actions.find((a) => a.id === 'github.commit_file');
  if (!action) throw new Error('github.commit_file missing');
  return cellFields([action]);
}

const fieldNamed = (fields: ConditionField[], name: string) => {
  const field = fields.find((f) => f.field === name);
  if (!field) throw new Error(`${name} missing`);
  return field;
};

describe('presets from the rules API', () => {
  it('attach to the field they test, in the order the gateway lists them', () => {
    const fields = commitFileFields();
    expect(fieldNamed(fields, 'derived.repo').format).toBe('repository');
    expect(cellPresets(fields).map((p) => [p.id, p.decision])).toEqual([
      ['only_repos', 'block'],
      ['never_default_branch', 'ask'],
    ]);
  });

  it('add an ordinary row with the preset field, operator and effect', () => {
    const [onlyRepos, defaultBranch] = cellPresets(commitFileFields());
    expect(presetDraftRow(7, onlyRepos)).toMatchObject({
      key: 7,
      field: 'derived.repo',
      operator: 'not_in',
      entries: [],
      decision: 'block',
    });
    expect(presetDraftRow(8, defaultBranch)).toMatchObject({
      field: 'derived.is_default_branch',
      operator: 'equals',
      truth: true,
      decision: 'ask',
    });
  });
});

describe('preset rows read as plain sentences', () => {
  const fields = commitFileFields();
  const repo = fieldNamed(fields, 'derived.repo');
  const branch = fieldNamed(fields, 'derived.is_default_branch');

  it.each<[RuleCondition, string]>([
    [{ field: 'derived.repo', operator: 'not_in', value: ['acme/web'], decision: 'block' }, 'Can only use acme/web'],
    [
      { field: 'derived.repo', operator: 'not_in', value: ['acme/web', 'acme/docs'], decision: 'ask' },
      'Will ask you before using a repository other than acme/web or acme/docs',
    ],
    [
      { field: 'derived.is_default_branch', operator: 'equals', value: true, decision: 'ask' },
      'Will ask you before committing to a default branch',
    ],
    [
      { field: 'derived.is_default_branch', operator: 'equals', value: true, decision: 'block' },
      'Blocked from committing to a default branch',
    ],
  ])('%j', (condition, sentence) => {
    expect(conditionSentence(condition, condition.field === 'derived.repo' ? repo : branch)).toBe(sentence);
  });

  it('a row that is not a preset reads as the generic sentence', () => {
    const otherBranch: RuleCondition = {
      field: 'derived.is_default_branch',
      operator: 'equals',
      value: false,
      decision: 'ask',
    };
    expect(presetOf(otherBranch, branch)).toBeUndefined();
    expect(conditionSentence(otherBranch, branch)).toBe('Ask for approval when it targets another branch');
    const oneOf: RuleCondition = { field: 'derived.repo', operator: 'in', value: ['acme/web'], decision: 'block' };
    expect(conditionSentence(oneOf, repo)).toBe('Block when repository (owner/name) is one of “acme/web”');
  });
});

describe('repository entries are saved as the gateway derives them', () => {
  const fields = commitFileFields();
  const [onlyRepos] = cellPresets(fields);
  const rowWith = (entries: string[], input = '') => ({ ...presetDraftRow(1, onlyRepos), entries, input });

  it.each([
    ['different case', ['Acme/Web']],
    ['a trailing slash', ['acme/web/']],
    ['case and a trailing slash', ['ACME/WEB/']],
    ['a GitHub URL', ['https://github.com/acme/web']],
    ['a duplicate in another spelling', ['acme/web', 'Acme/Web/']],
  ])('%s -> acme/web', (_label, entries) => {
    expect(draftToCondition(rowWith(entries), fields)).toEqual({
      condition: { field: 'derived.repo', operator: 'not_in', value: ['acme/web'], decision: 'block' },
    });
  });

  it('splits what is left in the box on commas and spaces', () => {
    expect(draftToCondition(rowWith([], 'acme/web, Acme/Docs'), fields)).toEqual({
      condition: { field: 'derived.repo', operator: 'not_in', value: ['acme/web', 'acme/docs'], decision: 'block' },
    });
  });

  it.each<[string, string[], RegExp]>([
    ['no entries', [], /at least one repository/],
    ['a name without an owner', ['web'], /“web” is not a repository/],
    ['a path inside a repository', ['acme/web/src'], /not a repository/],
  ])('refuses %s', (_label, entries, error) => {
    const result = draftToCondition(rowWith(entries), fields);
    expect('error' in result ? result.error : '').toMatch(error);
  });

  it('keeps part of a name for a prefix row, lowercased', () => {
    const row = { ...presetDraftRow(1, onlyRepos), operator: 'prefix', input: 'Acme/' };
    expect(draftToCondition(row, fields)).toEqual({
      condition: { field: 'derived.repo', operator: 'prefix', value: 'acme/', decision: 'block' },
    });
  });

  it('shows entries as they will be saved, without repeats', () => {
    expect(withRepositoryEntries(rowWith(['Acme/Web/', 'acme/web', 'ACME/Docs'])).entries).toEqual([
      'acme/web',
      'acme/docs',
    ]);
  });

  it('normalizes and recognizes repositories like the gateway', () => {
    expect(normalizeRepository(' Acme/Web.git ')).toBe('acme/web');
    expect(isRepository('acme/web')).toBe(true);
    expect(isRepository('acme/..')).toBe(false);
    expect(isRepository('-acme/web')).toBe(false);
  });
});
