import React, { useId } from 'react';
import * as ToggleGroup from '@radix-ui/react-toggle-group';
import { motion, useReducedMotion } from 'framer-motion';
import { cx } from './cx';
import { DECISION_OPTIONS, DECISION_TEXT, DECISION_TONE, type SegmentedOption } from './decision';
import { transitionFor } from './motion';
import { focusRing } from './styles';

interface SegmentedToggleBaseProps<T extends string> {
  value: T;
  onValueChange: (value: T) => void;
  /** Defaults to Allow / Ask for approval / Block. */
  options?: SegmentedOption<T>[];
  size?: 'sm' | 'md';
  disabled?: boolean;
  className?: string;
}

/**
 * Names the choice for screen readers, for example "Send email for Inbox agent".
 * One of the two is required: a radiogroup without a name is not usable with a screen reader.
 */
type SegmentedToggleLabel =
  { 'aria-label': string; 'aria-labelledby'?: string } | { 'aria-label'?: string; 'aria-labelledby': string };

export type SegmentedToggleProps<T extends string> = SegmentedToggleBaseProps<T> & SegmentedToggleLabel;

/**
 * One-of-N choice, Allow / Ask for approval / Block by default. Tab moves focus to the selected segment,
 * the arrow keys (and Home / End) move between segments, and Space or Enter selects the focused one.
 * A selection can only be changed, never cleared.
 */
export function SegmentedToggle<T extends string>({
  value,
  onValueChange,
  options = DECISION_OPTIONS as unknown as SegmentedOption<T>[],
  size = 'md',
  disabled = false,
  className,
  ...labelling
}: SegmentedToggleProps<T>) {
  const thumbId = useId();
  const reduced = useReducedMotion() ?? false;

  return (
    <ToggleGroup.Root
      type="single"
      value={value}
      // Radix reports '' when the pressed segment is pressed again; keep the current value.
      onValueChange={(next) => {
        if (next && next !== value) onValueChange(next as T);
      }}
      orientation="horizontal"
      loop
      disabled={disabled}
      className={cx('inline-flex gap-1 rounded-xl border border-gp-muted/60 bg-gp-background p-1', className)}
      {...labelling}
    >
      {options.map((option) => {
        const selected = option.value === value;
        const Icon = option.icon;
        return (
          <ToggleGroup.Item
            key={option.value}
            value={option.value}
            disabled={option.disabled}
            className={cx(
              'relative inline-flex items-center gap-1.5 rounded-lg font-semibold transition-colors duration-gp-fast',
              'disabled:cursor-not-allowed disabled:opacity-50 [&_svg]:h-3.5 [&_svg]:w-3.5',
              focusRing,
              size === 'md' ? 'h-[38px] px-4 text-sm/normal' : 'h-[30px] px-3 text-xs/normal',
              selected
                ? option.tone
                  ? DECISION_TEXT[option.tone]
                  : 'text-gp-fg-1'
                : 'text-gray-400 hover:text-gp-fg-1',
            )}
          >
            {selected ? (
              <motion.span
                aria-hidden="true"
                layoutId={thumbId}
                transition={reduced ? { duration: 0 } : transitionFor('base')}
                className={cx(
                  'absolute inset-0 rounded-lg border',
                  option.tone ? DECISION_TONE[option.tone] : 'border-gp-primary/40 bg-gp-primary/15',
                )}
              />
            ) : null}
            {Icon ? <Icon aria-hidden="true" className="relative" /> : null}
            <span className="relative">{option.label}</span>
          </ToggleGroup.Item>
        );
      })}
    </ToggleGroup.Root>
  );
}
