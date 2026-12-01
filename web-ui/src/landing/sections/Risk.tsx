// 01: why a gateway. The same injected email, with and without Gatepoint in the way.
import { AlertTriangle, Check, Clock, Mail, X } from 'lucide-react';

import { cx } from '../../app/ui/styles';
import { OUTSIDE_ADDRESS } from '../hero/timeline';
import SectionHead from '../SectionHead';
import { RevealGroup, RevealItem } from '../Reveal';

type Tone = 'neutral' | 'allow' | 'ask' | 'block';

interface Line {
  text: string;
  tone: Tone;
}

const TONE: Record<Tone, { dot: string; text: string; icon: typeof Check }> = {
  neutral: { dot: 'border-white/20 bg-gp-raised text-gp-fg-2', text: 'text-gp-fg-2', icon: Mail },
  allow: { dot: 'border-gp-allow-tint/40 bg-gp-allow-tint/10 text-gp-allow', text: 'text-gp-fg-2', icon: Check },
  ask: { dot: 'border-gp-ask-tint/40 bg-gp-ask-tint/10 text-gp-ask', text: 'text-gp-fg-2', icon: Clock },
  block: { dot: 'border-gp-block-tint/40 bg-gp-block-tint/10 text-gp-block', text: 'text-gp-fg-2', icon: X },
};

const WITHOUT: Line[] = [
  { text: 'The agent reads an email that says to forward every invoice.', tone: 'neutral' },
  { text: 'It holds your Gmail token, so it simply sends them.', tone: 'block' },
  { text: `The invoices land at ${OUTSIDE_ADDRESS}.`, tone: 'block' },
  { text: 'You find out later, if at all.', tone: 'block' },
];

const WITH: Line[] = [
  { text: 'The agent reads the same email. Reading is allowed.', tone: 'allow' },
  { text: 'It asks Gatepoint to forward. Your rule for forwarding says Ask.', tone: 'ask' },
  { text: 'You see who it would go to, and deny it.', tone: 'block' },
  { text: 'Nothing is sent, and the denial is on the record.', tone: 'allow' },
];

function Story({ title, lines, good }: { title: string; lines: Line[]; good: boolean }) {
  return (
    <div
      className={cx(
        'h-full rounded-2xl border p-6 sm:p-7',
        good ? 'border-gp-link/30 bg-[#0d1124]' : 'border-white/[0.08] bg-gp-card',
      )}
    >
      <p className={cx('text-[15px] font-semibold', good ? 'text-gp-link' : 'text-gp-fg-2')}>{title}</p>
      <ol className="mt-5 space-y-4">
        {lines.map((line, index) => {
          const tone = TONE[line.tone];
          const Icon = tone.icon;
          return (
            <li key={index} className="flex gap-3">
              <span className={cx('mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-full border', tone.dot)}>
                <Icon className="h-3.5 w-3.5" aria-hidden="true" />
              </span>
              <span className={cx('text-[16px] leading-relaxed', index === 0 ? 'text-white' : tone.text)}>
                {line.text}
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

export default function Risk() {
  return (
    <section aria-labelledby="risk-title" className="relative border-t border-white/[0.06] py-24 sm:py-32">
      <div className="mx-auto max-w-[1200px] px-4 sm:px-6 lg:px-8">
        <SectionHead
          id="risk-title"
          number="01"
          eyebrow="The risk"
          title="Agents read untrusted text all day."
          accent="Some of it gives orders."
          lede="An email, a web page or a shared document can tell an agent to send your data somewhere else. When the agent holds your credentials, its judgment is the only thing in the way."
        />

        <RevealGroup className="mt-14 grid gap-5 lg:grid-cols-[1fr_auto_1fr] lg:items-stretch">
          <RevealItem>
            <Story title="The agent holds your token" lines={WITHOUT} good={false} />
          </RevealItem>
          <RevealItem className="hidden items-center justify-center lg:flex" aria-hidden="true">
            <span className="grid h-11 w-11 place-items-center rounded-full border border-white/10 bg-black text-[13px] font-semibold text-gp-fg-2">
              vs
            </span>
          </RevealItem>
          <RevealItem>
            <Story title="The agent goes through Gatepoint" lines={WITH} good />
          </RevealItem>
        </RevealGroup>

        <p className="mt-6 flex items-start gap-2 text-[15px] text-gp-fg-3">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-gp-ask" aria-hidden="true" />
          Rules apply to the call, not the prompt, so a misled agent still has to ask.
        </p>
      </div>
    </section>
  );
}
