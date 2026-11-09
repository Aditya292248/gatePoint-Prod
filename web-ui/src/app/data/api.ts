// The one place the signed-in app gets its data. Every function returns what the
// matching gateway endpoint will return; for now they resolve sample data from ./mock.ts.
// To go live, replace each body with a fetch to API_BASE_URL (see ../../config.ts).
import { mockHome, mockPermissions, mockPreview, mockShell } from './mock';
import type { Decision, HomeData, PermissionsData, Rule, RuleKey, RulePreview, ShellData, VerbId } from './types';

/**
 * Pages whose data still comes from ./mock.ts. They show a "Sample data" tag.
 * Set a page to false once its fetcher calls the gateway.
 */
export const SAMPLE_DATA = { home: true, permissions: true } as const;

const clone = <T>(value: T): T => structuredClone(value);

/** Workspace, signed-in user and the approvals badge. Future: GET /v1/app/shell */
export async function fetchShell(): Promise<ShellData> {
  return clone(mockShell);
}

/** Signed-in home. Future: GET /v1/app/home */
export async function fetchHome(): Promise<HomeData> {
  return clone(mockHome);
}

/** Tools, agents and rules for the permission grid. Future: GET /v1/permissions */
export async function fetchPermissions(): Promise<PermissionsData> {
  return clone(mockPermissions);
}

/**
 * Save one agent's rule, or pass `null` to drop it so the agent follows All agents again.
 * Future: PUT / DELETE /v1/permissions/:agentId/:ruleKey
 */
export async function saveRule(agentId: string, key: RuleKey, rule: Rule | null): Promise<void> {
  const rules = mockPermissions.rules;
  if (rule === null) {
    delete rules[agentId]?.[key];
    return;
  }
  rules[agentId] = { ...rules[agentId], [key]: clone(rule) };
}

/** How the last requests of this kind would have gone under a draft rule. Future: POST /v1/permissions/preview */
export async function previewRule(input: {
  agentId: string;
  toolId: string;
  verb: VerbId;
  decision: Decision;
  conditions: string[];
}): Promise<RulePreview | null> {
  return mockPreview(input.agentId, input.toolId, input.verb, input.decision, input.conditions);
}
