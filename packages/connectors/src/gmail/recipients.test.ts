// Recipient parsing and recipient facts on their boundaries. parseMailbox takes the domain from
// @gatepoint/policy and the local part from its own parser, and the address actually written into
// the message is rebuilt from those two, so these tests check that the facts name the same domain
// the message goes to, for every spelling an agent could choose.
import { describe, expect, it } from "vitest";

import { buildEmail, parseEmail } from "./mime.js";
import { parseMailbox, recipientFacts } from "./recipients.js";

const VERIFIED = ["acme.com"];

function facts(to: string[], cc: string[] = [], bcc: string[] = [], verified: readonly string[] = VERIFIED) {
  return recipientFacts([to, cc, bcc], verified);
}

// The To header a message built for `recipient` carries, as Gmail would read it.
function sentTo(recipient: string): string {
  const mailbox = parseMailbox(recipient);
  if (!mailbox) throw new Error(`rejected: ${recipient}`);
  return parseEmail(buildEmail({ to: [mailbox], subject: "s", text: "t" })).to;
}

describe("internal or external", () => {
  it.each([
    ["a plus tag", "dan+billing@acme.com"],
    ["a plus tag that looks like a domain", "dan+evil.io@acme.com"],
    ["an uppercase domain", "DAN@ACME.COM"],
    ["a trailing dot on the domain", "dan@acme.com."],
    ["a full-width dot", "dan@acme。com"],
    ["a display name naming another domain", '"dan@evil.io" <dan@acme.com>'],
    ["angle brackets inside a quoted name", '"Eve <eve@evil.io>" <dan@acme.com>'],
  ])("%s is internal, and the message goes to acme.com", (_label, recipient) => {
    expect(facts([recipient])).toMatchObject({ recipient_domains: ["acme.com"], external_recipients: false });
    expect(sentTo(recipient)).toMatch(/@acme\.com>?$/);
  });

  it.each([
    ["a lookalike suffix", "dan@acme.com.evil.io"],
    ["a lookalike prefix", "dan@evil-acme.com"],
    ["a near miss", "dan@acme.co"],
    ["a subdomain", "dan@mail.acme.com"],
    ["a parent of the domain", "dan@com"],
  ])("%s is external", (_label, recipient) => {
    expect(facts([recipient]).external_recipients).toBe(true);
  });

  it("a verified subdomain does not make its parent internal", () => {
    expect(facts(["dan@acme.com"], [], [], ["mail.acme.com"]).external_recipients).toBe(true);
    expect(facts(["dan@mail.acme.com"], [], [], ["mail.acme.com"]).external_recipients).toBe(false);
  });

  it("verified domains are normalized the same way as recipients", () => {
    expect(facts(["dan@acme.com"], [], [], ["ACME.COM."]).external_recipients).toBe(false);
    expect(facts(["dan@acme.com"], [], [], ["@acme.com"]).external_recipients).toBe(false);
  });

  it("one external among many internal recipients in each list is external", () => {
    const internal = Array.from({ length: 30 }, (_, i) => `user${i}@acme.com`);
    for (const list of [0, 1, 2]) {
      const lists: string[][] = [[...internal], [...internal], [...internal]];
      lists[list].splice(17, 0, "x@evil.io");
      expect(facts(lists[0], lists[1], lists[2]).external_recipients, `list ${list}`).toBe(true);
    }
  });

  it("no recipients at all: no domains, nobody external, count 0", () => {
    expect(facts([])).toEqual({ recipient_domains: [], external_recipients: false, recipient_count: 0 });
    expect(recipientFacts([undefined, undefined], VERIFIED).recipient_count).toBe(0);
  });

  it("counts plus-tagged addresses as distinct recipients", () => {
    expect(facts(["dan@acme.com", "dan+x@acme.com", "DAN+X@acme.com"]).recipient_count).toBe(2);
  });
});

describe("parseMailbox", () => {
  it.each([
    ["an unquoted name with a comma (two recipients to a mail reader)", "Smith, Bob <bob@acme.com>"],
    ["a semicolon list", "bob@acme.com; eve@evil.io"],
    ["a quoted local part hiding a domain", '"bob@acme.com"@evil.io'],
    ["an encoded @", "bob@acme.com%40evil.io"],
    ["a plus sign in the domain", "dan@acme.com+evil.io"],
    ["a fragment then a second @", "bob@evil.io#@acme.com"],
    ["a comment after the brackets", "Bob <bob@acme.com> (eve@evil.io)"],
    ["a NUL byte", "bob@acme.com\0"],
    ["a lone LF in the name", "Bob\n <bob@acme.com>"],
    ["only whitespace", "   "],
  ])("rejects %s", (_label, recipient) => {
    expect(parseMailbox(recipient)).toBeNull();
  });

  it("keeps the local part's case and plus tag, lowercases only the domain", () => {
    expect(parseMailbox("Dan.Okafor+Q4@Acme.COM")).toEqual({
      address: "Dan.Okafor+Q4@acme.com",
      domain: "acme.com",
    });
  });

  it("unescapes a quoted display name with commas, quotes and backslashes", () => {
    expect(parseMailbox('"Okafor, Dan \\"DO\\" \\\\ Ops" <dan@acme.com>')).toEqual({
      name: 'Okafor, Dan "DO" \\ Ops',
      address: "dan@acme.com",
      domain: "acme.com",
    });
  });

  it("an unquoted <address> before the last one becomes a quoted name: facts and message agree", () => {
    expect(facts(["<dan@acme.com> <eve@evil.io>"])).toMatchObject({ recipient_domains: ["evil.io"] });
    const to = sentTo("<eve@evil.io> <dan@acme.com>");
    expect(to).toBe('"<eve@evil.io>" <dan@acme.com>');
    expect(facts([to])).toMatchObject({ recipient_domains: ["acme.com"], external_recipients: false });
  });

  it("a display name with a comma survives the round trip as one recipient", () => {
    const to = sentTo('"Smith, Bob" <bob@acme.com>');
    expect(to).toBe('"Smith, Bob" <bob@acme.com>');
    expect(facts([to])).toMatchObject({ recipient_domains: ["acme.com"], recipient_count: 1 });
  });
});
