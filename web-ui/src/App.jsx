import { BrowserRouter as Router, Routes, Route } from 'react-router-dom';
import { useScrollAnimation } from './hooks/useScrollAnimation';
import Navbar from './components/layout/Navbar';
import HeroSection from './components/sections/HeroSection';
import CodeExampleSection from './components/sections/CodeExampleSection';
import DemoSection from './components/sections/DemoSection';
import FeaturesSection from './components/sections/FeaturesSection';
import CTASection from './components/sections/CTASection';
import Footer from './components/layout/Footer';
import ApprovalDashboard from './pages/ApprovalDashboard';
import DocsPage from './pages/DocsPage';
import CreateGuardrail from './pages/CreateGuardrail';
import EvaluateGuardrails from './pages/EvaluateGuardrails';
import MonitorApplication from './pages/MonitorApplication';
import CreateTest from './pages/CreateTest';
import ApiPage from './pages/ApiPage';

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
        <Route path="/dashboard" element={<ApprovalDashboard />} />
        <Route path="/docs" element={<DocsPage />} />
        <Route path="/create-guardrail" element={<CreateGuardrail />} />
        <Route path="/evaluate-guardrails" element={<EvaluateGuardrails />} />
        <Route path="/monitor" element={<MonitorApplication />} />
        <Route path="/create-test" element={<CreateTest />} />
        <Route path="/api" element={<ApiPage />} />
      </Routes>
    </Router>
  );
}

export default App;
