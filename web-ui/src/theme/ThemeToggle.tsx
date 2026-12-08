// The System / Light / Dark choice: a segmented control for Settings, and radio items for the account menu.
import React from 'react';
import { Monitor, Moon, Sun, type LucideIcon } from 'lucide-react';
import { SegmentedToggle, cx, type SegmentedOption } from '../ui';
import { useTheme, type ThemePreference } from './theme';

const THEME_LABEL: Record<ThemePreference, string> = { system: 'System', light: 'Light', dark: 'Dark' };
const THEME_ICON: Record<ThemePreference, LucideIcon> = { system: Monitor, light: Sun, dark: Moon };

const OPTIONS: SegmentedOption<ThemePreference>[] = (['system', 'light', 'dark'] as const).map((value) => ({
  value,
  label: THEME_LABEL[value],
  icon: THEME_ICON[value],
}));

/** Settings: the three choices side by side, and what System currently means. */
export const ThemeSegmented: React.FC<{ className?: string }> = ({ className }) => {
  const { preference, resolved, setPreference } = useTheme();
  return (
    <div className={cx('flex flex-col items-start gap-1.5', className)}>
      <SegmentedToggle
        aria-label="Theme"
        options={OPTIONS}
        value={preference}
        onValueChange={setPreference}
        size="sm"
      />
      {preference === 'system' ? (
        <p className="text-[13px]/normal text-gp-fg-3">Following your system: {THEME_LABEL[resolved].toLowerCase()}.</p>
      ) : null}
    </div>
  );
};

/** The account menu: a "Theme" group of three radio items. */
export const ThemeMenuItems: React.FC<{ itemClassName: string }> = ({ itemClassName }) => {
  const { preference, setPreference } = useTheme();
  return (
    <div role="group" aria-label="Theme">
      <p aria-hidden="true" className="px-3 pb-1 pt-1.5 text-xs/normal font-medium text-gp-fg-3">
        Theme
      </p>
      {OPTIONS.map(({ value, label, icon: Icon }) => (
        <button
          key={value}
          type="button"
          role="menuitemradio"
          aria-checked={preference === value}
          className={cx(itemClassName, preference === value && 'text-gp-fg-1')}
          onClick={() => setPreference(value)}
        >
          {Icon ? <Icon className="h-4 w-4" aria-hidden="true" /> : null}
          <span className="flex-1">{label}</span>
          {preference === value ? <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-gp-link" /> : null}
        </button>
      ))}
    </div>
  );
};
