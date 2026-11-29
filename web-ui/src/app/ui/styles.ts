// Tailwind class sets shared by the signed-in app: layered surfaces from the .gp-app tokens
// (styles/tokens.css), hairline borders, 8px-radius controls, and status color kept for status.
import type { Decision } from '../data/types';

export const cx = (...parts: Array<string | false | null | undefined>) => parts.filter(Boolean).join(' ');

export const card =
  'rounded-xl border border-white/[0.06] bg-gp-card shadow-[inset_0_1px_0_0_rgba(255,255,255,0.03),0_1px_2px_0_rgba(0,0,0,0.3)]';
export const cardHead = 'flex items-center justify-between gap-3 px-5 pb-1 pt-4 max-[640px]:px-4';
export const cardTitle = 'text-[15px]/6 font-semibold text-white';
export const cardPad = 'p-5 max-[640px]:p-4';
export const textLink = 'text-[13px]/normal font-medium text-gp-primary transition-colors hover:text-[#7cb3ff]';

export type ButtonVariant = 'default' | 'primary' | 'ghost';
export type ButtonSize = 'md' | 'sm';

export const button = (variant: ButtonVariant = 'default', size: ButtonSize = 'md') =>
  cx(
    'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-lg border font-medium transition-colors duration-150 [&_svg]:h-4 [&_svg]:w-4',
    size === 'sm' ? 'h-8 px-3 text-[13px]/normal' : 'h-9 px-3.5 text-sm/normal',
    variant === 'primary' &&
      'border-transparent bg-gp-primary text-white shadow-[inset_0_1px_0_0_rgba(255,255,255,0.18)] hover:bg-[#5a9dff]',
    variant === 'ghost' &&
      'border-transparent bg-transparent text-gp-primary hover:bg-white/[0.05] hover:text-[#7cb3ff]',
    variant === 'default' &&
      'border-white/10 bg-white/[0.04] text-gray-200 hover:border-white/15 hover:bg-white/[0.08] hover:text-white',
  );

export const iconButton =
  'inline-grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-white/10 bg-white/[0.03] text-gray-300 transition-colors duration-150 hover:bg-white/[0.08] hover:text-white [&_svg]:h-4 [&_svg]:w-4';

/** Text, tint and border for each decision. */
export const tone: Record<Decision, string> = {
  allow: 'border-gp-allow-tint/25 bg-gp-allow-tint/[0.12] text-gp-allow',
  ask: 'border-gp-ask-tint/25 bg-gp-ask-tint/[0.12] text-gp-ask',
  block: 'border-gp-block-tint/25 bg-gp-block-tint/[0.12] text-gp-block',
};

export const toneText: Record<Decision, string> = {
  allow: 'text-gp-allow',
  ask: 'text-gp-ask',
  block: 'text-gp-block',
};

export const toneDot: Record<Decision, string> = {
  allow: 'bg-gp-allow-dot',
  ask: 'bg-gp-ask-dot',
  block: 'bg-gp-block-dot',
};

export const pillBase =
  'inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs/5 font-medium [&_svg]:h-3.5 [&_svg]:w-3.5';
export const pillNeutral = 'border-white/10 bg-white/[0.04] text-gray-300';

/** A select or text input on a dark well. */
export const fieldControl =
  'h-9 rounded-lg border border-white/10 bg-gp-well px-3 text-sm text-gray-200 transition-colors duration-gp-fast focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gp-focus disabled:cursor-not-allowed disabled:opacity-60';

export const kbd = 'rounded-md border border-white/10 bg-gp-well px-1.5 py-px text-[11px] text-gray-400';

export const popShadow = 'shadow-gp-pop';
