import { Link } from 'react-router-dom';
import { scrollToSection } from '../../utils/scrollToSection';
import GatepointBrand from '../ui/GatepointBrand';

const Navbar = ({ onNavigate }) => {
  const handleNavigation = (e, sectionId) => {
    scrollToSection(e, sectionId);
    if (onNavigate) {
      onNavigate(sectionId);
    }
  };

  return (
    <header className="sticky top-0 z-50 w-full border-b border-white/10 bg-gp-background/95 backdrop-blur">
      <div className="mx-auto flex h-20 max-w-7xl items-center justify-between px-4 sm:px-6 lg:px-8">
        <Link to="/" className="inline-flex">
          <GatepointBrand subtitle="Agent security platform" />
        </Link>
        <nav className="hidden items-center gap-3 md:flex">
            <Link
              to="/"
              className="px-3 py-2 text-sm font-medium text-white/70 transition-colors hover:text-white"
            >
              Home
            </Link>
            <a
              href="#code"
              onClick={(e) => handleNavigation(e, 'code')}
              className="cursor-pointer px-3 py-2 text-sm font-medium text-white/70 transition-colors hover:text-white"
            >
              Quick Start
            </a>
            <a
              href="#demo"
              onClick={(e) => handleNavigation(e, 'demo')}
              className="cursor-pointer px-3 py-2 text-sm font-medium text-white/70 transition-colors hover:text-white"
            >
              Demo
            </a>
            <Link
              to="/docs"
              className="px-3 py-2 text-sm font-medium text-white/70 transition-colors hover:text-white"
            >
              Docs
            </Link>
        </nav>
        <Link
          to="/dashboard"
          className="inline-flex items-center gap-2 rounded-full bg-white px-5 py-2 text-sm font-semibold text-black shadow-[0_18px_40px_-25px_rgba(0,0,0,0.8)] transition-transform hover:-translate-y-0.5"
        >
          Dashboard
        </Link>
      </div>
    </header>
  );
};

export default Navbar;
