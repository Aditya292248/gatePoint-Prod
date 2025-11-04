/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        'gp-background': '#070707',
        'gp-surface': '#0e0e0e',
        'gp-muted': '#2e2e2e',
        'gp-primary': '#3a8cff',
        'gp-highlight': '#6ce5e8'
      },
      boxShadow: {
        'gp-glow': '0 0 60px rgba(58, 140, 255, 0.18)',
        'gp-border': '0 0 0 1px rgba(108, 229, 232, 0.18)'
      },
      backgroundImage: {
        'gp-grid': 'linear-gradient(90deg, rgba(46,46,46,0.4) 1px, transparent 0), linear-gradient(180deg, rgba(46,46,46,0.4) 1px, transparent 0)',
        'gp-radial': 'radial-gradient(circle at top left, rgba(58,140,255,0.15), transparent 55%), radial-gradient(circle at bottom right, rgba(108,229,232,0.1), transparent 55%)'
      }
    },
  },
  plugins: [],
}
