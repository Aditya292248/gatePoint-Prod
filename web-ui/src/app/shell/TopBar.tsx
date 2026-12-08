import React from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Inbox, Menu, Search } from 'lucide-react';
import logo from '../../assets/gatepoint-logo.png';
import type { ShellData } from '../data/types';
import { cx, iconButton, kbd } from '../ui/styles';
import { pageLabel } from './nav';

const isMac = () => typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

/**
 * The compact header: where you are (workspace / page) and request search on large screens; the menu
 * button, the brand and a search button on small ones. Both show the approvals waiting.
 */
const TopBar = React.forwardRef<
  HTMLButtonElement,
  { shell: ShellData; menuOpen: boolean; onMenu: () => void; onSearch: () => void }
>(({ shell, menuOpen, onMenu, onSearch }, menuButton) => {
  const { pathname } = useLocation();
  const pending = shell.pendingApprovals;
  const label = pageLabel(pathname);

  return (
    <header className="sticky top-0 z-30 flex h-16 items-center gap-3 border-b border-gp-line bg-gp-surface px-8 max-lg:px-4">
      <button
        ref={menuButton}
        type="button"
        className={cx(iconButton, 'lg:hidden')}
        aria-label="Open menu"
        aria-expanded={menuOpen}
        aria-controls="app-sidebar"
        onClick={onMenu}
      >
        <Menu aria-hidden="true" />
      </button>
      <Link
        to="/overview"
        className="flex items-center gap-2 rounded-md text-lg/none font-semibold text-gp-fg-1 lg:hidden"
        aria-label="Gatepoint overview"
      >
        <img src={logo} alt="" className="h-6 w-6 object-contain" />
        <span className="max-[340px]:sr-only">Gatepoint</span>
      </Link>

      <nav aria-label="Location" className="flex min-w-0 items-center gap-3 text-sm/normal max-lg:hidden">
        <span className="truncate text-gp-fg-2">{shell.workspace.name}</span>
        <span aria-hidden="true" className="text-gp-fg-3">
          /
        </span>
        <span aria-current="page" className="truncate font-semibold text-gp-fg-1">
          {label}
        </span>
      </nav>

      <span className="flex-1" />

      <button
        type="button"
        onClick={onSearch}
        aria-keyshortcuts={isMac() ? 'Meta+K' : 'Control+K'}
        className="flex h-9 w-[260px] items-center gap-2.5 rounded-md border border-gp-fg-1/[0.14] bg-gp-well px-3 text-left text-sm/normal text-gp-fg-2 transition-colors hover:border-gp-fg-1/25 hover:text-gp-fg-1 max-xl:w-[210px] max-lg:hidden"
      >
        <Search aria-hidden="true" className="h-4 w-4 shrink-0" />
        <span className="flex-1">Search requests</span>
        <kbd className={kbd}>{isMac() ? '⌘ K' : 'Ctrl K'}</kbd>
      </button>
      <button type="button" className={cx(iconButton, 'lg:hidden')} aria-label="Search requests" onClick={onSearch}>
        <Search aria-hidden="true" />
      </button>

      <Link
        to="/approvals"
        className={cx(iconButton, 'relative')}
        aria-label={pending ? `Approvals: ${pending} waiting` : 'Approvals: nothing waiting'}
        title="Approvals"
      >
        <Inbox aria-hidden="true" />
        {pending ? (
          <span
            aria-hidden="true"
            className="absolute -right-0.5 -top-0.5 grid h-[18px] min-w-[18px] place-items-center rounded-full bg-gp-ask-dot px-1 text-[11px] font-bold tabular-nums text-black"
          >
            {pending > 99 ? '99+' : pending}
          </span>
        ) : null}
      </Link>
    </header>
  );
});
TopBar.displayName = 'TopBar';

export default TopBar;
