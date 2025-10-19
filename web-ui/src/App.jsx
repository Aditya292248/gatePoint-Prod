import { BrowserRouter as Router, Routes, Route } from 'react-router-dom';
import { useScrollAnimation } from './hooks/useScrollAnimation';
import Navbar from './components/layout/Navbar';
import HeroSection from './components/sections/HeroSection';
import CodeExampleSection from './components/sections/CodeExampleSection';
import DemoSection from './components/sections/DemoSection';
import FeaturesSection from './components/sections/FeaturesSection';
import CTASection from './components/sections/CTASection';
import Footer from './components/layout/Footer';
import AgentsOverview from './pages/AgentsOverview';
import SettingsPage from './pages/SettingsPage';
import AgentHome from './pages/AgentHome';
import CreateGuardrail from './pages/CreateGuardrail';
import EvaluateGuardrails from './pages/EvaluateGuardrails';
import MonitorApplication from './pages/MonitorApplication';
import CreateTest from './pages/CreateTest';
import ApiPage from './pages/ApiPage';
import DocsPage from './pages/DocsPage';

function LandingPage() {
  const visibleSections = useScrollAnimation();

  return (
    <div className="min-h-screen bg-gray-950 text-white scroll-smooth">
      <Navbar />
      <HeroSection isVisible={visibleSections.hero} />
      <CodeExampleSection isVisible={visibleSections.code} />
      <DemoSection isVisible={visibleSections.demo} />
      <FeaturesSection isVisible={visibleSections.features} />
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
        <Route path="/dashboard" element={<AgentsOverview />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="/agents/:agentId" element={<AgentHome />} />
        <Route path="/agents/:agentId/guardrails/create" element={<CreateGuardrail />} />
        <Route path="/agents/:agentId/guardrails/evaluate" element={<EvaluateGuardrails />} />
        <Route path="/agents/:agentId/monitor" element={<MonitorApplication />} />
        <Route path="/agents/:agentId/tests/create" element={<CreateTest />} />
        <Route path="/agents/:agentId/api" element={<ApiPage />} />
      </Routes>
    </Router>
  );
}

export default App;

