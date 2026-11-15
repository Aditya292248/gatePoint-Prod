import React from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MotionGlobalConfig } from 'framer-motion';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { ToastProvider, useToast, type ToastOptions } from '.';

beforeAll(() => {
  MotionGlobalConfig.skipAnimations = true;
  // jsdom has no pointer capture; Radix Toast calls it for swipe-to-dismiss.
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.releasePointerCapture ??= () => undefined;
});

const Trigger: React.FC<{ options: ToastOptions }> = ({ options }) => {
  const { toast } = useToast();
  return (
    <button type="button" onClick={() => toast(options)}>
      Save
    </button>
  );
};

const renderWithToast = (options: ToastOptions, duration?: number) =>
  render(
    <ToastProvider duration={duration}>
      <Trigger options={options} />
    </ToastProvider>,
  );

// Radix also mirrors toast text into a live region for screen readers; look inside the list.
const toastList = () => screen.getByRole('region', { name: /notification/i });
const findToast = (title: string) => within(toastList()).findByText(title);
const queryToast = (title: string) => within(toastList()).queryByText(title);

describe('Toast', () => {
  it('shows a toast and closes it from its dismiss button', async () => {
    const user = userEvent.setup();
    renderWithToast({ title: 'Rule saved', description: 'Send email now asks you first.' }, 60_000);

    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await findToast('Rule saved')).toBeInTheDocument();
    expect(within(toastList()).getByText('Send email now asks you first.')).toBeInTheDocument();

    await user.click(within(toastList()).getByRole('button', { name: 'Dismiss notification' }));
    await waitFor(() => expect(queryToast('Rule saved')).not.toBeInTheDocument());
  });

  it('closes on its own after its duration', async () => {
    const user = userEvent.setup();
    // Long enough that a slow runner still sees the toast before it closes (50 ms flaked in CI).
    renderWithToast({ title: 'Copied', duration: 1000 });

    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await findToast('Copied')).toBeInTheDocument();
    await waitFor(() => expect(queryToast('Copied')).not.toBeInTheDocument(), { timeout: 5000 });
  });

  it('closes on Escape while it has focus', async () => {
    const user = userEvent.setup();
    renderWithToast({ title: 'Agent connected' }, 60_000);

    await user.click(screen.getByRole('button', { name: 'Save' }));
    await findToast('Agent connected');
    within(toastList()).getByRole('button', { name: 'Dismiss notification' }).focus();
    await user.keyboard('{Escape}');

    await waitFor(() => expect(queryToast('Agent connected')).not.toBeInTheDocument());
  });

  it('stays until dismissed while the provider duration has not run out', async () => {
    const user = userEvent.setup();
    renderWithToast({ title: 'Still here' }, 60_000);

    await user.click(screen.getByRole('button', { name: 'Save' }));
    await findToast('Still here');
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(queryToast('Still here')).toBeInTheDocument();
  });

  it('runs the action and closes', async () => {
    const user = userEvent.setup();
    const undo = vi.fn();
    renderWithToast({
      title: 'Rule removed',
      action: { label: 'Undo', altText: 'Undo removing the rule', onClick: undo },
    });

    await user.click(screen.getByRole('button', { name: 'Save' }));
    await findToast('Rule removed');
    await user.click(within(toastList()).getByRole('button', { name: 'Undo' }));

    expect(undo).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(queryToast('Rule removed')).not.toBeInTheDocument());
  });

  it('throws a clear error when used outside the provider', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const Orphan = () => {
      useToast().toast({ title: 'x' });
      return null;
    };
    expect(() => render(<Orphan />)).toThrow('useToast must be used inside <ToastProvider>.');
  });
});
