import {
  Activity,
  Bot,
  Cable,
  Home,
  Inbox,
  Plug,
  Settings,
  ShieldCheck,
  UserCheck,
  Users,
  type LucideIcon,
} from 'lucide-react';

export interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  /** Shows the pending-approvals count. */
  showsPending?: boolean;
}

export const MAIN_NAV: NavItem[] = [
  { to: '/overview', label: 'Overview', icon: Home },
  { to: '/agents', label: 'Agents', icon: Bot },
  // The /mcp URL and each client's steps: the page people need first, and come back to for the URL.
  { to: '/connect', label: 'Connect an agent', icon: Cable },
  { to: '/connections', label: 'Tools', icon: Plug },
  { to: '/permissions', label: 'Permissions', icon: ShieldCheck },
  // What the signed-in member's agents may do, and where they make it stricter for themselves.
  { to: '/my-permissions', label: 'My permissions', icon: UserCheck },
  { to: '/approvals', label: 'Approvals', icon: Inbox, showsPending: true },
  { to: '/activity', label: 'Activity', icon: Activity },
];

export const WORKSPACE_NAV: NavItem[] = [
  { to: '/workspace/people', label: 'People', icon: Users },
  { to: '/workspace/settings', label: 'Settings', icon: Settings },
];

const under = (pathname: string, base: string) => pathname === base || pathname.startsWith(`${base}/`);

/** Whether a nav item is the selected one for this path. */
export const isActive = (item: NavItem, pathname: string) => under(pathname, item.to);

/** Pages that are not nav items, and what the header calls them. */
const PAGE_LABELS: Array<[string, string]> = [['/demo/setup', 'Demo guide']];

/** What the header and the tab title call the page at this path. */
export const pageLabel = (pathname: string) =>
  PAGE_LABELS.find(([path]) => under(pathname, path))?.[1] ??
  [...MAIN_NAV, ...WORKSPACE_NAV].find((item) => under(pathname, item.to))?.label ??
  '';
