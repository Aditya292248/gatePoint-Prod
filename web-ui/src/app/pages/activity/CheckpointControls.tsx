import React, { useRef, useState } from 'react';
import { Download, FileCheck2 } from 'lucide-react';
import { fetchCheckpoint, verifyCheckpointFile, type CheckpointFailure, type CheckpointResult } from '../../data/audit';
import { GatewayError } from '../../data/api';
import { Button, Dialog, DialogClose, cx } from '../../../ui';

/** What each way of failing means, in plain words. */
const FAILURE: Record<CheckpointFailure, { title: string; body: string }> = {
  hash_mismatch: {
    title: 'The log no longer matches this checkpoint',
    body: 'The entry at this point in the log has changed since the checkpoint was saved, so history up to here was rewritten after the fact. Treat the log as untrustworthy and tell whoever runs your database.',
  },
  truncated: {
    title: 'Entries are missing',
    body: 'The log is now shorter than it was when the checkpoint was saved, so entries were removed from it. Treat the log as untrustworthy and tell whoever runs your database.',
  },
  chain_broken: {
    title: 'The log is broken before this checkpoint',
    body: 'An entry at or before the checkpoint does not match its own fingerprint, so it was changed or removed. The Activity page shows where.',
  },
  bad_signature: {
    title: 'This file was edited',
    body: 'Its signature does not match what it says. Someone changed the file after it was saved, or it is damaged. Use the copy you originally downloaded.',
  },
  unknown_key: {
    title: 'Not signed by this gateway',
    body: 'The file was signed with a different key than this gateway uses now. It may come from another gateway, or the gateway key was replaced since.',
  },
  wrong_tenant: {
    title: 'This checkpoint is for another workspace',
    body: 'It is a genuine checkpoint, but of a different workspace’s log, so it says nothing about this one.',
  },
};

type Verification =
  | { status: 'idle' }
  | { status: 'checking' }
  | { status: 'done'; result: CheckpointResult }
  | { status: 'error'; message: string };

// FileReader rather than file.text(): works in every browser we support and in jsdom.
const readText = (file: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(file);
  });

const errorMessage = (error: unknown, fallback: string) => (error instanceof Error ? error.message : fallback);

/**
 * "Download checkpoint" saves a signed statement of the log's current end; "Verify a checkpoint"
 * (a dialog) takes a saved file, chosen or pasted, and checks it against the log as it is now.
 * The dialog's results sit in a status region that stays mounted, so each answer is announced once.
 * An answer is shown only for the text it was asked about: editing the text, choosing another file or
 * closing the dialog drops any answer still on its way.
 */
const CheckpointControls: React.FC = () => {
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [verification, setVerification] = useState<Verification>({ status: 'idle' });
  const fileInput = useRef<HTMLInputElement>(null);
  // Bumped whenever the text or the dialog changes; a verification answers only if it is still current.
  const attempt = useRef(0);
  const reset = () => {
    attempt.current += 1;
    setVerification({ status: 'idle' });
  };

  const download = async () => {
    setDownloading(true);
    setDownloadError(null);
    try {
      const checkpoint = await fetchCheckpoint();
      const blob = new Blob([JSON.stringify(checkpoint, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `gatepoint-checkpoint-${checkpoint.statement.seq}.json`;
      document.body.append(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch (error) {
      setDownloadError(errorMessage(error, 'Could not create a checkpoint.'));
    } finally {
      setDownloading(false);
    }
  };

  const chooseFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    reset();
    const mine = attempt.current;
    if (file.size > 20_000) {
      setVerification({ status: 'error', message: 'That file is too large to be a checkpoint.' });
      return;
    }
    const contents = await readText(file);
    // Another file was chosen (or the text edited) while this one was read.
    if (mine === attempt.current) setText(contents);
  };

  const verify = async () => {
    let checkpoint: unknown;
    try {
      checkpoint = JSON.parse(text);
    } catch {
      setVerification({ status: 'error', message: 'That is not a checkpoint file: it is not valid JSON.' });
      return;
    }
    const mine = ++attempt.current;
    setVerification({ status: 'checking' });
    try {
      const result = await verifyCheckpointFile(checkpoint);
      if (mine === attempt.current) setVerification({ status: 'done', result });
    } catch (error) {
      if (mine !== attempt.current) return;
      const invalid = error instanceof GatewayError && error.code === 'invalid_request';
      setVerification({
        status: 'error',
        message: invalid
          ? 'That does not look like a Gatepoint checkpoint file.'
          : errorMessage(error, 'Could not verify the checkpoint.'),
      });
    }
  };

  const result = verification.status === 'done' ? verification.result : null;
  const failure = result && !result.ok ? FAILURE[result.reason] : null;

  return (
    <div className="flex flex-col items-start gap-2">
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" size="sm" loading={downloading} onClick={() => void download()}>
          <Download aria-hidden="true" />
          Download checkpoint
        </Button>
        <Dialog
          title="Verify a checkpoint"
          description="A checkpoint is a signed note of where the log stood when you downloaded it. Check a saved one against the log as it is now."
          onOpenChange={(open) => {
            if (!open) {
              setText('');
              reset();
            }
          }}
          trigger={
            <Button variant="secondary" size="sm">
              <FileCheck2 aria-hidden="true" />
              Verify a checkpoint
            </Button>
          }
          footer={
            <>
              <DialogClose asChild>
                <Button variant="ghost">Close</Button>
              </DialogClose>
              <Button
                loading={verification.status === 'checking'}
                disabled={text.trim() === ''}
                onClick={() => void verify()}
              >
                Verify
              </Button>
            </>
          }
        >
          <div className="space-y-3">
            <div>
              <label htmlFor="checkpoint-text" className="mb-1.5 block text-sm font-medium text-gray-200">
                Checkpoint file
              </label>
              <textarea
                id="checkpoint-text"
                value={text}
                onChange={(event) => {
                  setText(event.target.value);
                  reset();
                }}
                rows={6}
                spellCheck={false}
                placeholder="Paste the contents of a checkpoint .json file, or choose the file."
                className="w-full rounded-lg border border-gp-muted/60 bg-[#070707] p-3 font-mono text-xs text-gray-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gp-focus"
              />
              <input
                ref={fileInput}
                type="file"
                accept="application/json,.json"
                aria-label="Choose a checkpoint file"
                className="sr-only"
                onChange={(event) => void chooseFile(event)}
              />
              <Button variant="ghost" size="sm" className="mt-1.5" onClick={() => fileInput.current?.click()}>
                Choose a file…
              </Button>
            </div>

            <div role="status" aria-live="polite">
              {result?.ok ? (
                <p
                  className="rounded-xl border border-gp-allow-tint/30 bg-gp-allow-tint/10 p-3.5 text-sm text-gp-allow"
                  data-testid="checkpoint-ok"
                >
                  <b className="block font-semibold">Checkpoint verified ✓</b>
                  The log up to entry #{result.seq} is exactly as it was when this checkpoint was saved (
                  {result.checked} {result.checked === 1 ? 'entry' : 'entries'} checked). Anything added since is not
                  covered.
                </p>
              ) : null}
              {verification.status === 'checking' ? <p className="text-sm text-gray-400">Checking…</p> : null}
            </div>
            <div role="alert">
              {failure && result && !result.ok ? (
                <p
                  className={cx(
                    'rounded-xl border p-3.5 text-sm',
                    'border-gp-block-tint/40 bg-gp-block-tint/10 text-gp-block',
                  )}
                  data-testid="checkpoint-failed"
                >
                  <b className="block font-semibold">{failure.title}</b>
                  {failure.body}
                  {result.firstBadSeq ? ` First bad entry: #${result.firstBadSeq}.` : ''}
                  {result.reason === 'truncated' && result.lastSeq
                    ? ` The log now ends at entry #${result.lastSeq}; the checkpoint was of #${result.seq}.`
                    : ''}
                </p>
              ) : null}
              {verification.status === 'error' ? <p className="text-sm text-gp-block">{verification.message}</p> : null}
            </div>
          </div>
        </Dialog>
      </div>
      {downloadError ? (
        <p role="alert" className="text-xs text-gp-block">
          {downloadError}
        </p>
      ) : null}
    </div>
  );
};

export default CheckpointControls;
