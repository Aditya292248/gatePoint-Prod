import { Link } from 'react-router-dom';
import GatepointBrand from '../ui/GatepointBrand';

const Footer = () => {
  return (
    <footer className="border-t border-[#1a1a1a] bg-[#070707] py-12 px-4">
      <div className="max-w-7xl mx-auto flex flex-col gap-8 md:flex-row md:items-center md:justify-between">
        <GatepointBrand subtitle="MCP gateway for AI agents" />
        <div className="flex flex-wrap items-center gap-x-8 gap-y-3 text-sm text-gray-400">
          <Link to="/docs" className="transition-colors hover:text-gp-primary">
            Docs
          </Link>
          <Link to="/connect" className="transition-colors hover:text-gp-primary">
            Connect an assistant
          </Link>
          <Link to="/dashboard" className="transition-colors hover:text-gp-primary">
            Sign in
          </Link>
          <span className="text-gray-500">Gatepoint is open source under the Apache License 2.0.</span>
        </div>
      </div>
    </footer>
  );
};

export default Footer;
