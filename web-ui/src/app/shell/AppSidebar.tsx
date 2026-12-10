import React, { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { LogOut, MoreHorizontal, X } from 'lucide-react';
import logo from '../../assets/gatepoint-logo.png';
import { useAuth } from '../../context/AuthContext';
import { ThemeMenuItems } from '../../theme/ThemeToggle';
import type { ShellData } from '../data/types';
import { Count } from '../ui/kit';
import { cx, iconButton, popShadow } from '../ui/styles';
import { MAIN_NAV, WORKSPACE_NAV, isActive, type NavItem } from './nav';

const FOCUSABLE = 'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])';

const NavEntry: React.FC<{ item: NavItem; count?: number; onNavigate: () => void }> = ({ item, count, onNavigate }) => {
  const Icon = item.icon;
  const { pathname } = useLocation();
  const active = isActive(item, pathname);
  return (
    // A plain Link: the selected item is ours to decide (isActive, which counts sub-paths), not the router's.
    <Link
      to={item.to}
      onClick={onNavigate}
      aria-current={active ? 'page' : undefined}
      className={cx(
        'group flex min-h-[40px] items-center gap-3 rounded-md px-3 text-[15px]/normal font-medium transition-colors duration-150 max-lg:min-h-[44px]',
        active ? 'bg-gp-primary/[0.18] text-gp-fg-1' : 'text-gp-fg-2 hover:bg-gp-fg-1/[0.05] hover:text-gp-fg-1',
      )}
    >
      <Icon
        aria-hidden="true"
        className={cx(
          'h-[18px] w-[18px] shrink-0 transition-colors',
          active ? 'text-gp-link' : 'text-gp-fg-3 group-hover:text-gp-fg-2',
        )}
      />
      <span className="min-w-0 flex-1 truncate">{item.label}</span>
      {count ? <Count n={count} tone="wait" label={`${count} waiting`} /> : null}
    </Link>
  );
};

const MENU_ITEM =
  'flex min-h-[40px] w-full items-center gap-2.5 rounded px-3 text-left text-[15px]/normal text-gray-100 transition hover:bg-gp-fg-1/[0.07] hover:text-gp-fg-1 disabled:cursor-wait disabled:opacity-60';

const AccountMenu: React.FC = () => {
  const [open, setOpen] = useState(false);
  // Signing out waits for the gateway; if it does not confirm, the user is still signed in and can retry.
  const [signingOut, setSigningOut] = useState(false);
  const [signOutFailed, setSignOutFailed] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const { signOut } = useAuth();

  const close = (refocus = false) => {
    setOpen(false);
    setSignOutFailed(false);
    if (refocus) toggle.current?.focus();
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
    // A full load of the landing page: an in-app navigate races the sign-in guard, which sees the
    // signed-out state first and redirects to /dashboard. The load also drops all in-memory state.
    window.location.replace('/');
  };

  useEffect(() => {
    if (!open) return undefined;
    wrap.current?.querySelector<HTMLElement>('[role^="menuitem"]')?.focus();
    const onDown = (event: MouseEvent) => {
      if (!wrap.current?.contains(event.target as Node)) close();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        close(true);
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  return (
    <div ref={wrap} className="relative ml-auto">
      <button
        ref={toggle}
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
          aria-label="Account"
          className={cx(
            'absolute bottom-12 right-0 w-52 overflow-hidden rounded-md border border-gp-fg-1/[0.12] bg-gp-raised p-1',
            popShadow,
          )}
        >
          {signOutFailed ? (
            <p role="alert" className="px-3 pb-1.5 pt-1 text-sm/normal text-gp-block">
              Could not sign out. You are still signed in.
            </p>
          ) : null}
          <ThemeMenuItems itemClassName={MENU_ITEM} />
          <div role="separator" className="my-1 h-px bg-gp-line" />
          <button
            type="button"
            role="menuitem"
            disabled={signingOut}
            className={MENU_ITEM}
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

/**
 * The sidebar: brand, workspace, the pages, Settings and the account. Fixed on large screens; below
 * that it is a menu the top bar opens, which keeps focus inside it until Escape or a link closes it.
 */
const AppSidebar: React.FC<{
  shell: ShellData;
  open: boolean;
  /** `restoreFocus`: return focus to the menu button (Escape, Close); a followed link does not. */
  onClose: (restoreFocus?: boolean) => void;
}> = ({ shell, open, onClose }) => {
  const panel = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!open) return undefined;
    const first =
      panel.current?.querySelector<HTMLElement>('[aria-current="page"]') ?? panel.current?.querySelector('a');
    first?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose(true);
        return;
      }
      if (event.key !== 'Tab' || !panel.current) return;
      const items = [...panel.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
      if (!items.length) return;
      const [head, tail] = [items[0], items[items.length - 1]];
      if (event.shiftKey && document.activeElement === head) {
        event.preventDefault();
        tail.focus();
      } else if (!event.shiftKey && document.activeElement === tail) {
        event.preventDefault();
        head.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  return (
    <aside
      ref={panel}
      id="app-sidebar"
      aria-label="Main"
      className={cx(
        'fixed inset-y-0 left-0 z-40 flex w-[232px] flex-col border-r border-gp-line bg-gp-surface transition-transform duration-200 lg:translate-x-0',
        open ? 'translate-x-0 shadow-gp-pop' : '-translate-x-full max-lg:invisible',
      )}
    >
      <div className="flex h-16 items-center gap-2 px-5">
        <Link
          to="/overview"
          onClick={() => onClose()}
          className="flex items-center gap-2.5 rounded-md text-[21px]/none font-semibold tracking-[-0.01em] text-gp-fg-1"
          aria-label="Gatepoint overview"
        >
          <img src={logo} alt="" className="h-7 w-7 object-contain" />
          Gatepoint
        </Link>
        <button
          type="button"
          className={cx(iconButton, 'ml-auto lg:hidden')}
          aria-label="Close menu"
          onClick={() => onClose(true)}
        >
          <X aria-hidden="true" />
        </button>
      </div>

      <div role="group" aria-label="Workspace" className="mx-5 mb-3 mt-1 min-w-0">
        <p className="truncate text-sm/normal font-semibold text-gp-fg-1">{shell.workspace.name}</p>
      </div>

      <nav aria-label="Workspace pages" className="flex flex-1 flex-col gap-1 overflow-y-auto px-3 py-2">
        {MAIN_NAV.map((item) => (
          <NavEntry
            key={item.to}
            item={item}
            count={item.showsPending ? shell.pendingApprovals : undefined}
            onNavigate={() => onClose()}
          />
        ))}
      </nav>

      <nav aria-label="Workspace settings" className="flex flex-col gap-1 px-3 pb-3">
        {WORKSPACE_NAV.map((item) => (
          <NavEntry key={item.to} item={item} onNavigate={() => onClose()} />
        ))}
      </nav>

      <div className="flex items-center gap-3 border-t border-gp-line px-4 py-3">
        <span
          aria-hidden="true"
          className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-gp-primary/25 text-sm/normal font-semibold text-gp-fg-1"
        >
          {shell.user.initial}
        </span>
        <span className="min-w-0 text-sm/tight">
          <span className="block truncate font-semibold text-gp-fg-1">{shell.user.name}</span>
          <span className="block text-[13px]/tight text-gp-fg-2">{shell.user.role}</span>
        </span>
        <AccountMenu />
      </div>
    </aside>
  );
};

export default AppSidebar;
