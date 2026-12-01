import { BrowserRouter as Router, Navigate, Routes, Route, useLocation } from 'react-router-dom';
import LandingPage from './pages/LandingPage';
import DocsPage from './pages/DocsPage';
import DashboardPage from './pages/DashboardPage';
import ConsentPage from './pages/connect/Consent';
import DemoWelcome from './pages/demo/DemoWelcome';
import DemoSetupPage from './app/pages/demo/DemoSetupPage';
import RequireAuth from './components/auth/RequireAuth';
import AppShell from './app/shell/AppShell';
import OverviewPage from './app/pages/overview/OverviewPage';
import PermissionsPage from './app/pages/permissions/PermissionsPage';
import ApprovalsPage from './app/pages/approvals/ApprovalsPage';
import ActivityPage from './app/pages/activity/ActivityPage';
import ConnectPage from './app/pages/connect/ConnectPage';
import ConnectionsPage from './app/pages/connections/ConnectionsPage';
import AgentsPage from './app/pages/agents/AgentsPage';
import SettingsPage from './app/pages/settings/SettingsPage';

/** Sends an old address to the page that replaced it, keeping the query (the gateway's Slack callback adds one). */
function Moved({ to }) {
  const { search } = useLocation();
  return <Navigate to={`${to}${search}`} replace />;
}

export function AppRoutes() {
  return (
    <Routes>
      <Route path="/" element={<LandingPage />} />
      <Route path="/docs" element={<DocsPage />} />
      <Route path="/dashboard" element={<DashboardPage />} />
      <Route path="/connect/consent" element={<ConsentPage />} />
      <Route path="/demo" element={<DemoWelcome />} />
      <Route
        element={
          <RequireAuth>
            <AppShell />
          </RequireAuth>
        }
      >
        <Route path="/overview" element={<OverviewPage />} />
        <Route path="/connect" element={<ConnectPage />} />
        <Route path="/demo/setup" element={<DemoSetupPage />} />
        <Route path="/connections" element={<ConnectionsPage />} />
        <Route path="/agents" element={<AgentsPage />} />
        <Route path="/permissions" element={<PermissionsPage />} />
        <Route path="/approvals" element={<ApprovalsPage />} />
        <Route path="/approvals/:approvalId" element={<ApprovalsPage />} />
        <Route path="/activity" element={<ActivityPage />} />
        <Route path="/workspace/settings" element={<SettingsPage />} />
      </Route>
      {/* Screens from the old dashboard, and where their replacements live. */}
      <Route path="/home" element={<Moved to="/overview" />} />
      <Route path="/settings" element={<Moved to="/workspace/settings" />} />
      <Route path="/workspace/people" element={<Moved to="/overview" />} />
      <Route path="/agents/:agentId" element={<Moved to="/agents" />} />
      <Route path="/agents/:agentId/settings" element={<Moved to="/agents" />} />
      <Route path="/agents/:agentId/monitor" element={<Moved to="/activity" />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

function App() {
  return (
    <Router>
      <AppRoutes />
    </Router>
  );
}

export default App;
