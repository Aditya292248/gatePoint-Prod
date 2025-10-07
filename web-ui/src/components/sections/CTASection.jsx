import { Github, ArrowRight, FileText } from 'lucide-react';
import { Link } from 'react-router-dom';

const CTASection = ({ isVisible }) => {
  return (
    <section 
      id="cta" 
      className={`py-24 px-4 relative overflow-hidden transition-all duration-1000 ${isVisible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-10'}`}
    >
      <div className="absolute inset-0 bg-gradient-to-br from-purple-600/20 via-blue-600/20 to-pink-600/20" />
      <div className="absolute inset-0 bg-[radial-gradient(circle_at_30%_50%,rgba(168,85,247,0.1),transparent_50%)]" />
      <div className="absolute inset-0 bg-[radial-gradient(circle_at_70%_50%,rgba(59,130,246,0.1),transparent_50%)]" />
      
      <div className="relative max-w-4xl mx-auto text-center">
        <div className="inline-flex items-center gap-2 px-4 py-2 bg-gradient-to-r from-purple-500/10 to-blue-500/10 border border-purple-500/20 rounded-full mb-6">
          <span className="relative flex h-3 w-3">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-purple-400 opacity-75"></span>
            <span className="relative inline-flex rounded-full h-3 w-3 bg-purple-500"></span>
          </span>
          <span className="text-sm text-purple-300 font-semibold">Open Source & Self-Hostable</span>
        </div>
        
        <h2 className="text-5xl md:text-6xl font-bold mb-6 bg-gradient-to-r from-white via-purple-200 to-white bg-clip-text text-transparent leading-tight">
          Ready to Secure Your AI Agents?
        </h2>
        <p className="text-xl text-gray-300 mb-10 max-w-2xl mx-auto">
          Join developers building the next generation of trustworthy AI systems. Deploy in minutes, not weeks.
        </p>
        
        <div className="flex flex-col sm:flex-row gap-4 justify-center mb-12">
          <button className="group flex items-center justify-center gap-2 px-8 py-4 bg-gradient-to-r from-purple-600 to-blue-600 rounded-xl text-lg font-semibold hover:shadow-lg hover:shadow-purple-500/50 transition-all hover:scale-105">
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
            <div className="text-3xl font-bold bg-gradient-to-r from-purple-400 to-blue-400 bg-clip-text text-transparent mb-2">5ms</div>
            <div className="text-sm text-gray-400">Avg Latency</div>
          </div>
          <div>
            <div className="text-3xl font-bold bg-gradient-to-r from-blue-400 to-green-400 bg-clip-text text-transparent mb-2">100%</div>
            <div className="text-sm text-gray-400">Open Source</div>
          </div>
          <div>
            <div className="text-3xl font-bold bg-gradient-to-r from-green-400 to-purple-400 bg-clip-text text-transparent mb-2">5 min</div>
            <div className="text-sm text-gray-400">Setup Time</div>
          </div>
        </div>
      </div>
    </section>
  );
};

export default CTASection;
