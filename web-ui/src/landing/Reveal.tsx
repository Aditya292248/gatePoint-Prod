// Scroll reveals for the landing page: content fades and lifts into place the first time it
// scrolls into view; groups stagger their items. Rendered plain under prefers-reduced-motion.
import React from 'react';
import { motion, type Variants } from 'framer-motion';
import { EASE_SOFT, REVEAL_SECONDS, STAGGER_SECONDS, usePrefersReducedMotion } from './motion';

const revealWith = (delay: number): Variants => ({
  hidden: { opacity: 0, y: 18 },
  shown: { opacity: 1, y: 0, transition: { duration: REVEAL_SECONDS, ease: EASE_SOFT, delay } },
});

const revealVariants = revealWith(0);

const groupVariants: Variants = {
  hidden: {},
  shown: { transition: { staggerChildren: STAGGER_SECONDS } },
};

type RevealTag = 'div' | 'li' | 'ul' | 'ol' | 'p' | 'h2' | 'header';

interface RevealProps extends React.HTMLAttributes<HTMLElement> {
  as?: RevealTag;
  /** Seconds to wait after entering the viewport. */
  delay?: number;
  children: React.ReactNode;
}

/** Fades and lifts its content into place the first time it scrolls into view. */
export function Reveal({ as = 'div', delay = 0, children, ...rest }: RevealProps) {
  const reduced = usePrefersReducedMotion();
  if (reduced) return React.createElement(as, rest, children);
  const Tag = motion[as] as React.ElementType;
  return (
    <Tag
      {...rest}
      variants={delay ? revealWith(delay) : revealVariants}
      initial="hidden"
      whileInView="shown"
      viewport={{ once: true, margin: '0px 0px -12% 0px' }}
    >
      {children}
    </Tag>
  );
}

/** A list whose items (RevealItem) arrive one after another. */
export function RevealGroup({ as = 'div', children, ...rest }: Omit<RevealProps, 'delay'>) {
  const reduced = usePrefersReducedMotion();
  if (reduced) return React.createElement(as, rest, children);
  const Tag = motion[as] as React.ElementType;
  return (
    <Tag
      {...rest}
      variants={groupVariants}
      initial="hidden"
      whileInView="shown"
      viewport={{ once: true, margin: '0px 0px -12% 0px' }}
    >
      {children}
    </Tag>
  );
}

export function RevealItem({ as = 'div', children, ...rest }: Omit<RevealProps, 'delay'>) {
  const reduced = usePrefersReducedMotion();
  if (reduced) return React.createElement(as, rest, children);
  const Tag = motion[as] as React.ElementType;
  return (
    <Tag {...rest} variants={revealVariants}>
      {children}
    </Tag>
  );
}
