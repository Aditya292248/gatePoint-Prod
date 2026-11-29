import { BrowserRouter as Router, Routes, Route } from 'react-router-dom';
import LandingPage from './pages/LandingPage';
import SettingsPage from './pages/SettingsPage';
import AgentHome from './pages/AgentHome';
import MonitorApplication from './pages/MonitorApplication';
import AgentSettingsPage from './pages/AgentSettingsPage';
import DocsPage from './pages/DocsPage';
import DashboardPage from './pages/DashboardPage';
import ConsentPage from './pages/connect/Consent';
import DemoWelcome from './pages/demo/DemoWelcome';
import DemoSetupPage from './app/pages/demo/DemoSetupPage';
import RequireAuth from './components/auth/RequireAuth';
import AppShell from './app/shell/AppShell';
import HomePage from './app/pages/HomePage';
import PermissionsPage from './app/pages/permissions/PermissionsPage';
import ApprovalsPage from './app/pages/approvals/ApprovalsPage';
import ApprovalPage from './app/pages/approvals/ApprovalPage';
import ActivityPage from './app/pages/activity/ActivityPage';
import PlaceholderPage from './app/pages/PlaceholderPage';
import ConnectPage from './app/pages/connect/ConnectPage';
import ConnectionsPage from './app/pages/connections/ConnectionsPage';
import AgentsPage from './app/pages/agents/AgentsPage';

function App() {
  return (
    <Router>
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
          <Route path="/home" element={<HomePage />} />
          <Route path="/connect" element={<ConnectPage />} />
          <Route path="/demo/setup" element={<DemoSetupPage />} />
          <Route path="/connections" element={<ConnectionsPage />} />
          <Route path="/agents" element={<AgentsPage />} />
          <Route path="/permissions" element={<PermissionsPage />} />
          <Route path="/approvals" element={<ApprovalsPage />} />
          <Route path="/approvals/:approvalId" element={<ApprovalPage />} />
          <Route path="/activity" element={<ActivityPage />} />
          <Route
            path="/workspace/people"
            element={<PlaceholderPage title="People" lede="Invite teammates and choose who can approve requests." />}
          />
          <Route
            path="/workspace/settings"
            element={<PlaceholderPage title="Settings" lede="Workspace name, sign-in and notification settings." />}
          />
        </Route>
        <Route
          path="/settings"
          element={
            <RequireAuth>
              <SettingsPage />
            </RequireAuth>
          }
        />
        <Route
          path="/agents/:agentId"
          element={
            <RequireAuth>
              <AgentHome />
            </RequireAuth>
          }
        />
        <Route
          path="/agents/:agentId/monitor"
          element={
            <RequireAuth>
              <MonitorApplication />
            </RequireAuth>
          }
        />
        <Route
          path="/agents/:agentId/settings"
          element={
            <RequireAuth>
              <AgentSettingsPage />
            </RequireAuth>
          }
        />
      </Routes>
    </Router>
  );
}

export default App;
