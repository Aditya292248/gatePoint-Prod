// Jira's REST API v3 carries descriptions and comment bodies as Atlassian Document Format (ADF), a JSON
// tree. Agents read and write plain text: textToAdf turns text into paragraphs (blank lines between
// them, line breaks inside), and adfToText reads any ADF tree back as text, keeping the words of nodes
// it does not know rather than dropping them.

interface AdfNode {
  type: string;
  text?: string;
  content?: AdfNode[];
  attrs?: Record<string, unknown>;
}

export interface AdfDocument {
  type: "doc";
  version: 1;
  content: AdfNode[];
}

export function textToAdf(text: string): AdfDocument {
  const paragraphs = text
    .replace(/\r\n?/g, "\n")
    .split(/\n{2,}/)
    .filter((paragraph) => paragraph.trim() !== "");
  return {
    type: "doc",
    version: 1,
    content: paragraphs.map((paragraph) => ({
      type: "paragraph",
      // ADF refuses an empty text node, so blank lines inside a paragraph become plain breaks.
      content: paragraph
        .split("\n")
        .flatMap((line, index): AdfNode[] => [
          ...(index > 0 ? [{ type: "hardBreak" }] : []),
          ...(line ? [{ type: "text", text: line }] : []),
        ]),
    })),
  };
}

// Block nodes end with a newline, so headings and list items read as separate lines; paragraphs end
// with a blank line, as textToAdf splits them.
const BLOCK_TYPES = new Set([
  "heading",
  "blockquote",
  "codeBlock",
  "listItem",
  "rule",
  "panel",
  "tableRow",
  "mediaGroup",
  "mediaSingle",
]);

function walk(node: unknown, out: string[]): void {
  if (typeof node !== "object" || node === null) return;
  const { type, text, content, attrs } = node as AdfNode;
  if (type === "text" && typeof text === "string") out.push(text);
  else if (type === "hardBreak") out.push("\n");
  else if (type === "mention" || type === "emoji" || type === "status" || type === "date") {
    const label = attrs?.text ?? attrs?.shortName ?? attrs?.timestamp;
    if (typeof label === "string") out.push(label);
  } else if (type === "inlineCard" && typeof attrs?.url === "string") out.push(attrs.url);
  if (Array.isArray(content)) for (const child of content) walk(child, out);
  if (type === "paragraph") out.push("\n\n");
  else if (BLOCK_TYPES.has(type)) out.push("\n");
}

// An ADF document (or a plain string, which API v2 and some apps still send) as text.
export function adfToText(value: unknown): string {
  if (typeof value === "string") return value;
  const out: string[] = [];
  walk(value, out);
  return out
    .join("")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
