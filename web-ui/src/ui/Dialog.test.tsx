import React, { useState } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MotionGlobalConfig } from 'framer-motion';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { Button, Dialog, DialogClose, Drawer } from '.';

beforeAll(() => {
  MotionGlobalConfig.skipAnimations = true;
});

const renderDialog = () =>
  render(
    <>
      <button type="button">Outside</button>
      <Dialog
        trigger={<Button>Remove agent</Button>}
        title="Remove this agent?"
        description="Its grant tokens stop working right away."
        footer={
          <>
            <DialogClose asChild>
              <Button>Cancel</Button>
            </DialogClose>
            <Button variant="danger">Remove</Button>
          </>
        }
      />
    </>,
  );

describe('Dialog', () => {
  it('opens from its trigger, names itself from the title and moves focus inside', async () => {
    const user = userEvent.setup();
    renderDialog();

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Remove agent' }));

    const dialog = await screen.findByRole('dialog', { name: 'Remove this agent?' });
    expect(dialog).toHaveAccessibleDescription('Its grant tokens stop working right away.');
    await waitFor(() => expect(dialog).toContainElement(document.activeElement as HTMLElement));
  });

  it('keeps Tab and Shift+Tab inside the dialog', async () => {
    const user = userEvent.setup();
    renderDialog();
    await user.click(screen.getByRole('button', { name: 'Remove agent' }));
    const dialog = await screen.findByRole('dialog');
    const close = screen.getByRole('button', { name: 'Close' });
    const remove = screen.getByRole('button', { name: 'Remove' });
    await waitFor(() => expect(close).toHaveFocus());

    await user.tab();
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
    await user.tab();
    expect(remove).toHaveFocus();
    // Past the last control, focus wraps to the first one instead of leaving the dialog.
    await user.tab();
    expect(close).toHaveFocus();
    await user.tab({ shift: true });
    expect(remove).toHaveFocus();

    for (let i = 0; i < 6; i += 1) {
      await user.tab();
      expect(dialog).toContainElement(document.activeElement as HTMLElement);
    }
    expect(screen.getByRole('button', { name: 'Outside', hidden: true })).not.toHaveFocus();
  });

  it('closes on Escape and returns focus to the trigger', async () => {
    const user = userEvent.setup();
    renderDialog();
    const trigger = screen.getByRole('button', { name: 'Remove agent' });
    await user.click(trigger);
    await screen.findByRole('dialog');

    await user.keyboard('{Escape}');

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(trigger).toHaveFocus();
  });

  it('closes from a DialogClose button and from the corner close button', async () => {
    const user = userEvent.setup();
    renderDialog();
    const trigger = screen.getByRole('button', { name: 'Remove agent' });

    await user.click(trigger);
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    await user.click(trigger);
    await user.click(await screen.findByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('reports Escape through onOpenChange when controlled, and stays open until the parent closes it', async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    render(<Dialog open onOpenChange={onOpenChange} title="Controlled" />);
    await screen.findByRole('dialog', { name: 'Controlled' });

    await user.keyboard('{Escape}');

    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(screen.getByRole('dialog', { name: 'Controlled' })).toBeInTheDocument();
  });
});

describe('Drawer', () => {
  const Harness: React.FC = () => {
    const [open, setOpen] = useState(false);
    return (
      <>
        <Button onClick={() => setOpen(true)}>Edit rule</Button>
        <Drawer open={open} onOpenChange={setOpen} title="Send email">
          <label>
            Domain
            <input />
          </label>
        </Drawer>
      </>
    );
  };

  it('opens as a modal dialog, traps focus and closes on Escape', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await user.click(screen.getByRole('button', { name: 'Edit rule' }));
    const drawer = await screen.findByRole('dialog', { name: 'Send email' });
    await waitFor(() => expect(drawer).toContainElement(document.activeElement as HTMLElement));
    await user.tab();
    await user.tab();
    expect(drawer).toContainElement(document.activeElement as HTMLElement);

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Edit rule' })).toHaveFocus();
  });
});
