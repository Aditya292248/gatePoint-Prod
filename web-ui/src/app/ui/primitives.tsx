import React from 'react';
import { cx } from './styles';

/** An on/off switch with an accessible name. */
export const Switch: React.FC<{
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  disabled?: boolean;
}> = ({ checked, onChange, label, disabled }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={label}
    disabled={disabled}
    onClick={() => onChange(!checked)}
    className={cx(
      'relative h-[22px] w-10 shrink-0 cursor-pointer rounded-full border p-0 transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50',
      checked ? 'border-transparent bg-gp-primary' : 'border-gp-fg-1/20 bg-gp-raised',
    )}
  >
    <span
      aria-hidden="true"
      className={cx(
        'absolute left-0.5 top-0.5 h-4 w-4 rounded-full transition-transform duration-150',
        checked ? 'translate-x-[18px] bg-white' : 'bg-gray-300',
      )}
    />
  </button>
);
