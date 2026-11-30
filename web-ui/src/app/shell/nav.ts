import { Activity, Bot, Home, Inbox, Plug, Settings, ShieldCheck, type LucideIcon } from 'lucide-react';

export interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  /** Shows the pending-approvals count. */
  showsPending?: boolean;
  /** Other paths that belong to this item, e.g. /connect (Add agent) under Agents. */
  also?: string[];
}

export const MAIN_NAV: NavItem[] = [
  { to: '/overview', label: 'Overview', icon: Home },
  { to: '/agents', label: 'Agents', icon: Bot, also: ['/connect'] },
  { to: '/connections', label: 'Connections', icon: Plug },
  { to: '/permissions', label: 'Permissions', icon: ShieldCheck },
  { to: '/approvals', label: 'Approvals', icon: Inbox, showsPending: true },
  { to: '/activity', label: 'Activity', icon: Activity },
];

export const WORKSPACE_NAV: NavItem[] = [{ to: '/workspace/settings', label: 'Settings', icon: Settings }];

const under = (pathname: string, base: string) => pathname === base || pathname.startsWith(`${base}/`);

/** Whether a nav item is the selected one for this path. */
export const isActive = (item: NavItem, pathname: string) =>
  under(pathname, item.to) || (item.also ?? []).some((path) => under(pathname, path));

/** Pages that are not nav items, and what the header calls them. */
const PAGE_LABELS: Array<[string, string]> = [
  ['/connect', 'Add agent'],
  ['/demo/setup', 'Demo guide'],
];

/** What the header and the tab title call the page at this path. */
export const pageLabel = (pathname: string) =>
  PAGE_LABELS.find(([path]) => under(pathname, path))?.[1] ??
  [...MAIN_NAV, ...WORKSPACE_NAV].find((item) => under(pathname, item.to))?.label ??
  '';
