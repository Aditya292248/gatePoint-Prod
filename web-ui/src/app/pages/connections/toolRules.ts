// What the tick on a tool's row means, in terms of its All agents grid cell. No new storage: off is
// a Block cell (so the tool is not in MCP tools/list), on is anything a call can get through.
import type { ActionRule, Decision, PermissionAction } from '../../data/types';

type Cell = Pick<ActionRule, 'decision' | 'conditions'>;

/** On: some call can run (Allow or Ask, or a Block with a condition that allows or asks). */
export const isOn = (cell: Cell) =>
  cell.decision !== 'block' || cell.conditions.some((condition) => condition.decision !== 'block');

/** What ticking a tool restores: its tier default, or Ask when that default is Block (so it is on). */
export const onDecision = (action: Pick<PermissionAction, 'defaultDecision'>): Decision =>
  action.defaultDecision === 'block' ? 'ask' : action.defaultDecision;

/** Someone set this tool by hand: its rule differs from its tier default, or it has conditions. */
export const isCustomized = (action: Pick<PermissionAction, 'defaultDecision'>, cell: Cell) =>
  cell.decision !== action.defaultDecision || cell.conditions.length > 0;
