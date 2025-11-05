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
  const visibleSections = useScrollAnimation(0.25);

  return (
    <div className="relative min-h-screen scroll-smooth bg-gp-background text-white">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-gp-grid bg-[length:220px_220px] opacity-[0.18]"
      />
      <div className="relative z-10 flex min-h-screen flex-col">
        <Navbar />
        <main className="flex-1">
          <section className="relative min-h-screen">
            <div className="sticky top-0">
              <HeroSection isVisible={visibleSections.hero} />
            </div>
          </section>
          <section className="relative min-h-[160vh]">
            <div className="sticky top-24">
              <CodeExampleSection isVisible={visibleSections.code} />
            </div>
          </section>
          <section className="relative min-h-[160vh]">
            <div className="sticky top-24">
              <DemoSection isVisible={visibleSections.demo} />
            </div>
          </section>
          <section className="relative min-h-[220vh]">
            <div className="sticky top-24">
              <FeaturesSection isVisible={visibleSections.features} />
            </div>
          </section>
          <section className="relative min-h-[160vh]">
            <div className="sticky top-24">
              <UseCasesSection isVisible={visibleSections.usecases} />
            </div>
          </section>
          <section className="relative min-h-[120vh]">
            <div className="sticky top-24">
              <CTASection isVisible={visibleSections.cta} />
            </div>
          </section>
        </main>
        <Footer />
      </div>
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

