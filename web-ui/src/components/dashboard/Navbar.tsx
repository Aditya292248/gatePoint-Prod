import React from 'react';
import { Shield } from 'lucide-react';

const DashboardNavbar = ({ tenantId = 'conduit-tenant' }) => {
  return (
    <div className="w-full bg-gray-950 border-b border-gray-800">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex justify-between items-center h-20">
          <div className="flex items-center gap-3">
            <div className="w-12 h-12 rounded-xl bg-gradient-to-br from-purple-600 to-blue-600 flex items-center justify-center">
              <Shield className="w-7 h-7 text-white" />
            </div>
            <div>
              <div className="text-2xl font-bold text-white">Conduit</div>
              <div className="text-xs text-gray-500">Approval Dashboard</div>
            </div>
          </div>
          <div className="flex items-center gap-4">
            <div className="px-4 py-2 bg-gray-900 rounded-lg border border-gray-800">
              <span className="text-sm text-gray-400">Tenant:</span>
              <span className="text-sm text-white ml-2 font-semibold">{tenantId}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default DashboardNavbar;
