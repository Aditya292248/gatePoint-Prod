// Where the landing page's calls to action go.
export const GITHUB_URL = 'https://github.com/Aditya292248/gatePoint-Prod';
export const DEMO_PATH = '/demo';
export const DOCS_PATH = '/docs';
export const SIGN_IN_PATH = '/dashboard';

const ctaBase =
  'group inline-flex min-h-[48px] items-center justify-center gap-2 rounded-lg px-5 text-[16px] font-semibold transition-[background-color,border-color,color,transform] duration-200 active:translate-y-px';

/** The main call to action: white text on #4263EB (5.0:1). */
export const ctaPrimary = `${ctaBase} bg-gp-primary text-white shadow-[0_12px_40px_-12px_rgba(66,99,235,0.8)] hover:bg-gp-primary-hover`;
/** A quieter call to action next to the primary one. */
export const ctaSecondary = `${ctaBase} border border-white/[0.16] bg-white/[0.04] text-white hover:border-white/30 hover:bg-white/[0.08]`;
/** An arrow that nudges right when its link is hovered. */
export const ctaArrow = 'h-4 w-4 transition-transform duration-200 group-hover:translate-x-0.5';
