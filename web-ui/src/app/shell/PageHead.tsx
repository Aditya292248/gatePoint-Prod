import React from 'react';

/** Page title block: optional eyebrow, h1, lede and actions on the right. */
const PageHead: React.FC<{
  eyebrow?: string;
  title: string;
  lede?: React.ReactNode;
  actions?: React.ReactNode;
}> = ({ eyebrow, title, lede, actions }) => (
  <div className="flex flex-wrap items-end justify-between gap-4">
    <div>
      {eyebrow ? <p className="mb-1 text-[13px]/normal font-medium text-gray-500">{eyebrow}</p> : null}
      <h1 className="text-[26px]/tight font-semibold tracking-[-0.01em] text-white max-[640px]:text-[22px]/tight">
        {title}
      </h1>
      {lede ? <p className="mt-1.5 max-w-2xl text-sm/6 text-gray-400">{lede}</p> : null}
    </div>
    {actions ? <div className="flex flex-wrap gap-2">{actions}</div> : null}
  </div>
);

export default PageHead;
