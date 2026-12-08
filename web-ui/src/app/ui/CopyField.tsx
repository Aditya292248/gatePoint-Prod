import React, { useEffect, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { Button, cx } from '../../ui';

type CopyState = 'idle' | 'copied' | 'failed';

/** A value in a mono well with a Copy button. Says "Copied" for a moment after a copy. */
const CopyField: React.FC<{
  value: string;
  /** Names the button for screen readers, e.g. "Copy the server address". */
  label: string;
  primary?: boolean;
  className?: string;
}> = ({ value, label, primary = false, className }) => {
  const [state, setState] = useState<CopyState>('idle');
  const timer = useRef<ReturnType<typeof setTimeout>>();

  useEffect(() => () => clearTimeout(timer.current), []);

  const copy = async () => {
    clearTimeout(timer.current);
    try {
      await navigator.clipboard.writeText(value);
      setState('copied');
    } catch {
      setState('failed');
    }
    timer.current = setTimeout(() => setState('idle'), 2000);
  };

  return (
    <div className={cx('min-w-0', className)}>
      <div className="flex min-w-0 items-center gap-3 rounded-md border border-gp-line bg-gp-well py-1.5 pl-3.5 pr-1.5">
        {/* A thin, dark scrollbar for long commands: the native one is bright on Windows. */}
        <code className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap py-1 font-mono text-[13px]/normal text-gp-fg-1 [scrollbar-color:rgb(var(--gp-fg-1)/0.18)_transparent] [scrollbar-width:thin]">
          {value}
        </code>
        <Button variant={primary ? 'primary' : 'secondary'} size="sm" onClick={copy} aria-label={label}>
          {state === 'copied' ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
          {state === 'copied' ? 'Copied' : 'Copy'}
        </Button>
      </div>
      <p role="status" className={cx('mt-1.5 text-[13px]/normal text-gp-fg-2', state !== 'failed' && 'sr-only')}>
        {state === 'copied'
          ? 'Copied.'
          : state === 'failed'
            ? "Couldn't copy. Select the text and copy it instead."
            : ''}
      </p>
    </div>
  );
};

export default CopyField;
