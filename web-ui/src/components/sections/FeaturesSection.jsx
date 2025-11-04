import { Shield } from 'lucide-react';
import { features } from '../../constants/features';
import FeatureCard from '../ui/FeatureCard';

const FeaturesSection = ({ isVisible }) => {
  return (
    <section
      id="features"
      className={`relative py-28 px-4 transition-all duration-1000 ${isVisible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-10'}`}
    >
      <div className="absolute inset-0 bg-[radial-gradient(circle_at_top_right,rgba(58,140,255,0.12),transparent_60%)]" />
      <div className="absolute inset-0 bg-[radial-gradient(circle_at_bottom_left,rgba(108,229,232,0.08),transparent_60%)]" />

      <div className="relative max-w-7xl mx-auto">
        <div className="text-center mb-16">
          <div className="inline-flex items-center gap-2 rounded-full border border-gp-primary/30 bg-gp-surface/80 px-4 py-2 text-sm font-medium text-gp-highlight/90">
            <Shield className="h-4 w-4" />
            Enterprise-grade trust controls
          </div>
          <h2 className="mt-6 text-4xl md:text-5xl font-semibold text-white">
            Everything you need to govern AI in production
          </h2>
          <p className="mt-4 text-lg text-gray-400">
            Gatepoint layers security, observability, and human oversight directly into your agent workflows.
          </p>
        </div>

        <div className="grid gap-6 md:grid-cols-2 xl:grid-cols-3">
          {features.map((feature) => (
            <FeatureCard
              key={feature.id}
              icon={feature.icon}
              title={feature.title}
              description={feature.description}
              accent={feature.accent}
              iconColor={feature.iconColor}
            />
          ))}
        </div>
      </div>
    </section>
  );
};

export default FeaturesSection;
