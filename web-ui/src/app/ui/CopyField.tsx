import React, { useEffect, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { Button, cx } from '../../ui';

type CopyState = 'idle' | 'copied' | 'failed';

/** A value in a mono well with a Copy button. Says "Copied" for a moment after a copy. */
const CopyField: React.FC<{
  value: string;
  /** Names the button for screen readers, e.g. "Copy your Gatepoint link". */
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
    <div className={className}>
      <div className="flex items-center gap-2 rounded-xl border border-gp-muted/60 bg-[#070707] py-1.5 pl-4 pr-1.5">
        {/* A thin, dark scrollbar for long commands: the native one is bright on Windows. */}
        <code className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap py-1 font-mono text-[13px]/normal text-gray-200 [scrollbar-color:rgb(255_255_255/0.18)_transparent] [scrollbar-width:thin]">
          {value}
        </code>
        <Button variant={primary ? 'primary' : 'secondary'} size="sm" onClick={copy} aria-label={label}>
          {state === 'copied' ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
          {state === 'copied' ? 'Copied' : 'Copy'}
        </Button>
      </div>
      <p role="status" className={cx('mt-1.5 text-xs/normal text-gray-500', state !== 'failed' && 'sr-only')}>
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
