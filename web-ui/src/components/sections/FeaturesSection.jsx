import { Shield } from 'lucide-react';
import { features } from '../../constants/features';
import FeatureCard from '../ui/FeatureCard';

const FeaturesSection = ({ isVisible }) => {
  return (
    <section 
      id="features" 
      className={`py-24 px-4 bg-gray-900 relative overflow-hidden transition-all duration-1000 ${isVisible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-10'}`}
    >
      <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_center,rgba(168,85,247,0.1),transparent_70%)]" />
      
      <div className="max-w-7xl mx-auto relative">
        <div className="text-center mb-16">
          <div className="inline-block mb-4">
            <div className="flex items-center gap-2 px-4 py-2 bg-gradient-to-r from-purple-500/10 to-blue-500/10 border border-purple-500/30 rounded-full">
              <Shield className="w-4 h-4 text-purple-400" />
              <span className="text-sm text-purple-300 font-semibold">Enterprise Ready</span>
            </div>
          </div>
          <h2 className="text-5xl font-bold mb-4 bg-gradient-to-r from-purple-400 via-blue-400 to-purple-400 bg-clip-text text-transparent">
            Built for Enterprise Security
          </h2>
          <p className="text-xl text-gray-400">Everything you need to safely deploy AI agents in production</p>
        </div>
        
        {/* Features Grid - 2 rows, 3 columns */}
        <div className="grid grid-cols-3 gap-6">
          {features.map((feature) => (
            <FeatureCard
              key={feature.id}
              icon={feature.icon}
              title={feature.title}
              description={feature.description}
              color={feature.color}
              hoverColor={feature.hoverColor}
              bgGradient={feature.bgGradient}
            />
          ))}
        </div>
      </div>
    </section>
  );
};

export default FeaturesSection;
