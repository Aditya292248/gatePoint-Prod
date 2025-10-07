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
    <div className="w-full bg-gray-950 border-b border-gray-800">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex justify-between items-center h-20">
          <div className="flex items-center gap-3">
            <div className="w-12 h-12 rounded-xl bg-gradient-to-br from-purple-600 to-blue-600 flex items-center justify-center">
              <Shield className="w-7 h-7 text-white" />
            </div>
            <div>
              <div className="text-2xl font-bold text-white">Conduit</div>
              <div className="text-xs text-gray-500">Trust Gateway</div>
            </div>
          </div>
          <div className="flex items-center gap-4">
            <Link 
              to="/"
              className="px-3 py-2 text-sm text-gray-300 hover:text-purple-400 transition-colors"
            >
              Home
            </Link>
            <a 
              href="#code" 
              onClick={(e) => handleNavigation(e, 'code')} 
              className="px-3 py-2 text-sm text-gray-300 hover:text-purple-400 transition-colors cursor-pointer"
            >
              Quick Start
            </a>
            <a 
              href="#demo" 
              onClick={(e) => handleNavigation(e, 'demo')} 
              className="px-3 py-2 text-sm text-gray-300 hover:text-purple-400 transition-colors cursor-pointer"
            >
              Demo
            </a>
            <Link 
              to="/docs"
              className="px-3 py-2 text-sm text-gray-300 hover:text-purple-400 transition-colors"
            >
              Docs
            </Link>
            <Link 
              to="/dashboard"
              className="px-4 py-2 bg-purple-600 hover:bg-purple-700 rounded-lg flex items-center gap-2 text-sm transition-colors"
            >
              Dashboard
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
};

export default Navbar;
