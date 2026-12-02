import { Link } from 'react-router-dom';
import { ArrowRight, Github } from 'lucide-react';

import { DEMO_PATH, DOCS_PATH, GITHUB_URL, ctaArrow, ctaPrimary, ctaSecondary } from '../links';
import { Reveal } from '../Reveal';

export default function FinalCta() {
  return (
    <section aria-labelledby="cta-title" className="relative overflow-hidden py-28 sm:py-36">
      <div aria-hidden="true" className="pointer-events-none absolute inset-0">
        <div className="gpl-grid-fade absolute inset-0 bg-gp-grid bg-[length:120px_120px]" />
        <div className="absolute left-1/2 top-1/2 h-[520px] w-[820px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-[radial-gradient(closest-side,rgba(66,99,235,0.22),transparent)]" />
      </div>
      <Reveal className="relative mx-auto max-w-3xl px-4 text-center sm:px-6">
        <h2
          id="cta-title"
          className="text-[38px] font-semibold leading-[1.05] tracking-[-0.025em] text-white sm:text-[56px]"
        >
          Put a gate between
          <span className="block text-[#8fa6e8]">your agents and your inbox.</span>
        </h2>
        <p className="mx-auto mt-6 max-w-xl text-[18px] leading-relaxed text-gp-fg-2">
          Watch a held call reach your approvals inbox in the hosted demo (by invitation), or run Gatepoint yourself
          with Docker Compose.
        </p>
        <div className="mt-10 flex flex-col justify-center gap-3 sm:flex-row">
          <Link to={DEMO_PATH} className={ctaPrimary}>
            Try the demo
            <ArrowRight className={ctaArrow} aria-hidden="true" />
          </Link>
          <a href={GITHUB_URL} target="_blank" rel="noreferrer" className={ctaSecondary}>
            <Github className="h-4 w-4" aria-hidden="true" />
            View on GitHub
          </a>
          <Link to={DOCS_PATH} className={ctaSecondary}>
            Read the docs
          </Link>
        </div>
      </Reveal>
    </section>
  );
}
