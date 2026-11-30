import React, { useEffect, useRef, useState } from 'react';
import { Link, NavLink, useNavigate } from 'react-router-dom';
import { LogOut, MoreHorizontal } from 'lucide-react';
import GatepointBrand from '../../components/ui/GatepointBrand';
import { useAuth } from '../../context/AuthContext';
import type { ShellData } from '../data/types';
import { cx, iconButton, popShadow } from '../ui/styles';
import { MAIN_NAV, WORKSPACE_NAV, type NavItem } from './nav';

const NavEntry: React.FC<{ item: NavItem; count?: number; onNavigate: () => void }> = ({ item, count, onNavigate }) => {
  const Icon = item.icon;
  return (
    <NavLink
      to={item.to}
      onClick={onNavigate}
      className={({ isActive }) =>
        cx(
          'group relative flex h-9 items-center gap-2.5 rounded-lg px-2.5 text-[13.5px]/normal font-medium transition-colors duration-150',
          isActive ? 'bg-white/[0.07] text-white' : 'text-gray-400 hover:bg-white/[0.04] hover:text-gray-100',
        )
      }
    >
      {({ isActive }) => (
        <>
          {isActive ? (
            <span aria-hidden="true" className="absolute inset-y-2 -left-3 w-[3px] rounded-r-full bg-gp-primary" />
          ) : null}
          <Icon
            className={cx(
              'h-4 w-4 shrink-0 transition-colors',
              isActive ? 'text-gp-primary' : 'text-gray-500 group-hover:text-gray-300',
            )}
            aria-hidden="true"
          />
          <span>{item.label}</span>
          {count ? (
            <span
              className="ml-auto min-w-[20px] rounded-full bg-gp-ask-tint/[0.18] px-1.5 text-center text-[11px]/5 font-semibold tabular-nums text-gp-ask"
              aria-label={`${count} waiting`}
            >
              {count}
            </span>
          ) : null}
        </>
      )}
    </NavLink>
  );
};

const AccountMenu: React.FC = () => {
  const [open, setOpen] = useState(false);
  // Signing out waits for the gateway; if it does not confirm, the user is still signed in and can retry.
  const [signingOut, setSigningOut] = useState(false);
  const [signOutFailed, setSignOutFailed] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const { signOut } = useAuth();
  const navigate = useNavigate();

  const close = () => {
    setOpen(false);
    setSignOutFailed(false);
  };

  const handleSignOut = async () => {
    if (signingOut) return;
    setSigningOut(true);
    setSignOutFailed(false);
    try {
      await signOut();
    } catch {
      setSignOutFailed(true);
      setSigningOut(false);
      return;
    }
    setOpen(false);
    navigate('/dashboard', { replace: true });
  };

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (event: MouseEvent) => {
      if (!wrap.current?.contains(event.target as Node)) close();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div ref={wrap} className="relative ml-auto">
      <button
        type="button"
        className={iconButton}
        aria-label="Account menu"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => (open ? close() : setOpen(true))}
      >
        <MoreHorizontal aria-hidden="true" />
      </button>
      {open ? (
        <div
          role="menu"
          className={cx(
            'absolute bottom-11 right-0 w-44 overflow-hidden rounded-lg border border-white/10 bg-gp-raised p-1',
            popShadow,
          )}
        >
          {signOutFailed ? (
            <p role="alert" className="px-2.5 pb-1.5 pt-1 text-xs/normal text-gp-block">
              Could not sign out. You are still signed in.
            </p>
          ) : null}
          <button
            type="button"
            role="menuitem"
            disabled={signingOut}
            className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[13px]/normal text-gray-300 transition hover:bg-white/[0.06] hover:text-white disabled:cursor-wait disabled:opacity-60"
            onClick={() => void handleSignOut()}
          >
            <LogOut className="h-4 w-4" aria-hidden="true" />
            {signingOut ? 'Signing out…' : signOutFailed ? 'Try again' : 'Sign out'}
          </button>
        </div>
      ) : null}
    </div>
  );
};

const AppSidebar: React.FC<{ shell: ShellData; open: boolean; onNavigate: () => void }> = ({
  shell,
  open,
  onNavigate,
}) => (
  <aside
    aria-label="Main"
    className={cx(
      'fixed inset-y-0 left-0 z-30 flex w-60 flex-col border-r border-white/[0.06] transition-transform duration-200',
      'bg-gp-surface shadow-gp-pop lg:translate-x-0 lg:bg-gp-surface/[0.94] lg:shadow-none',
      open ? 'translate-x-0' : '-translate-x-full',
    )}
  >
    <Link
      to="/home"
      onClick={onNavigate}
      className="flex h-14 items-center px-4 [&_.text-xl]:text-[17px] [&_.text-xl]:leading-[1.2] [&_.uppercase]:hidden"
      aria-label="Gatepoint home"
    >
      <GatepointBrand compact subtitle="Agent workspace" />
    </Link>

    <div
      aria-label="Workspace"
      role="group"
      className="mx-3 mt-1 flex w-[calc(100%-24px)] items-center gap-2.5 rounded-lg border border-white/[0.06] bg-white/[0.03] px-2.5 py-2 text-left text-white"
    >
      <span
        aria-hidden="true"
        className="grid h-6 w-6 shrink-0 place-items-center rounded-md bg-gradient-to-br from-gp-primary to-[#2563eb] text-[11px]/normal font-semibold text-white"
      >
        {shell.workspace.name.charAt(0).toUpperCase()}
      </span>
      <span className="min-w-0 truncate text-[13px]/normal font-semibold leading-[1.2]">{shell.workspace.name}</span>
    </div>

    <nav className="flex flex-1 flex-col gap-0.5 overflow-y-auto px-3 py-4">
      {MAIN_NAV.map((item) => (
        <NavEntry
          key={item.to}
          item={item}
          count={item.showsPending ? shell.pendingApprovals : undefined}
          onNavigate={onNavigate}
        />
      ))}
      <div className="px-2.5 pb-1 pt-5 text-[11px]/normal font-medium text-gray-500">Workspace</div>
      {WORKSPACE_NAV.map((item) => (
        <NavEntry key={item.to} item={item} onNavigate={onNavigate} />
      ))}
    </nav>

    <div className="flex items-center gap-2.5 border-t border-white/[0.06] px-4 py-3">
      <span
        aria-hidden="true"
        className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-white/[0.08] text-[13px]/normal font-semibold text-white"
      >
        {shell.user.initial}
      </span>
      <span className="min-w-0 truncate text-[13px]/normal font-medium leading-tight">
        {shell.user.name}
        <span className="block text-xs/tight font-normal text-gray-500">{shell.user.role}</span>
      </span>
      <AccountMenu />
    </div>
  </aside>
);

export default AppSidebar;
