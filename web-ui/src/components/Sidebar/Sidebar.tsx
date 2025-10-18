import React, { useState, useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { 
  Home, 
  Shield, 
  ClipboardCheck, 
  Activity, 
  FileText, 
  ChevronLeft, 
  ChevronRight,
  X,
  Play,
  Code
} from 'lucide-react';

interface SidebarItemProps {
  icon: React.ElementType;
  label: string;
  route: string;
  isActive: boolean;
  isExpanded: boolean;
  onClick: () => void;
}

const SidebarItem = ({ 
  icon: Icon, 
  label, 
  route, 
  isActive, 
  isExpanded, 
  onClick 
}: SidebarItemProps) => {
  return (
    <button
      onClick={onClick}
      className={`
        w-full flex items-center gap-3 px-4 py-3 rounded-xl transition-all duration-300 group text-left
        ${isActive 
          ? 'bg-gray-500/15 border-l-4 border-gray-500 text-white shadow-lg shadow-gray-500/10' 
          : 'text-gray-400 hover:bg-gray-800/50 hover:text-white hover:shadow-lg hover:shadow-gray-900/20'
        }
      `}
      title={!isExpanded ? label : undefined}
    >
      <div className={`p-2 rounded-lg transition-all duration-200 flex-shrink-0 ${
        isActive 
          ? 'bg-gray-500/20 text-gray-400' 
          : 'bg-gray-800/50 text-gray-500 group-hover:bg-gray-700/50 group-hover:text-gray-300'
      }`}>
        <Icon className="w-5 h-5" />
      </div>
      {isExpanded && (
        <span className="text-sm font-medium whitespace-nowrap truncate flex-1">
          {label}
        </span>
      )}
    </button>
  );
};

interface SidebarProps {
  isOpen: boolean;
  onToggle: () => void;
}

const Sidebar = ({ isOpen, onToggle }: SidebarProps) => {
  const location = useLocation();
  const navigate = useNavigate();
  const [isExpanded, setIsExpanded] = useState(true); // Always expanded by default
  const [isHovered, setIsHovered] = useState(false);
  const [isMobile, setIsMobile] = useState(() => {
    return window.innerWidth < 768;
  });
  const isTransitioningRef = useRef(false);

  // Dispatch hover events to parent layout (debounced to prevent flickering)
  useEffect(() => {
    const timeoutId = setTimeout(() => {
      const event = new CustomEvent('sidebar-hover', {
        detail: { isHovered }
      });
      window.dispatchEvent(event);
    }, 50); // Small delay to prevent rapid state changes

    return () => clearTimeout(timeoutId);
  }, [isHovered]);

  // Handle resize events
  useEffect(() => {
    const handleResize = () => {
      const mobile = window.innerWidth < 768;
      setIsMobile(mobile);
      
      // Auto-close on mobile when resizing to desktop
      if (!mobile && isOpen) {
        onToggle();
      }
    };

    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [isOpen, onToggle]);

  // No need to persist expanded state since it's always expanded

  const handleToggleExpanded = () => {
    if (isTransitioningRef.current) return; // Prevent rapid toggling
    
    isTransitioningRef.current = true;
    setIsExpanded(!isExpanded);
    
    // Reset transition flag after animation completes
    setTimeout(() => {
      isTransitioningRef.current = false;
    }, 300); // Match CSS transition duration
  };

  // Always show expanded content since sidebar is always expanded
  const shouldShowExpanded = true;

  const sidebarItems = [
    {
      icon: Home,
      label: 'Home',
      route: '/dashboard'
    },
    {
      icon: Shield,
      label: 'Create Guardrail',
      route: '/create-guardrail'
    },
    {
      icon: Play,
      label: 'Evaluate Guardrails',
      route: '/evaluate-guardrails'
    },
    {
      icon: Activity,
      label: 'Monitor',
      route: '/monitor'
    },
    {
      icon: FileText,
      label: 'Create Test',
      route: '/create-test'
    },
    {
      icon: Code,
      label: 'API',
      route: '/api'
    }
  ];

  const sidebarContent = (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="flex items-center gap-4 p-6 border-b border-gray-800/50">
        <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-gray-700 to-gray-600 flex items-center justify-center shadow-lg shadow-gray-500/25">
          <Shield className="w-6 h-6 text-white" />
        </div>
        <span className="text-xl font-bold text-white">Conduit</span>
      </div>

      {/* Navigation Items */}
      <nav className="flex-1 p-6 space-y-3">
        {sidebarItems.map((item) => (
          <SidebarItem
            key={item.route}
            icon={item.icon}
            label={item.label}
            route={item.route}
            isActive={location.pathname === item.route}
            isExpanded={shouldShowExpanded}
            onClick={() => {
              // Navigate to route
              navigate(item.route);
              // Close mobile sidebar after navigation
              if (isMobile) {
                onToggle();
              }
            }}
          />
        ))}
      </nav>
    </div>
  );

  // Mobile drawer overlay
  if (isMobile) {
    return (
      <>
        {/* Backdrop */}
        {isOpen && (
          <div 
            className="fixed inset-0 bg-black/50 z-40 lg:hidden"
            onClick={onToggle}
          />
        )}
        
        {/* Sidebar */}
        <div className={`
          fixed top-0 left-0 h-full bg-gray-900 border-r border-gray-800 z-50
          transform transition-transform duration-300 ease-in-out lg:hidden
          ${isOpen ? 'translate-x-0' : '-translate-x-full'}
        `}>
          <div className="w-64 h-full flex flex-col">
            {/* Mobile header with close button */}
            <div className="flex items-center justify-between p-6 border-b border-gray-800/50">
              <div className="flex items-center gap-4">
                <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-gray-700 to-gray-600 flex items-center justify-center shadow-lg shadow-gray-500/25">
                  <Shield className="w-6 h-6 text-white" />
                </div>
                <span className="text-xl font-bold text-white">Conduit</span>
              </div>
              <button
                onClick={onToggle}
                className="p-2 rounded-lg hover:bg-gray-800 transition-colors"
              >
                <X className="w-4 h-4 text-gray-400" />
              </button>
            </div>
            
            {/* Navigation Items */}
            <nav className="flex-1 p-6 space-y-3">
              {sidebarItems.map((item) => (
                <SidebarItem
                  key={item.route}
                  icon={item.icon}
                  label={item.label}
                  route={item.route}
                  isActive={location.pathname === item.route}
                  isExpanded={true}
                  onClick={() => {
                    navigate(item.route);
                    onToggle();
                  }}
                />
              ))}
            </nav>
          </div>
        </div>
      </>
    );
  }

  // Desktop sidebar - always expanded like home page
  return (
    <div className="fixed top-0 left-0 h-full w-64 bg-gray-900/95 backdrop-blur-sm border-r border-gray-800/50 z-30 shadow-2xl shadow-black/20">
      {sidebarContent}
    </div>
  );
};

export default Sidebar;
