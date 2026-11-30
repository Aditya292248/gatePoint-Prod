// What the app calls each tool's actions, by verb: the permissions table's columns and the Overview's
// workspace defaults use these words ("Read email", not "Read"). A verb a tool has no name for falls
// back to the generic verb label.
import type { VerbId } from './types';

const TOOL_VERB_LABELS: Record<string, Partial<Record<VerbId, string>>> = {
  gmail: { read: 'Read email', create: 'Create draft', send: 'Forward email' },
};

/** "Read email" for Gmail's read actions; the generic label for a verb the tool has no name for. */
export function actionLabel(toolId: string, verb: VerbId, fallback: string): string {
  return TOOL_VERB_LABELS[toolId]?.[verb] ?? fallback;
}
