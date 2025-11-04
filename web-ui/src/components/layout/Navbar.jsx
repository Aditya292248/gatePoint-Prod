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
    <header className="sticky top-0 z-50 w-full border-b border-[#1a1a1a] bg-[#070707]/95 backdrop-blur">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex justify-between items-center h-20">
          <Link to="/" className="inline-flex">
            <GatepointBrand subtitle="Agent security platform" />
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
            className="inline-flex items-center gap-2 rounded-full bg-gp-primary px-5 py-2 text-sm font-semibold text-white shadow-[0_18px_40px_-25px_rgba(0,0,0,0.8)] transition-transform hover:-translate-y-0.5"
          >
            Dashboard
          </Link>
        </div>
      </div>
    </header>
  );
};

export default Navbar;
