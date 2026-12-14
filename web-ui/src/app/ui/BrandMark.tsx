// The logo of a tool or AI client, keyed by its id (the connector id from the gateway, or the
// client id from ../pages/connect/clients.ts). The marks are local SVGs in src/assets/logos (from
// simple-icons, CC0, and OpenAI; see the README there), drawn on a white tile in both themes so each
// brand keeps its own colors, and a black mark (GitHub, Notion, OpenAI) stays visible on the dark
// dashboard (the light theme gives the tile a hairline edge, shadow-gp-tile); an app icon that has its own tile (Codex) fills it instead. They only identify the integration. An id with no logo here (a new connector,
// or a brand simple-icons does not carry) falls back to its manifest's line icon, so a new connector
// still gets a mark with no change to this file; add its SVG and a line below to give it its logo.
import React from 'react';
import { Bot, type LucideIcon } from 'lucide-react';
import calendar from '../../assets/logos/calendar.svg';
import codex from '../../assets/logos/codex.png';
import claude from '../../assets/logos/claude.svg';
import claudeCode from '../../assets/logos/claude-code.svg';
import drive from '../../assets/logos/drive.svg';
import dropbox from '../../assets/logos/dropbox.svg';
import github from '../../assets/logos/github.svg';
import gmail from '../../assets/logos/gmail.png';
import hubspot from '../../assets/logos/hubspot.svg';
import jira from '../../assets/logos/jira.svg';
import linear from '../../assets/logos/linear.svg';
import notion from '../../assets/logos/notion.svg';
import openai from '../../assets/logos/openai.svg';
import outlook from '../../assets/logos/outlook.png';
import sheets from '../../assets/logos/sheets.svg';
import slack from '../../assets/logos/slack.png';
import supabase from '../../assets/logos/supabase.svg';
import { cx } from './styles';

const LOGOS: Record<string, string> = {
  gmail,
  calendar,
  drive,
  sheets,
  github,
  slack,
  // Outlook's mark for both Outlook connectors.
  outlook_mail: outlook,
  outlook_calendar: outlook,
  notion,
  linear,
  jira,
  dropbox,
  hubspot,
  supabase,
  claude,
  'claude-code': claudeCode,
  // OpenAI's own mark (from openai.com/brand) for ChatGPT, and the Codex app icon; see the README in assets/logos.
  chatgpt: openai,
  codex,
};

/** Logos that are a whole app icon, with a tile of their own: they fill the tile instead of sitting on white. */
const APP_ICONS = new Set(['codex']);

/** The logo file for an id, or undefined when there is none. */
const logoOf = (id: string): string | undefined =>
  Object.prototype.hasOwnProperty.call(LOGOS, id) ? LOGOS[id] : undefined;

const SIZES = {
  // Dense table rows (the Logs page).
  xs: { tile: 'h-6 w-6 rounded', mark: 'h-[14px] w-[14px]', icon: '[&_svg]:h-3.5 [&_svg]:w-3.5' },
  sm: { tile: 'h-8 w-8 rounded-md', mark: 'h-[18px] w-[18px]', icon: '[&_svg]:h-4 [&_svg]:w-4' },
  md: { tile: 'h-10 w-10 rounded-lg', mark: 'h-[22px] w-[22px]', icon: '[&_svg]:h-[18px] [&_svg]:w-[18px]' },
  lg: { tile: 'h-14 w-14 rounded-xl', mark: 'h-8 w-8', icon: '[&_svg]:h-6 [&_svg]:w-6' },
};

/**
 * A tool's or client's logo on a tile. Decorative by default: the name next to it says what it is.
 * With a label, a logo is announced by that name (its alt text); the line-icon fallback stays hidden.
 */
const BrandMark: React.FC<{
  id: string;
  /** The tool's name, as the logo's alt text. Omit where it would repeat an accessible name (a dialog title). */
  label?: string;
  /** The line icon to draw when there is no logo for this id. */
  fallback?: LucideIcon;
  size?: keyof typeof SIZES;
  className?: string;
}> = ({ id, label, fallback = Bot, size = 'md', className }) => {
  const src = logoOf(id);
  const appIcon = APP_ICONS.has(id);
  const s = SIZES[size];
  return (
    <span
      aria-hidden={src && label ? undefined : true}
      data-logo={src ? id : undefined}
      className={cx(
        'grid shrink-0 place-items-center',
        s.tile,
        src
          ? appIcon
            ? 'overflow-hidden'
            : 'bg-white shadow-gp-tile'
          : cx('border border-gp-line bg-gp-raised text-gp-fg-2', s.icon),
        className,
      )}
    >
      {src ? (
        <img
          src={src}
          alt={label ?? ''}
          className={appIcon ? 'h-full w-full' : cx(s.mark, 'object-contain')}
          draggable={false}
        />
      ) : (
        React.createElement(fallback)
      )}
    </span>
  );
};

export default BrandMark;
