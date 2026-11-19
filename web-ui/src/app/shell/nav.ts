import { Activity, Bot, Home, Inbox, Link2, Plug, Settings, ShieldCheck, Users, type LucideIcon } from 'lucide-react';

export interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  /** Shows the pending-approvals count. */
  showsPending?: boolean;
}

export const MAIN_NAV: NavItem[] = [
  { to: '/home', label: 'Home', icon: Home },
  { to: '/connect', label: 'Connect AI', icon: Link2 },
  { to: '/connections', label: 'Connections', icon: Plug },
  { to: '/agents', label: 'Agents', icon: Bot },
  { to: '/permissions', label: 'Permissions', icon: ShieldCheck },
  { to: '/approvals', label: 'Approvals', icon: Inbox, showsPending: true },
  { to: '/activity', label: 'Activity', icon: Activity },
];

export const WORKSPACE_NAV: NavItem[] = [
  { to: '/workspace/people', label: 'People', icon: Users },
  { to: '/workspace/settings', label: 'Settings', icon: Settings },
];

export const pageLabel = (pathname: string) =>
  [...MAIN_NAV, ...WORKSPACE_NAV].find((item) => pathname === item.to || pathname.startsWith(`${item.to}/`))?.label ??
  '';
