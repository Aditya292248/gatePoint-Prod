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
