// The kit under prefers-reduced-motion: panels and toasts fade but never move.
// framer-motion reads the media query once per test file, so this file stubs it before anything renders.
import React from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, describe, expect, it } from 'vitest';
import { Button, Dialog, Drawer, ToastProvider, useToast } from '.';

// A plain function, not vi.fn(): the shared setup restores mocks after each test.
window.matchMedia = (query: string) =>
  ({
    matches: query.includes('prefers-reduced-motion'),
    media: query,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false,
  }) as MediaQueryList;

beforeAll(() => {
  // jsdom has no pointer capture; Radix Toast calls it for swipe-to-dismiss.
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.releasePointerCapture ??= () => undefined;
});

const ToastTrigger: React.FC = () => {
  const { toast } = useToast();
  return (
    <button type="button" onClick={() => toast({ title: 'Rule saved' })}>
      Save
    </button>
  );
};

const expectNoMovement = (element: HTMLElement) => {
  expect(element.style.transform === '' || element.style.transform === 'none').toBe(true);
};

describe('kit under reduced motion', () => {
  it('fades the drawer in without sliding it', async () => {
    const user = userEvent.setup();
    render(<Drawer trigger={<Button>Edit rule</Button>} title="Send email" />);

    await user.click(screen.getByRole('button', { name: 'Edit rule' }));
    const drawer = await screen.findByRole('dialog', { name: 'Send email' });
    expectNoMovement(drawer);

    await waitFor(() => expect(drawer.style.opacity).toBe('1'));
    expectNoMovement(drawer);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { hidden: true })).not.toBeInTheDocument());
  });

  it('fades the dialog in without scaling it', async () => {
    const user = userEvent.setup();
    render(<Dialog trigger={<Button>Open</Button>} title="Remove this agent?" />);

    await user.click(screen.getByRole('button', { name: 'Open' }));
    const dialog = await screen.findByRole('dialog');
    expectNoMovement(dialog);
    await waitFor(() => expect(dialog.style.opacity).toBe('1'));
    expectNoMovement(dialog);
  });

  it('shows and removes a toast without moving it', async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider duration={60_000}>
        <ToastTrigger />
      </ToastProvider>,
    );
    const list = screen.getByRole('region', { name: /notification/i });

    await user.click(screen.getByRole('button', { name: 'Save' }));
    const item = (await within(list).findByText('Rule saved')).closest('li') as HTMLElement;
    expectNoMovement(item);

    await user.click(within(list).getByRole('button', { name: 'Dismiss notification' }));
    await waitFor(() => expect(within(list).queryByText('Rule saved')).not.toBeInTheDocument());
  });
});
