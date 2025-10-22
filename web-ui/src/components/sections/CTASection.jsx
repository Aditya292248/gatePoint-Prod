import { Github, ArrowRight, FileText } from 'lucide-react';
import { Link } from 'react-router-dom';

const CTASection = ({ isVisible }) => {
  return (
    <section 
      id="cta" 
      className={`py-24 px-4 relative overflow-hidden transition-all duration-1000 ${isVisible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-10'}`}
    >
      <div className="absolute inset-0 bg-gradient-to-br from-gray-800 via-gray-900 to-black" />
      <div className="absolute inset-0 bg-[radial-gradient(circle_at_30%_50%,rgba(75,85,99,0.2),transparent_50%)]" />
      <div className="absolute inset-0 bg-[radial-gradient(circle_at_70%_50%,rgba(55,65,81,0.2),transparent_50%)]" />
      
      <div className="relative max-w-4xl mx-auto text-center">
        <div className="inline-flex items-center gap-2 px-4 py-2 bg-gray-800/50 border border-gray-700 rounded-full mb-6">
          <span className="relative flex h-3 w-3">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-gray-400 opacity-75"></span>
            <span className="relative inline-flex rounded-full h-3 w-3 bg-gray-500"></span>
          </span>
          <span className="text-sm text-gray-300 font-semibold">Open Source & Self-Hostable</span>
        </div>
        
        <h2 className="text-5xl md:text-6xl font-bold mb-6 bg-gradient-to-r from-white via-gray-200 to-white bg-clip-text text-transparent leading-tight">
          Ready to Secure Your AI Agents?
        </h2>
        <p className="text-xl text-gray-300 mb-10 max-w-2xl mx-auto">
          Join developers building the next generation of trustworthy AI systems. Deploy in minutes, not weeks.
        </p>
        
        <div className="flex flex-col sm:flex-row gap-4 justify-center mb-12">
          <button className="group flex items-center justify-center gap-2 px-8 py-4 bg-gradient-to-r from-gray-700 to-gray-800 rounded-xl text-lg font-semibold hover:shadow-lg hover:shadow-gray-900/50 hover:from-gray-600 hover:to-gray-700 transition-all hover:scale-105">
            <Github className="w-5 h-5" />
            View on GitHub
            <ArrowRight className="w-5 h-5 group-hover:translate-x-1 transition-transform" />
          </button>
          <Link 
            to="/docs"
            className="flex items-center justify-center gap-2 px-8 py-4 bg-gray-800/50 backdrop-blur border border-gray-700 rounded-xl text-lg font-semibold hover:bg-gray-800 transition-all hover:scale-105"
          >
            <FileText className="w-5 h-5" />
            Read the Docs
          </Link>
        </div>

        <div className="grid grid-cols-3 gap-8 max-w-2xl mx-auto pt-8 border-t border-gray-800">
          <div>
            <div className="text-3xl font-bold bg-gradient-to-r from-gray-200 to-white bg-clip-text text-transparent mb-2">5ms</div>
            <div className="text-sm text-gray-400">Avg Latency</div>
          </div>
          <div>
            <div className="text-3xl font-bold bg-gradient-to-r from-white to-gray-200 bg-clip-text text-transparent mb-2">100%</div>
            <div className="text-sm text-gray-400">Open Source</div>
          </div>
          <div>
            <div className="text-3xl font-bold bg-gradient-to-r from-gray-200 to-white bg-clip-text text-transparent mb-2">5 min</div>
            <div className="text-sm text-gray-400">Setup Time</div>
          </div>
        </div>
      </div>
    </section>
  );
};

export default CTASection;
