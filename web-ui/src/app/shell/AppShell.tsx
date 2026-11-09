import React, { useEffect, useMemo, useState } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { fetchShell } from '../data/api';
import { useResource } from '../data/useResource';
import { ToastProvider } from '../ui/Toast';
import AppSidebar from './AppSidebar';
import TopBar from './TopBar';
import { pageLabel } from './nav';
import { withSignedInUser } from './signedInUser';

/** The 120px grid lines from the landing page, fixed behind every signed-in page. */
const GridLayer = () => (
  <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-0 bg-gp-grid bg-[length:120px_120px]" />
);

/** Signed-in layout: sidebar, top bar with breadcrumb, and the page in the middle. */
const AppShell: React.FC = () => {
  const shell = useResource(fetchShell);
  const { user } = useAuth();
  const data = useMemo(() => (shell.status === 'ready' ? withSignedInUser(shell.data, user) : null), [shell, user]);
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
        ) : shell.status === 'error' ? (
          <p className="relative z-[1] p-8 text-sm/normal text-gp-block">
            Could not load your workspace: {shell.error.message}
          </p>
        ) : null}
      </div>
    </ToastProvider>
  );
};

export default AppShell;
