import React from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { User } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import GatepointBrand from '../ui/GatepointBrand';

const SimpleTopNav: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const { user } = useAuth();
  const initial = user?.displayName?.charAt(0).toUpperCase() || user?.email?.charAt(0).toUpperCase() || 'A';

  const goToDashboard = () => {
    if (location.pathname !== '/dashboard') {
      navigate('/dashboard');
    }
  };

  const goToSettings = () => {
    if (location.pathname !== '/settings') {
      navigate('/settings');
    }
  };

  return (
    <header className="w-full border-b border-white/10 bg-gp-background/95 backdrop-blur">
      <div className="mx-auto flex max-w-6xl items-center justify-between px-6 py-5">
        <button
          type="button"
          onClick={goToDashboard}
          className="flex items-center gap-3 text-left text-white transition hover:text-white/80"
        >
          <GatepointBrand compact subtitle="Agent workspace" />
          <span className="rounded-full border border-white/15 bg-gp-surface px-2 py-0.5 text-xs font-medium text-white/70">
            Dashboard
          </span>
        </button>
        <button
          type="button"
          onClick={goToSettings}
          className="flex h-10 w-10 items-center justify-center rounded-full border border-white/15 bg-gp-surface text-sm font-semibold text-white shadow-[0_12px_30px_-20px_rgba(0,0,0,0.75)]"
          aria-label="Open settings"
        >
          <span className="flex items-center justify-center gap-2">
            {initial}
            <User className="hidden h-4 w-4" />
          </span>
        </button>
      </div>
    </header>
  );
};

export default SimpleTopNav;
