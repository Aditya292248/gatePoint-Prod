// The JSON policy editor and the AI policy generator are gone: permissions are set in the grid only.
// Negative case: no page, route or link to the editor (or the generator's endpoint) is left.
import { describe, expect, it } from 'vitest';

const pages = Object.keys(import.meta.glob('./pages/**/*.{tsx,jsx}'));
const sources = import.meta.glob<string>(
  ['./App.tsx', './pages/**/*.{tsx,jsx}', './components/**/*.{tsx,jsx}', './app/**/*.{ts,tsx}', './services/*.ts'],
  { query: '?raw', import: 'default', eager: true },
);

describe('legacy policy editor', () => {
  it('has no page', () => {
    expect(pages).not.toContain('./pages/CreateGuardrail.tsx');
    expect(pages.length).toBeGreaterThan(0);
  });

  it.each([
    ['the editor route', /guardrails\/create/],
    ['the generator endpoint', /policies\/generate/],
    ['the JSON policy editor', /CreateGuardrail|monaco-editor/],
  ])('leaves no reference to %s', (_label, pattern) => {
    const files = Object.entries(sources).filter(([path]) => !path.endsWith('.test.ts') && !path.endsWith('.test.tsx'));
    expect(files.length).toBeGreaterThan(10);
    expect(files.filter(([, text]) => pattern.test(text)).map(([path]) => path)).toEqual([]);
  });
});
