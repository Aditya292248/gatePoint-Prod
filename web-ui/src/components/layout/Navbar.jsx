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
    <header className="sticky top-0 z-50 w-full border-b border-gp-muted/60 bg-gp-surface/80 backdrop-blur-xl">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex justify-between items-center h-20">
          <Link to="/" className="flex items-center gap-3">
            <div className="w-12 h-12 rounded-xl bg-gradient-to-br from-gp-primary/30 via-gp-primary/15 to-transparent flex items-center justify-center border border-gp-primary/40 shadow-gp-glow">
              <Shield className="w-7 h-7 text-gp-primary" />
            </div>
            <div>
              <div className="text-2xl font-semibold tracking-tight text-white">Gatepoint</div>
              <div className="text-xs uppercase tracking-[0.3em] text-gp-highlight/80">Trust Gateway</div>
            </div>
          </Link>
          <nav className="hidden md:flex items-center gap-2">
            <Link
              to="/"
              className="px-3 py-2 text-sm font-medium text-gray-300 hover:text-white transition-colors"
            >
              Home
            </Link>
            <a
              href="#code"
              onClick={(e) => handleNavigation(e, 'code')}
              className="px-3 py-2 text-sm font-medium text-gray-300 hover:text-white transition-colors cursor-pointer"
            >
              Quick Start
            </a>
            <a
              href="#demo"
              onClick={(e) => handleNavigation(e, 'demo')}
              className="px-3 py-2 text-sm font-medium text-gray-300 hover:text-white transition-colors cursor-pointer"
            >
              Demo
            </a>
            <Link
              to="/docs"
              className="px-3 py-2 text-sm font-medium text-gray-300 hover:text-white transition-colors"
            >
              Docs
            </Link>
          </nav>
          <Link
            to="/dashboard"
            className="inline-flex items-center gap-2 rounded-full bg-gp-primary/90 px-5 py-2 text-sm font-semibold text-white shadow-gp-glow transition-all hover:bg-gp-primary"
          >
            Dashboard
          </Link>
        </div>
      </div>
    </header>
  );
};

export default Navbar;
