import { BrowserRouter as Router, Navigate, Routes, Route, useLocation } from 'react-router-dom';
import { lazy, Suspense } from 'react';
import LandingPage from './pages/LandingPage';
import RequireAuth from './components/auth/RequireAuth';

// Everything but the landing page loads on demand, so a first visit downloads only the landing page.
// Each lazy() pulls in its own chunk the first time its route renders.
const DocsPage = lazy(() => import('./pages/DocsPage'));
const DashboardPage = lazy(() => import('./pages/DashboardPage'));
const ConsentPage = lazy(() => import('./pages/connect/Consent'));
const DemoWelcome = lazy(() => import('./pages/demo/DemoWelcome'));
const DemoSetupPage = lazy(() => import('./app/pages/demo/DemoSetupPage'));
const AppShell = lazy(() => import('./app/shell/AppShell'));
const OverviewPage = lazy(() => import('./app/pages/overview/OverviewPage'));
const PermissionsPage = lazy(() => import('./app/pages/permissions/PermissionsPage'));
const ApprovalsPage = lazy(() => import('./app/pages/approvals/ApprovalsPage'));
const ActivityPage = lazy(() => import('./app/pages/activity/ActivityPage'));
const LogsPage = lazy(() => import('./app/pages/logs/LogsPage'));
const ConnectPage = lazy(() => import('./app/pages/connect/ConnectPage'));
const ConnectionsPage = lazy(() => import('./app/pages/connections/ConnectionsPage'));
const AgentsPage = lazy(() => import('./app/pages/agents/AgentsPage'));
const SettingsPage = lazy(() => import('./app/pages/settings/SettingsPage'));
const MembersPage = lazy(() => import('./app/pages/people/MembersPage'));
const PersonPermissionsPage = lazy(() => import('./app/pages/people/PersonPermissionsPage'));
const MyPermissionsPage = lazy(() =>
  import('./app/pages/people/PersonPermissionsPage').then((module) => ({ default: module.MyPermissionsPage })),
);
const JoinWorkspacePage = lazy(() => import('./pages/JoinWorkspacePage'));
const VerifyEmailPage = lazy(() => import('./pages/VerifyEmailPage'));
const ResetPasswordPage = lazy(() => import('./pages/ResetPasswordPage'));

/** Sends an old address to the page that replaced it, keeping the query (the gateway's Slack callback adds one). */
function Moved({ to }: { to: string }) {
  const { search } = useLocation();
  return <Navigate to={`${to}${search}`} replace />;
}

export function AppRoutes() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-gp-background" aria-busy="true" />}>
      <Routes>
        <Route path="/" element={<LandingPage />} />
        <Route path="/docs" element={<DocsPage />} />
        <Route path="/dashboard" element={<DashboardPage />} />
        <Route path="/connect/consent" element={<ConsentPage />} />
        <Route path="/join" element={<JoinWorkspacePage />} />
        <Route path="/verify-email" element={<VerifyEmailPage />} />
        <Route path="/reset-password" element={<ResetPasswordPage />} />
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
          <Route path="/connections/:toolId" element={<ConnectionsPage />} />
          <Route path="/agents" element={<AgentsPage />} />
          <Route path="/permissions" element={<PermissionsPage />} />
          <Route path="/approvals" element={<ApprovalsPage />} />
          <Route path="/approvals/:approvalId" element={<ApprovalsPage />} />
          <Route path="/activity" element={<ActivityPage />} />
          <Route path="/logs" element={<LogsPage />} />
          <Route path="/workspace/settings" element={<SettingsPage />} />
          <Route path="/workspace/people" element={<MembersPage />} />
          <Route path="/workspace/people/:userId" element={<PersonPermissionsPage />} />
          <Route path="/my-permissions" element={<MyPermissionsPage />} />
        </Route>
        {/* Screens from the old dashboard, and where their replacements live. */}
        <Route path="/home" element={<Moved to="/overview" />} />
        <Route path="/settings" element={<Moved to="/workspace/settings" />} />
        <Route path="/agents/:agentId" element={<Moved to="/agents" />} />
        <Route path="/agents/:agentId/settings" element={<Moved to="/agents" />} />
        <Route path="/agents/:agentId/monitor" element={<Moved to="/activity" />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Suspense>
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
