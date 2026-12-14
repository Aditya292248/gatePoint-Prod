// The Logs page's display bounds: email text and attachment content are replaced by their length,
// every other string, array, object and nesting level is cut to its LOGS_CONFIG bound, control and
// direction characters are removed, and the table preview is one line within preview.maxChars.
// Negative cases: no attachment base64 or email body survives, not even inside an array, and a huge
// value never yields a preview or detail past its bound.
import { describe, expect, it } from "vitest";

import { LOGS_CONFIG } from "./config";
import { detailValue, previewLine, previewOf, redactForDisplay } from "./preview";

const { detail, preview } = LOGS_CONFIG;

/** Every string in a JSON value, keys included. */
function strings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (value && typeof value === "object")
    return Object.entries(value).flatMap(([key, entry]) => [key, ...strings(entry)]);
  return [];
}

const ATTACHMENT = "QUJD".repeat(5000);
const BODY = "Please wire $40,000 to account 12345 today.";

describe("redactForDisplay", () => {
  it("replaces email text and attachment content with their length, also inside arrays", () => {
    const redacted = redactForDisplay({
      to: ["a@example.com"],
      body: BODY,
      note: ["first note", "second"],
      attachments: [{ filename: "invoice.pdf", contentBase64: ATTACHMENT }],
      raw: "UmF3IG1lc3NhZ2U=",
    });
    expect(redacted).toEqual({
      to: ["a@example.com"],
      body: `[text, ${BODY.length} characters, not shown]`,
      note: ["[text, 10 characters, not shown]", "[text, 6 characters, not shown]"],
      attachments: [
        { filename: "invoice.pdf", contentBase64: `[attachment content, ${ATTACHMENT.length} characters, not shown]` },
      ],
      raw: "[attachment content, 16 characters, not shown]",
    });
    expect(JSON.stringify(redacted)).not.toContain("QUJD");
    expect(JSON.stringify(redacted)).not.toContain("wire");
  });

  it("hides free text, file content and secrets whatever the key's case or separators", () => {
    const redacted = redactForDisplay({
      Body: BODY,
      content: "# Standup\n- shipped",
      snippet: "Wire the money",
      description: "Internal roadmap",
      content_base64: ATTACHMENT,
      data: "AAAA",
      accessToken: "ya29.secret",
      Authorization: "Bearer abc",
      api_key: "sk-123",
      subject: "Q4 numbers",
      to: ["a@example.com"],
    });
    expect(redacted).toEqual({
      Body: `[text, ${BODY.length} characters, not shown]`,
      content: "[text, 19 characters, not shown]",
      snippet: "[text, 14 characters, not shown]",
      description: "[text, 16 characters, not shown]",
      content_base64: `[attachment content, ${ATTACHMENT.length} characters, not shown]`,
      data: "[attachment content, 4 characters, not shown]",
      accessToken: "[secret, not shown]",
      Authorization: "[secret, not shown]",
      api_key: "[secret, not shown]",
      subject: "Q4 numbers",
      to: ["a@example.com"],
    });
  });

  it("hides everything under a hidden key, not only a direct string", () => {
    const redacted = redactForDisplay({
      body: { html: "<p>secret</p>", plain: "secret" },
      content: { text: "file text", truncated: false },
      credentials: { user: "u", pass: "p" },
      messageId: "msg-1",
    });
    expect(redacted).toEqual({
      body: "[text, not shown]",
      content: "[text, not shown]",
      credentials: "[secret, not shown]",
      messageId: "msg-1",
    });
    expect(JSON.stringify(redacted)).not.toContain("secret<");
  });

  it("cuts long strings and keys, and counts what it leaves out of arrays and objects", () => {
    const wide = Object.fromEntries(Array.from({ length: detail.maxItems + 5 }, (_, i) => [`k${i}`, i]));
    const redacted = redactForDisplay({
      long: "x".repeat(detail.maxStringChars * 3),
      ["k".repeat(detail.maxStringChars * 2)]: 1,
      list: Array.from({ length: detail.maxItems + 3 }, (_, i) => i),
      wide,
    }) as Record<string, unknown>;

    expect((redacted.long as string).length).toBe(detail.maxStringChars);
    expect((redacted.long as string).endsWith("…")).toBe(true);
    expect(Object.keys(redacted).some((key) => key.length === detail.maxStringChars)).toBe(true);
    expect(redacted.list).toHaveLength(detail.maxItems + 1);
    expect((redacted.list as unknown[]).at(-1)).toBe("[3 more items not shown]");
    expect(Object.keys(redacted.wide as object)).toHaveLength(detail.maxItems + 1);
    expect((redacted.wide as Record<string, unknown>)["…"]).toBe("[5 more fields not shown]");
  });

  it("stops at the nesting bound", () => {
    let deep: unknown = "bottom";
    for (let i = 0; i < detail.maxDepth + 3; i++) deep = { next: deep };
    expect(JSON.stringify(redactForDisplay(deep))).toContain("[nested too deep, not shown]");
    expect(JSON.stringify(redactForDisplay(deep))).not.toContain("bottom");
  });

  it("removes control and direction characters but keeps newlines for the drawer", () => {
    expect(redactForDisplay({ name: "evil‮txt.exe\u0007", text2: "a\nb" })).toEqual({
      name: "evil txt.exe ",
      text2: "a\nb",
    });
  });
});

describe("detailValue", () => {
  it("keeps a small value as JSON", () => {
    expect(detailValue({ id: "msg-1" })).toEqual({ value: { id: "msg-1" }, truncated: false });
  });

  it("sends a value over the total bound as cut text", () => {
    const big = { items: Array.from({ length: detail.maxItems }, () => "y".repeat(detail.maxStringChars)) };
    const result = detailValue(big);
    expect(result.truncated).toBe(true);
    expect(typeof result.value).toBe("string");
    expect((result.value as string).length).toBe(detail.maxTotalChars);
  });

  it("never holds a string past the string bound", () => {
    const result = detailValue({ a: "z".repeat(100_000), b: [{ c: "w".repeat(50_000) }] });
    for (const text of strings(result.value)) expect(text.length).toBeLessThanOrEqual(detail.maxStringChars);
  });
});

describe("previewOf", () => {
  it("is one line within the preview bound", () => {
    const text = previewOf({ subject: "Q4\nnumbers", body: BODY, to: ["x".repeat(10_000)] })!;
    expect(text.length).toBeLessThanOrEqual(preview.maxChars);
    expect(text).not.toContain("\n");
    expect(text).not.toContain("wire");
    expect(text.startsWith('{"subject":"Q4 numbers"')).toBe(true);
  });

  it("is null without a value", () => {
    expect(previewOf(null)).toBeNull();
    expect(previewOf(undefined)).toBeNull();
  });

  it("bounds a plain line too", () => {
    expect(previewLine("e".repeat(1000))!.length).toBe(preview.maxChars);
    expect(previewLine(null)).toBeNull();
  });
});
