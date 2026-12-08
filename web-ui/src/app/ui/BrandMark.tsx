// The logo of a tool or AI client, keyed by its id (the connector id from the gateway, or the
// client id from ../pages/connect/clients.ts). The marks are local SVGs in src/assets/logos (from
// simple-icons, CC0, and OpenAI's brand page; see the README there), drawn on a white tile so each brand keeps its own colors on
// the dark dashboard. They only identify the integration. An id with no logo here (a new connector,
// or a brand simple-icons does not carry) falls back to its manifest's line icon, so a new connector
// still gets a mark with no change to this file; add its SVG and a line below to give it its logo.
import React from 'react';
import { Bot, type LucideIcon } from 'lucide-react';
import calendar from '../../assets/logos/calendar.svg';
import claude from '../../assets/logos/claude.svg';
import claudeCode from '../../assets/logos/claude-code.svg';
import drive from '../../assets/logos/drive.svg';
import dropbox from '../../assets/logos/dropbox.svg';
import github from '../../assets/logos/github.svg';
import gmail from '../../assets/logos/gmail.svg';
import hubspot from '../../assets/logos/hubspot.svg';
import jira from '../../assets/logos/jira.svg';
import linear from '../../assets/logos/linear.svg';
import notion from '../../assets/logos/notion.svg';
import openai from '../../assets/logos/openai.svg';
import sheets from '../../assets/logos/sheets.svg';
import { cx } from './styles';

const LOGOS: Record<string, string> = {
  gmail,
  calendar,
  drive,
  sheets,
  github,
  notion,
  linear,
  jira,
  dropbox,
  hubspot,
  claude,
  'claude-code': claudeCode,
  // OpenAI's own mark (from openai.com/brand) for its clients; see the README in assets/logos.
  chatgpt: openai,
  codex: openai,
};

/** The logo file for an id, or undefined when there is none. */
const logoOf = (id: string): string | undefined =>
  Object.prototype.hasOwnProperty.call(LOGOS, id) ? LOGOS[id] : undefined;

const SIZES = {
  sm: { tile: 'h-8 w-8 rounded-md', mark: 'h-[18px] w-[18px]', icon: '[&_svg]:h-4 [&_svg]:w-4' },
  md: { tile: 'h-10 w-10 rounded-lg', mark: 'h-[22px] w-[22px]', icon: '[&_svg]:h-[18px] [&_svg]:w-[18px]' },
  lg: { tile: 'h-14 w-14 rounded-xl', mark: 'h-8 w-8', icon: '[&_svg]:h-6 [&_svg]:w-6' },
};

/** A tool's or client's logo on a tile. Decorative: the name next to it says what it is. */
const BrandMark: React.FC<{
  id: string;
  /** The line icon to draw when there is no logo for this id. */
  fallback?: LucideIcon;
  size?: keyof typeof SIZES;
  className?: string;
}> = ({ id, fallback = Bot, size = 'md', className }) => {
  const src = logoOf(id);
  const s = SIZES[size];
  return (
    <span
      aria-hidden="true"
      data-logo={src ? id : undefined}
      className={cx(
        'grid shrink-0 place-items-center',
        s.tile,
        src ? 'bg-white' : cx('border border-gp-line bg-gp-raised text-gp-fg-2', s.icon),
        className,
      )}
    >
      {src ? <img src={src} alt="" className={s.mark} draggable={false} /> : React.createElement(fallback)}
    </span>
  );
};

export default BrandMark;
