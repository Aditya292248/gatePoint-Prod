import { Ban, Check, Hand, type LucideIcon } from 'lucide-react';
import type { Decision } from '../data/types';

export const DECISIONS: Decision[] = ['allow', 'ask', 'block'];

export const DECISION_META: Record<Decision, { label: string; icon: LucideIcon }> = {
  allow: { label: 'Allow', icon: Check },
  ask: { label: 'Ask for approval', icon: Hand },
  block: { label: 'Block', icon: Ban },
};
