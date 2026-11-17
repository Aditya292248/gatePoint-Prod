// Tailwind class sets shared by the signed-in app. They copy the dashboard on main:
// cards bg-[#0e0e0e]/90 with gp-muted/60 borders, #070707 wells, rounded-xl primary buttons.
import type { Decision } from '../data/types';

export const cx = (...parts: Array<string | false | null | undefined>) => parts.filter(Boolean).join(' ');

export const card = 'rounded-2xl border border-gp-muted/60 bg-[#0e0e0e]/90';
export const cardHead = 'flex items-center justify-between gap-3 px-6 pb-2 pt-6 max-[640px]:px-5 max-[640px]:pt-5';
export const cardTitle = 'text-lg/normal font-semibold leading-tight text-white';
export const cardPad = 'p-6 max-[640px]:p-5';
export const textLink = 'text-sm/normal text-gp-primary transition-colors hover:text-gp-highlight';

export type ButtonVariant = 'default' | 'primary' | 'ghost';
export type ButtonSize = 'md' | 'sm';

export const button = (variant: ButtonVariant = 'default', size: ButtonSize = 'md') =>
  cx(
    'inline-flex items-center justify-center gap-2 whitespace-nowrap border font-semibold transition-all duration-200 [&_svg]:h-4 [&_svg]:w-4',
    size === 'sm' ? 'h-8 px-3 text-xs/normal' : 'h-[38px] px-4 text-sm/normal',
    variant === 'primary' && 'rounded-xl border-transparent bg-gp-primary text-white hover:bg-gp-primary/80',
    variant === 'ghost' && 'rounded-lg border-transparent bg-transparent text-gp-primary hover:text-gp-highlight',
    variant === 'default' &&
      'rounded-lg border-gp-muted/60 bg-transparent text-gray-300 hover:border-gp-primary/50 hover:text-white',
  );

export const iconButton =
  'inline-grid h-9 w-9 shrink-0 place-items-center rounded-full border border-gp-muted/60 bg-transparent text-gray-300 transition-all duration-200 hover:border-gp-primary/50 hover:text-white [&_svg]:h-4 [&_svg]:w-4';

/** Text, tint and border for each decision, as in AgentHome statusStyles(). */
export const tone: Record<Decision, string> = {
  allow: 'border-gp-allow-tint/30 bg-gp-allow-tint/10 text-gp-allow',
  ask: 'border-gp-ask-tint/30 bg-gp-ask-tint/10 text-gp-ask',
  block: 'border-gp-block-tint/30 bg-gp-block-tint/10 text-gp-block',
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
  'inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-3 py-1 text-xs/normal font-semibold leading-4 [&_svg]:h-3.5 [&_svg]:w-3.5';
export const pillNeutral = 'border-gp-muted/60 bg-[#0e0e0e] text-gray-300';

/** A select or text input on a dark well. */
export const fieldControl =
  'h-9 rounded-lg border border-gp-muted/60 bg-[#070707] px-3 text-sm text-gray-200 transition-colors duration-gp-fast focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gp-focus disabled:cursor-not-allowed disabled:opacity-60';

export const kbd = 'rounded-md border border-gp-muted/60 bg-[#070707] px-1.5 py-px text-[11px] text-gray-400';

export const popShadow = 'shadow-[0_30px_80px_-30px_rgba(0,0,0,0.85)]';
