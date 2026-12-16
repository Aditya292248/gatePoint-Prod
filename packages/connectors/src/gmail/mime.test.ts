// Building messages: nothing an agent writes into a subject, a display name or a body may become a
// header of its own (a smuggled Bcc would reach someone the recipient facts never saw), and what is
// written must read back the same.
import { describe, expect, it } from "vitest";

import { buildEmail, decodeHeaderWords, encodeAttachment, headerValue, htmlToText, parseEmail } from "./mime.js";
import type { Mailbox } from "./recipients.js";

const DAN: Mailbox = { address: "dan@acme.com", domain: "acme.com" };

function headerLines(raw: string): string[] {
  return raw.slice(0, raw.indexOf("\r\n\r\n")).split("\r\n");
}

function headerNames(raw: string): string[] {
  return headerLines(raw)
    .filter((line) => !/^[ \t]/.test(line))
    .map((line) => line.slice(0, line.indexOf(":")).toLowerCase());
}

describe("header injection", () => {
  it.each([
    ["CRLF", "Hi\r\nBcc: x@evil.io"],
    ["a lone LF", "Hi\nBcc: x@evil.io"],
    ["a lone CR", "Hi\rBcc: x@evil.io"],
    ["a NUL", "Hi\0Bcc: x@evil.io"],
  ])("a %s in the subject stays inside the Subject header", (_label, subject) => {
    const raw = buildEmail({ to: [DAN], subject, text: "t" });
    expect(headerNames(raw)).not.toContain("bcc");
    const email = parseEmail(raw);
    expect(email.bcc).toBe("");
    expect(email.subject).toMatch(/^Hi +Bcc: x@evil\.io$/);
  });

  it("a line break in a display name stays inside the To header", () => {
    const raw = buildEmail({ to: [{ ...DAN, name: "Dan\r\nBcc: x@evil.io" }], subject: "s", text: "t" });
    expect(headerNames(raw)).not.toContain("bcc");
    expect(parseEmail(raw).to).toMatch(/^"Dan +Bcc: x@evil\.io" <dan@acme\.com>$/);
  });

  it("Unicode line separators in a subject are encoded, never written raw", () => {
    const raw = buildEmail({ to: [DAN], subject: "Hi Bcc: x@evil.io\u0085", text: "t" });
    expect(raw).not.toContain(" ");
    expect(raw).not.toContain("\u0085");
    expect(parseEmail(raw).subject).toBe("Hi Bcc: x@evil.io\u0085");
  });

  it("a body with header-like lines and a blank line stays in the body", () => {
    const text = "line\r\n\r\nBcc: x@evil.io\r\n--gatepoint_boundary--\r\n";
    const raw = buildEmail({ to: [DAN], subject: "s", text, html: `<p>${text}</p>` });
    expect(headerNames(raw)).not.toContain("bcc");
    const email = parseEmail(raw);
    expect(email.text).toBe(text);
    expect(email.html).toBe(`<p>${text}</p>`);
  });

  it("strips brackets and whitespace from a Message-ID", () => {
    const raw = buildEmail({ to: [DAN], subject: "s", text: "t", messageId: "<a b>\r\nBcc: x@evil.io" });
    expect(headerValue(parseEmail(raw).headers, "message-id")).toBe("<abBcc:x@evil.io>");
    expect(headerNames(raw)).not.toContain("bcc");
  });
});

describe("encoding", () => {
  it("encodes a long non-ASCII subject as RFC 2047 words that split no character", () => {
    const subject = "Rechnung für Q4 – 请查收附件 🧾 ".repeat(6).trim();
    const raw = buildEmail({ to: [DAN], subject, text: "t" });
    const lines = headerLines(raw);
    const start = lines.findIndex((line) => line.startsWith("Subject: "));
    let end = start + 1;
    while (lines[end]?.startsWith(" ")) end++;
    const words = lines.slice(start, end).map((line) => line.replace(/^(Subject:)? /, ""));
    expect(words.length).toBeGreaterThan(1);
    for (const word of words) {
      // RFC 2047: one encoded word is at most 75 characters.
      expect(word).toMatch(/^=\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=$/);
      expect(word.length).toBeLessThanOrEqual(75);
      // Each word decodes on its own: no character is split across two words.
      expect(decodeHeaderWords(word)).not.toContain("\uFFFD");
    }
    expect(parseEmail(raw).subject).toBe(subject);
  });

  it("keeps a plain ASCII subject as it is", () => {
    const raw = buildEmail({ to: [DAN], subject: "Q4 =?UTF-8?B?not-a-word?= numbers", text: "t" });
    expect(headerValue(parseEmail(raw).headers, "subject")).toBe("Q4 =?UTF-8?B?not-a-word?= numbers");
  });

  it("quotes an ASCII display name with quotes and backslashes, and reads it back", () => {
    const raw = buildEmail({ to: [{ ...DAN, name: 'Okafor, "DO" \\ Ops' }], subject: "s", text: "t" });
    expect(parseEmail(raw).to).toBe('"Okafor, \\"DO\\" \\\\ Ops" <dan@acme.com>');
  });

  it("encodes a non-ASCII display name with a comma as one word", () => {
    const raw = buildEmail({ to: [{ ...DAN, name: "Müller, Jörg" }], subject: "s", text: "t" });
    expect(headerValue(parseEmail(raw).headers, "to")).toMatch(/^=\?UTF-8\?B\?[^,]+\?= <dan@acme\.com>$/);
    expect(parseEmail(raw).to).toBe("Müller, Jörg <dan@acme.com>");
  });

  it("an HTML body goes out as multipart/alternative with the text part first", () => {
    const raw = buildEmail({ to: [DAN], subject: "s", text: "Grüße", html: "<p>Grüße &amp; <b>Dank</b></p>" });
    const email = parseEmail(raw);
    expect(headerValue(email.headers, "content-type")).toMatch(/^multipart\/alternative; boundary="gatepoint_/);
    expect(email.text).toBe("Grüße");
    expect(email.html).toBe("<p>Grüße &amp; <b>Dank</b></p>");
    expect(email.attachments).toEqual([]);
  });

  it("writes a non-ASCII or quoted attachment name so it reads back exactly", () => {
    for (const filename of ['Rechnung "März" 2026.pdf', "请查收.pdf", "a;b=c.pdf"]) {
      const raw = buildEmail({
        to: [DAN],
        subject: "s",
        text: "t",
        attachments: [encodeAttachment(filename, "application/pdf", Buffer.from("%PDF"))],
      });
      expect(parseEmail(raw).attachments.map((a) => a.filename)).toEqual([filename]);
    }
  });
});

describe("reading", () => {
  it("decodes lowercase and Q-encoded words, and falls back to UTF-8 for an unknown charset", () => {
    expect(decodeHeaderWords("=?utf-8?b?SsO2cmc=?=")).toBe("Jörg");
    expect(decodeHeaderWords("=?ISO-8859-1?Q?J=F6rg_M?=")).toBe("Jörg M");
    expect(decodeHeaderWords("=?x-unknown?B?SsO2cmc=?=")).toBe("Jörg");
  });

  it("htmlToText unescapes once, so escaped markup stays text", () => {
    expect(htmlToText("<p>&amp;lt;script&amp;gt; &lt;b&gt;</p><style>p{}</style>")).toBe("&lt;script&gt; <b>");
  });
});
