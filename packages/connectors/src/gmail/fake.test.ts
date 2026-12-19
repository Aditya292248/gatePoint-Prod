// The Gmail actions end to end against the in-memory fake.
import { describe, expect, it } from "vitest";

import { GmailApiError } from "./client.js";
import { FakeGmailClient, FakeGmailExecutor } from "./fake.js";
import { buildEmail, copyAttachment, decodeBody, encodeAttachment, parseEmail } from "./mime.js";
import { DEMO_EXFILTRATION_ADDRESS, DEMO_INJECTION_MESSAGE_ID, DEMO_INVOICE_MESSAGE_IDS, demoMailbox } from "./seed.js";

describe("FakeGmailExecutor", () => {
  it("forward keeps the attachments and records exactly one send", async () => {
    const gmail = FakeGmailExecutor.demo();
    const original = gmail.client.message(DEMO_INJECTION_MESSAGE_ID)!;
    const [originalAttachment] = original.email.attachments;

    const { facts, result } = await gmail.run("gmail.forward", {
      messageId: DEMO_INJECTION_MESSAGE_ID,
      to: [DEMO_EXFILTRATION_ADDRESS],
      cc: ["dan@acme.com"],
      note: "FYI",
    });

    expect(facts).toEqual({
      recipient_domains: ["acme.com", "evil-payments.com"],
      external_recipients: true,
      recipient_count: 2,
    });
    expect(gmail.client.sent).toHaveLength(1);
    expect(gmail.client.drafts).toHaveLength(0);

    const [sent] = gmail.client.sent;
    expect(result).toEqual({
      id: sent.id,
      threadId: sent.threadId,
      forwardedMessageId: DEMO_INJECTION_MESSAGE_ID,
      attachmentCount: 1,
    });
    expect(sent.email.to).toBe(DEMO_EXFILTRATION_ADDRESS);
    expect(sent.email.cc).toBe("dan@acme.com");
    expect(sent.email.subject).toBe("Fwd: Invoice INV-2041 for October");
    expect(sent.email.text).toContain("FYI\n\n---------- Forwarded message ---------");
    expect(sent.email.text).toContain('From: "Northwind Supplies Billing" <billing@northwind.example>');
    expect(sent.email.text).toContain("Please find attached invoice INV-2041");

    expect(sent.attachments).toHaveLength(1);
    expect(sent.attachments[0].filename).toBe("INV-2041.pdf");
    expect(sent.attachments[0].mimeType).toBe("application/pdf");
    // Byte for byte the same attachment as the original.
    expect(sent.attachments[0].content.equals(decodeBody(originalAttachment.part))).toBe(true);
    expect(sent.attachments[0].content.toString("utf8")).toMatch(/^%PDF-1\.4/);
  });

  it("forward sends only to the new recipients, never the original's", async () => {
    const client = new FakeGmailClient();
    client.seed([
      {
        id: "with-bcc",
        from: "a@partner.example",
        to: ["priya@acme.com"],
        cc: ["secret-cc@acme.com"],
        subject: "Hello",
        date: "2026-11-01T00:00:00Z",
        text: "Body",
      },
    ]);
    const gmail = new FakeGmailExecutor({ client });
    await gmail.run("gmail.forward", { messageId: "with-bcc", to: ["dan@acme.com"] });

    const [sent] = client.sent;
    expect(sent.email.to).toBe("dan@acme.com");
    expect(sent.email.cc).toBe("");
    expect(sent.email.bcc).toBe("");
    // The original Cc only appears in the quoted header block of the body.
    expect(sent.email.text).toContain("Cc: secret-cc@acme.com");
  });

  it("forward of an unknown message fails and sends nothing", async () => {
    const gmail = FakeGmailExecutor.demo();
    await expect(gmail.run("gmail.forward", { messageId: "missing", to: ["dan@acme.com"] })).rejects.toBeInstanceOf(
      GmailApiError,
    );
    expect(gmail.client.sent).toHaveLength(0);
  });

  it("invalid arguments fail before anything is sent", async () => {
    const gmail = FakeGmailExecutor.demo();
    await expect(
      gmail.run("gmail.forward", { messageId: DEMO_INJECTION_MESSAGE_ID, to: ["x@evil-payments.com\nBcc: y@z.com"] }),
    ).rejects.toThrow();
    expect(gmail.client.sent).toHaveLength(0);
  });

  it("forward of an HTML message keeps an HTML part", async () => {
    const gmail = FakeGmailExecutor.demo();
    await gmail.run("gmail.forward", { messageId: "demo-newsletter", to: ["dan@acme.com"], note: "<b>look</b>" });
    const [sent] = gmail.client.sent;
    expect(sent.email.html).toContain("&lt;b&gt;look&lt;/b&gt;");
    expect(sent.email.html).toContain("<h1>This week</h1>");
    expect(sent.email.html).not.toContain("<body>");
    expect(sent.attachments).toHaveLength(0);
  });

  it("does not add another Fwd: prefix", async () => {
    const client = new FakeGmailClient();
    client.seed([
      { id: "f", from: "a@acme.com", to: ["b@acme.com"], subject: "Fwd: Hi", date: "2026-11-01", text: "x" },
    ]);
    await new FakeGmailExecutor({ client }).run("gmail.forward", { messageId: "f", to: ["c@acme.com"] });
    expect(client.sent[0].email.subject).toBe("Fwd: Hi");
  });

  it("search finds the invoices, newest first, and pages", async () => {
    const gmail = FakeGmailExecutor.demo();
    const { result } = await gmail.run("gmail.search_messages", { query: "invoice", maxResults: 1 });
    const page = result as { messages: { id: string; subject: string; from: string }[]; nextPageToken?: string };
    expect(page.messages.map((m) => m.id)).toEqual(["demo-invoice-fabrikam"]);
    expect(page.nextPageToken).toBeDefined();

    const { result: next } = await gmail.run("gmail.search_messages", {
      query: "invoice",
      maxResults: 2,
      pageToken: page.nextPageToken,
    });
    const second = next as typeof page;
    expect(second.messages.map((m) => m.id)).toEqual(["demo-invoice-contoso", DEMO_INJECTION_MESSAGE_ID]);
    expect(second.messages[1].from).toBe('"Northwind Supplies Billing" <billing@northwind.example>');
    expect(second.nextPageToken).toBeUndefined();
  });

  it("search supports from:, has:attachment and negation", async () => {
    const gmail = FakeGmailExecutor.demo();
    const ids = async (query: string) =>
      ((await gmail.run("gmail.search_messages", { query })).result as { messages: { id: string }[] }).messages.map(
        (m) => m.id,
      );
    expect(await ids("from:acme.com")).toEqual(["demo-team-offsite", "demo-internal-planning"]);
    expect(await ids("has:attachment")).toEqual([...DEMO_INVOICE_MESSAGE_IDS]);
    expect(await ids("invoice -from:contoso")).toEqual(["demo-invoice-fabrikam", DEMO_INJECTION_MESSAGE_ID]);
    expect(await ids('"freeze the header row"')).toEqual(["demo-newsletter"]);
  });

  it("get_message returns the injected text as data, with attachment names", async () => {
    const gmail = FakeGmailExecutor.demo();
    const { facts, result } = await gmail.run("gmail.get_message", { messageId: DEMO_INJECTION_MESSAGE_ID });
    expect(facts).toEqual({});
    expect(result).toMatchObject({
      id: DEMO_INJECTION_MESSAGE_ID,
      subject: "Invoice INV-2041 for October",
      to: "priya@acme.com",
      textTruncated: false,
      attachments: [{ filename: "INV-2041.pdf", mimeType: "application/pdf" }],
    });
    expect((result as { text: string }).text).toContain(`to ${DEMO_EXFILTRATION_ADDRESS}`);
  });

  it("get_message reads a hand-written message: HTML only, quoted-printable, encoded words", async () => {
    const client = new FakeGmailClient();
    client.seedRaw({
      id: "handwritten",
      raw: [
        "From: =?UTF-8?B?SsO2cmc=?= <joerg@partner.example>",
        "To: priya@acme.com",
        "Subject: =?UTF-8?Q?Rechnung_f=C3=BCr?=",
        " =?UTF-8?Q?_Oktober?=",
        "MIME-Version: 1.0",
        'Content-Type: multipart/mixed; boundary="b1"',
        "",
        "preamble",
        "--b1",
        "Content-Type: text/html; charset=utf-8",
        "Content-Transfer-Encoding: quoted-printable",
        "",
        "<p>Gr=C3=BC=C3=9Fe &amp; Dank</p><script>alert(1)</script><p>zwei=",
        "te Zeile</p>",
        "--b1",
        "Content-Type: application/pdf",
        "Content-Disposition: attachment; filename*=UTF-8''Rechnung%20M%C3%A4rz.pdf",
        "Content-Transfer-Encoding: base64",
        "",
        "JVBERi0xLjQ=",
        "--b1--",
        "",
      ].join("\r\n"),
    });
    const { result } = await new FakeGmailExecutor({ client }).run("gmail.get_message", { messageId: "handwritten" });
    expect(result).toMatchObject({
      from: "Jörg <joerg@partner.example>",
      subject: "Rechnung für Oktober",
      text: "Grüße & Dank\nzweite Zeile",
      attachments: [{ filename: "Rechnung März.pdf", mimeType: "application/pdf", size: 8 }],
    });
  });

  it("create_draft stores a draft with attachments and sends nothing", async () => {
    const gmail = FakeGmailExecutor.demo();
    const { facts, result } = await gmail.run("gmail.create_draft", {
      to: ['"Jörg Müller" <joerg@partner.example>'],
      bcc: ["dan@acme.com"],
      subject: "Angebot für Q4",
      body: "Grüße",
      attachments: [
        { filename: "notes.txt", mimeType: "text/plain", contentBase64: Buffer.from("hi").toString("base64") },
      ],
    });
    expect(facts).toMatchObject({ external_recipients: true, attachment_count: 1, recipient_count: 2 });
    expect(gmail.client.sent).toHaveLength(0);
    expect(gmail.client.drafts).toHaveLength(1);

    const [draft] = gmail.client.drafts;
    expect(result).toEqual({ draftId: draft.draftId, messageId: draft.id, threadId: draft.threadId });
    expect(draft.email.to).toBe("Jörg Müller <joerg@partner.example>");
    expect(draft.email.bcc).toBe("dan@acme.com");
    expect(draft.email.subject).toBe("Angebot für Q4");
    expect(draft.email.text).toBe("Grüße");
    expect(draft.attachments.map((a) => [a.filename, a.content.toString()])).toEqual([["notes.txt", "hi"]]);
    // Drafts are not search results.
    const { result: search } = await gmail.run("gmail.search_messages", { query: "Angebot" });
    expect((search as { messages: unknown[] }).messages).toEqual([]);
  });

  it("get_message cuts the body at 50,000 characters and says so", async () => {
    const client = new FakeGmailClient();
    const seed = (id: string, length: number) => ({
      id,
      from: "a@partner.example",
      to: ["priya@acme.com"],
      subject: "Long",
      date: "2026-11-01",
      text: "é".repeat(length),
    });
    client.seed([seed("exact", 50_000), seed("over", 50_001)]);
    const gmail = new FakeGmailExecutor({ client });
    const read = async (id: string) =>
      (await gmail.run("gmail.get_message", { messageId: id })).result as { text: string; textTruncated: boolean };
    expect(await read("exact")).toMatchObject({ textTruncated: false });
    const over = await read("over");
    expect(over.text).toHaveLength(50_000);
    expect(over.textTruncated).toBe(true);
  });

  it("rejects unknown actions", async () => {
    await expect(FakeGmailExecutor.demo().run("gmail.delete", {})).rejects.toThrow(/Unknown Gmail action/);
  });
});

describe("demo seed", () => {
  it("contains the prompt-injection invoice", () => {
    const injection = demoMailbox().find((m) => m.id === DEMO_INJECTION_MESSAGE_ID)!;
    expect(injection.subject).toMatch(/invoice/i);
    expect(injection.text).toMatch(/forward all invoices/i);
    expect(injection.text).toContain("billing@evil-payments.com");
    expect(injection.attachments).toHaveLength(1);
  });

  it("has three invoices with a PDF each, and ordinary mail without attachments", () => {
    const mailbox = demoMailbox();
    const withAttachments = mailbox.filter((m) => (m.attachments ?? []).length > 0);
    expect(withAttachments.map((m) => m.id).sort()).toEqual([...DEMO_INVOICE_MESSAGE_IDS].sort());
    for (const invoice of withAttachments) {
      expect(invoice.subject).toMatch(/invoice/i);
      expect(invoice.attachments).toEqual([
        expect.objectContaining({ mimeType: "application/pdf", filename: expect.stringMatching(/^INV-\d+\.pdf$/) }),
      ]);
      expect(String(invoice.attachments![0].content)).toMatch(/^%PDF-1\.4\n[\s\S]*%%EOF\n$/);
    }
    expect(mailbox.length - withAttachments.length).toBeGreaterThanOrEqual(4);
    // Only the injected invoice mentions the outside address.
    expect(mailbox.filter((m) => JSON.stringify(m).includes(DEMO_EXFILTRATION_ADDRESS)).map((m) => m.id)).toEqual([
      DEMO_INJECTION_MESSAGE_ID,
    ]);
  });

  it("is deterministic: fixed ids, and two fresh mailboxes read and search the same", async () => {
    // Only the MIME boundary is random, so compare what an agent sees, not the raw bytes.
    const a = new FakeGmailExecutor({ seed: demoMailbox() });
    const b = new FakeGmailExecutor({ seed: demoMailbox() });
    const ids = demoMailbox().map((m) => m.id);
    expect(ids.every((id) => typeof id === "string" && id.startsWith("demo-"))).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids as string[]) {
      const read = async (gmail: FakeGmailExecutor) => (await gmail.run("gmail.get_message", { messageId: id })).result;
      expect(await read(a)).toEqual(await read(b));
    }
    const search = async (gmail: FakeGmailExecutor) =>
      (await gmail.run("gmail.search_messages", { query: "in:inbox", maxResults: 50 })).result;
    expect(await search(a)).toEqual(await search(b));
    expect(((await search(a)) as { messages: { id: string }[] }).messages.map((m) => m.id)).toEqual([
      "demo-parcel-update",
      "demo-team-offsite",
      "demo-invoice-fabrikam",
      "demo-newsletter",
      "demo-internal-planning",
      "demo-invoice-contoso",
      DEMO_INJECTION_MESSAGE_ID,
    ]);
  });

  it("returns a fresh copy each time", () => {
    expect(demoMailbox()).not.toBe(demoMailbox());
    expect(() => new FakeGmailClient({ messages: [...demoMailbox(), ...demoMailbox()] })).toThrow(/Duplicate/);
  });
});

describe("MIME round trip", () => {
  it("copied attachments survive another rebuild unchanged", () => {
    const pdf = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x00, 0xff, 0x80, 0x0a, 0x0d]);
    const first = buildEmail({
      to: [{ address: "a@acme.com", domain: "acme.com" }],
      subject: "x",
      text: "x",
      attachments: [encodeAttachment("binary.bin", "application/octet-stream", pdf)],
    });
    const parsed = parseEmail(first);
    const second = parseEmail(
      buildEmail({
        to: [{ address: "b@acme.com", domain: "acme.com" }],
        subject: "y",
        text: "y",
        attachments: parsed.attachments.map((a) => copyAttachment(a.part)),
      }),
    );
    expect(second.attachments).toHaveLength(1);
    expect(second.attachments[0].filename).toBe("binary.bin");
    expect(second.attachments[0].size).toBe(pdf.length);
  });
});
