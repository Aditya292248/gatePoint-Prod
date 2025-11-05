import { BrowserRouter as Router, Routes, Route } from 'react-router-dom';
import { useScrollAnimation } from './hooks/useScrollAnimation';
import Navbar from './components/layout/Navbar';
import HeroSection from './components/sections/HeroSection';
import CodeExampleSection from './components/sections/CodeExampleSection';
import DemoSection from './components/sections/DemoSection';
import FeaturesSection from './components/sections/FeaturesSection';
import UseCasesSection from './components/sections/UseCasesSection';
import CTASection from './components/sections/CTASection';
import Footer from './components/layout/Footer';
import SettingsPage from './pages/SettingsPage';
import AgentHome from './pages/AgentHome';
import CreateGuardrail from './pages/CreateGuardrail';
import EvaluateGuardrails from './pages/EvaluateGuardrails';
import MonitorApplication from './pages/MonitorApplication';
import CreateTest from './pages/CreateTest';
import AgentSettingsPage from './pages/AgentSettingsPage';
import DocsPage from './pages/DocsPage';
import DashboardPage from './pages/DashboardPage';
import RequireAuth from './components/auth/RequireAuth';

function LandingPage() {
  const visibleSections = useScrollAnimation();

  return (
    <div className="relative min-h-screen scroll-smooth bg-gp-background bg-gp-grid bg-[length:120px_120px] text-white">
      <Navbar />
      <HeroSection isVisible={visibleSections.hero} />
      <CodeExampleSection isVisible={visibleSections.code} />
      <DemoSection isVisible={visibleSections.demo} />
      <FeaturesSection isVisible={visibleSections.features} />
      <UseCasesSection isVisible={visibleSections.usecases} />
      <CTASection isVisible={visibleSections.cta} />
      <Footer />
    </div>
  );
}

function App() {
  return (
    <Router>
      <Routes>
        <Route path="/" element={<LandingPage />} />
        <Route path="/docs" element={<DocsPage />} />
        <Route path="/dashboard" element={<DashboardPage />} />
        <Route
          path="/settings"
          element={(
            <RequireAuth>
              <SettingsPage />
            </RequireAuth>
          )}
        />
        <Route
          path="/agents/:agentId"
          element={(
            <RequireAuth>
              <AgentHome />
            </RequireAuth>
          )}
        />
        <Route
          path="/agents/:agentId/guardrails/create"
          element={(
            <RequireAuth>
              <CreateGuardrail />
            </RequireAuth>
          )}
        />
        <Route
          path="/agents/:agentId/guardrails/evaluate"
          element={(
            <RequireAuth>
              <EvaluateGuardrails />
            </RequireAuth>
          )}
        />
        <Route
          path="/agents/:agentId/monitor"
          element={(
            <RequireAuth>
              <MonitorApplication />
            </RequireAuth>
          )}
        />
        <Route
          path="/agents/:agentId/tests/create"
          element={(
            <RequireAuth>
              <CreateTest />
            </RequireAuth>
          )}
        />
        <Route
          path="/agents/:agentId/settings"
          element={(
            <RequireAuth>
              <AgentSettingsPage />
            </RequireAuth>
          )}
        />
      </Routes>
    </Router>
  );
}

export default App;

