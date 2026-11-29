import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { Skeleton, ToastProvider as KitToastProvider } from '../../ui';
import { fetchApprovals, fetchTenant } from '../data/api';
import { useResource } from '../data/useResource';
import { ToastProvider } from '../ui/Toast';
import AppSidebar from './AppSidebar';
import TopBar from './TopBar';
import { pageLabel } from './nav';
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

/** The 120px grid lines from the landing page, fixed behind every signed-in page. */
const GridLayer = () => (
  <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-0 bg-gp-grid bg-[length:120px_120px]" />
);

/** Signed-in layout: sidebar, top bar with breadcrumb, and the page in the middle. */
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

  useEffect(() => {
    const previous = document.title;
    return () => {
      document.title = previous;
    };
  }, []);

  useEffect(() => {
    const label = pageLabel(pathname);
    document.title = label ? `${label} · Gatepoint` : 'Gatepoint';
  }, [pathname]);

  useEffect(() => {
    if (!navOpen) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setNavOpen(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [navOpen]);

  return (
    <PendingApprovalsContext.Provider value={pending}>
      <KitToastProvider>
        <ToastProvider>
          <div className="gp-app min-h-screen bg-gp-background text-white">
            <GridLayer />
            {data ? (
              <div className="relative z-[1] min-h-screen">
                <AppSidebar shell={data} open={navOpen} onNavigate={() => setNavOpen(false)} />
                {navOpen ? (
                  <div className="fixed inset-0 z-[25] bg-black/70 lg:hidden" onClick={() => setNavOpen(false)} />
                ) : null}
                <div className="min-w-0 lg:ml-64">
                  <TopBar shell={data} onMenu={() => setNavOpen((v) => !v)} />
                  <main className="mx-auto flex max-w-[1152px] flex-col gap-8 px-6 pb-24 pt-8 max-[640px]:gap-6 max-[640px]:px-4 max-[640px]:pt-6">
                    <Outlet context={data} />
                  </main>
                </div>
              </div>
            ) : tenant.status === 'error' ? (
              <p role="alert" className="relative z-[1] p-8 text-sm/normal text-gp-block">
                Could not load your workspace: {tenant.error.message}
              </p>
            ) : (
              <div
                aria-busy="true"
                aria-label="Loading your workspace"
                className="relative z-[1] mx-auto flex max-w-[1152px] flex-col gap-4 px-6 pt-8 lg:ml-64"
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
