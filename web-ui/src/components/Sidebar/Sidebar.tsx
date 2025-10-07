import React, { useState, useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { 
  Home, 
  Shield, 
  ClipboardCheck, 
  Activity, 
  FileText, 
  ChevronLeft, 
  ChevronRight,
  X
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
        w-full flex items-center gap-3 px-4 py-3 rounded-lg transition-all duration-300
        ${isActive 
          ? 'bg-purple-500/20 border-l-4 border-purple-500 text-white' 
          : 'text-gray-400 hover:bg-gray-800 hover:text-white'
        }
      `}
      title={!isExpanded ? label : undefined}
    >
      <Icon className={`w-5 h-5 flex-shrink-0 ${isActive ? 'text-purple-400' : ''}`} />
      {isExpanded && (
        <span className="text-sm font-medium whitespace-nowrap">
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
  const [isExpanded, setIsExpanded] = useState(() => {
    return localStorage.getItem('sidebarExpanded') === 'true';
  });
  const [isHovered, setIsHovered] = useState(false);
  const [isMobile, setIsMobile] = useState(() => {
    return window.innerWidth < 768;
  });

  // Dispatch hover events to parent layout
  useEffect(() => {
    const event = new CustomEvent('sidebar-hover', {
      detail: { isHovered }
    });
    window.dispatchEvent(event);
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

  // Persist expanded state
  useEffect(() => {
    localStorage.setItem('sidebarExpanded', isExpanded.toString());
  }, [isExpanded]);

  const handleToggleExpanded = () => {
    setIsExpanded(!isExpanded);
  };

  // Determine if sidebar should show expanded content (either permanently expanded or hovered)
  const shouldShowExpanded = isExpanded || isHovered;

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
      icon: ClipboardCheck,
      label: 'Evaluate Guardrail',
      route: '/evaluate-guardrail'
    },
    {
      icon: Activity,
      label: 'Monitor Application',
      route: '/monitor'
    },
    {
      icon: FileText,
      label: 'Create Test',
      route: '/create-test'
    }
  ];

  const sidebarContent = (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="flex items-center justify-between p-4 border-b border-gray-800">
        {shouldShowExpanded && (
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-purple-600 to-blue-600 flex items-center justify-center">
              <Shield className="w-5 h-5 text-white" />
            </div>
            <span className="text-lg font-bold text-white">Conduit</span>
          </div>
        )}
        
        <button
          onClick={handleToggleExpanded}
          className="p-2 rounded-lg hover:bg-gray-800 transition-colors"
          title={isExpanded ? 'Collapse sidebar' : 'Expand sidebar'}
        >
          {isExpanded ? (
            <ChevronLeft className="w-4 h-4 text-gray-400" />
          ) : (
            <ChevronRight className="w-4 h-4 text-gray-400" />
          )}
        </button>
      </div>

      {/* Navigation Items */}
      <nav className="flex-1 p-4 space-y-2">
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
            <div className="flex items-center justify-between p-4 border-b border-gray-800">
              <div className="flex items-center gap-3">
                <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-purple-600 to-blue-600 flex items-center justify-center">
                  <Shield className="w-5 h-5 text-white" />
                </div>
                <span className="text-lg font-bold text-white">Conduit</span>
              </div>
              <button
                onClick={onToggle}
                className="p-2 rounded-lg hover:bg-gray-800 transition-colors"
              >
                <X className="w-4 h-4 text-gray-400" />
              </button>
            </div>
            
            {/* Navigation Items */}
            <nav className="flex-1 p-4 space-y-2">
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

  // Desktop sidebar
  return (
    <div 
      className={`
        fixed top-0 left-0 h-full bg-gray-900 border-r border-gray-800 z-30
        transition-all duration-300 ease-in-out
        ${shouldShowExpanded ? 'w-64' : 'w-16'}
      `}
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
    >
      {sidebarContent}
    </div>
  );
};

export default Sidebar;
