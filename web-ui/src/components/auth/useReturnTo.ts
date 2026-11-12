import { useLocation } from 'react-router-dom';
import type { Location } from 'react-router-dom';
import { LOGIN_PATH, safeReturnTo } from '../../utils/returnTo';

/**
 * Where to go after signing in: ?returnTo= (e.g. from the MCP consent screen) or the page
 * RequireAuth bounced from, when it is a safe same-origin path; otherwise undefined.
 */
export function useReturnTo(): string | undefined {
  const location = useLocation();
  const fromQuery = safeReturnTo(new URLSearchParams(location.search).get('returnTo'));
  if (fromQuery) return fromQuery;
  const from = (location.state as { from?: Location } | undefined)?.from;
  const fromState = from ? safeReturnTo(`${from.pathname}${from.search ?? ''}`) : undefined;
  return fromState && !fromState.startsWith(LOGIN_PATH) ? fromState : undefined;
}
