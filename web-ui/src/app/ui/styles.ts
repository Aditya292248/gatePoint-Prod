// Tailwind class sets shared by the signed-in app. Surfaces are solid charcoal on the black canvas
// (the .gp-app tokens in styles/tokens.css), hairlines are gp-line, links and selected details are
// gp-link, and status color is kept for status. Buttons come from the kit (src/ui/styles.ts), so a
// button looks the same whichever helper drew it.
import { buttonClasses, iconButtonClasses } from '../../ui/styles';
import type { Decision } from '../data/types';

export const cx = (...parts: Array<string | false | null | undefined>) => parts.filter(Boolean).join(' ');

/** A solid charcoal panel: tables, lists, settings groups. */
export const card = 'rounded-lg border border-gp-line bg-gp-card';
/** A panel's title row, divided from its body by a hairline. */
export const cardHead =
  'flex min-h-[60px] items-center justify-between gap-3 border-b border-gp-line px-5 py-3 max-md:px-4';
export const cardTitle = 'text-lg/tight font-semibold text-gp-fg-1';
export const cardPad = 'p-5 max-md:p-4';
export const textLink =
  'rounded-sm text-sm/normal font-medium text-gp-link underline-offset-4 transition-colors hover:underline';

export type ButtonVariant = 'default' | 'primary' | 'ghost' | 'danger';
export type ButtonSize = 'md' | 'sm';

export const button = (variant: ButtonVariant = 'default', size: ButtonSize = 'md') =>
  buttonClasses(variant === 'default' ? 'secondary' : variant, size);

export const iconButton = iconButtonClasses;

/** Text, tint and border for each decision. */
export const tone: Record<Decision, string> = {
  allow: 'border-gp-allow-tint/25 bg-gp-allow-tint/[0.1] text-gp-allow',
  ask: 'border-gp-ask-tint/25 bg-gp-ask-tint/[0.1] text-gp-ask',
  block: 'border-gp-block-tint/25 bg-gp-block-tint/[0.1] text-gp-block',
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
  'inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border px-2 py-0.5 text-[13px]/5 font-medium [&_svg]:h-3.5 [&_svg]:w-3.5';
export const pillNeutral = 'border-gp-fg-1/10 bg-gp-fg-1/[0.05] text-gp-fg-2';

/** A select or text input on a dark well. */
export const fieldControl =
  'h-10 rounded-md border border-gp-fg-1/[0.14] bg-gp-well px-3 text-[15px] text-gp-fg-1 placeholder:text-gp-fg-3 transition-colors duration-gp-fast hover:border-gp-fg-1/25 focus-visible:border-gp-link focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gp-focus/40 disabled:cursor-not-allowed disabled:opacity-60 max-md:min-h-[44px]';

export const kbd = 'rounded border border-gp-fg-1/15 bg-gp-well px-1.5 py-px font-sans text-xs text-gp-fg-2';

export const popShadow = 'shadow-gp-pop';

// ---------- Tables ----------

/** Wraps a table so wide content scrolls inside the panel, never the page. */
export const tableScroll =
  'overflow-x-auto [scrollbar-color:rgb(var(--gp-fg-1)/0.18)_transparent] [scrollbar-width:thin]';
export const table = 'w-full border-collapse text-left';
export const th = 'bg-gp-raised px-4 py-2.5 text-[13px]/normal font-medium text-gp-fg-2 first:pl-5 last:pr-5';
export const td = 'border-t border-gp-line px-4 py-3 align-middle text-sm/normal first:pl-5 last:pr-5';
/** A row that opens something: hover tint, and the whole row highlights while its button has focus. */
export const rowHover = 'transition-colors hover:bg-gp-fg-1/[0.025] focus-within:bg-gp-fg-1/[0.025]';

/** Two-line cell: name, then a secondary line. */
export const cellTitle = 'block font-semibold text-gp-fg-1';
export const cellSub = 'mt-0.5 block text-[13px]/normal text-gp-fg-2';
