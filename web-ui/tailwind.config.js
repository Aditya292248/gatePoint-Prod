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
        // Rule and request status: text (emerald/amber/rose-300), dot (-400), tint (-500, used at /10 and /30).
        'gp-allow': { DEFAULT: '#6ee7b7', dot: '#34d399', tint: '#10b981' },
        'gp-ask': { DEFAULT: '#fcd34d', dot: '#fbbf24', tint: '#f59e0b' },
        'gp-block': { DEFAULT: '#fda4af', dot: '#fb7185', tint: '#f43f5e' },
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
