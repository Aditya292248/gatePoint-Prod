import React from 'react';
import { cx } from '../app/ui/styles';
import { Reveal } from './Reveal';

interface SectionHeadProps {
  /** "01", "02"... */
  number: string;
  eyebrow: string;
  /** The claim, in white. */
  title: string;
  /** Its consequence, on a second line in a quieter blue-grey. */
  accent: string;
  lede?: React.ReactNode;
  id: string;
  align?: 'left' | 'center';
}

/** A numbered eyebrow over a two-line heading: the claim, then what it means for you. */
export default function SectionHead({ number, eyebrow, title, accent, lede, id, align = 'left' }: SectionHeadProps) {
  const centered = align === 'center';
  return (
    <Reveal as="header" className={cx('max-w-3xl', centered && 'mx-auto text-center')}>
      <p className={cx('flex items-center gap-3 font-mono text-[13px] text-gp-link', centered && 'justify-center')}>
        <span>{number}</span>
        <span aria-hidden="true" className="h-px w-8 bg-gp-link/50" />
        <span className="text-gp-fg-2">{eyebrow}</span>
      </p>
      <h2
        id={id}
        className="mt-5 text-[34px] font-semibold leading-[1.08] tracking-[-0.02em] text-white sm:text-[44px] lg:text-[52px]"
      >
        {title}
        <span className="block text-[#8fa6e8]">{accent}</span>
      </h2>
      {lede ? (
        <p className={cx('mt-5 max-w-2xl text-[17px] leading-relaxed text-gp-fg-2 sm:text-lg', centered && 'mx-auto')}>
          {lede}
        </p>
      ) : null}
    </Reveal>
  );
}
