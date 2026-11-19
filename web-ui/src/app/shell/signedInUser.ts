import type { AuthUser } from '../../context/AuthContext';
import type { TenantInfo } from '../data/api';
import type { ShellData } from '../data/types';

const ROLE_LABELS: Record<TenantInfo['role'], string> = { ADMIN: 'Admin', REVIEWER: 'Reviewer', VIEWER: 'Viewer' };

/** "priya.shah@acme.com" -> "Priya"; "Priya Shah" -> "Priya". */
const firstNameOf = (displayName: string) => {
  const base = displayName.includes('@') ? displayName.split('@')[0].split(/[._-]/)[0] : displayName.split(/\s+/)[0];
  return base ? base.charAt(0).toUpperCase() + base.slice(1) : displayName;
};

/**
 * What the sidebar and top bar show: the workspace name and the user's role from the gateway, the
 * user's own name from the portal session, and how many approvals are waiting.
 */
export function buildShell(tenant: TenantInfo, user: AuthUser | null, pendingApprovals: number): ShellData {
  const name = user?.displayName.trim() || user?.email || 'Account';
  return {
    workspace: { name: tenant.workspaceName },
    user: {
      name,
      firstName: user ? firstNameOf(name) : '',
      role: ROLE_LABELS[tenant.role] ?? tenant.role,
      initial: name.charAt(0).toUpperCase(),
    },
    pendingApprovals,
  };
}
