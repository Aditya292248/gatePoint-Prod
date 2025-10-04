import { Lock, ArrowRight, FileText } from 'lucide-react';

const HeroSection = ({ isVisible }) => {
  return (
    <section 
      id="hero" 
      className={`relative py-24 px-4 overflow-hidden scroll-mt-20 transition-all duration-1000 ${isVisible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-10'}`}
    >
      <div className="absolute inset-0 bg-gradient-to-br from-purple-900/20 via-gray-950 to-blue-900/20" />
      <div className="relative max-w-7xl mx-auto text-center">
        <div className="inline-flex items-center gap-2 px-4 py-2 bg-purple-500/10 border border-purple-500/20 rounded-full mb-8">
          <Lock className="w-4 h-4 text-purple-400" />
          <span className="text-sm text-purple-300">Ed25519 Cryptographic Security</span>
        </div>
        <h1 className="text-4xl sm:text-5xl md:text-7xl font-bold mb-6 bg-gradient-to-r from-purple-400 via-blue-400 to-purple-400 bg-clip-text text-transparent leading-tight">
          Trust Gateway for<br />AI Agents
        </h1>
        <p className="text-xl text-gray-400 mb-12 max-w-3xl mx-auto">
          Secure cryptographic authentication, policy enforcement, and human-in-the-loop approval for AI agents calling tools.
        </p>
        <div className="flex flex-col sm:flex-row gap-4 justify-center">
          <button className="flex items-center justify-center gap-2 px-8 py-4 bg-gradient-to-r from-purple-600 to-blue-600 rounded-lg text-lg font-semibold">
            Get Started <ArrowRight className="w-5 h-5" />
          </button>
          <button className="flex items-center justify-center gap-2 px-8 py-4 bg-gray-800 rounded-lg text-lg font-semibold">
            <FileText className="w-5 h-5" /> View Docs
          </button>
        </div>
      </div>
    </section>
  );
};

export default HeroSection;
