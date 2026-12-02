// 02: how it works, as a scroll story. On wide screens the steps scroll past a sticky stage and the
// step in the middle of the viewport picks the scene. On narrow screens (and in tests) each step
// shows its own scene under its text, with no sticky stage.
import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';

import { cx } from '../../app/ui/styles';
import { EASE_SOFT, useMediaQuery, usePrefersReducedMotion } from '../motion';
import { Reveal } from '../Reveal';
import SectionHead from '../SectionHead';
import { ApprovalScene, AuditScene, ConnectScene, RulesScene, VaultScene } from './scenes';

interface Step {
  title: string;
  body: string;
  scene: React.FC;
}

const STEPS: Step[] = [
  {
    title: 'One URL for every assistant.',
    body: 'Paste your Gatepoint /mcp URL into Claude, ChatGPT or Claude Code and sign in. The assistant gets a Gatepoint session, nothing more.',
    scene: ConnectScene,
  },
  {
    title: 'Your credentials stay in the vault.',
    body: 'You connect Gmail to Gatepoint, not to the agent. The token is encrypted at rest and only the gateway uses it, to run calls your rules allow.',
    scene: VaultScene,
  },
  {
    title: 'Allow, Ask or Block, per action.',
    body: 'Reading can be allowed while forwarding always asks. Set rules for the workspace and override them for one agent. Try the forwarding rule here.',
    scene: RulesScene,
  },
  {
    title: 'Risky calls wait for a person.',
    body: 'A held call shows who asked, what it would do and where data would go. Approve it and Gatepoint runs it. Deny it, or let it expire, and nothing happens.',
    scene: ApprovalScene,
  },
  {
    title: 'Every decision is chained.',
    body: 'Each audit entry carries the hash of the one before it, so an edited or deleted entry breaks the chain. Export a signed checkpoint to prove what the log said.',
    scene: AuditScene,
  },
];

const pad = (n: number) => String(n).padStart(2, '0');

function StepText({ index, step, dim }: { index: number; step: Step; dim: boolean }) {
  // Steps away from the stage step back in color, not opacity, so their text stays AA on black.
  return (
    <div>
      <p className={cx('font-mono text-[14px] transition-colors duration-500', dim ? 'text-gp-fg-3' : 'text-gp-link')}>
        {pad(index + 1)}
      </p>
      <h3
        className={cx(
          'mt-3 text-[26px] font-semibold leading-tight tracking-[-0.015em] transition-colors duration-500 sm:text-[30px]',
          dim ? 'text-gp-fg-3' : 'text-white',
        )}
      >
        {step.title}
      </h3>
      <p
        className={cx(
          'mt-3 max-w-md text-[17px] leading-relaxed transition-colors duration-500',
          dim ? 'text-gp-fg-3' : 'text-gp-fg-2',
        )}
      >
        {step.body}
      </p>
    </div>
  );
}

/** Which step sits across the middle of the viewport. */
function useActiveStep(count: number, enabled: boolean) {
  const refs = useRef<Array<HTMLLIElement | null>>([]);
  const [active, setActive] = useState(0);

  useEffect(() => {
    if (!enabled || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) setActive(Number((entry.target as HTMLElement).dataset.step));
        }
      },
      { rootMargin: '-45% 0px -45% 0px' },
    );
    refs.current.slice(0, count).forEach((node) => node && observer.observe(node));
    return () => observer.disconnect();
  }, [count, enabled]);

  return { refs, active };
}

function Stage({ active }: { active: number }) {
  const reduced = usePrefersReducedMotion();
  const Scene = STEPS[active].scene;
  return (
    <div className="sticky top-16 flex h-[calc(100vh-4rem)] flex-col justify-center py-6">
      <div className="mb-4 flex items-center gap-4" aria-hidden="true">
        <span className="font-mono text-[13px] text-gp-fg-2">
          {pad(active + 1)} / {pad(STEPS.length)}
        </span>
        <span className="flex flex-1 gap-1.5">
          {STEPS.map((_, index) => (
            <span key={index} className="h-[3px] flex-1 overflow-hidden rounded-full bg-white/[0.1]">
              <span
                className="block h-full origin-left rounded-full bg-gp-link transition-transform duration-500"
                style={{ transform: `scaleX(${index <= active ? 1 : 0})` }}
              />
            </span>
          ))}
        </span>
      </div>
      <AnimatePresence mode="wait" initial={false}>
        <motion.div
          key={active}
          initial={reduced ? false : { opacity: 0, y: 18 }}
          animate={{ opacity: 1, y: 0 }}
          exit={reduced ? { opacity: 1 } : { opacity: 0, y: -10 }}
          transition={{ duration: reduced ? 0 : 0.45, ease: EASE_SOFT }}
        >
          <Scene />
        </motion.div>
      </AnimatePresence>
    </div>
  );
}

export default function HowItWorks() {
  const wide = useMediaQuery('(min-width: 1024px)');
  const { refs, active } = useActiveStep(STEPS.length, wide);

  return (
    <section
      id="how-it-works"
      aria-labelledby="how-title"
      className="relative scroll-mt-16 border-t border-white/[0.06] py-24 sm:py-32"
    >
      <div className="mx-auto max-w-[1200px] px-4 sm:px-6 lg:px-8">
        <SectionHead
          id="how-title"
          number="02"
          eyebrow="How it works"
          title="Gatepoint runs the call."
          accent="Your agent only asks."
          lede="Agents connect to Gatepoint instead of to your tools. Every call goes through the same five steps."
        />

        {wide ? (
          <div className="mt-10 grid grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] gap-16">
            <ol>
              {STEPS.map((step, index) => (
                <li
                  key={step.title}
                  ref={(node) => {
                    refs.current[index] = node;
                  }}
                  data-step={index}
                  className="flex min-h-[68vh] items-center"
                >
                  <StepText index={index} step={step} dim={index !== active} />
                </li>
              ))}
            </ol>
            <div>
              <Stage active={active} />
            </div>
          </div>
        ) : (
          <ol className="mt-14 space-y-20">
            {STEPS.map((step, index) => {
              const Scene = step.scene;
              return (
                <li key={step.title}>
                  <Reveal>
                    <StepText index={index} step={step} dim={false} />
                  </Reveal>
                  <Reveal className="mt-6">
                    <Scene />
                  </Reveal>
                </li>
              );
            })}
          </ol>
        )}
      </div>
    </section>
  );
}
