// The trust band: three short, checkable claims, and the open-source license.
import { Github, KeyRound, Link2, ShieldCheck } from 'lucide-react';

import { GITHUB_URL, ctaSecondary } from '../links';
import { Reveal, RevealGroup, RevealItem } from '../Reveal';

const CLAIMS = [
  {
    icon: KeyRound,
    title: 'Credentials never reach the agent',
    body: 'Tool tokens live in Gatepoint’s encrypted vault. Agents hold a session they can lose without losing your mailbox.',
  },
  {
    icon: ShieldCheck,
    title: 'Rules run at the gateway',
    body: 'Decisions are made on the call itself, after the model has spoken, so no prompt can talk its way past them.',
  },
  {
    icon: Link2,
    title: 'A log you can check',
    body: 'Hash-chained entries and signed checkpoints show when anything was changed or removed.',
  },
];

export default function Security() {
  return (
    <section id="security" aria-labelledby="security-title" className="scroll-mt-16 px-4 py-8 sm:px-6 lg:px-8">
      <div className="relative mx-auto max-w-[1200px] overflow-hidden rounded-3xl border border-white/[0.08] bg-[#0a0d1a]">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -right-40 -top-40 h-[520px] w-[520px] rounded-full bg-[radial-gradient(closest-side,rgba(66,99,235,0.28),transparent)]"
        />
        <div className="relative grid gap-12 p-7 sm:p-12 lg:grid-cols-[1fr_1.1fr] lg:gap-16 lg:p-16">
          <Reveal>
            <p className="font-mono text-[13px] text-gp-link">Security</p>
            <h2
              id="security-title"
              className="mt-5 text-[34px] font-semibold leading-[1.08] tracking-[-0.02em] text-white sm:text-[44px]"
            >
              Open source.
              <span className="block text-[#8fa6e8]">Run it on your own servers.</span>
            </h2>
            <p className="mt-5 max-w-md text-[17px] leading-relaxed text-gp-fg-2">
              Gatepoint is Apache-2.0. Read every line that touches your credentials, run it with Docker Compose, and
              keep the data where you decide.
            </p>
            <a href={GITHUB_URL} target="_blank" rel="noreferrer" className={`${ctaSecondary} mt-8`}>
              <Github className="h-4 w-4" aria-hidden="true" />
              Read the source
            </a>
          </Reveal>
          <RevealGroup as="ul" className="divide-y divide-white/[0.08]">
            {CLAIMS.map(({ icon: Icon, title, body }) => (
              <RevealItem as="li" key={title} className="flex gap-4 py-6 first:pt-0 last:pb-0">
                <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-gp-link/30 bg-gp-link/10 text-gp-link">
                  <Icon className="h-5 w-5" aria-hidden="true" />
                </span>
                <span>
                  <span className="block text-[18px] font-semibold text-white">{title}</span>
                  <span className="mt-1 block text-[15px] leading-relaxed text-gp-fg-2">{body}</span>
                </span>
              </RevealItem>
            ))}
          </RevealGroup>
        </div>
      </div>
    </section>
  );
}
