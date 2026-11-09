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
    <header className="sticky top-0 z-20 flex items-center gap-4 border-b border-white/10 bg-gp-background/95 px-6 py-5 backdrop-blur-[8px] max-[640px]:px-4 max-[640px]:py-4">
      <button type="button" className={cx(iconButton, 'lg:hidden')} aria-label="Open menu" onClick={onMenu}>
        <Menu aria-hidden="true" />
      </button>
      <nav
        aria-label="Breadcrumb"
        className="flex min-w-0 items-center gap-2 overflow-hidden whitespace-nowrap text-sm/normal text-white/60"
      >
        <span className="font-semibold text-white max-[640px]:hidden">{shell.workspace.name}</span>
        <ChevronRight className="h-4 w-4 shrink-0 text-white/40 max-[640px]:hidden" aria-hidden="true" />
        <b className="font-medium text-white">{pageLabel(pathname)}</b>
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
        className="grid h-10 w-10 shrink-0 place-items-center rounded-full border border-white/15 bg-[#0e0e0e] text-sm/normal font-semibold text-white shadow-[0_18px_40px_-28px_rgba(0,0,0,0.8)]"
        aria-label="Open settings"
      >
        {shell.user.initial}
      </button>
    </header>
  );
};

export default TopBar;
