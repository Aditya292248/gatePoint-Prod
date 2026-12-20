// Runs the kit with real framer-motion animations (the other kit tests skip them), so a modal or
// toast whose exit animation never finishes, and stays mounted, fails here.
import React from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, describe, expect, it } from 'vitest';
import { Button, Dialog, Drawer, ToastProvider, useToast } from '.';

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

describe('kit motion', () => {
  it('animates the dialog out after Escape and then unmounts it', async () => {
    const user = userEvent.setup();
    render(<Dialog trigger={<Button>Open</Button>} title="Remove this agent?" />);
    const trigger = screen.getByRole('button', { name: 'Open' });

    await user.click(trigger);
    await screen.findByRole('dialog');
    await user.keyboard('{Escape}');

    // Still mounted while the exit animation runs, gone once it has finished.
    expect(screen.getByRole('dialog', { hidden: true })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('dialog', { hidden: true })).not.toBeInTheDocument());
    expect(trigger).toHaveFocus();
  });

  it('slides the drawer in from the right edge and settles', async () => {
    const user = userEvent.setup();
    render(<Drawer trigger={<Button>Edit rule</Button>} title="Send email" />);

    await user.click(screen.getByRole('button', { name: 'Edit rule' }));
    const drawer = await screen.findByRole('dialog', { name: 'Send email' });
    // Mid-slide when first seen (the reduced-motion file checks the opposite), then at rest.
    expect(drawer.style.transform).toMatch(/translateX\((?!0)[\d.]+%\)/);
    // The slide and the fade finish on their own frames: wait for both to settle.
    await waitFor(() => {
      expect(drawer.style.transform).toBe('none');
      expect(drawer.style.opacity).toBe('1');
    });
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { hidden: true })).not.toBeInTheDocument());
  });

  it('animates a dismissed toast out and then unmounts it', async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider duration={60_000}>
        <ToastTrigger />
      </ToastProvider>,
    );
    const list = screen.getByRole('region', { name: /notification/i });

    await user.click(screen.getByRole('button', { name: 'Save' }));
    await within(list).findByText('Rule saved');
    await user.click(within(list).getByRole('button', { name: 'Dismiss notification' }));

    expect(within(list).getByText('Rule saved')).toBeInTheDocument();
    await waitFor(() => expect(within(list).queryByText('Rule saved')).not.toBeInTheDocument());
  });
});
