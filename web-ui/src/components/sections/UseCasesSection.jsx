import { useMemo } from 'react';
import { useCases } from '../../constants/useCases';

const UseCasesSection = ({ isVisible }) => {
  const layoutDelays = useMemo(() => useCases.map((_, index) => index * 70), []);

  return (
    <section
      id="usecases"
      className={`py-32 px-4 transition-all duration-700 ${isVisible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-10'}`}
    >
      <div className="mx-auto max-w-6xl">
        <div className="mb-14 text-center">
          <span className="mb-4 inline-flex items-center gap-2 rounded-full bg-white/5 px-4 py-1.5 text-xs font-semibold uppercase tracking-[0.3em] text-white/70">
            Use cases
          </span>
          <h2 className="text-4xl md:text-5xl font-semibold text-white">What you can use it for</h2>
          <p className="mx-auto mt-4 max-w-3xl text-base sm:text-lg text-white/70">
            Each example uses the Gmail actions Gatepoint runs today, under rules you can change at any time.
          </p>
        </div>

        <div className="grid gap-5 md:grid-cols-2">
          {useCases.map((useCase, index) => {
            const Icon = useCase.icon;

            return (
              <article
                key={useCase.id}
                className={`group relative overflow-hidden rounded-3xl border border-gp-neutral-border bg-gp-surface/80 p-8 transition-all duration-500 hover:border-white/25 hover:shadow-[0_35px_90px_-50px_rgba(0,0,0,0.8)] ${
                  isVisible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-8'
                }`}
                style={{ transitionDelay: `${layoutDelays[index]}ms` }}
              >
                <div className="flex items-start justify-between">
                  <div>
                    <p className="text-sm uppercase tracking-[0.3em] text-white/60">{useCase.category}</p>
                    <h3 className="mt-2 text-2xl font-semibold text-white">{useCase.title}</h3>
                  </div>
                  <span className="inline-flex h-12 w-12 items-center justify-center rounded-2xl border border-white/15 bg-white/5 text-white/70 transition-colors duration-300 group-hover:bg-white/10">
                    <Icon className="h-6 w-6" />
                  </span>
                </div>
                <p className="mt-4 text-white/70">{useCase.description}</p>
                <ul className="mt-6 space-y-2 text-sm text-white/60">
                  {useCase.highlights.map((highlight) => (
                    <li key={highlight} className="flex items-start gap-2">
                      <span className="mt-1 h-1.5 w-1.5 rounded-full bg-white/60" />
                      <span>{highlight}</span>
                    </li>
                  ))}
                </ul>
              </article>
            );
          })}
        </div>
      </div>
    </section>
  );
};

export default UseCasesSection;
