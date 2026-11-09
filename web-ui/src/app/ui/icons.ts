import {
  Activity,
  ArrowRight,
  Calendar,
  HardDrive,
  Hash,
  Inbox,
  Mail,
  MessageCircle,
  Terminal,
  Users,
  type LucideIcon,
} from 'lucide-react';
import type { IconName } from '../data/types';

/** Maps the icon names used in data to lucide components. */
export const ICONS: Record<IconName | 'arrow-right', LucideIcon> = {
  mail: Mail,
  calendar: Calendar,
  'hard-drive': HardDrive,
  'message-circle': MessageCircle,
  terminal: Terminal,
  users: Users,
  hash: Hash,
  activity: Activity,
  inbox: Inbox,
  'arrow-right': ArrowRight,
};
