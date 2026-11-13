// Motion presets for the kit. Every transition is at most MAX_DURATION seconds, and with
// prefers-reduced-motion the presets drop movement and keep only a short fade.
import { useReducedMotion, type TargetAndTransition, type Transition } from 'framer-motion';

/** Seconds; mirrors --gp-duration-* in styles/tokens.css. */
export const DURATION = { fast: 0.12, base: 0.18, slow: 0.25 } as const;
export const MAX_DURATION = DURATION.slow;
export const EASE_OUT = [0.22, 1, 0.36, 1] as const;

export type MotionSpeed = keyof typeof DURATION;
export type MotionPresetName = 'fade' | 'pop' | 'slideRight' | 'slideUp';

export interface MotionPreset {
  initial: TargetAndTransition;
  animate: TargetAndTransition;
  exit: TargetAndTransition;
  transition: Transition;
}

export const transitionFor = (speed: MotionSpeed = 'base'): Transition => ({
  duration: DURATION[speed],
  ease: EASE_OUT,
});

const MOVES: Record<MotionPresetName, { from: Record<string, number | string>; speed: MotionSpeed }> = {
  fade: { from: {}, speed: 'fast' },
  pop: { from: { scale: 0.96, y: 8 }, speed: 'base' },
  slideRight: { from: { x: '100%' }, speed: 'slow' },
  slideUp: { from: { y: 16 }, speed: 'base' },
};

/** Builds a preset; `reduced` drops every transform so nothing moves, only fades. */
export const motionPreset = (name: MotionPresetName, reduced: boolean): MotionPreset => {
  const { from, speed } = MOVES[name];
  const moved = reduced ? {} : from;
  const rest = Object.fromEntries(Object.keys(moved).map((key) => [key, key === 'scale' ? 1 : 0]));
  return {
    initial: { opacity: 0, ...moved },
    animate: { opacity: 1, ...rest },
    exit: { opacity: 0, ...moved },
    transition: transitionFor(reduced ? 'fast' : speed),
  };
};

/** The preset for `name`, honouring the user's reduced-motion setting. */
export const useMotionPreset = (name: MotionPresetName): MotionPreset =>
  motionPreset(name, useReducedMotion() ?? false);
