import GatepointBrand from '../ui/GatepointBrand';

const Footer = () => {
  return (
    <footer className="border-t border-[#1a1a1a] bg-[#070707] py-12 px-4">
      <div className="max-w-7xl mx-auto flex flex-col gap-8 md:flex-row md:items-center md:justify-between">
        <GatepointBrand subtitle="Hosted trust layer for AI agents" />
        <div className="flex flex-wrap items-center gap-x-8 gap-y-3 text-sm text-gray-400">
          <a href="#" className="transition-colors hover:text-gp-primary">
            Privacy
          </a>
          <a href="#" className="transition-colors hover:text-gp-primary">
            Terms
          </a>
          <a href="#" className="transition-colors hover:text-gp-primary">
            Contact
          </a>
          <span className="text-gray-500">© 2024 Gatepoint. All rights reserved.</span>
        </div>
      </div>
    </footer>
  );
};

export default Footer;
