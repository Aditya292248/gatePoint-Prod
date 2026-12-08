import React from 'react';

/**
 * Page title block: the h1 (28px), one short line of description, and the page's actions on the right.
 * `eyebrow` is a plain line of context above the title, for the few pages that need one.
 */
const PageHead: React.FC<{
  eyebrow?: string;
  title: string;
  lede?: React.ReactNode;
  actions?: React.ReactNode;
}> = ({ eyebrow, title, lede, actions }) => (
  <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
    <div className="min-w-0 flex-1 basis-72">
      {eyebrow ? <p className="mb-1 text-sm/normal text-gp-fg-2">{eyebrow}</p> : null}
      <h1 className="text-[28px]/tight font-semibold tracking-[-0.01em] text-gp-fg-1 max-md:text-[26px]/tight">
        {title}
      </h1>
      {lede ? <p className="mt-1.5 max-w-2xl text-[15px]/normal text-gp-fg-2">{lede}</p> : null}
    </div>
    {actions ? <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div> : null}
  </div>
);

export default PageHead;
