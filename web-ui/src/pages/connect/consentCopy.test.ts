// Consent lines for tools narrowed by rule presets: the preset sentences the API sends show under the
// tool, replacing the vague "some requests differ" note, and a blocked tool shows none.
import { describe, expect, it } from 'vitest';

import type { ConsentTool } from '../../services/consentApi';
import { describeTool } from './consentCopy';

const commitFile: ConsentTool = {
  name: 'github_commit_file',
  action_id: 'github.commit_file',
  connector_id: 'github',
  connector_name: 'GitHub',
  title: 'Commit a file',
  risk_tier: 'WRITE',
  default_effect: 'allow',
  has_exceptions: true,
  blocked: false,
  available: true,
  limits: ['Can only use acme/web', 'Will ask you before committing to a default branch'],
};

describe('describeTool with limits', () => {
  it('lists the limits instead of the generic exceptions note', () => {
    expect(describeTool(commitFile)).toMatchObject({
      tone: 'allow',
      text: 'Can commit a file',
      detail: undefined,
      limits: ['Can only use acme/web', 'Will ask you before committing to a default branch'],
    });
  });

  it('keeps the generic note when rules differ but no preset explains how', () => {
    expect(describeTool({ ...commitFile, limits: [] })).toMatchObject({
      detail: 'Your rules treat some requests differently.',
      limits: [],
    });
    expect(describeTool({ ...commitFile, limits: undefined }).limits).toEqual([]);
  });

  it('shows no limits on a blocked tool', () => {
    expect(describeTool({ ...commitFile, blocked: true }).limits).toEqual([]);
  });
});
