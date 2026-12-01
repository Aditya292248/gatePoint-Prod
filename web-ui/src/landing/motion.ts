// Motion for the public landing page. The signed-in app keeps every transition under 250ms
// (src/ui/motion.ts); the landing page is allowed longer, softer reveals, so it has its own presets.
// Only opacity and transform animate. With prefers-reduced-motion nothing moves: content renders
// in place and the hero shows a single still frame.
import type React from 'react';
import { useEffect, useRef, useState } from 'react';
import { useReducedMotion } from 'framer-motion';

/** A long, soft ease-out. */
export const EASE_SOFT = [0.16, 1, 0.3, 1] as const;
export const REVEAL_SECONDS = 0.7;
export const STAGGER_SECONDS = 0.08;

export const usePrefersReducedMotion = (): boolean => useReducedMotion() ?? false;

/** Whether the element is on screen (and the tab is visible), so off-screen loops can stop. */
export function useOnScreen<T extends Element>(): [React.RefObject<T>, boolean] {
  const ref = useRef<T>(null);
  const [inView, setInView] = useState(true);
  const [pageVisible, setPageVisible] = useState(true);

  useEffect(() => {
    const node = ref.current;
    if (!node || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(([entry]) => setInView(entry?.isIntersecting ?? true), {
      threshold: 0.15,
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const update = () => setPageVisible(document.visibilityState !== 'hidden');
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, []);

  return [ref, inView && pageVisible];
}

/** Whether a media query matches; false where matchMedia is missing (tests, very old browsers). */
export function useMediaQuery(query: string): boolean {
  const get = () =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(query).matches;
  const [matches, setMatches] = useState(get);

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const list = window.matchMedia(query);
    const update = () => setMatches(list.matches);
    update();
    list.addEventListener?.('change', update);
    return () => list.removeEventListener?.('change', update);
  }, [query]);

  return matches;
}
