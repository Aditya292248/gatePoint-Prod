// The color theme: System (follow the OS), Light or Dark. The choice lives in localStorage and on
// <html data-theme>; System removes the attribute and styles/tokens.css follows prefers-color-scheme.
// index.html runs the same steps inline before first paint (keep THEME_KEY and the logic in step), so
// a page never flashes the wrong theme. Every storage access is guarded: private modes and blocked
// storage throw, and then the choice is System and lasts for the page only.
import { useSyncExternalStore } from 'react';

export type ThemePreference = 'system' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';

export const THEME_KEY = 'gp-theme';
export const THEME_PREFERENCES: readonly ThemePreference[] = ['system', 'light', 'dark'];

const LIGHT_QUERY = '(prefers-color-scheme: light)';
/** The browser chrome color for each theme: the page background (meta theme-color). */
const CHROME: Record<ResolvedTheme, string> = { dark: '#000000', light: '#f6f7f9' };

const isPreference = (value: unknown): value is ThemePreference =>
  typeof value === 'string' && (THEME_PREFERENCES as readonly string[]).includes(value);

/** The saved choice, or System when there is none, it is not one of the three, or storage throws. */
export function readThemePreference(): ThemePreference {
  try {
    const saved = window.localStorage.getItem(THEME_KEY);
    return isPreference(saved) ? saved : 'system';
  } catch {
    return 'system';
  }
}

/** Saves the choice; System is saved as no choice. Blocked storage keeps it for this page only. */
function saveThemePreference(preference: ThemePreference) {
  try {
    if (preference === 'system') window.localStorage.removeItem(THEME_KEY);
    else window.localStorage.setItem(THEME_KEY, preference);
  } catch {
    // Storage blocked: the choice still applies until the page is reloaded.
  }
}

/** Whether the system asks for light. False where matchMedia is missing: dark is the default. */
export function systemPrefersLight(): boolean {
  try {
    return typeof window.matchMedia === 'function' && window.matchMedia(LIGHT_QUERY).matches;
  } catch {
    return false;
  }
}

export const resolveTheme = (preference: ThemePreference): ResolvedTheme =>
  preference === 'system' ? (systemPrefersLight() ? 'light' : 'dark') : preference;

/** Puts the choice on <html>: data-theme for Light and Dark, none for System; and the chrome color. */
export function applyThemePreference(preference: ThemePreference, root: HTMLElement = document.documentElement) {
  if (preference === 'system') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', preference);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', CHROME[resolveTheme(preference)]);
}

// A tiny store, so every toggle on the page shows the same choice.

let current: ThemePreference | null = null;
const listeners = new Set<() => void>();

const snapshot = (): ThemePreference => (current ??= readThemePreference());
const notify = () => listeners.forEach((listener) => listener());

/** Choose a theme: applied at once, and remembered when storage allows. */
export function setThemePreference(preference: ThemePreference) {
  current = preference;
  saveThemePreference(preference);
  applyThemePreference(preference);
  notify();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  // Another tab changed the choice.
  const onStorage = (event: StorageEvent) => {
    if (event.key !== THEME_KEY && event.key !== null) return;
    current = readThemePreference();
    applyThemePreference(current);
    listener();
  };
  // System follows the OS while the page is open.
  let media: MediaQueryList | null = null;
  try {
    media = typeof window.matchMedia === 'function' ? window.matchMedia(LIGHT_QUERY) : null;
  } catch {
    media = null;
  }
  const onMedia = () => {
    if (snapshot() !== 'system') return;
    applyThemePreference('system');
    listener();
  };
  window.addEventListener('storage', onStorage);
  media?.addEventListener?.('change', onMedia);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
    media?.removeEventListener?.('change', onMedia);
  };
}

/** The current choice and the theme it resolves to (System becomes Light or Dark from the OS). */
export function useTheme(): {
  preference: ThemePreference;
  resolved: ResolvedTheme;
  setPreference: typeof setThemePreference;
} {
  const preference = useSyncExternalStore(subscribe, snapshot, () => 'system' as ThemePreference);
  // Read on each render; a change of the OS setting re-renders through the media listener above.
  const resolved = useSyncExternalStore(
    subscribe,
    () => resolveTheme(snapshot()),
    () => 'dark' as ResolvedTheme,
  );
  return { preference, resolved, setPreference: setThemePreference };
}

/** For tests: forget the cached choice so the next read goes to storage again. */
export function resetThemeStoreForTests() {
  current = null;
}
