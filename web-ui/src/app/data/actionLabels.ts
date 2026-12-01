// What the app calls a tool's actions, by verb: the permissions table's columns and the Overview's
// workspace defaults use these words ("Read email", not "Read"). Each connector names its own verbs
// in its manifest (served as connectors[].verb_labels); a verb it does not name keeps the generic label.
import type { Tool, VerbId } from './types';

export function actionLabel(tool: Pick<Tool, 'verbLabels'>, verb: VerbId, fallback: string): string {
  return tool.verbLabels[verb] ?? fallback;
}
