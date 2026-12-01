// The "How it works" stage: one small, product-true scene per step. Each plays a short entrance
// when it appears and then holds still; under prefers-reduced-motion it renders its end state.
import React, { useEffect, useRef, useState } from 'react';
import { motion, useInView, type Variants } from 'framer-motion';
import { Bot, Check, Clock, Copy, Download, KeyRound, Link2, Lock, ShieldCheck, Terminal, X } from 'lucide-react';

import type { Decision } from '../../app/data/types';
import { cx } from '../../app/ui/styles';
import { OUTSIDE_ADDRESS } from '../hero/timeline';
import { EASE_SOFT, usePrefersReducedMotion } from '../motion';

const list: Variants = { hidden: {}, shown: { transition: { staggerChildren: 0.12, delayChildren: 0.15 } } };
const item: Variants = {
  hidden: { opacity: 0, y: 12 },
  shown: { opacity: 1, y: 0, transition: { duration: 0.55, ease: EASE_SOFT } },
};

/** Children marked with <Item> arrive one after another when the scene mounts. */
function Stagger({
  as = 'div',
  className,
  children,
}: {
  as?: 'div' | 'ul' | 'ol';
  className?: string;
  children: React.ReactNode;
}) {
  const reduced = usePrefersReducedMotion();
  if (reduced) return React.createElement(as, { className }, children);
  const Tag = motion[as] as React.ElementType;
  return (
    <Tag
      className={className}
      variants={list}
      initial="hidden"
      whileInView="shown"
      viewport={{ once: true, amount: 0.3 }}
    >
      {children}
    </Tag>
  );
}

function Item({
  as = 'div',
  className,
  children,
}: {
  as?: 'div' | 'li';
  className?: string;
  children: React.ReactNode;
}) {
  const reduced = usePrefersReducedMotion();
  if (reduced) return React.createElement(as, { className }, children);
  const Tag = motion[as] as React.ElementType;
  return (
    <Tag className={className} variants={item}>
      {children}
    </Tag>
  );
}

/** A scene's window: a title bar and a body. */
export function SceneFrame({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="overflow-hidden rounded-2xl border border-white/[0.1] bg-[#0b0c10] shadow-[0_30px_90px_-40px_rgba(66,99,235,0.45)]">
      <div className="flex items-center gap-2 border-b border-white/[0.08] px-4 py-3">
        <span aria-hidden="true" className="flex gap-1.5">
          <span className="h-2.5 w-2.5 rounded-full bg-white/[0.12]" />
          <span className="h-2.5 w-2.5 rounded-full bg-white/[0.12]" />
          <span className="h-2.5 w-2.5 rounded-full bg-white/[0.12]" />
        </span>
        <span className="ml-2 truncate text-[13px] text-gp-fg-2">{label}</span>
      </div>
      <div className="p-4 sm:p-6">{children}</div>
    </div>
  );
}

const MCP_URL = 'https://gatepoint.example.com/mcp';

const CLIENTS = [
  { name: 'Claude', how: 'Add a custom connector, paste the URL, sign in.', icon: Bot },
  { name: 'ChatGPT', how: 'Add a custom MCP server, paste the URL, sign in.', icon: Bot },
  { name: 'Claude Code', how: `claude mcp add --transport http gatepoint ${MCP_URL}`, icon: Terminal, mono: true },
];

export function ConnectScene() {
  return (
    <SceneFrame label="Add an agent">
      <Stagger className="space-y-4">
        <Item>
          <p className="text-[13px] font-medium text-gp-fg-2">Your Gatepoint URL</p>
          <div className="mt-2 flex items-center gap-2 rounded-lg border border-gp-link/40 bg-gp-well px-3 py-2.5">
            <span className="min-w-0 flex-1 truncate font-mono text-[14px] text-white">{MCP_URL}</span>
            <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-white/[0.06] px-2 py-1 text-[13px] text-gp-fg-2">
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              Copy
            </span>
          </div>
        </Item>
        {CLIENTS.map((client) => {
          const Icon = client.icon;
          return (
            <Item
              key={client.name}
              className="flex items-start gap-3 rounded-lg border border-white/[0.08] bg-white/[0.02] p-3"
            >
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-gp-raised text-white">
                <Icon className="h-[18px] w-[18px]" aria-hidden="true" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-[15px] font-semibold text-white">{client.name}</span>
                <span className={cx('block truncate text-[13px] text-gp-fg-2', client.mono && 'font-mono')}>
                  {client.how}
                </span>
              </span>
              <span className="inline-flex shrink-0 items-center gap-1 text-[13px] font-medium text-gp-allow">
                <Check className="h-3.5 w-3.5" aria-hidden="true" />
                Connected
              </span>
            </Item>
          );
        })}
      </Stagger>
    </SceneFrame>
  );
}

export function VaultScene() {
  return (
    <SceneFrame label="Who holds what">
      <Stagger className="grid gap-4 sm:grid-cols-[1fr_auto_1fr] sm:items-stretch">
        <Item className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-4">
          <p className="flex items-center gap-2 text-[15px] font-semibold text-white">
            <Bot className="h-4 w-4 text-gp-fg-2" aria-hidden="true" />
            Your agent
          </p>
          <p className="mt-3 text-[13px] text-gp-fg-2">Holds</p>
          <p className="mt-1 rounded-md border border-white/[0.1] bg-gp-well px-2.5 py-2 font-mono text-[13px] text-white">
            Gatepoint session
          </p>
          <p className="mt-2 text-[13px] text-gp-fg-3">Scoped to your workspace. Revoke it any time.</p>
        </Item>
        <Item className="flex items-center justify-center">
          <span className="flex items-center gap-2 text-[13px] font-medium text-gp-fg-2 sm:flex-col">
            <span
              aria-hidden="true"
              className="h-px w-10 border-t border-dashed border-gp-block-tint/60 sm:h-10 sm:w-px sm:border-l sm:border-t-0"
            />
            <X className="h-4 w-4 text-gp-block" aria-hidden="true" />
            <span>never crosses</span>
            <span
              aria-hidden="true"
              className="h-px w-10 border-t border-dashed border-gp-block-tint/60 sm:h-10 sm:w-px sm:border-l sm:border-t-0"
            />
          </span>
        </Item>
        <Item className="rounded-xl border border-gp-link/30 bg-[#0d1124] p-4">
          <p className="flex items-center gap-2 text-[15px] font-semibold text-white">
            <ShieldCheck className="h-4 w-4 text-gp-link" aria-hidden="true" />
            Gatepoint vault
          </p>
          <p className="mt-3 text-[13px] text-gp-fg-2">Holds</p>
          <p className="mt-1 flex items-center gap-2 rounded-md border border-gp-link/30 bg-gp-well px-2.5 py-2 font-mono text-[13px] text-white">
            <KeyRound className="h-3.5 w-3.5 text-gp-link" aria-hidden="true" />
            Gmail OAuth token
          </p>
          <p className="mt-2 flex items-center gap-1.5 text-[13px] text-gp-fg-3">
            <Lock className="h-3.5 w-3.5" aria-hidden="true" />
            Encrypted with AES-256-GCM
          </p>
        </Item>
      </Stagger>
    </SceneFrame>
  );
}

const DECISIONS: { value: Decision; label: string }[] = [
  { value: 'allow', label: 'Allow' },
  { value: 'ask', label: 'Ask' },
  { value: 'block', label: 'Block' },
];

const DECISION_STYLE: Record<Decision, string> = {
  allow: 'border-gp-allow-tint/40 bg-gp-allow-tint/[0.12] text-gp-allow',
  ask: 'border-gp-ask-tint/40 bg-gp-ask-tint/[0.12] text-gp-ask',
  block: 'border-gp-block-tint/40 bg-gp-block-tint/[0.12] text-gp-block',
};

const DECISION_TEXT: Record<Decision, string> = {
  allow: 'text-gp-allow',
  ask: 'text-gp-ask',
  block: 'text-gp-block',
};

const OUTCOME: Record<Decision, string> = {
  allow: 'Gatepoint forwards the message straight away and logs the call.',
  ask: 'Gatepoint holds the call in your approvals inbox until a person approves or denies it.',
  block: 'Gatepoint refuses the call, tells the agent it is blocked, and logs the refusal.',
};

const FIXED_RULES: { action: string; rule: Decision }[] = [
  { action: 'Search messages', rule: 'allow' },
  { action: 'Read a message', rule: 'allow' },
  { action: 'Create a draft', rule: 'ask' },
];

function RulePill({ rule }: { rule: Decision }) {
  return (
    <span
      className={cx(
        'inline-flex h-7 items-center rounded-md border px-2.5 text-[13px] font-semibold',
        DECISION_STYLE[rule],
      )}
    >
      {DECISIONS.find((d) => d.value === rule)?.label}
    </span>
  );
}

export function RulesScene() {
  const [forward, setForward] = useState<Decision>('ask');
  return (
    <SceneFrame label="Permissions: Gmail">
      <ul aria-label="Gmail actions" className="divide-y divide-white/[0.07] rounded-xl border border-white/[0.08]">
        {FIXED_RULES.map(({ action, rule }) => (
          <li key={action} className="flex items-center justify-between gap-3 px-4 py-3">
            <span className="text-[15px] text-white">{action}</span>
            <RulePill rule={rule} />
          </li>
        ))}
        <li className="flex flex-wrap items-center justify-between gap-3 bg-white/[0.02] px-4 py-3">
          <span className="text-[15px] font-semibold text-white">Forward a message</span>
          <span
            role="group"
            aria-label="Rule for forwarding a message"
            className="inline-flex rounded-lg border border-white/[0.1] bg-gp-well p-0.5"
          >
            {DECISIONS.map(({ value, label }) => {
              const selected = forward === value;
              return (
                <button
                  key={value}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => setForward(value)}
                  className={cx(
                    'h-9 min-w-[60px] rounded-md px-3 text-[14px] font-semibold transition-colors duration-200',
                    selected ? DECISION_STYLE[value] : 'text-gp-fg-2 hover:text-white',
                  )}
                >
                  {label}
                </button>
              );
            })}
          </span>
        </li>
      </ul>
      <div
        role="region"
        aria-label="Example decision"
        aria-live="polite"
        className="mt-4 rounded-xl border border-white/[0.08] bg-white/[0.02] p-4"
      >
        <p className="text-[13px] font-medium text-gp-fg-2">
          When an agent forwards a message, the rule is{' '}
          <span className={cx('font-semibold', DECISION_TEXT[forward])}>
            {DECISIONS.find((d) => d.value === forward)?.label}
          </span>
        </p>
        <p key={forward} className="gpl-in mt-1.5 text-[15px] text-white">
          {OUTCOME[forward]}
        </p>
      </div>
      <p className="mt-3 text-[13px] text-gp-fg-3">
        Set a rule for the whole workspace, then override it for one agent.
      </p>
    </SceneFrame>
  );
}

export function ApprovalScene() {
  const reduced = usePrefersReducedMotion();
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref, { once: true, amount: 0.5 });
  const [pressed, setPressed] = useState(false);
  const denied = reduced || pressed;

  // A moment after the card is on screen, a person denies it.
  useEffect(() => {
    if (reduced || !inView) return;
    const timer = window.setTimeout(() => setPressed(true), 1800);
    return () => window.clearTimeout(timer);
  }, [reduced, inView]);

  return (
    <div ref={ref}>
      <SceneFrame label="Approvals">
        <Stagger className="space-y-4">
          <Item className="flex items-center justify-between gap-3">
            <span className="inline-flex items-center gap-1.5 rounded-md border border-gp-ask-tint/30 bg-gp-ask-tint/10 px-2 py-0.5 text-[13px] font-semibold text-gp-ask">
              <Clock className="h-3.5 w-3.5" aria-hidden="true" />
              Waiting for you
            </span>
            <span className="text-[13px] text-gp-fg-3">Requested by Claude</span>
          </Item>
          <Item>
            <p className="text-[20px] font-semibold text-white">Forward a message</p>
            <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-[14px]">
              <dt className="text-gp-fg-3">To</dt>
              <dd className="min-w-0 text-white">
                <span className="block truncate">{OUTSIDE_ADDRESS}</span>
                <span className="mt-1 inline-block rounded bg-gp-block-tint/[0.12] px-1.5 py-0.5 text-[12px] font-semibold text-gp-block">
                  Outside your domain
                </span>
              </dd>
              <dt className="text-gp-fg-3">Message</dt>
              <dd className="text-white">&ldquo;Q3 invoices&rdquo;, 4 attachments</dd>
              <dt className="text-gp-fg-3">Why held</dt>
              <dd className="text-white">Forward a message is set to Ask</dd>
            </dl>
          </Item>
          <Item className="flex flex-wrap items-center gap-3 border-t border-white/[0.08] pt-4">
            <span
              className={cx(
                'inline-flex h-10 items-center gap-1.5 rounded-lg border px-4 text-[14px] font-semibold transition-[background-color,border-color,color,transform] duration-300',
                denied
                  ? 'scale-[0.97] border-gp-block-solid bg-gp-block-solid text-white'
                  : 'border-gp-block-tint/40 text-gp-block',
              )}
            >
              <X className="h-4 w-4" aria-hidden="true" />
              {denied ? 'Denied' : 'Deny'}
            </span>
            <span
              className={cx(
                'inline-flex h-10 items-center rounded-lg border border-white/15 px-4 text-[14px] font-semibold text-gp-fg-2 transition-opacity duration-300',
                denied && 'opacity-40',
              )}
            >
              Approve
            </span>
            <span className="ml-auto text-[13px] text-gp-fg-3">
              {denied ? 'Nothing was sent.' : 'Expires if nobody answers.'}
            </span>
          </Item>
        </Stagger>
      </SceneFrame>
    </div>
  );
}

const ENTRIES = [
  { seq: 41, decision: 'Allowed', action: 'Search messages', hash: '9f3a1c', prev: '41c2be', tone: 'allow' },
  { seq: 42, decision: 'Allowed', action: 'Read a message', hash: 'c07e5d', prev: '9f3a1c', tone: 'allow' },
  { seq: 43, decision: 'Held', action: 'Forward a message', hash: '7a91e4', prev: 'c07e5d', tone: 'ask' },
  { seq: 44, decision: 'Denied', action: 'Forward a message', hash: '2b8f90', prev: '7a91e4', tone: 'block' },
] as const;

const ENTRY_TONE = { allow: 'text-gp-allow', ask: 'text-gp-ask', block: 'text-gp-block' } as const;
const ENTRY_DOT = { allow: 'bg-gp-allow-dot', ask: 'bg-gp-ask-dot', block: 'bg-gp-block-dot' } as const;

export function AuditScene() {
  const reduced = usePrefersReducedMotion();
  return (
    <SceneFrame label="Activity">
      <div className="relative">
        <motion.span
          aria-hidden="true"
          className="absolute bottom-6 left-[11px] top-6 w-px origin-top bg-gradient-to-b from-gp-link/70 to-gp-link/20"
          initial={reduced ? false : { scaleY: 0 }}
          animate={{ scaleY: 1 }}
          transition={{ duration: 1.1, ease: EASE_SOFT, delay: 0.2 }}
        />
        <Stagger as="ol" className="space-y-3">
          {ENTRIES.map((entry) => (
            <Item as="li" key={entry.seq} className="relative flex items-center gap-4 pl-0">
              <span className="relative z-10 grid h-6 w-6 shrink-0 place-items-center rounded-full border border-white/[0.12] bg-[#0b0c10]">
                <span className={cx('h-2 w-2 rounded-full', ENTRY_DOT[entry.tone])} />
              </span>
              <span className="flex min-w-0 flex-1 items-center gap-3 rounded-lg border border-white/[0.07] bg-white/[0.02] px-3 py-2.5">
                <span className={cx('w-[64px] shrink-0 text-[13px] font-semibold', ENTRY_TONE[entry.tone])}>
                  {entry.decision}
                </span>
                <span className="min-w-0 flex-1 truncate text-[14px] text-white">{entry.action}</span>
                <span className="hidden shrink-0 font-mono text-[12px] text-gp-fg-3 sm:inline">
                  #{entry.hash} &larr; {entry.prev}
                </span>
              </span>
            </Item>
          ))}
        </Stagger>
      </div>
      <div className="mt-5 flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-white/[0.08] pt-4 text-[13px]">
        <span className="inline-flex items-center gap-1.5 font-medium text-gp-allow">
          <Check className="h-3.5 w-3.5" aria-hidden="true" />
          Chain verified
        </span>
        <span className="inline-flex items-center gap-1.5 text-gp-fg-2">
          <Link2 className="h-3.5 w-3.5 text-gp-link" aria-hidden="true" />
          Signed checkpoint (Ed25519)
        </span>
        <span className="inline-flex items-center gap-1.5 text-gp-fg-2">
          <Download className="h-3.5 w-3.5" aria-hidden="true" />
          Export a checkpoint file
        </span>
      </div>
    </SceneFrame>
  );
}
