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
      {eyebrow ? (
        <p className="mt-2 max-w-2xl text-sm/normal font-medium uppercase tracking-[0.3em] text-gray-400">{eyebrow}</p>
      ) : null}
      <h1 className="text-3xl/normal font-bold leading-tight text-white max-[640px]:text-2xl/tight">{title}</h1>
      {lede ? <p className="mt-2 max-w-2xl text-sm/normal text-gray-400">{lede}</p> : null}
    </div>
    {actions ? <div className="flex flex-wrap gap-3">{actions}</div> : null}
  </div>
);

export default PageHead;
