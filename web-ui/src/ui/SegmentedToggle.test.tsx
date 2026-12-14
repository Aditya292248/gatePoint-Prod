import React, { useState } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MotionGlobalConfig } from 'framer-motion';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { DECISION_LABEL, DECISIONS, SegmentedToggle, type Decision } from '.';

beforeAll(() => {
  MotionGlobalConfig.skipAnimations = true;
});

const OPTIONS = DECISIONS.map((value) => ({ value, label: DECISION_LABEL[value] }));

const Harness: React.FC<{ initial?: Decision; onChange?: (value: Decision) => void }> = ({
  initial = 'ask',
  onChange,
}) => {
  const [value, setValue] = useState<Decision>(initial);
  return (
    <>
      <button type="button">Before</button>
      <SegmentedToggle
        aria-label="Send email"
        options={OPTIONS}
        value={value}
        onValueChange={(next) => {
          onChange?.(next);
          setValue(next);
        }}
      />
    </>
  );
};

const segment = (name: string) => screen.getByRole('radio', { name });

describe('SegmentedToggle', () => {
  it('shows Allow, Ask me and Block with the current value checked', () => {
    render(<Harness />);
    expect(screen.getByRole('radiogroup', { name: 'Send email' })).toBeInTheDocument();
    expect(segment('Allow')).toHaveAttribute('aria-checked', 'false');
    expect(segment('Ask for approval')).toHaveAttribute('aria-checked', 'true');
    expect(segment('Block')).toHaveAttribute('aria-checked', 'false');
  });

  it('tabs onto the selected segment, moves with the arrow keys and selects with Space', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);

    await user.click(screen.getByRole('button', { name: 'Before' }));
    await user.tab();
    expect(segment('Ask for approval')).toHaveFocus();

    // Arrows move focus only; nothing changes until Space.
    await user.keyboard('{ArrowRight}');
    expect(segment('Block')).toHaveFocus();
    expect(onChange).not.toHaveBeenCalled();
    expect(segment('Ask for approval')).toHaveAttribute('aria-checked', 'true');

    await user.keyboard(' ');
    expect(onChange).toHaveBeenCalledWith('block');
    expect(segment('Block')).toHaveAttribute('aria-checked', 'true');
    expect(segment('Ask for approval')).toHaveAttribute('aria-checked', 'false');
  });

  it('wraps around at the ends and supports Home and End', async () => {
    const user = userEvent.setup();
    render(<Harness initial="block" />);

    await user.click(segment('Block'));
    await user.keyboard('{ArrowRight}');
    expect(segment('Allow')).toHaveFocus();
    await user.keyboard('{ArrowLeft}');
    expect(segment('Block')).toHaveFocus();
    await user.keyboard('{Home}');
    expect(segment('Allow')).toHaveFocus();
    await user.keyboard('{End}');
    expect(segment('Block')).toHaveFocus();
  });

  it('selects with a click', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);

    await user.click(segment('Allow'));
    expect(onChange).toHaveBeenCalledWith('allow');
    expect(segment('Allow')).toHaveAttribute('aria-checked', 'true');
  });

  it('never clears the value when the selected segment is pressed again', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);

    await user.click(segment('Ask for approval'));
    await user.keyboard(' ');
    await user.keyboard('{Enter}');

    expect(onChange).not.toHaveBeenCalled();
    expect(segment('Ask for approval')).toHaveAttribute('aria-checked', 'true');
  });

  it('requires an accessible name at compile time', () => {
    // @ts-expect-error a radiogroup needs aria-label or aria-labelledby
    render(<SegmentedToggle options={OPTIONS} value="allow" onValueChange={() => undefined} />);
    render(
      <SegmentedToggle aria-labelledby="cell-label" options={OPTIONS} value="allow" onValueChange={() => undefined} />,
    );
    expect(screen.getAllByRole('radiogroup')).toHaveLength(2);
  });

  it('skips a disabled option', async () => {
    const user = userEvent.setup();
    render(
      <SegmentedToggle
        aria-label="Mode"
        value="a"
        onValueChange={() => undefined}
        options={[
          { value: 'a', label: 'One' },
          { value: 'b', label: 'Two', disabled: true },
          { value: 'c', label: 'Three' },
        ]}
      />,
    );

    await user.click(segment('One'));
    await user.keyboard('{ArrowRight}');
    expect(segment('Three')).toHaveFocus();
  });
});
