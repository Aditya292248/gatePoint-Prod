import React, { useState, useEffect } from 'react';
import { Menu } from 'lucide-react';
import Sidebar from '../Sidebar/Sidebar';
import DashboardNavbar from '../dashboard/Navbar';

interface DashboardLayoutProps {
  children: any;
}

const DashboardLayout = ({ children }: DashboardLayoutProps) => {
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [sidebarExpanded, setSidebarExpanded] = useState(() => {
    return localStorage.getItem('sidebarExpanded') === 'true';
  });
  const [sidebarHovered, setSidebarHovered] = useState(false);

  // Listen for sidebar expansion changes
  useEffect(() => {
    const handleStorageChange = () => {
      setSidebarExpanded(localStorage.getItem('sidebarExpanded') === 'true');
    };

    // Listen for custom hover events from sidebar
    const handleSidebarHover = (e: CustomEvent) => {
      setSidebarHovered(e.detail.isHovered);
    };

    window.addEventListener('storage', handleStorageChange);
    window.addEventListener('sidebar-hover', handleSidebarHover as EventListener);
    
    return () => {
      window.removeEventListener('storage', handleStorageChange);
      window.removeEventListener('sidebar-hover', handleSidebarHover as EventListener);
    };
  }, []);

  const handleToggleSidebar = () => {
    setIsSidebarOpen(!isSidebarOpen);
  };

  return (
    <div className="min-h-screen bg-gray-950 text-white">
      {/* Mobile menu button - only visible on mobile */}
      <div className="lg:hidden fixed top-4 left-4 z-50">
        <button
          onClick={handleToggleSidebar}
          className="p-2 bg-gray-900 border border-gray-800 rounded-lg hover:bg-gray-800 transition-colors"
        >
          <Menu className="w-5 h-5 text-gray-400" />
        </button>
      </div>

      {/* Sidebar */}
      <Sidebar isOpen={isSidebarOpen} onToggle={handleToggleSidebar} />

      {/* Main content area */}
      <div className={`transition-all duration-300 ${(sidebarExpanded || sidebarHovered) ? 'lg:ml-64' : 'lg:ml-16'}`}>
        {/* Navbar */}
        <DashboardNavbar />
        
        {/* Page content */}
        <div className="min-h-screen">
          {children}
        </div>
      </div>
    </div>
  );
};

export default DashboardLayout;
