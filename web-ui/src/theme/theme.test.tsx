// The System / Light / Dark theme. Light and Dark write data-theme on <html> and are remembered; System
// removes it (tokens.css then follows prefers-color-scheme) and reports what the OS asks for, live.
// Negative cases: storage that throws on every call, and a saved value that is not a theme, both mean
// System and never break the toggle; the pre-paint script in index.html survives the same storage.
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MotionGlobalConfig } from 'framer-motion';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import indexHtml from '../../index.html?raw';
import { ThemeMenuItems, ThemeSegmented } from './ThemeToggle';
import { THEME_KEY, readThemePreference, resetThemeStoreForTests } from './theme';

beforeAll(() => {
  MotionGlobalConfig.skipAnimations = true;
});

/** A matchMedia whose (prefers-color-scheme: light) answer the test can flip. */
function stubColorScheme(light: boolean) {
  const listeners = new Set<() => void>();
  const state = { light };
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      media: query,
      get matches() {
        return query.includes('light') ? state.light : false;
      },
      addEventListener: (_: string, listener: () => void) => listeners.add(listener),
      removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
    })),
  );
  return {
    set(next: boolean) {
      state.light = next;
      act(() => listeners.forEach((listener) => listener()));
    },
  };
}

/** localStorage whose every call throws, as in some private modes and with storage blocked. */
function breakStorage() {
  const fail = () => {
    throw new DOMException('The operation is insecure.', 'SecurityError');
  };
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(fail);
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(fail);
  vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(fail);
}

const root = document.documentElement;
const themeColor = () => document.querySelector('meta[name="theme-color"]')?.getAttribute('content');

beforeEach(() => {
  resetThemeStoreForTests();
  root.removeAttribute('data-theme');
  const meta = document.createElement('meta');
  meta.name = 'theme-color';
  meta.content = '#000000';
  document.head.appendChild(meta);
});

afterEach(() => {
  document.head.querySelectorAll('meta[name="theme-color"]').forEach((meta) => meta.remove());
  root.removeAttribute('data-theme');
});

describe('theme toggle', () => {
  it('starts on System with nothing saved, and writes data-theme for Light and Dark', async () => {
    stubColorScheme(false);
    render(<ThemeSegmented />);
    expect(screen.getByRole('radio', { name: 'System' })).toBeChecked();
    expect(root).not.toHaveAttribute('data-theme');

    await userEvent.click(screen.getByRole('radio', { name: 'Light' }));
    expect(root).toHaveAttribute('data-theme', 'light');
    expect(window.localStorage.getItem(THEME_KEY)).toBe('light');
    expect(themeColor()).toBe('#f6f7f9');

    await userEvent.click(screen.getByRole('radio', { name: 'Dark' }));
    expect(root).toHaveAttribute('data-theme', 'dark');
    expect(window.localStorage.getItem(THEME_KEY)).toBe('dark');
    expect(themeColor()).toBe('#000000');

    // Back to System: no attribute, nothing saved.
    await userEvent.click(screen.getByRole('radio', { name: 'System' }));
    expect(root).not.toHaveAttribute('data-theme');
    expect(window.localStorage.getItem(THEME_KEY)).toBeNull();
  });

  it('on System, follows prefers-color-scheme, including a change while the page is open', () => {
    const scheme = stubColorScheme(true);
    render(<ThemeSegmented />);
    expect(screen.getByText('Following your system: light.')).toBeInTheDocument();
    expect(root).not.toHaveAttribute('data-theme');

    scheme.set(false);
    expect(screen.getByText('Following your system: dark.')).toBeInTheDocument();
    expect(themeColor()).toBe('#000000');

    scheme.set(true);
    expect(screen.getByText('Following your system: light.')).toBeInTheDocument();
    expect(themeColor()).toBe('#f6f7f9');
  });

  it('an explicit choice ignores the system setting', async () => {
    const scheme = stubColorScheme(true);
    render(<ThemeSegmented />);
    await userEvent.click(screen.getByRole('radio', { name: 'Dark' }));
    scheme.set(false);
    scheme.set(true);
    expect(root).toHaveAttribute('data-theme', 'dark');
    expect(screen.queryByText(/Following your system/)).not.toBeInTheDocument();
  });

  it('restores a saved choice', () => {
    window.localStorage.setItem(THEME_KEY, 'light');
    stubColorScheme(false);
    render(<ThemeSegmented />);
    expect(screen.getByRole('radio', { name: 'Light' })).toBeChecked();
  });

  it('the account menu and Settings show the same choice', async () => {
    stubColorScheme(false);
    render(
      <>
        <ThemeSegmented />
        <div role="menu" aria-label="Account">
          <ThemeMenuItems itemClassName="" />
        </div>
      </>,
    );
    await userEvent.click(screen.getByRole('menuitemradio', { name: 'Light' }));
    expect(root).toHaveAttribute('data-theme', 'light');
    expect(screen.getByRole('menuitemradio', { name: 'Light' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('menuitemradio', { name: 'System' })).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByRole('radio', { name: 'Light' })).toBeChecked();
  });
});

describe('theme toggle: negative cases', () => {
  it('still switches themes when localStorage throws, and falls back to System on read', async () => {
    breakStorage();
    stubColorScheme(false);
    expect(readThemePreference()).toBe('system');

    render(<ThemeSegmented />);
    expect(screen.getByRole('radio', { name: 'System' })).toBeChecked();

    await userEvent.click(screen.getByRole('radio', { name: 'Light' }));
    expect(root).toHaveAttribute('data-theme', 'light');
    expect(screen.getByRole('radio', { name: 'Light' })).toBeChecked();

    await userEvent.click(screen.getByRole('radio', { name: 'System' }));
    expect(root).not.toHaveAttribute('data-theme');
  });

  it('treats a saved value that is not a theme as System', () => {
    window.localStorage.setItem(THEME_KEY, 'sepia');
    expect(readThemePreference()).toBe('system');
  });

  it('works where matchMedia is missing: System means dark', () => {
    vi.stubGlobal('matchMedia', undefined);
    render(<ThemeSegmented />);
    expect(screen.getByText('Following your system: dark.')).toBeInTheDocument();
  });
});

describe('the pre-paint script in index.html', () => {
  const script = /<script>([\s\S]*?)<\/script>/.exec(indexHtml)?.[1] ?? '';
  const run = () => new Function(script)();

  it('is there, inline, before the app', () => {
    expect(script).toContain(`'${THEME_KEY}'`);
    expect(indexHtml.indexOf(script)).toBeLessThan(indexHtml.indexOf('/src/main.jsx'));
  });

  it('sets data-theme from a saved Light or Dark choice', () => {
    stubColorScheme(false);
    window.localStorage.setItem(THEME_KEY, 'light');
    run();
    expect(root).toHaveAttribute('data-theme', 'light');
    expect(themeColor()).toBe('#f6f7f9');

    window.localStorage.setItem(THEME_KEY, 'dark');
    run();
    expect(root).toHaveAttribute('data-theme', 'dark');
  });

  it('leaves System to the stylesheet, but colors the browser chrome for a light system', () => {
    stubColorScheme(true);
    run();
    expect(root).not.toHaveAttribute('data-theme');
    expect(themeColor()).toBe('#f6f7f9');
  });

  it('does not throw when localStorage throws, and leaves the theme to the system', () => {
    breakStorage();
    stubColorScheme(false);
    expect(run).not.toThrow();
    expect(root).not.toHaveAttribute('data-theme');
    expect(themeColor()).toBe('#000000');
  });

  it('ignores a saved value that is not a theme', () => {
    stubColorScheme(false);
    window.localStorage.setItem(THEME_KEY, '"><img src=x>');
    run();
    expect(root).not.toHaveAttribute('data-theme');
  });
});
