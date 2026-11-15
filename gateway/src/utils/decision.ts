// Root-token requests carry no user, so the decider stays null for them.
export function decidedByUserId(
  auth: { kind: "root" } | { kind: "session" | "pat"; userId: string } | undefined,
): string | null {
  return auth && auth.kind !== "root" ? auth.userId : null;
}
