// Keeps colors on the theme tokens. Every page that follows the light/dark theme must draw text,
// hairlines and fills from gp-* tokens (styles/tokens.css), not from white, black or hex values that
// look right only on the dark canvas. Allowed: a solid bg-white (logo tiles, the switch knob), black
// scrims at an opacity (bg-black/70), text-black on the amber badge. Pinned dark, so left out: the
// landing page and the docs (.gp-theme-dark). Brand-colored by its owner's rules: Google's button.
import { describe, expect, it } from 'vitest';

const sources = import.meta.glob<string>('../**/*.{ts,tsx,jsx}', { query: '?raw', import: 'default', eager: true });

const EXEMPT = [
  /^\.\.\/landing\//,
  /^\.\.\/pages\/LandingPage\.tsx$/,
  /^\.\.\/pages\/DocsPage\.tsx$/,
  /^\.\.\/components\/auth\/GoogleSignInButton\.tsx$/,
  /\.test\.tsx?$/,
  /^\.\.\/test\//,
];

const BANNED: Array<[RegExp, string]> = [
  [/\btext-white\b/, 'text-white: use text-gp-fg-1, or text-gp-on-primary on a filled color'],
  [
    /\b(?:text|bg|border(?:-[trblxy])?|divide|ring|outline|from|via|to|placeholder)-white\//,
    'white at an opacity: use gp-fg-1 at that opacity',
  ],
  [/\bbg-black\b(?!\/)/, 'bg-black: use bg-gp-background'],
  [/-\[#[0-9a-fA-F]{3,8}\]/, 'a hex color class: use a gp-* token'],
  [/rgba?\(\s*255[\s,_]+255[\s,_]+255/, 'a white rgb(): use rgb(var(--gp-fg-1) / …)'],
];

const themed = Object.entries(sources).filter(([path]) => !EXEMPT.some((pattern) => pattern.test(path)));

describe('hard-coded colors', () => {
  it('scans the themed sources', () => {
    const paths = themed.map(([path]) => path);
    expect(paths).toContain('../pages/connect/Consent.tsx');
    expect(paths).toContain('../app/pages/connections/ConnectionsPage.tsx');
    expect(paths).not.toContain('../pages/LandingPage.tsx');
  });

  it('none in the pages that follow the theme', () => {
    const found: string[] = [];
    for (const [path, text] of themed) {
      text.split('\n').forEach((line, index) => {
        for (const [pattern, fix] of BANNED) {
          if (pattern.test(line)) found.push(`${path.slice(3)}:${index + 1} ${fix}\n    ${line.trim()}`);
        }
      });
    }
    expect(found, found.join('\n')).toEqual([]);
  });

  it('the check itself catches each kind', () => {
    for (const sample of [
      'className="text-white"',
      'hover:bg-white/[0.05]',
      'border-white/10',
      'bg-black px-2',
      'bg-[#111111]',
      'disabled:text-white/60',
      '[scrollbar-color:rgb(255_255_255/0.18)_transparent]',
    ]) {
      expect(
        BANNED.some(([pattern]) => pattern.test(sample)),
        sample,
      ).toBe(true);
    }
    for (const allowed of ['bg-white shadow-gp-tile', 'bg-black/70', 'text-gp-fg-1', 'whitespace-nowrap']) {
      expect(
        BANNED.some(([pattern]) => pattern.test(allowed)),
        allowed,
      ).toBe(false);
    }
  });
});
