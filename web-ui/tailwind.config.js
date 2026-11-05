/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        'gp-background': '#070707',
        'gp-surface': '#0d0d0d',
        'gp-muted': '#1f1f1f',
        'gp-primary': '#3a8cff',
        'gp-highlight': '#6ce5e8',
        'gp-neutral-border': 'rgba(255,255,255,0.08)',
      },
      fontFamily: {
        sans: ['Inter', 'ui-sans-serif', 'system-ui', 'sans-serif'],
        mono: ['IBM Plex Mono', 'ui-monospace', 'SFMono-Regular'],
      },
      boxShadow: {
        'gp-glow': '0 0 60px rgba(58, 140, 255, 0.18)',
        'gp-border': '0 0 0 1px rgba(255, 255, 255, 0.08)',
      },
      backgroundImage: {
        'gp-grid':
          'linear-gradient(90deg, rgba(46,46,46,0.32) 1px, transparent 0), linear-gradient(180deg, rgba(46,46,46,0.32) 1px, transparent 0)',
      },
    },
  },
  plugins: [],
};
