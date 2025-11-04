import React, { useEffect, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import {
  Home,
  Shield,
  ClipboardCheck,
  Activity,
  FileText,
  Settings,
  X,
} from 'lucide-react';

interface SidebarItemProps {
  icon: React.ElementType;
  label: string;
  route: string;
  isActive: boolean;
  onClick: () => void;
}

const SidebarItem: React.FC<SidebarItemProps> = ({ icon: Icon, label, route, isActive, onClick }) => (
  <button
    type="button"
    onClick={onClick}
    className={`flex w-full items-center gap-3 rounded-xl border px-4 py-3 text-left text-sm transition ${
      isActive
        ? 'border-gp-primary/60 bg-gp-primary/10 text-white shadow-[0_18px_40px_-30px_rgba(58,140,255,0.8)]'
        : 'border-transparent text-gray-400 hover:border-gp-primary/40 hover:bg-[#0e0e0e] hover:text-white'
    }`}
    title={label}
  >
    <span
      className={`rounded-lg p-2 ${
        isActive ? 'bg-gp-primary/20 text-gp-primary' : 'bg-[#070707] text-gp-primary/70'
      }`}
    >
      <Icon className="h-5 w-5" />
    </span>
    <span className="truncate font-medium">{label}</span>
  </button>
);

interface SidebarProps {
  isOpen: boolean;
  onToggle: () => void;
}

const Sidebar: React.FC<SidebarProps> = ({ isOpen, onToggle }) => {
  const { agentId = '' } = useParams<{ agentId: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  const [isMobile, setIsMobile] = useState(() => (typeof window !== 'undefined' ? window.innerWidth < 1024 : false));

  useEffect(() => {
    if (typeof window === 'undefined') {
      return () => undefined;
    }

    const handleResize = () => {
      setIsMobile(window.innerWidth < 1024);
    };

    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  const basePath = agentId ? `/agents/${agentId}` : '/agents';

  const items = [
    { icon: Home, label: 'Home', route: basePath },
    { icon: Shield, label: 'Create Guardrail', route: `${basePath}/guardrails/create` },
    { icon: ClipboardCheck, label: 'Evaluate Guardrails', route: `${basePath}/guardrails/evaluate` },
    { icon: Activity, label: 'Monitor', route: `${basePath}/monitor` },
    { icon: FileText, label: 'Create Test', route: `${basePath}/tests/create` },
    { icon: Settings, label: 'Agent Settings', route: `${basePath}/settings` },
  ];

  const handleNavigation = (route: string) => {
    navigate(route);
    if (isMobile) {
      onToggle();
    }
  };

  const content = (
    <div className="flex h-full flex-col bg-gp-background">
      <div className="flex items-center justify-between border-b border-gp-muted/60 px-6 py-5">
        <div>
          <div className="text-lg font-semibold text-gp-primary">Gatepoint</div>
          <div className="text-xs font-medium uppercase tracking-wide text-gray-400">Agent workspace</div>
        </div>
        {isMobile ? (
          <button type="button" onClick={onToggle} className="text-gray-400 transition hover:text-gp-primary">
            <X className="h-5 w-5" />
          </button>
        ) : null}
      </div>
      <nav className="flex-1 space-y-2 px-4 py-6">
        {items.map((item) => {
          const isActive =
            location.pathname === item.route || location.pathname.startsWith(`${item.route}/`);

          return (
            <SidebarItem
              key={item.route}
              icon={item.icon}
              label={item.label}
              route={item.route}
              isActive={isActive}
              onClick={() => handleNavigation(item.route)}
            />
          );
        })}
      </nav>
    </div>
  );

  if (isMobile) {
    return (
      <>
        {isOpen ? <div className="fixed inset-0 z-40 bg-black/70" onClick={onToggle} /> : null}
        <aside
          className={`fixed inset-y-0 left-0 z-50 w-72 transform border-r border-gp-muted/60 bg-gp-background transition-transform duration-200 ${
            isOpen ? 'translate-x-0' : '-translate-x-full'
          }`}
        >
          {content}
        </aside>
      </>
    );
  }

  return (
    <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 border-r border-gp-muted/60 bg-gp-background lg:block">
      {content}
    </aside>
  );
};

export default Sidebar;

