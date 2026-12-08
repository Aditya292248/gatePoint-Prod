// Colors, fonts, shadows and the grid come from CSS variables in src/styles/tokens.css.
// Colors are RGB channels there, so opacity modifiers such as bg-gp-primary/80 still work.
const channel = (name) => `rgb(var(--${name}) / <alpha-value>)`;

// Tailwind's gray scale, read from tokens so the light theme can mirror it (see tokens.css).
const GRAY_SHADES = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950];
const gray = Object.fromEntries(GRAY_SHADES.map((shade) => [shade, channel(`gp-gray-${shade}`)]));

/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        'gp-background': channel('gp-background'),
        'gp-surface': channel('gp-surface'),
        'gp-muted': channel('gp-muted'),
        'gp-primary': channel('gp-primary'),
        'gp-highlight': channel('gp-highlight'),
        'gp-card': channel('gp-card'),
        'gp-well': channel('gp-well'),
        'gp-raised': channel('gp-raised'),
        'gp-line': channel('gp-line'),
        'gp-link': channel('gp-link'),
        'gp-fg-2': channel('gp-fg-2'),
        'gp-fg-3': channel('gp-fg-3'),
        'gp-primary-hover': channel('gp-primary-hover'),
        // Primary text, and the ink for hairlines and tints at low opacity (white in dark, near-black in light).
        'gp-fg-1': channel('gp-fg-1'),
        // Text on a filled color: white in both themes.
        'gp-on-primary': channel('gp-on-primary'),
        'gp-info-surface': channel('gp-info-surface'),
        'gp-ask-surface': channel('gp-ask-surface'),
        'gp-block-surface': channel('gp-block-surface'),
        'gp-bar': channel('gp-bar'),
        'gp-field': channel('gp-field'),
        'gp-track': channel('gp-track'),
        'gp-disabled': channel('gp-disabled'),
        gray,
        'gp-neutral-border': 'var(--gp-neutral-border)',
        // Rule and request status: fg text (DEFAULT), dot, tint (used at /10 and /30), solid fill.
        'gp-allow': {
          DEFAULT: channel('gp-allow-fg'),
          dot: channel('gp-allow-dot'),
          tint: channel('gp-allow-tint'),
          solid: channel('gp-allow-solid'),
        },
        'gp-ask': {
          DEFAULT: channel('gp-ask-fg'),
          dot: channel('gp-ask-dot'),
          tint: channel('gp-ask-tint'),
          solid: channel('gp-ask-solid'),
        },
        'gp-block': {
          DEFAULT: channel('gp-block-fg'),
          dot: channel('gp-block-dot'),
          tint: channel('gp-block-tint'),
          solid: channel('gp-block-solid'),
        },
        'gp-focus': channel('gp-focus'),
      },
      fontFamily: {
        sans: 'var(--gp-font-sans)',
        mono: 'var(--gp-font-mono)',
      },
      boxShadow: {
        'gp-glow': 'var(--gp-glow)',
        'gp-border': 'var(--gp-shadow-border)',
        'gp-pop': 'var(--gp-shadow-pop)',
        'gp-tile': 'var(--gp-shadow-tile)',
      },
      backgroundImage: {
        'gp-grid': 'var(--gp-grid)',
      },
      transitionDuration: {
        'gp-fast': 'var(--gp-duration-fast)',
        'gp-base': 'var(--gp-duration-base)',
        'gp-slow': 'var(--gp-duration-slow)',
      },
      transitionTimingFunction: {
        'gp-out': 'var(--gp-ease-out)',
      },
    },
  },
  plugins: [],
};
