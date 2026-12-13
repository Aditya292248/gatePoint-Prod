/** How long a one-time OAuth or sign-in state (and its browser cookie) stays valid. */
export const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;

/**
 * The cutoff for sweeping one-time OAuth state rows (OAuthState, PortalLoginState).
 *
 * Abandoned flows leave rows behind, and each flow's start deletes the expired ones, across
 * every tenant. Deleting a row the moment it expires would turn that flow's late callback into
 * "unknown state" (invalid_state) instead of "expired, start again" (state_expired, with the
 * stored return path), and whether it did would depend on whether anyone else started a flow in
 * between. So a start only deletes rows that expired more than EXPIRED_STATE_GRACE_MS ago. The
 * callback, not the sweep, enforces expiry: it refuses any row past its expiresAt.
 */
export const EXPIRED_STATE_GRACE_MS = 60 * 60 * 1000;

/** Rows whose expiresAt is before this may be deleted. */
export function expiredStateSweepCutoff(now: number): Date {
  return new Date(now - EXPIRED_STATE_GRACE_MS);
}
