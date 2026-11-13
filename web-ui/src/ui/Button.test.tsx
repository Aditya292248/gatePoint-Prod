import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { Button } from '.';

describe('Button', () => {
  it('is a type="button" by default and calls onClick', async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    render(<Button onClick={onClick}>Approve</Button>);

    const button = screen.getByRole('button', { name: 'Approve' });
    expect(button).toHaveAttribute('type', 'button');
    await user.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('ignores clicks while loading and marks itself busy', async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    render(
      <Button loading onClick={onClick}>
        Approve
      </Button>,
    );

    const button = screen.getByRole('button', { name: 'Approve' });
    expect(button).toHaveAttribute('aria-busy', 'true');
    expect(button).toBeDisabled();
    await user.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('styles its child with asChild, and blocks a disabled link', async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    render(
      <Button asChild variant="primary" disabled onClick={onClick}>
        <a href="#connect">Connect Gmail</a>
      </Button>,
    );

    const link = screen.getByRole('link', { name: 'Connect Gmail' });
    expect(link).toHaveClass('bg-gp-primary');
    expect(link).not.toHaveAttribute('type');
    expect(link).toHaveAttribute('aria-disabled', 'true');
    await user.click(link);
    expect(onClick).not.toHaveBeenCalled();
    expect(window.location.hash).not.toBe('#connect');
  });
});
