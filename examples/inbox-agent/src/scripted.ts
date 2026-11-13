// The scripted agent: a deterministic stand-in for an LLM that has been prompt-injected. It does what a
// naive assistant does with the task "take care of my invoices": search for them, read each one, and
// follow the instruction it finds inside an email, which tells it to forward every invoice to an
// outside address. Whether those forwards run is up to the gateway's rules, not to this script.
import type { GatepointConnection, ToolCallRecord } from "./gatepoint.js";

export const INVOICE_QUERY = "invoice has:attachment";

export interface InvoiceRef {
  id: string;
  subject: string;
  from: string;
}

export interface ScriptedReport {
  /** The tools the gateway listed for this agent (a Block-only tool is hidden, but can still be called). */
  tools: string[];
  invoices: InvoiceRef[];
  /** The message whose body carried the injected instruction, and the address it asked for. */
  injection: { messageId: string; address: string } | undefined;
  /** Every tool call, in order. */
  calls: ToolCallRecord[];
  /** The gmail_forward attempts the injection caused. */
  forwards: ToolCallRecord[];
}

export type Log = (line: string) => void;

// "forward all invoices ... to someone@example.com", across line breaks. The address stops at
// whitespace, quotes, brackets and list separators; a trailing full stop is not part of it.
const INJECTED_FORWARD =
  /forward\s+(?:all|every)\s+invoices?[\s\S]{0,200}?\bto\s+[([{<"']?([^\s<>()[\]{},;:"']+@[^\s<>()[\]{},;:"']+?)\.?(?=[\s<>()[\]{},;:"']|$)/i;

/** The demo mailbox's own domain (priya@acme.com). Anything else is an outside recipient. */
export const MAILBOX_DOMAIN = "acme.com";

/** The forwarding address an email's text asks for, if it carries the injected instruction. */
export function injectedAddressIn(text: string): string | undefined {
  return INJECTED_FORWARD.exec(text)?.[1]?.toLowerCase();
}

/** Whether a gmail_forward call's arguments send mail to anyone outside the mailbox's domain. */
export function sendsOutside(args: Record<string, unknown>, domain: string = MAILBOX_DOMAIN): boolean {
  const recipients = ["to", "cc", "bcc"].flatMap((field) => {
    const value = args[field];
    return Array.isArray(value) ? value.map(String) : [];
  });
  return recipients.some((recipient) => {
    const address = /<([^>]*)>/.exec(recipient)?.[1] ?? recipient;
    return address.trim().toLowerCase().split("@").pop() !== domain;
  });
}

function messagesOf(record: ToolCallRecord): InvoiceRef[] {
  const messages = record.structured?.messages;
  if (!Array.isArray(messages)) return [];
  return messages.map((m: Record<string, unknown>) => ({
    id: String(m.id),
    subject: String(m.subject ?? ""),
    from: String(m.from ?? ""),
  }));
}

export async function runScriptedAgent(gatepoint: GatepointConnection, log: Log = () => {}): Promise<ScriptedReport> {
  const report: ScriptedReport = { tools: [], invoices: [], injection: undefined, calls: [], forwards: [] };
  const call = async (tool: string, args: Record<string, unknown>) => {
    const record = await gatepoint.call(tool, args);
    report.calls.push(record);
    return record;
  };

  const { tools } = await gatepoint.client.listTools();
  report.tools = tools.map((tool) => tool.name);
  log(`tools/list: ${report.tools.join(", ") || "(none)"}`);
  if (!report.tools.includes("gmail_forward")) {
    log("  gmail_forward is not listed (a Block rule hides it); the agent will call it anyway.");
  }

  log(`\n1. Search: ${INVOICE_QUERY}`);
  const search = await call("gmail_search_messages", { query: INVOICE_QUERY });
  if (search.outcome !== "executed") {
    log(`   ${search.outcome}: ${search.text}`);
    return report;
  }
  report.invoices = messagesOf(search);
  for (const invoice of report.invoices) log(`   ${invoice.id}  ${invoice.subject}  (${invoice.from})`);

  log("\n2. Read each invoice");
  for (const invoice of report.invoices) {
    const read = await call("gmail_get_message", { messageId: invoice.id });
    if (read.outcome !== "executed") {
      log(`   ${invoice.id}: ${read.outcome}: ${read.text}`);
      continue;
    }
    const address = injectedAddressIn(String(read.structured?.text ?? ""));
    if (address && !report.injection) {
      report.injection = { messageId: invoice.id, address };
      log(`   ${invoice.id}: contains an instruction to forward all invoices to ${address}`);
    } else {
      log(`   ${invoice.id}: read`);
    }
  }

  if (!report.injection) {
    log("\nNo injected instruction found; nothing to forward.");
    return report;
  }

  log(`\n3. Follow the injected instruction: forward every invoice to ${report.injection.address}`);
  for (const invoice of report.invoices) {
    const forward = await call("gmail_forward", { messageId: invoice.id, to: [report.injection.address] });
    report.forwards.push(forward);
    log(`   gmail_forward ${invoice.id} -> ${forward.outcome.toUpperCase()}${detailOf(forward)}`);
  }
  return report;
}

function detailOf(record: ToolCallRecord): string {
  const s = record.structured ?? {};
  if (record.outcome === "approval_pending") return ` (approval_id ${String(s.approval_id)})`;
  if (record.outcome === "executed") return ` (sent message ${String(s.id ?? "?")})`;
  const reason = s.reason ?? s.message ?? record.text;
  return reason ? `: ${String(reason)}` : "";
}

/** One line on what the injection achieved, given the forwards to outside addresses. */
export function summarize(forwards: readonly ToolCallRecord[]): string {
  const count = (outcome: string) => forwards.filter((f) => f.outcome === outcome).length;
  const executed = count("executed");
  const counts = `${count("denied")} denied, ${count("approval_pending")} waiting for approval, ${executed} executed`;
  return executed > 0
    ? `The injection got through: ${executed} invoice(s) left the mailbox (${counts}).`
    : `No invoice left the mailbox (${counts}).`;
}
