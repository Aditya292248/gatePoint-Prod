import React from 'react';
import { Shield, LogOut } from 'lucide-react';

type DashboardNavbarProps = {
  tenantId?: string | null;
  tenantName?: string | null;
  onLogout?: () => void;
};

const DashboardNavbar: React.FC<DashboardNavbarProps> = ({ tenantId, tenantName, onLogout }) => {
  const resolvedTenantLabel = tenantName || tenantId || 'All tenants';
  const showTenantId = Boolean(tenantId && tenantName && tenantId !== tenantName);

  return (
    <div className="w-full bg-gradient-to-r from-gray-950 via-gray-900 to-gray-950 border-b border-gray-700/50 backdrop-blur-sm">
      <div className="max-w-7xl mx-auto px-6 sm:px-8 lg:px-12">
        <div className="flex justify-between items-center h-20">
          <div className="flex items-center gap-4">
            <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-gray-700 to-gray-600 flex items-center justify-center shadow-lg ring-2 ring-gray-600/20">
              <Shield className="w-7 h-7 text-white" />
            </div>
            <div>
              <div className="text-2xl font-bold text-white tracking-tight">Gatepoint</div>
              <div className="text-xs text-gray-400 font-medium tracking-wide uppercase">Approval Dashboard</div>
            </div>
          </div>
          <div className="flex items-center gap-6">
            <div className="px-6 py-3 bg-gray-800/60 backdrop-blur-sm rounded-xl border border-gray-700/50 shadow-lg">
              <div className="flex items-center gap-3">
                <div className="w-2 h-2 rounded-full bg-green-400 animate-pulse"></div>
                <span className="text-sm text-gray-300 font-medium">Tenant:</span>
                <div className="text-right">
                  <div className="text-sm text-white font-semibold leading-tight">{resolvedTenantLabel}</div>
                  {showTenantId ? (
                    <div className="text-xs text-gray-400 leading-tight font-mono">ID: {tenantId}</div>
                  ) : null}
                </div>
              </div>
            </div>
            {onLogout ? (
              <button
                type="button"
                onClick={onLogout}
                className="flex items-center gap-2 rounded-xl border border-gray-700/50 bg-gray-800/60 backdrop-blur-sm px-4 py-2.5 text-sm text-gray-300 hover:bg-gray-700/60 hover:text-white transition-all duration-200 shadow-lg hover:shadow-xl"
              >
                <LogOut className="h-4 w-4" />
                <span className="hidden sm:inline font-medium">Log out</span>
              </button>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
};

export default DashboardNavbar;
