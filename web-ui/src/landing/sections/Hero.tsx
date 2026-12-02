import { Link } from 'react-router-dom';
import { ArrowRight, Github } from 'lucide-react';
import { motion } from 'framer-motion';

import GateFlow from '../hero/GateFlow';
import { EASE_SOFT, usePrefersReducedMotion } from '../motion';
import { DEMO_PATH, DOCS_PATH, GITHUB_URL, ctaArrow, ctaPrimary, ctaSecondary } from '../links';

/** The hero's text arrives in a short cascade; the stage follows. */
const arrive = (reduced: boolean, order: number) =>
  reduced
    ? {}
    : {
        initial: { opacity: 0, y: 22 },
        animate: { opacity: 1, y: 0 },
        transition: { duration: 0.8, ease: EASE_SOFT, delay: 0.06 + order * 0.08 },
      };

export default function Hero() {
  const reduced = usePrefersReducedMotion();
  return (
    <section aria-labelledby="hero-title" className="relative overflow-hidden">
      {/* A slow blue glow behind the stage, over a grid that fades toward the edges. */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-0">
        <div className="gpl-grid-fade absolute inset-0 bg-gp-grid bg-[length:120px_120px] opacity-90" />
        <div className="gpl-drift absolute -right-[10%] top-[8%] h-[640px] w-[760px] rounded-full bg-[radial-gradient(closest-side,rgba(66,99,235,0.26),rgba(66,99,235,0.08)_55%,transparent)]" />
        <div className="absolute -left-[15%] top-[30%] h-[420px] w-[520px] rounded-full bg-[radial-gradient(closest-side,rgba(113,155,255,0.10),transparent)]" />
      </div>

      <div className="relative mx-auto grid max-w-[1200px] items-center gap-14 px-4 pb-20 pt-14 sm:px-6 sm:pt-20 lg:grid-cols-[minmax(0,1fr)_minmax(0,540px)] lg:gap-12 lg:px-8 lg:pb-28 lg:pt-24">
        <div>
          <motion.p
            {...arrive(reduced, 0)}
            className="inline-flex items-center gap-2 rounded-full border border-white/[0.1] bg-white/[0.04] px-3 py-1.5 text-[14px] text-gp-fg-2"
          >
            <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-gp-link" />
            Open-source MCP gateway, Apache-2.0
          </motion.p>
          <motion.h1
            {...arrive(reduced, 1)}
            id="hero-title"
            className="mt-6 text-[44px] font-semibold leading-[1.02] tracking-[-0.03em] text-white sm:text-[60px] lg:text-[68px] xl:text-[76px]"
          >
            Let agents act.
            <span className="block bg-gradient-to-r from-[#9db8ff] via-[#719bff] to-[#5b7cf0] bg-clip-text pb-1 text-transparent">
              Keep the keys.
            </span>
          </motion.h1>
          <motion.p
            {...arrive(reduced, 2)}
            className="mt-6 max-w-xl text-[18px] leading-relaxed text-gp-fg-2 sm:text-[19px]"
          >
            Gatepoint sits between your AI agents and your tools. It holds the credentials, checks every call against
            your Allow, Ask and Block rules, waits for you on the risky ones, and chains each decision into an audit
            log.
          </motion.p>
          <motion.div {...arrive(reduced, 3)} className="mt-9 flex flex-col gap-3 sm:flex-row sm:items-center">
            <Link to={DEMO_PATH} className={ctaPrimary}>
              Try the demo
              <ArrowRight className={ctaArrow} aria-hidden="true" />
            </Link>
            <a href={GITHUB_URL} target="_blank" rel="noreferrer" className={ctaSecondary}>
              <Github className="h-4 w-4" aria-hidden="true" />
              View on GitHub
            </a>
            <Link
              to={DOCS_PATH}
              className="inline-flex min-h-[48px] items-center justify-center rounded-md px-3 text-[16px] font-medium text-gp-link underline-offset-4 hover:underline"
            >
              Read the docs
            </Link>
          </motion.div>
          <motion.p {...arrive(reduced, 4)} className="mt-8 text-[15px] text-gp-fg-3">
            Works with Claude, ChatGPT and Claude Code through one <span className="font-mono text-gp-fg-2">/mcp</span>{' '}
            URL.
          </motion.p>
        </div>

        <motion.div
          {...(reduced
            ? {}
            : {
                initial: { opacity: 0, y: 32, scale: 0.98 },
                animate: { opacity: 1, y: 0, scale: 1 },
                transition: { duration: 1, ease: EASE_SOFT, delay: 0.3 },
              })}
          className="relative w-full min-w-0"
        >
          <GateFlow />
        </motion.div>
      </div>
    </section>
  );
}
