// What the agent writes into Notion: blocks of plain text in which `[label](https://...)` and bare
// http(s) URLs become links. The same parse produces both what is sent to Notion and the link facts, so
// a rule on "external links" sees exactly the links that would be written.
import { z } from "zod";

import {
  NOTION_CODE_LANGUAGES,
  NOTION_WRITABLE_BLOCK_TYPES,
  type NotionBlockInput,
  type NotionRichText,
} from "./client.js";

// Per block. Notion caps a text object at 2,000 characters; longer text is split across several.
export const MAX_BLOCK_TEXT_LENGTH = 6_000;
// Notion's limit on children in one request.
export const MAX_BLOCKS_PER_WRITE = 100;
// Notion's limit on a link URL.
const MAX_URL_LENGTH = 2_000;

export const blockArgSchema = z
  .object({
    type: z.enum(NOTION_WRITABLE_BLOCK_TYPES).default("paragraph"),
    text: z
      .string()
      .max(MAX_BLOCK_TEXT_LENGTH)
      .default("")
      .describe("Plain text. [label](https://...) and bare https:// URLs become links. Ignored for a divider."),
    checked: z.boolean().optional().describe("to_do only"),
    language: z.enum(NOTION_CODE_LANGUAGES).optional().describe('code only; defaults to "plain text"'),
  })
  .strict();
export type BlockArg = z.output<typeof blockArgSchema>;

// [label](url), or a bare http(s) URL. A bare URL stops at whitespace and brackets; trailing punctuation
// is left as text.
const LINK_PATTERN = /\[([^\]\n]*)\]\(\s*(https?:\/\/[^\s)]+)\s*\)|(https?:\/\/[^\s<>()[\]"'`]+)/gi;
const TRAILING_PUNCTUATION = /[.,;:!?]+$/;

// The URL as Notion will store it, or null when it does not parse as an http(s) URL with a host (then the
// text stays plain).
function cleanUrl(raw: string): string | null {
  if (raw.length > MAX_URL_LENGTH) return null;
  try {
    const url = new URL(raw);
    if ((url.protocol !== "http:" && url.protocol !== "https:") || url.hostname === "") return null;
    return url.href;
  } catch {
    return null;
  }
}

// Text runs with links, in order. Text with no links is one plain run; empty text is no runs.
export function parseInlineLinks(text: string): NotionRichText[] {
  const runs: NotionRichText[] = [];
  const pushText = (value: string) => {
    if (value === "") return;
    const last = runs[runs.length - 1];
    if (last && last.url === undefined) last.text += value;
    else runs.push({ text: value });
  };
  let index = 0;
  for (const match of text.matchAll(LINK_PATTERN)) {
    const start = match.index ?? 0;
    pushText(text.slice(index, start));
    if (match[2] !== undefined) {
      const url = cleanUrl(match[2]);
      const label = match[1] === "" ? match[2] : match[1];
      if (url) runs.push({ text: label, url });
      else pushText(match[0]);
    } else {
      const bare = match[3];
      const trailing = TRAILING_PUNCTUATION.exec(bare)?.[0] ?? "";
      const core = bare.slice(0, bare.length - trailing.length);
      const url = cleanUrl(core);
      if (url) runs.push({ text: core, url });
      else pushText(core);
      pushText(trailing);
    }
    index = start + match[0].length;
  }
  pushText(text.slice(index));
  return runs;
}

export function toBlockInput(block: BlockArg): NotionBlockInput {
  if (block.type === "divider") return { type: "divider", richText: [] };
  return {
    type: block.type,
    richText: parseInlineLinks(block.text),
    ...(block.type === "to_do" ? { checked: block.checked ?? false } : {}),
    ...(block.type === "code" ? { language: block.language ?? "plain text" } : {}),
  };
}

// Every link URL in the runs.
export function linkUrls(runs: readonly NotionRichText[]): string[] {
  return runs.flatMap((run) => (run.url ? [run.url] : []));
}

// The host of a link, lowercased (URL applies IDNA), with a trailing dot dropped.
export function linkHost(url: string): string {
  return new URL(url).hostname.toLowerCase().replace(/\.$/, "");
}

function withinDomain(host: string, domain: string): boolean {
  const d = domain.toLowerCase().replace(/^@/, "").replace(/\.$/, "");
  return d !== "" && (host === d || host.endsWith(`.${d}`));
}

// Links into Notion's own app are not external. notion.site is: anyone can publish a page there
// (attacker.notion.site), so a link to it can carry data out like any other site.
const NOTION_DOMAINS = ["notion.so"];

export function isExternalHost(host: string, tenantVerifiedDomains: readonly string[]): boolean {
  return ![...NOTION_DOMAINS, ...tenantVerifiedDomains].some((domain) => withinDomain(host, domain));
}

// contains_external_links and link_domains for everything an action writes.
export function linkFacts(
  runs: readonly NotionRichText[],
  tenantVerifiedDomains: readonly string[],
): { contains_external_links: boolean; link_domains: string[] } {
  const hosts = [...new Set(linkUrls(runs).map(linkHost))].sort();
  return {
    contains_external_links: hosts.some((host) => isExternalHost(host, tenantVerifiedDomains)),
    link_domains: hosts,
  };
}
