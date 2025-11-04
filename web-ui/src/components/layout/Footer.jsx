import { Shield } from 'lucide-react';

const Footer = () => {
  return (
    <footer className="border-t border-[#1a1a1a] bg-[#070707] py-12 px-4">
      <div className="max-w-7xl mx-auto flex flex-col gap-8 md:flex-row md:items-center md:justify-between">
        <div className="flex items-center gap-3">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-gp-primary/30 bg-[#0e0e0e] shadow-[0_12px_30px_-20px_rgba(58,140,255,0.9)]">
            <Shield className="h-6 w-6 text-gp-primary" />
          </div>
          <div>
            <p className="text-lg font-semibold text-gp-primary">Gatepoint</p>
            <p className="text-xs uppercase tracking-[0.3em] text-gray-500">Hosted trust layer for AI agents</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-x-8 gap-y-3 text-sm text-gray-400">
          <a href="#" className="transition-colors hover:text-gp-primary">Privacy</a>
          <a href="#" className="transition-colors hover:text-gp-primary">Terms</a>
          <a href="#" className="transition-colors hover:text-gp-primary">Contact</a>
          <span className="text-gray-500">© 2024 Gatepoint. All rights reserved.</span>
        </div>
      </div>
    </footer>
  );
};

export default Footer;
