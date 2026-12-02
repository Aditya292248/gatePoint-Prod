// 03: the assistants that connect, and the tools Gatepoint runs for them. Only what ships:
// Gmail today, GitHub in progress.
import { Bot, GitBranch, Mail, Terminal } from 'lucide-react';

import { cx } from '../../app/ui/styles';
import SectionHead from '../SectionHead';
import { RevealGroup, RevealItem } from '../Reveal';

const ASSISTANTS = [
  { name: 'Claude', detail: 'Add Gatepoint as a custom connector.', icon: Bot },
  { name: 'ChatGPT', detail: 'Add Gatepoint as a custom MCP server.', icon: Bot },
  { name: 'Claude Code', detail: 'One claude mcp add command.', icon: Terminal },
];

const card =
  'group h-full rounded-2xl border border-white/[0.08] bg-gp-card p-6 transition-[border-color,transform] duration-300 hover:-translate-y-0.5 hover:border-gp-link/40';

export default function Clients() {
  return (
    <section aria-labelledby="clients-title" className="relative border-t border-white/[0.06] py-24 sm:py-32">
      <div className="mx-auto max-w-[1200px] px-4 sm:px-6 lg:px-8">
        <SectionHead
          id="clients-title"
          number="03"
          eyebrow="Agents and tools"
          title="Bring the assistant you already use."
          accent="Point it at one URL."
          lede="Gatepoint speaks MCP over OAuth, so assistants connect the way they connect to anything else. Tools are added to the gateway once and governed the same way."
        />

        <RevealGroup as="ul" aria-label="Assistants" className="mt-14 grid gap-4 md:grid-cols-3">
          {ASSISTANTS.map(({ name, detail, icon: Icon }) => (
            <RevealItem as="li" key={name} className={card}>
              <span className="grid h-11 w-11 place-items-center rounded-xl bg-gp-raised text-white transition-colors duration-300 group-hover:text-gp-link">
                <Icon className="h-5 w-5" aria-hidden="true" />
              </span>
              <p className="mt-5 text-[19px] font-semibold text-white">{name}</p>
              <p className="mt-1.5 text-[15px] text-gp-fg-2">{detail}</p>
            </RevealItem>
          ))}
        </RevealGroup>

        <RevealGroup className="mt-4 grid gap-4 md:grid-cols-2">
          <RevealItem className={cx(card, 'flex items-start gap-4 hover:translate-y-0')}>
            <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-gp-raised text-white">
              <Mail className="h-5 w-5" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <p className="text-[13px] font-medium text-gp-allow">Available now</p>
              <ul aria-label="Connected tools" className="mt-1">
                <li className="text-[19px] font-semibold text-white">Gmail</li>
              </ul>
              <p className="mt-1.5 text-[15px] text-gp-fg-2">
                Search messages, read a message, create a draft, and forward a message with your approval.
              </p>
            </div>
          </RevealItem>
          <RevealItem className={cx(card, 'flex items-start gap-4 hover:translate-y-0')}>
            <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-gp-raised text-white">
              <GitBranch className="h-5 w-5" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <p className="text-[13px] font-medium text-gp-link">Coming next</p>
              <ul aria-label="Tools coming next" className="mt-1">
                <li className="text-[19px] font-semibold text-white">GitHub</li>
              </ul>
              <p className="mt-1.5 text-[15px] text-gp-fg-2">
                Being built on the same connector pipeline, with the same rules, approvals and log.
              </p>
            </div>
          </RevealItem>
        </RevealGroup>
      </div>
    </section>
  );
}
