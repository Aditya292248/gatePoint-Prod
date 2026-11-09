import type { AuthUser } from '../../context/AuthContext';
import type { ShellData } from '../data/types';

/** "priya.shah@acme.com" -> "Priya"; "Priya Shah" -> "Priya". */
const firstNameOf = (displayName: string) => {
  const base = displayName.includes('@') ? displayName.split('@')[0].split(/[._-]/)[0] : displayName.split(/\s+/)[0];
  return base ? base.charAt(0).toUpperCase() + base.slice(1) : displayName;
};

/**
 * Put the signed-in user and tenant from the portal session over the sample shell data.
 * Fields the gateway does not return yet (role, plan, approval count) keep their sample values.
 */
export function withSignedInUser(shell: ShellData, user: AuthUser | null): ShellData {
  if (!user) return shell;
  const name = user.displayName.trim() || shell.user.name;
  return {
    ...shell,
    workspace: { ...shell.workspace, name: user.tenantName.trim() || shell.workspace.name },
    user: {
      ...shell.user,
      name,
      firstName: firstNameOf(name),
      initial: name.charAt(0).toUpperCase(),
    },
  };
}
