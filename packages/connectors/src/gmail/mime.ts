// Just enough MIME to read a message and to write drafts and forwards. Messages are handled as
// "binary" strings (one char per byte, latin1) so attachment bodies can be copied byte for byte.
import { randomBytes } from "node:crypto";

import type { Mailbox } from "./recipients.js";

export interface MimeHeader {
  name: string;
  value: string;
}

export interface MimePart {
  headers: MimeHeader[];
  // Lowercase "type/subtype"; text/plain when the part has no Content-Type.
  contentType: string;
  params: Record<string, string>;
  // The part's body as it appears in the message (still transfer-encoded).
  body: string;
  children: MimePart[];
}

export interface ParsedAttachment {
  filename: string;
  mimeType: string;
  size: number;
  part: MimePart;
}

export interface ParsedEmail {
  headers: MimeHeader[];
  subject: string;
  from: string;
  to: string;
  cc: string;
  bcc: string;
  date: string;
  text?: string;
  html?: string;
  attachments: ParsedAttachment[];
}

// ---- Parsing ----------------------------------------------------------------------------------

function splitHeaderBlock(raw: string): { head: string; body: string } {
  const match = /\r?\n\r?\n/.exec(raw);
  if (!match) {
    return { head: raw, body: "" };
  }
  return { head: raw.slice(0, match.index), body: raw.slice(match.index + match[0].length) };
}

function parseHeaders(head: string): MimeHeader[] {
  const headers: MimeHeader[] = [];
  for (const line of head.split(/\r?\n/)) {
    if (/^[ \t]/.test(line) && headers.length > 0) {
      headers[headers.length - 1].value += ` ${line.trim()}`;
      continue;
    }
    const colon = line.indexOf(":");
    if (colon > 0) {
      headers.push({ name: line.slice(0, colon).trim(), value: line.slice(colon + 1).trim() });
    }
  }
  return headers;
}

export function headerValue(headers: readonly MimeHeader[], name: string): string | undefined {
  const lower = name.toLowerCase();
  return headers.find((h) => h.name.toLowerCase() === lower)?.value;
}

function decodePercent(text: string, charset: string): string {
  const bytes = Buffer.from(
    text.replace(/%([0-9A-Fa-f]{2})/g, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16))),
    "latin1",
  );
  return decodeCharset(bytes, charset);
}

// "type/subtype; a=1; b="two"; c*=utf-8''%E2%9C%93" -> value plus params (RFC 2045 and RFC 2231).
export function parseStructuredHeader(value: string): { value: string; params: Record<string, string> } {
  const segments: string[] = [];
  let current = "";
  let inQuote = false;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (inQuote && ch === "\\") {
      current += value[i + 1] ?? "";
      i++;
      continue;
    }
    if (ch === '"') {
      inQuote = !inQuote;
      continue;
    }
    if (ch === ";" && !inQuote) {
      segments.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  segments.push(current);

  const params: Record<string, string> = {};
  const continued: Record<string, { index: number; text: string; encoded: boolean }[]> = {};
  for (const segment of segments.slice(1)) {
    const eq = segment.indexOf("=");
    if (eq === -1) continue;
    const key = segment.slice(0, eq).trim().toLowerCase();
    const text = segment.slice(eq + 1).trim();
    const split = /^([^*]+)\*(\d+)(\*?)$/.exec(key);
    if (split) {
      (continued[split[1]] ??= []).push({ index: Number(split[2]), text, encoded: split[3] === "*" });
    } else if (key.endsWith("*")) {
      const [charset, , encoded = ""] = text.split("'");
      params[key.slice(0, -1)] = decodePercent(encoded, charset);
    } else {
      params[key] = text;
    }
  }
  for (const [key, pieces] of Object.entries(continued)) {
    pieces.sort((a, b) => a.index - b.index);
    let charset = "utf-8";
    let joined = "";
    for (const piece of pieces) {
      let text = piece.text;
      if (piece.encoded && piece.index === 0) {
        const [cs, , rest = ""] = text.split("'");
        charset = cs || charset;
        text = rest;
      }
      joined += piece.encoded ? decodePercent(text, charset) : text;
    }
    params[key] ??= joined;
  }
  return { value: segments[0].trim().toLowerCase(), params };
}

function parsePart(raw: string, depth: number): MimePart {
  const { head, body } = splitHeaderBlock(raw);
  const headers = parseHeaders(head);
  const { value, params } = parseStructuredHeader(headerValue(headers, "content-type") ?? "text/plain");
  const contentType = value.includes("/") ? value : "text/plain";
  const part: MimePart = { headers, contentType, params, body, children: [] };

  if (contentType.startsWith("multipart/") && params.boundary && depth < 20) {
    part.children = splitMultipart(body, params.boundary).map((child) => parsePart(child, depth + 1));
  }
  return part;
}

function splitMultipart(body: string, boundary: string): string[] {
  const delimiter = `--${boundary}`;
  const parts: string[] = [];
  let current: string[] | null = null;
  for (const line of body.split(/\r?\n/)) {
    const trimmed = line.trimEnd();
    if (trimmed === `${delimiter}--`) {
      if (current) parts.push(current.join("\r\n"));
      return parts;
    }
    if (trimmed === delimiter) {
      if (current) parts.push(current.join("\r\n"));
      current = [];
      continue;
    }
    current?.push(line);
  }
  if (current) parts.push(current.join("\r\n"));
  return parts;
}

export function decodeCharset(bytes: Buffer, charset: string | undefined): string {
  const label = (charset ?? "utf-8").trim().toLowerCase();
  try {
    return new TextDecoder(label).decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

function decodeQuotedPrintable(text: string): Buffer {
  const binary = text
    .replace(/=\r?\n/g, "")
    .replace(/=([0-9A-Fa-f]{2})/g, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16)));
  return Buffer.from(binary, "latin1");
}

// The part's body with its Content-Transfer-Encoding undone.
export function decodeBody(part: MimePart): Buffer {
  const encoding = (headerValue(part.headers, "content-transfer-encoding") ?? "7bit").trim().toLowerCase();
  if (encoding === "base64") {
    return Buffer.from(part.body.replace(/[^A-Za-z0-9+/=]/g, ""), "base64");
  }
  if (encoding === "quoted-printable") {
    return decodeQuotedPrintable(part.body);
  }
  return Buffer.from(part.body, "latin1");
}

// RFC 2047 encoded words ("=?UTF-8?B?...?=") in a header value. Whitespace between two encoded
// words is dropped, as the RFC requires.
export function decodeHeaderWords(value: string): string {
  const word = /=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g;
  return value
    .replace(/(=\?[^?]+\?[BbQq]\?[^?]*\?=)\s+(?==\?)/g, "$1")
    .replace(word, (_m, charset: string, enc: string, text: string) => {
      const bytes =
        enc.toUpperCase() === "B"
          ? Buffer.from(text, "base64")
          : Buffer.from(
              text
                .replace(/_/g, " ")
                .replace(/=([0-9A-Fa-f]{2})/g, (_n, hex: string) => String.fromCharCode(parseInt(hex, 16))),
              "latin1",
            );
      return decodeCharset(bytes, charset.split("*")[0]);
    });
}

function partFilename(part: MimePart): string | undefined {
  const disposition = headerValue(part.headers, "content-disposition");
  const fromDisposition = disposition ? parseStructuredHeader(disposition).params.filename : undefined;
  const name = fromDisposition ?? part.params.name;
  return name ? decodeHeaderWords(name) : undefined;
}

function isAttachment(part: MimePart): boolean {
  const disposition = headerValue(part.headers, "content-disposition");
  if (disposition && parseStructuredHeader(disposition).value === "attachment") {
    return true;
  }
  if (partFilename(part) !== undefined) {
    return true;
  }
  return part.contentType !== "text/plain" && part.contentType !== "text/html";
}

export function parseEmail(raw: string): ParsedEmail {
  const root = parsePart(raw, 0);
  const email: ParsedEmail = {
    headers: root.headers,
    subject: decodeHeaderWords(headerValue(root.headers, "subject") ?? ""),
    from: decodeHeaderWords(headerValue(root.headers, "from") ?? ""),
    to: decodeHeaderWords(headerValue(root.headers, "to") ?? ""),
    cc: decodeHeaderWords(headerValue(root.headers, "cc") ?? ""),
    bcc: decodeHeaderWords(headerValue(root.headers, "bcc") ?? ""),
    date: headerValue(root.headers, "date") ?? "",
    attachments: [],
  };

  const visit = (part: MimePart): void => {
    if (part.contentType.startsWith("multipart/")) {
      part.children.forEach(visit);
      return;
    }
    if (isAttachment(part)) {
      const fallback = part.contentType === "message/rfc822" ? "forwarded-message.eml" : "attachment";
      email.attachments.push({
        filename: partFilename(part) ?? fallback,
        mimeType: part.contentType,
        size: decodeBody(part).length,
        part,
      });
      return;
    }
    const text = decodeCharset(decodeBody(part), part.params.charset);
    if (part.contentType === "text/plain") email.text ??= text;
    else email.html ??= text;
  };
  visit(root);
  return email;
}

// A readable fallback when a message only has an HTML body.
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|li|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// ---- Building ---------------------------------------------------------------------------------

// An attachment ready to be written: its MIME headers and its already-encoded body.
export interface EncodedAttachment {
  headers: MimeHeader[];
  body: string;
}

export interface BuildEmailInput {
  from?: Mailbox;
  to: readonly Mailbox[];
  cc?: readonly Mailbox[];
  bcc?: readonly Mailbox[];
  subject: string;
  text: string;
  html?: string;
  attachments?: readonly EncodedAttachment[];
  date?: Date;
  messageId?: string;
}

const HEADER_BREAKS = /[\r\n\0]/g;

// A header value, as one RFC 2047 word per chunk when it is not plain ASCII.
export function encodeHeaderText(value: string): string {
  const clean = value.replace(HEADER_BREAKS, " ");
  if (/^[\x20-\x7e]*$/.test(clean)) {
    return clean;
  }
  const words: string[] = [];
  let chunk = "";
  for (const char of clean) {
    if (Buffer.byteLength(chunk + char, "utf8") > 45) {
      words.push(chunk);
      chunk = "";
    }
    chunk += char;
  }
  if (chunk) words.push(chunk);
  return words.map((w) => `=?UTF-8?B?${Buffer.from(w, "utf8").toString("base64")}?=`).join("\r\n ");
}

export function formatMailbox(mailbox: Mailbox): string {
  if (!mailbox.name) {
    return mailbox.address;
  }
  const name = mailbox.name.replace(HEADER_BREAKS, " ");
  const display = /^[\x20-\x7e]*$/.test(name) ? `"${name.replace(/(["\\])/g, "\\$1")}"` : encodeHeaderText(name);
  return `${display} <${mailbox.address}>`;
}

function base64Lines(bytes: Buffer): string {
  return (bytes.toString("base64").match(/.{1,76}/g) ?? []).join("\r\n");
}

function newBoundary(): string {
  return `gatepoint_${randomBytes(12).toString("hex")}`;
}

function quoteParam(value: string): string {
  return `"${value.replace(HEADER_BREAKS, " ").replace(/(["\\])/g, "\\$1")}"`;
}

// A new attachment from its bytes. Non-ASCII filenames use RFC 2231.
export function encodeAttachment(filename: string, mimeType: string, content: Buffer): EncodedAttachment {
  const ascii = /^[\x20-\x7e]*$/.test(filename);
  const nameParam = ascii ? `name=${quoteParam(filename)}` : `name*=UTF-8''${encodeURIComponent(filename)}`;
  const filenameParam = ascii ? `filename=${quoteParam(filename)}` : `filename*=UTF-8''${encodeURIComponent(filename)}`;
  return {
    headers: [
      { name: "Content-Type", value: `${mimeType}; ${nameParam}` },
      { name: "Content-Disposition", value: `attachment; ${filenameParam}` },
      { name: "Content-Transfer-Encoding", value: "base64" },
    ],
    body: base64Lines(content),
  };
}

const COPIED_PART_HEADERS = [
  "content-type",
  "content-disposition",
  "content-transfer-encoding",
  "content-id",
  "content-description",
];

// An attachment of an existing message, re-emitted with its original headers and encoded body.
export function copyAttachment(part: MimePart): EncodedAttachment {
  return {
    headers: part.headers.filter((h) => COPIED_PART_HEADERS.includes(h.name.toLowerCase())),
    body: part.body,
  };
}

function textPart(contentType: string, text: string): EncodedAttachment {
  return {
    headers: [
      { name: "Content-Type", value: `${contentType}; charset="UTF-8"` },
      { name: "Content-Transfer-Encoding", value: "base64" },
    ],
    body: base64Lines(Buffer.from(text, "utf8")),
  };
}

function multipart(subtype: string, parts: EncodedAttachment[]): EncodedAttachment {
  const boundary = newBoundary();
  const lines: string[] = [];
  for (const part of parts) {
    lines.push(`--${boundary}`, ...part.headers.map((h) => `${h.name}: ${h.value}`), "", part.body);
  }
  lines.push(`--${boundary}--`, "");
  return {
    headers: [{ name: "Content-Type", value: `multipart/${subtype}; boundary="${boundary}"` }],
    body: lines.join("\r\n"),
  };
}

// Builds an RFC 822 message as a binary string (encode with Buffer.from(raw, "latin1")).
export function buildEmail(input: BuildEmailInput): string {
  let content = input.html
    ? multipart("alternative", [textPart("text/plain", input.text), textPart("text/html", input.html)])
    : textPart("text/plain", input.text);
  if (input.attachments && input.attachments.length > 0) {
    content = multipart("mixed", [content, ...input.attachments]);
  }

  const headers: MimeHeader[] = [];
  if (input.from) headers.push({ name: "From", value: formatMailbox(input.from) });
  const addressHeader = (name: string, list: readonly Mailbox[] | undefined) => {
    if (list && list.length > 0) headers.push({ name, value: list.map(formatMailbox).join(", ") });
  };
  addressHeader("To", input.to);
  addressHeader("Cc", input.cc);
  // Gmail removes Bcc before delivery; it has to be in the raw message for the API to send to it.
  addressHeader("Bcc", input.bcc);
  headers.push({ name: "Subject", value: encodeHeaderText(input.subject) });
  if (input.date) headers.push({ name: "Date", value: input.date.toUTCString().replace("GMT", "+0000") });
  if (input.messageId) headers.push({ name: "Message-ID", value: `<${input.messageId.replace(/[<>\s]/g, "")}>` });
  headers.push({ name: "MIME-Version", value: "1.0" }, ...content.headers);

  return [...headers.map((h) => `${h.name}: ${h.value}`), "", content.body].join("\r\n");
}
