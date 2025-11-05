import { Shield } from 'lucide-react';
import { features } from '../../constants/features';
import FeatureCard from '../ui/FeatureCard';

const FeaturesSection = ({ isVisible }) => {
  return (
    <section
      id="features"
      className={`relative py-32 px-4 transition-all duration-700 ${isVisible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-10'}`}
    >
      <div className="relative mx-auto max-w-7xl">
        <div className="mb-16 text-center">
          <div className="inline-flex items-center gap-2 rounded-full bg-white/5 px-4 py-2 text-sm font-medium text-white/70">
            <Shield className="h-4 w-4" />
            Enterprise-grade trust controls
          </div>
          <h2 className="mt-6 text-4xl md:text-5xl font-semibold text-white">
            Everything you need to govern AI in production
          </h2>
          <p className="mt-4 text-lg text-white/70">
            Gatepoint layers security, observability, and human oversight directly into your agent workflows.
          </p>
        </div>

        <div className="grid auto-rows-[1fr] gap-6 md:grid-cols-12">
          {features.map((feature, index) => {
            const layoutClasses = [
              'md:col-span-12 xl:col-span-6',
              'md:col-span-12 xl:col-span-6',
              'md:col-span-6 xl:col-span-4',
              'md:col-span-6 xl:col-span-4',
              'md:col-span-6 xl:col-span-4',
              'md:col-span-12 xl:col-span-8'
            ];
            const className = layoutClasses[index] || 'md:col-span-6 xl:col-span-4';

            return (
              <FeatureCard
                key={feature.id}
                icon={feature.icon}
                title={feature.title}
                description={feature.description}
                iconColor={feature.iconColor}
                className={className}
                isVisible={isVisible}
                style={{ transitionDelay: `${index * 90}ms` }}
              />
            );
          })}
        </div>
      </div>
    </section>
  );
};

export default FeaturesSection;
