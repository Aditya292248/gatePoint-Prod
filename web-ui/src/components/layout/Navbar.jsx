import { Shield } from 'lucide-react';
import { Link } from 'react-router-dom';
import { scrollToSection } from '../../utils/scrollToSection';

const Navbar = ({ onNavigate }) => {
  const handleNavigation = (e, sectionId) => {
    scrollToSection(e, sectionId);
    if (onNavigate) {
      onNavigate(sectionId);
    }
  };

  return (
    <header className="sticky top-0 z-50 w-full border-b border-[#1a1a1a] bg-[#070707]/95 backdrop-blur">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex justify-between items-center h-20">
          <Link to="/" className="flex items-center gap-3">
            <div className="w-12 h-12 rounded-xl border border-gp-primary/30 bg-[#0e0e0e] flex items-center justify-center shadow-[0_10px_25px_-15px_rgba(58,140,255,0.8)]">
              <Shield className="w-7 h-7 text-gp-primary" />
            </div>
            <div>
              <div className="text-2xl font-semibold tracking-tight text-gp-primary">Gatepoint</div>
              <div className="text-xs uppercase tracking-[0.3em] text-gray-400">Agent security platform</div>
            </div>
          </Link>
          <nav className="hidden md:flex items-center gap-2">
            <Link
              to="/"
              className="px-3 py-2 text-sm font-medium text-gray-300 transition-colors hover:text-white"
            >
              Home
            </Link>
            <a
              href="#code"
              onClick={(e) => handleNavigation(e, 'code')}
              className="px-3 py-2 text-sm font-medium text-gray-300 transition-colors hover:text-white cursor-pointer"
            >
              Quick Start
            </a>
            <a
              href="#demo"
              onClick={(e) => handleNavigation(e, 'demo')}
              className="px-3 py-2 text-sm font-medium text-gray-300 transition-colors hover:text-white cursor-pointer"
            >
              Demo
            </a>
            <Link
              to="/docs"
              className="px-3 py-2 text-sm font-medium text-gray-300 transition-colors hover:text-white"
            >
              Docs
            </Link>
          </nav>
          <Link
            to="/dashboard"
            className="inline-flex items-center gap-2 rounded-full bg-gp-primary px-5 py-2 text-sm font-semibold text-white shadow-[0_18px_40px_-25px_rgba(58,140,255,0.9)] transition-transform hover:-translate-y-0.5"
          >
            Dashboard
          </Link>
        </div>
      </div>
    </header>
  );
};

export default Navbar;
