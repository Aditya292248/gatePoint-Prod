import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { Skeleton, ToastProvider as KitToastProvider } from '../../ui';
import { GatewayError, fetchApprovals, fetchTenant } from '../data/api';
import { useResource } from '../data/useResource';
import { ToastProvider } from '../ui/Toast';
import { button } from '../ui/styles';
import AppSidebar from './AppSidebar';
import TopBar from './TopBar';
import { pageLabel } from './nav';
import RequestSearch from './RequestSearch';
import { PendingApprovalsContext, type PendingApprovals } from './pendingApprovals';
import { buildShell } from './signedInUser';

/** How often the shell refreshes the approvals badge. The Approvals page itself polls faster. */
const PENDING_POLL_MS = 30_000;

/** The number of approvals waiting for an answer, refreshed every PENDING_POLL_MS. */
function usePendingCount(): PendingApprovals {
  const [count, setCount] = useState<number | null>(null);
  const active = useRef(true);
  const refresh = useCallback(() => {
    fetchApprovals('pending', 1).then(
      (list) => active.current && setCount(list.pendingCount),
      // Keep the last count; the badge is a hint, and the Approvals page shows the real error.
      () => undefined,
    );
  }, []);
  useEffect(() => {
    active.current = true;
    refresh();
    const timer = window.setInterval(refresh, PENDING_POLL_MS);
    return () => {
      active.current = false;
      window.clearInterval(timer);
    };
  }, [refresh]);
  return useMemo(() => ({ count, setCount, refresh }), [count, refresh]);
}

/** The quiet 120px neutral grid on the black canvas, fixed behind every signed-in page. */
const GridLayer = () => (
  <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-0 bg-gp-grid bg-[length:120px_120px]" />
);

/** Signed-in layout: sidebar, compact header with location and request search, and the page. */
const AppShell: React.FC = () => {
  const tenant = useResource(fetchTenant);
  const { user } = useAuth();
  const pending = usePendingCount();
  const data = useMemo(
    () => (tenant.status === 'ready' ? buildShell(tenant.data, user, pending.count ?? 0) : null),
    [tenant, user, pending.count],
  );
  const { pathname } = useLocation();
  const [navOpen, setNavOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);

  // The app's tokens (black canvas, charcoal surfaces, Source Sans 3) on <body>, so dialogs and
  // toasts rendered in portals outside this tree get them too.
  useEffect(() => {
    document.body.classList.add('gp-app');
    const previous = document.title;
    return () => {
      document.body.classList.remove('gp-app');
      document.title = previous;
    };
  }, []);

  useEffect(() => {
    const label = pageLabel(pathname);
    document.title = label ? `${label} · Gatepoint` : 'Gatepoint';
  }, [pathname]);

  // Ctrl/Cmd+K opens request search from anywhere in the app.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setNavOpen(false);
        setSearchOpen(true);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  const closeNav = useCallback((restoreFocus?: boolean) => {
    setNavOpen(false);
    if (restoreFocus) menuButton.current?.focus();
  }, []);

  const signedOut = tenant.status === 'error' && tenant.error instanceof GatewayError && tenant.error.status === 401;

  return (
    <PendingApprovalsContext.Provider value={pending}>
      <KitToastProvider>
        <ToastProvider>
          <div className="gp-app min-h-screen overflow-x-clip bg-gp-background text-gp-fg-1">
            <GridLayer />
            {data ? (
              <div className="relative z-[1] min-h-screen">
                <a
                  href="#main"
                  className="sr-only z-50 rounded-md bg-gp-primary px-4 py-2 font-semibold text-gp-on-primary focus:not-sr-only focus:fixed focus:left-4 focus:top-4"
                >
                  Skip to content
                </a>
                <AppSidebar shell={data} open={navOpen} onClose={closeNav} />
                {navOpen ? (
                  <div
                    aria-hidden="true"
                    className="fixed inset-0 z-[35] bg-black/70 lg:hidden"
                    onClick={() => closeNav()}
                  />
                ) : null}
                <div className="min-w-0 overflow-x-clip lg:ml-[232px]">
                  <TopBar
                    ref={menuButton}
                    shell={data}
                    menuOpen={navOpen}
                    onMenu={() => setNavOpen((open) => !open)}
                    onSearch={() => setSearchOpen(true)}
                  />
                  <main
                    id="main"
                    tabIndex={-1}
                    className="mx-auto flex max-w-[1240px] flex-col gap-6 px-8 pb-20 pt-8 focus:outline-none max-lg:px-6 max-md:gap-5 max-md:px-4 max-md:pt-6"
                  >
                    <Outlet context={data} />
                  </main>
                </div>
                <RequestSearch open={searchOpen} onOpenChange={setSearchOpen} />
              </div>
            ) : tenant.status === 'error' ? (
              <div role="alert" className="relative z-[1] mx-auto max-w-lg px-6 pt-24 text-center">
                <p className="text-lg/normal font-semibold text-gp-fg-1">Workspace unavailable</p>
                <p className="mt-2 text-[15px]/normal text-gp-fg-2">
                  Could not load your workspace: {tenant.error.message}
                </p>
                <div className="mt-5 flex justify-center gap-2">
                  {signedOut ? (
                    <Link to="/dashboard" className={button('primary')}>
                      Sign in again
                    </Link>
                  ) : (
                    <button type="button" className={button('primary')} onClick={() => window.location.reload()}>
                      Try again
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div
                aria-busy="true"
                aria-label="Loading your workspace"
                className="relative z-[1] mx-auto flex max-w-[1240px] flex-col gap-4 px-8 pt-24 lg:ml-[232px]"
              >
                <Skeleton className="h-8 w-64" />
                <Skeleton className="h-40 w-full" />
              </div>
            )}
          </div>
        </ToastProvider>
      </KitToastProvider>
    </PendingApprovalsContext.Provider>
  );
};

export default AppShell;
