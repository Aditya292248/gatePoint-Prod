import { Shield } from 'lucide-react';

const Footer = () => {
  return (
    <footer className="border-t border-gray-800 py-8 px-4 bg-gray-950">
      <div className="max-w-7xl mx-auto">
        <div className="flex flex-col md:flex-row justify-between items-center gap-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-lg bg-gradient-to-br from-purple-600 to-blue-600 flex items-center justify-center">
              <Shield className="w-6 h-6 text-white" />
            </div>
            <div>
              <div className="text-lg font-bold text-white">Conduit</div>
              <div className="text-xs text-gray-500">Trust Gateway for AI Agents</div>
            </div>
          </div>
          <div className="flex items-center gap-6 text-sm text-gray-400">
            <a href="#" className="hover:text-purple-400 transition-colors">Privacy</a>
            <a href="#" className="hover:text-purple-400 transition-colors">Terms</a>
            <a href="#" className="hover:text-purple-400 transition-colors">Contact</a>
            <span>© 2024 Conduit</span>
          </div>
        </div>
      </div>
    </footer>
  );
};

export default Footer;
