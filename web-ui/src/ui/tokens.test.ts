// Checks the status tokens in styles/tokens.css meet WCAG AA (4.5:1) where the UI uses them,
// and that the motion presets stay within 250 ms.
import { describe, expect, it } from 'vitest';
import tokensCss from '../styles/tokens.css?raw';
import { DURATION, MAX_DURATION, motionPreset, type MotionPresetName } from './motion';

type Rgb = [number, number, number];

/** A token from :root, or from the dashboard's `.gp-app` block when `block` is 'app'. */
const token = (name: string, block: 'root' | 'app' = 'root'): Rgb => {
  const source = block === 'app' ? (/\.gp-app\s*\{([^}]*)\}/.exec(tokensCss)?.[1] ?? '') : tokensCss;
  const match = new RegExp(`--${name}:\\s*(\\d+) (\\d+) (\\d+);`).exec(source);
  if (!match) throw new Error(`token --${name} not found`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
};

const luminance = ([r, g, b]: Rgb) => {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
};

const contrast = (a: Rgb, b: Rgb) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

/** `top` at `alpha` over an opaque `bottom`. */
const over = (top: Rgb, alpha: number, bottom: Rgb): Rgb =>
  top.map((c, i) => Math.round(c * alpha + bottom[i] * (1 - alpha))) as Rgb;

const WHITE: Rgb = [255, 255, 255];
const AA = 4.5;

describe('status tokens', () => {
  const page = token('gp-background');
  const card = over(token('gp-card'), 0.9, page);

  for (const status of ['allow', 'ask', 'block']) {
    it(`${status} text is AA on the page, on cards and on its own tinted pill`, () => {
      const fg = token(`gp-${status}-fg`);
      const pill = over(token(`gp-${status}-tint`), 0.1, card);
      expect(contrast(fg, page)).toBeGreaterThanOrEqual(AA);
      expect(contrast(fg, card)).toBeGreaterThanOrEqual(AA);
      expect(contrast(fg, pill)).toBeGreaterThanOrEqual(AA);
    });

    it(`white text on the ${status} solid fill is AA`, () => {
      expect(contrast(WHITE, token(`gp-${status}-solid`))).toBeGreaterThanOrEqual(AA);
    });
  }

  for (const status of ['allow', 'ask', 'block']) {
    it(`${status} text is AA on the dashboard's page, cards, wells and its tinted pill`, () => {
      const fg = token(`gp-${status}-fg`);
      const appCard = token('gp-card', 'app');
      for (const surface of [
        token('gp-background', 'app'),
        appCard,
        token('gp-well', 'app'),
        token('gp-raised', 'app'),
      ]) {
        expect(contrast(fg, surface)).toBeGreaterThanOrEqual(AA);
      }
      expect(contrast(fg, over(token(`gp-${status}-tint`), 0.12, appCard))).toBeGreaterThanOrEqual(AA);
    });
  }

  it("the app's text, link and primary colors are AA on every app surface", () => {
    const surfaces = ['gp-background', 'gp-surface', 'gp-card', 'gp-well', 'gp-raised'].map((name) =>
      token(name, 'app'),
    );
    for (const name of ['gp-fg-2', 'gp-fg-3', 'gp-link']) {
      for (const surface of surfaces) expect(contrast(token(name, 'app'), surface)).toBeGreaterThanOrEqual(AA);
    }
    // White text on the primary blue, and on its hover shade.
    expect(contrast(WHITE, token('gp-primary', 'app'))).toBeGreaterThanOrEqual(AA);
    expect(contrast(WHITE, token('gp-primary-hover', 'app'))).toBeGreaterThanOrEqual(AA);
    // The selected nav item: white on the primary blue at 18% over the sidebar.
    expect(contrast(WHITE, over(token('gp-primary', 'app'), 0.18, token('gp-surface', 'app')))).toBeGreaterThanOrEqual(
      AA,
    );
  });

  it('the app canvas is true black', () => {
    expect(token('gp-background', 'app')).toEqual([0, 0, 0]);
  });

  it('the dashboard palette is actually read (not the :root values)', () => {
    expect(token('gp-card', 'app')).not.toEqual(token('gp-card'));
  });

  it('the contrast check rejects a pair that fails AA', () => {
    // green-600, the old Approve fill, is only about 3.3:1 with white text.
    expect(contrast(WHITE, [22, 163, 74])).toBeLessThan(AA);
    expect(contrast(token('gp-muted'), page)).toBeLessThan(AA);
  });
});

describe('light theme tokens', () => {
  /** The declarations of the first rule whose selector starts with `selector`. */
  const block = (selector: string) => {
    const at = tokensCss.indexOf(selector);
    if (at < 0) throw new Error(`no rule for ${selector}`);
    const open = tokensCss.indexOf('{', at);
    return tokensCss.slice(open + 1, tokensCss.indexOf('}', open));
  };
  const explicit = block(":root[data-theme='light'],");
  const system = block(":root:not([data-theme='dark']),");
  const light = (name: string): Rgb => {
    const match = new RegExp(`--${name}:\\s*(\\d+) (\\d+) (\\d+);`).exec(explicit);
    if (!match) throw new Error(`light token --${name} not found`);
    return [Number(match[1]), Number(match[2]), Number(match[3])];
  };
  const declarations = (css: string) =>
    css
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .split(';')
      .map((part) => part.replace(/\s+/g, ' ').trim())
      .filter(Boolean);

  const surfaces = ['gp-background', 'gp-surface', 'gp-card', 'gp-well', 'gp-raised', 'gp-field'];

  it('the System copy (prefers-color-scheme: light) matches the explicit data-theme="light" copy', () => {
    expect(tokensCss).toMatch(/@media \(prefers-color-scheme: light\)\s*\{\s*:root:not\(\[data-theme='dark'\]\)/);
    expect(declarations(system)).toEqual(declarations(explicit));
  });

  it('defines a light value for every color the dark theme defines', () => {
    const colorNames = (css: string) =>
      [...css.matchAll(/--(gp-[a-z0-9-]+):\s*\d+ \d+ \d+;/g)].map((match) => match[1]).sort();
    const dark = new Set([...colorNames(block(':root,')), ...colorNames(block('.gp-app {'))]);
    const lightNames = new Set(colorNames(explicit));
    for (const name of dark) expect(lightNames, `--${name}`).toContain(name);
  });

  it('never reaches inside .gp-theme-dark (the landing page and docs stay dark)', () => {
    const selectors = tokensCss.match(/[^{}]*data-theme='(light|dark)'[^{}]*\{/g) ?? [];
    for (const selector of selectors.filter((s) => s.includes('.gp-app'))) {
      expect(selector).toContain(':not(.gp-theme-dark, .gp-theme-dark *)');
    }
  });

  it('text, links, primary and highlight are AA on every light surface', () => {
    for (const name of ['gp-fg-1', 'gp-fg-2', 'gp-fg-3', 'gp-link', 'gp-primary', 'gp-highlight']) {
      for (const surface of surfaces) {
        expect(contrast(light(name), light(surface)), `${name} on ${surface}`).toBeGreaterThanOrEqual(AA);
      }
    }
    // Tailwind's gray-300..500 are the light theme's secondary text (the scale is mirrored).
    for (const shade of [300, 400, 500]) {
      for (const surface of surfaces) {
        expect(contrast(light(`gp-gray-${shade}`), light(surface))).toBeGreaterThanOrEqual(AA);
      }
    }
  });

  it('white text on the primary blue, its hover and the status solids is AA', () => {
    expect(light('gp-on-primary')).toEqual(WHITE);
    for (const name of ['gp-primary', 'gp-primary-hover', 'gp-allow-solid', 'gp-ask-solid', 'gp-block-solid']) {
      expect(contrast(WHITE, light(name)), name).toBeGreaterThanOrEqual(AA);
    }
  });

  for (const status of ['allow', 'ask', 'block']) {
    it(`${status} text is AA on light surfaces, its tinted pill and its notice`, () => {
      const fg = light(`gp-${status}-fg`);
      for (const surface of surfaces) expect(contrast(fg, light(surface))).toBeGreaterThanOrEqual(AA);
      expect(contrast(fg, over(light(`gp-${status}-tint`), 0.12, light('gp-card')))).toBeGreaterThanOrEqual(AA);
      expect(contrast(fg, over(light(`gp-${status}-tint`), 0.12, light('gp-raised')))).toBeGreaterThanOrEqual(AA);
      // Warning and error notices (there is no allow notice).
      if (status !== 'allow') {
        expect(contrast(fg, light(`gp-${status}-surface`))).toBeGreaterThanOrEqual(AA);
        expect(contrast(light('gp-fg-1'), light(`gp-${status}-surface`))).toBeGreaterThanOrEqual(AA);
      }
    });
  }

  it('the selected nav item (primary at 18% over the sidebar) keeps primary text AA', () => {
    expect(contrast(light('gp-fg-1'), over(light('gp-primary'), 0.18, light('gp-surface')))).toBeGreaterThanOrEqual(AA);
  });

  it('the focus ring is visible on every light surface (3:1, non-text)', () => {
    for (const surface of surfaces) expect(contrast(light('gp-focus'), light(surface))).toBeGreaterThanOrEqual(3);
  });

  it('the dark theme is still the default, unchanged', () => {
    expect(token('gp-background')).toEqual([7, 7, 7]);
    expect(token('gp-primary')).toEqual([58, 140, 255]);
    expect(token('gp-highlight')).toEqual([108, 229, 232]);
    expect(token('gp-fg-1')).toEqual(WHITE);
    expect(token('gp-gray-400')).toEqual([156, 163, 175]);
    expect(tokensCss).toMatch(/^:root,\s*\.gp-theme-dark \{/m);
  });
});

describe('motion presets', () => {
  const names: MotionPresetName[] = ['fade', 'pop', 'slideRight', 'slideUp'];

  it('never run longer than 250 ms', () => {
    expect(MAX_DURATION).toBeLessThanOrEqual(0.25);
    for (const value of Object.values(DURATION)) expect(value).toBeLessThanOrEqual(MAX_DURATION);
    for (const name of names) {
      for (const reduced of [false, true]) {
        const { transition } = motionPreset(name, reduced);
        expect(transition.duration).toBeLessThanOrEqual(MAX_DURATION);
      }
    }
  });

  it('only fade under reduced motion', () => {
    for (const name of names) {
      const preset = motionPreset(name, true);
      for (const state of [preset.initial, preset.animate, preset.exit]) {
        expect(Object.keys(state)).toEqual(['opacity']);
      }
    }
  });

  it('move and settle back to rest otherwise', () => {
    expect(motionPreset('slideRight', false).initial).toMatchObject({ x: '100%' });
    expect(motionPreset('slideRight', false).animate).toMatchObject({ x: 0, opacity: 1 });
    expect(motionPreset('pop', false).animate).toMatchObject({ scale: 1, y: 0 });
  });
});
