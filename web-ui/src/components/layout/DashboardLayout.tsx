import React, { useState, useEffect } from 'react';
import { Menu } from 'lucide-react';
import Sidebar from '../Sidebar/Sidebar';
import DashboardNavbar from '../dashboard/Navbar';

interface DashboardLayoutProps {
  children: any;
  tenantId?: string | null;
  tenantName?: string | null;
  onLogout?: () => void;
}

const DashboardLayout = ({ children, tenantId, tenantName, onLogout }: DashboardLayoutProps) => {
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);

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

      {/* Main content area - always offset for expanded sidebar */}
      <div className="lg:ml-64">
        {/* Navbar */}
        <DashboardNavbar tenantId={tenantId} tenantName={tenantName} onLogout={onLogout} />

        {/* Page content */}
        <div className="min-h-screen">
          {children}
        </div>
      </div>
    </div>
  );
};

export default DashboardLayout;
