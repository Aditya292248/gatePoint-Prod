// Which of a user's connections for one connector Gatepoint means. A tool call runs through the newest
// ACTIVE connection that has every scope the action needs (pipeline/executeAction.ts selectConnection),
// so anything that shows "your Gmail connection" (the consent screen, onboarding) picks it the same way.
import { ConnectionStatus } from "@prisma/client";

interface Candidate {
  status: ConnectionStatus;
  grantedScopes: string[];
  createdAt: Date;
}

/**
 * The newest ACTIVE connection with every scope in `scopes`; if none, the newest connection in any
 * state (so the caller can say why it is not usable). undefined when there are none.
 */
export function preferredConnection<T extends Candidate>(
  connections: T[],
  scopes: readonly string[] = [],
): T | undefined {
  const newestFirst = [...connections].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  return (
    newestFirst.find(
      (connection) =>
        connection.status === ConnectionStatus.ACTIVE &&
        scopes.every((scope) => connection.grantedScopes.includes(scope)),
    ) ?? newestFirst[0]
  );
}
