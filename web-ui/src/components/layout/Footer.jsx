import { Shield } from 'lucide-react';

const Footer = () => {
  return (
    <footer className="border-t border-gp-muted/60 bg-gp-background/95 py-10 px-4">
      <div className="max-w-7xl mx-auto flex flex-col gap-8 md:flex-row md:items-center md:justify-between">
        <div className="flex items-center gap-3">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-gp-primary/40 bg-gp-surface/80 shadow-gp-glow">
            <Shield className="h-6 w-6 text-gp-primary" />
          </div>
          <div>
            <p className="text-lg font-semibold text-white">Gatepoint</p>
            <p className="text-xs uppercase tracking-[0.3em] text-gray-500">Trust Gateway for AI Agents</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-x-8 gap-y-3 text-sm text-gray-400">
          <a href="#" className="transition-colors hover:text-gp-highlight">Privacy</a>
          <a href="#" className="transition-colors hover:text-gp-highlight">Terms</a>
          <a href="#" className="transition-colors hover:text-gp-highlight">Contact</a>
          <span className="text-gray-500">© 2024 Gatepoint. All rights reserved.</span>
        </div>
      </div>
    </footer>
  );
};

export default Footer;
