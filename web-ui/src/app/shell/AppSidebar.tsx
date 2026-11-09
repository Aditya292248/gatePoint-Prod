import React, { useEffect, useRef, useState } from 'react';
import { Link, NavLink, useNavigate } from 'react-router-dom';
import { ChevronsUpDown, LogOut, MoreHorizontal } from 'lucide-react';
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
          'flex items-center gap-3 rounded-xl border px-4 py-3 text-sm/normal font-medium transition-all duration-150',
          isActive
            ? 'border-gp-primary/60 bg-gp-primary/10 text-white shadow-[0_18px_40px_-30px_rgba(0,0,0,0.75)]'
            : 'border-transparent text-gray-400 hover:border-gp-primary/40 hover:bg-[#0e0e0e] hover:text-white',
        )
      }
    >
      {({ isActive }) => (
        <>
          <span
            className={cx(
              'shrink-0 rounded-lg p-2',
              isActive ? 'bg-gp-primary/20 text-gp-primary' : 'bg-[#070707] text-gp-primary/70',
            )}
          >
            <Icon className="h-5 w-5" aria-hidden="true" />
          </span>
          <span>{item.label}</span>
          {count ? (
            <span
              className="ml-auto rounded-full border border-gp-ask-tint/30 bg-gp-ask-tint/10 px-2.5 py-0.5 text-xs/normal font-semibold tabular-nums text-gp-ask"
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
  const wrap = useRef<HTMLDivElement>(null);
  const { signOut } = useAuth();
  const navigate = useNavigate();

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (event: MouseEvent) => {
      if (!wrap.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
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
        onClick={() => setOpen((v) => !v)}
      >
        <MoreHorizontal aria-hidden="true" />
      </button>
      {open ? (
        <div
          role="menu"
          className={cx(
            'absolute bottom-11 right-0 w-44 overflow-hidden rounded-xl border border-gp-muted/60 bg-gp-background p-1',
            popShadow,
          )}
        >
          <button
            type="button"
            role="menuitem"
            className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm/normal text-gray-300 transition hover:bg-[#0e0e0e] hover:text-white"
            onClick={async () => {
              setOpen(false);
              await signOut();
              navigate('/dashboard', { replace: true });
            }}
          >
            <LogOut className="h-4 w-4" aria-hidden="true" />
            Sign out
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
      'fixed inset-y-0 left-0 z-30 flex w-64 flex-col border-r border-gp-muted/60 transition-transform duration-200',
      'bg-gp-background shadow-[0_30px_80px_-30px_rgba(0,0,0,0.85)] lg:translate-x-0 lg:bg-gp-background/[0.92] lg:shadow-none',
      open ? 'translate-x-0' : '-translate-x-full',
    )}
  >
    <Link
      to="/home"
      onClick={onNavigate}
      className="flex items-center border-b border-gp-muted/60 px-6 py-5 [&_.text-xl]:leading-[1.2] [&_.uppercase]:leading-normal"
      aria-label="Gatepoint home"
    >
      <GatepointBrand compact subtitle="Agent workspace" />
    </Link>

    <button
      type="button"
      aria-label="Switch workspace"
      className="mx-4 mt-4 flex w-[calc(100%-32px)] items-center gap-2.5 rounded-lg border border-gp-neutral-border bg-[#0e0e0e] px-3 py-1.5 text-left text-white transition hover:border-gp-primary/40"
    >
      <span className="grid h-[26px] w-[26px] shrink-0 place-items-center rounded-full border border-white/15 bg-[#0e0e0e] text-xs/normal font-semibold text-white">
        {shell.workspace.name.charAt(0)}
      </span>
      <span>
        <span className="text-sm/normal font-semibold leading-[1.2]">{shell.workspace.name}</span>
        <br />
        <span className="text-xs/normal text-white/50">{shell.workspace.plan}</span>
      </span>
      <ChevronsUpDown className="ml-auto h-4 w-4 shrink-0 text-white/40" aria-hidden="true" />
    </button>

    <nav className="flex flex-1 flex-col gap-2 overflow-y-auto px-4 py-6">
      {MAIN_NAV.map((item) => (
        <NavEntry
          key={item.to}
          item={item}
          count={item.showsPending ? shell.pendingApprovals : undefined}
          onNavigate={onNavigate}
        />
      ))}
      <div className="px-4 pt-3 text-[11px] uppercase tracking-[0.3em] text-gray-500">Workspace</div>
      {WORKSPACE_NAV.map((item) => (
        <NavEntry key={item.to} item={item} onNavigate={onNavigate} />
      ))}
    </nav>

    <div className="flex items-center gap-3 border-t border-gp-muted/60 px-6 py-4">
      <span
        aria-hidden="true"
        className="grid h-10 w-10 shrink-0 place-items-center rounded-full border border-white/15 bg-[#0e0e0e] text-sm/normal font-semibold text-white"
      >
        {shell.user.initial}
      </span>
      <span className="text-sm/normal font-semibold leading-tight">
        {shell.user.name}
        <span className="block text-xs/tight font-normal text-white/50">{shell.user.role}</span>
      </span>
      <AccountMenu />
    </div>
  </aside>
);

export default AppSidebar;
