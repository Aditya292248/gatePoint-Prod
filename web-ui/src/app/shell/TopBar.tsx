import React from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { ChevronRight, Menu } from 'lucide-react';
import type { ShellData } from '../data/types';
import { Dot } from '../ui/primitives';
import { cx, iconButton, pillBase, tone } from '../ui/styles';
import { pageLabel } from './nav';

const TopBar: React.FC<{ shell: ShellData; onMenu: () => void }> = ({ shell, onMenu }) => {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const onApprovals = pathname.startsWith('/approvals');
  const pending = shell.pendingApprovals;

  return (
    <header className="sticky top-0 z-20 flex h-14 items-center gap-4 border-b border-white/[0.06] bg-gp-background/80 px-8 backdrop-blur-md max-[640px]:px-4">
      <button type="button" className={cx(iconButton, 'lg:hidden')} aria-label="Open menu" onClick={onMenu}>
        <Menu aria-hidden="true" />
      </button>
      <nav
        aria-label="Breadcrumb"
        className="flex min-w-0 items-center gap-1.5 overflow-hidden whitespace-nowrap text-[13px]/normal text-gray-500"
      >
        <span className="max-[640px]:hidden">{shell.workspace.name}</span>
        <ChevronRight className="h-3.5 w-3.5 shrink-0 text-gray-600 max-[640px]:hidden" aria-hidden="true" />
        <b className="font-medium text-gray-100">{pageLabel(pathname)}</b>
      </nav>
      <span className="flex-1" />
      {!onApprovals && pending > 0 ? (
        <Link to="/approvals" className={cx(pillBase, tone.ask)}>
          <Dot decision="ask" />
          {pending}
          <span className="max-[640px]:hidden"> waiting for you</span>
        </Link>
      ) : null}
      <button
        type="button"
        onClick={() => navigate('/workspace/settings')}
        className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-white/[0.08] text-[13px]/normal font-semibold text-white transition-colors hover:bg-white/[0.12]"
        aria-label="Open settings"
      >
        {shell.user.initial}
      </button>
    </header>
  );
};

export default TopBar;
