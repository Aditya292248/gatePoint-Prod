// "Download checkpoint" and "Verify a checkpoint" on the Activity page, against a stubbed gateway.
// Download saves the exported JSON under gatepoint-checkpoint-<seq>.json; verify posts the pasted or
// chosen file unchanged and says what happened in plain words. Negative cases: every failure reason
// (a rewritten entry, missing entries, a broken chain, an edited file, another key, another
// workspace) shows its own message and never the green "verified" state; text that is not JSON is
// refused without calling the gateway; a 503 (no CA key) is shown for the download. An answer that
// arrives after the text was changed, or after the dialog was closed, is dropped: it is about other text.
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MotionGlobalConfig } from 'framer-motion';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { apiError, json, stubFetch } from '../../../test/fetchStub';
import CheckpointControls from './CheckpointControls';

beforeAll(() => {
  MotionGlobalConfig.skipAnimations = true;
});

afterEach(() => {
  vi.restoreAllMocks();
});

const checkpoint = {
  statement: {
    type: 'gatepoint.decision-log.checkpoint',
    version: 1,
    tenantId: 't1',
    seq: '41',
    hash: 'a'.repeat(64),
    at: '2026-11-16T10:00:00.000Z',
    keyId: 'b'.repeat(64),
  },
  signature: 'c2ln',
  publicKey: 'cHVi',
};

async function openDialog() {
  await userEvent.click(screen.getByRole('button', { name: 'Verify a checkpoint' }));
  return screen.findByRole('textbox', { name: 'Checkpoint file' });
}

async function paste(box: HTMLElement, text: string) {
  await userEvent.click(box);
  await userEvent.paste(text);
}

describe('Download checkpoint', () => {
  it('fetches the signed checkpoint and saves it as gatepoint-checkpoint-<seq>.json', async () => {
    const { calls } = stubFetch({ 'GET /v1/dashboard/audit/checkpoint': () => json(200, checkpoint) });
    const create = vi.fn(() => 'blob:checkpoint');
    const revoke = vi.fn();
    Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke });
    let saved: { name: string } | null = null;
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      saved = { name: this.download };
    });

    render(<CheckpointControls />);
    await userEvent.click(screen.getByRole('button', { name: 'Download checkpoint' }));

    await waitFor(() => expect(saved).toEqual({ name: 'gatepoint-checkpoint-41.json' }));
    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual(['GET /v1/dashboard/audit/checkpoint']);
    const blob = (create.mock.calls[0] as unknown as [Blob])[0];
    const text = await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.readAsText(blob);
    });
    expect(JSON.parse(text)).toEqual(checkpoint);
    expect(revoke).toHaveBeenCalledWith('blob:checkpoint');
  });

  it('shows the gateway message when checkpoints are not set up', async () => {
    stubFetch({
      'GET /v1/dashboard/audit/checkpoint': () =>
        apiError(503, 'checkpoints_not_configured', 'Signed checkpoints are not set up on this gateway.'),
    });
    render(<CheckpointControls />);
    await userEvent.click(screen.getByRole('button', { name: 'Download checkpoint' }));
    expect(await screen.findByText('Signed checkpoints are not set up on this gateway.')).toBeInTheDocument();
  });
});

describe('Verify a checkpoint', () => {
  it('posts the pasted file unchanged and shows the verified state', async () => {
    const { calls } = stubFetch({
      'POST /v1/dashboard/audit/checkpoint/verify': () =>
        json(200, { ok: true, seq: '41', hash: 'a'.repeat(64), checked: 42, verifiedAt: new Date().toISOString() }),
    });
    render(<CheckpointControls />);
    const box = await openDialog();
    expect(screen.getByRole('button', { name: 'Verify' })).toBeDisabled();
    await paste(box, JSON.stringify(checkpoint));
    await userEvent.click(screen.getByRole('button', { name: 'Verify' }));

    const ok = await screen.findByTestId('checkpoint-ok');
    expect(ok).toHaveTextContent('Checkpoint verified ✓');
    expect(ok).toHaveTextContent('entry #41');
    expect(ok).toHaveTextContent('42 entries checked');
    expect(calls).toHaveLength(1);
    expect(calls[0].body).toEqual(checkpoint);
  });

  it('reads a chosen file into the box', async () => {
    stubFetch({});
    render(<CheckpointControls />);
    const box = await openDialog();
    const file = new File([JSON.stringify(checkpoint)], 'gatepoint-checkpoint-41.json', { type: 'application/json' });
    await userEvent.upload(screen.getByLabelText('Choose a checkpoint file'), file);
    await waitFor(() => expect((box as HTMLTextAreaElement).value).toBe(JSON.stringify(checkpoint)));
  });

  it.each([
    ['hash_mismatch', { seq: '41' }, 'The log no longer matches this checkpoint', /rewritten after the fact/],
    ['truncated', { seq: '41', lastSeq: '30' }, 'Entries are missing', /now ends at entry #30.*was of #41/],
    [
      'chain_broken',
      { seq: '41', firstBadSeq: '12' },
      'The log is broken before this checkpoint',
      /First bad entry: #12/,
    ],
    ['bad_signature', {}, 'This file was edited', /Use the copy you originally downloaded/],
    ['unknown_key', {}, 'Not signed by this gateway', /different key/],
    ['wrong_tenant', {}, 'This checkpoint is for another workspace', /different workspace/],
  ])('explains a %s failure and never shows the verified state', async (reason, extra, title, detail) => {
    stubFetch({
      'POST /v1/dashboard/audit/checkpoint/verify': () => json(200, { ok: false, reason, ...extra, verifiedAt: 'x' }),
    });
    render(<CheckpointControls />);
    await paste(await openDialog(), JSON.stringify(checkpoint));
    await userEvent.click(screen.getByRole('button', { name: 'Verify' }));

    const failed = await screen.findByTestId('checkpoint-failed');
    expect(failed).toHaveTextContent(title);
    expect(failed).toHaveTextContent(detail);
    expect(screen.queryByTestId('checkpoint-ok')).not.toBeInTheDocument();
    expect(failed.closest('[role="alert"]')).not.toBeNull();
  });

  it('refuses text that is not JSON without calling the gateway', async () => {
    const { calls } = stubFetch({});
    render(<CheckpointControls />);
    await paste(await openDialog(), 'this is not json');
    await userEvent.click(screen.getByRole('button', { name: 'Verify' }));
    expect(await screen.findByText(/not valid JSON/)).toBeInTheDocument();
    expect(calls).toHaveLength(0);
  });

  it('says so when the gateway does not recognise the file as a checkpoint', async () => {
    stubFetch({ 'POST /v1/dashboard/audit/checkpoint/verify': () => apiError(400, 'invalid_request') });
    render(<CheckpointControls />);
    await paste(await openDialog(), '{"hello":1}');
    await userEvent.click(screen.getByRole('button', { name: 'Verify' }));
    expect(await screen.findByText('That does not look like a Gatepoint checkpoint file.')).toBeInTheDocument();
  });
});

describe('Verify a checkpoint: answers for other text', () => {
  const verified = () =>
    json(200, { ok: true, seq: '41', hash: 'a'.repeat(64), checked: 42, verifiedAt: new Date().toISOString() });

  function heldVerify() {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((done) => {
      release = done;
    });
    stubFetch({ 'POST /v1/dashboard/audit/checkpoint/verify': async () => (await gate, verified()) });
    return { release };
  }

  it('drops an answer that arrives after the text was changed', async () => {
    const { release } = heldVerify();
    render(<CheckpointControls />);
    const box = await openDialog();
    await paste(box, JSON.stringify(checkpoint));
    await userEvent.click(screen.getByRole('button', { name: 'Verify' }));

    await paste(box, ' ');
    release();

    await new Promise((done) => setTimeout(done, 50));
    expect(screen.queryByTestId('checkpoint-ok')).not.toBeInTheDocument();
    expect(screen.queryByText(/Checkpoint verified/)).not.toBeInTheDocument();
  });

  it('drops an answer that arrives after the dialog was closed and opened again', async () => {
    const { release } = heldVerify();
    render(<CheckpointControls />);
    const box = await openDialog();
    await paste(box, JSON.stringify(checkpoint));
    await userEvent.click(screen.getByRole('button', { name: 'Verify' }));

    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await openDialog();
    release();

    await new Promise((done) => setTimeout(done, 50));
    expect(screen.queryByTestId('checkpoint-ok')).not.toBeInTheDocument();
  });
});
