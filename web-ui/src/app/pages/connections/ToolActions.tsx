// The tools of one connector on its page, as workspace defaults: every action with a tick (on: agents
// that follow the default see and can call it; off: its All agents cell is Block, so for them it is
// not in MCP tools/list and any call is denied) and its own Allow / Ask / Block rule. An agent with a
// rule of its own for the action is not changed by either; the row names those agents and links to
// Permissions. A row a custom JSON policy or a hand-written policy decides is read-only here. Each row writes only its own grid cell, through the same save as the
// Permissions grid (PATCH /v1/dashboard/rules/*), which compiles, versions and logs every cell.
//
// Verb and risk tier are labels: they group the rows, set what a re-ticked tool starts with (its
// tier default), and drive the shortcuts on each group ("Turn all on", "Set all to Ask"). A shortcut
// is never stored: it writes each tool's own cell, and asks first, offering to keep the tools someone
// set by hand (a rule that differs from its tier default, or has conditions). Per-agent rules and
// conditions stay in Permissions, linked from each row.
//
// Layout: a heading with the search at its right, then one bordered panel that scrolls on its own.
// Each verb is a light section label (with its "Change all…"), and each tool is one line: tick,
// name, rule, chevron. The line opens in place into a definition list: description, tool id (with
// copy), verb and risk, inputs and the current rule. Colors are the theme tokens only (gp-fg-1 and
// friends), so the page follows the light theme too.
//
// Only workspace admins (canEdit) can change anything; everyone else sees the same list read-only.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Check, ChevronDown, Copy, Lock, Search } from 'lucide-react';
import { Button, Dialog, DialogClose, useToast } from '../../../ui';
import { VERBS, saveRuleChanges } from '../../data/api';
import {
  ALL_AGENTS,
  type ActionRule,
  type PermissionAgent,
  type Decision,
  type PermissionAction,
  type RuleChange,
  type RuleSet,
  type Tool,
  type VerbId,
} from '../../data/types';
import { DECISION_META } from '../../ui/decisions';
import { Select } from '../../ui/kit';
import { card, cx, fieldControl, textLink, toneText } from '../../ui/styles';
import { ruleOf } from '../permissions/rules';
import { isCustomized, isOn, onDecision } from './toolRules';

/** What a tool's cell holds: its decision and its own condition rows. */
type Cell = Pick<ActionRule, 'decision' | 'conditions' | 'custom' | 'overriddenBy'>;

/** A cell this page must not change: part of it is custom JSON, or a hand-written policy decides it. */
const isLocked = (cell: Cell) => cell.custom || !!cell.overriddenBy;

/** toneText for a select, which the field style would otherwise make white. Full class names, for Tailwind. */
const SELECT_TONE: Record<Decision, string> = {
  allow: '!text-gp-allow',
  ask: '!text-gp-ask',
  block: '!text-gp-block',
};

/** A shortcut on a group of tools: turn them on or off, or give them all one rule. */
type Bulk = 'on' | 'off' | Decision;

const BULK_LABEL: Record<Bulk, string> = {
  on: 'Turn all on',
  off: 'Turn all off',
  allow: 'Set all to Allow',
  ask: 'Set all to Ask for approval',
  block: 'Set all to Block',
};

/** The cell a shortcut gives one tool. */
const bulkTarget = (bulk: Bulk, action: PermissionAction, cell: Cell): Pick<Cell, 'decision' | 'conditions'> =>
  bulk === 'on'
    ? isOn(cell)
      ? cell
      : { decision: onDecision(action), conditions: [] }
    : bulk === 'off'
      ? { decision: 'block', conditions: [] }
      : { decision: bulk, conditions: cell.conditions };

const sameCell = (a: Pick<Cell, 'decision' | 'conditions'>, b: Pick<Cell, 'decision' | 'conditions'>) =>
  a.decision === b.decision && JSON.stringify(a.conditions) === JSON.stringify(b.conditions);

const RISK_LABEL: Record<string, string> = { READ: 'Read-only', WRITE: 'Writes', DESTRUCTIVE: 'Destructive' };

/** "Mixed, 2 of 3 on" for a group. */
const groupStatus = (on: number, total: number) =>
  on === total ? 'All on' : on === 0 ? 'All off' : `Mixed, ${on} of ${total} on`;

interface PendingBulk {
  bulk: Bulk;
  verb: VerbId;
  /** The tools whose cell the shortcut would change. */
  affected: PermissionAction[];
  /** Of those, the ones someone set by hand. */
  customized: PermissionAction[];
}

/** Copies a tool's id, and says so for a moment. */
const CopyId: React.FC<{ value: string }> = ({ value }) => {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async () => {
    clearTimeout(timer.current);
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      timer.current = setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  };
  return (
    <button
      type="button"
      onClick={() => void copy()}
      aria-label={copied ? `Copied ${value}` : `Copy ${value}`}
      title={copied ? 'Copied' : 'Copy'}
      className="grid h-6 w-6 shrink-0 place-items-center rounded text-gp-fg-3 transition-colors hover:bg-gp-fg-1/[0.06] hover:text-gp-fg-1"
    >
      {copied ? (
        <Check aria-hidden="true" className="h-3.5 w-3.5 text-gp-allow" />
      ) : (
        <Copy aria-hidden="true" className="h-3.5 w-3.5" />
      )}
    </button>
  );
};

/** One term and its value in an open row's definition list. */
const DefinitionRow: React.FC<{ term: string; children: React.ReactNode }> = ({ term, children }) => (
  <>
    <dt className="text-[12px]/5 text-gp-fg-3">{term}</dt>
    <dd className="min-w-0 text-[13px]/5 text-gp-fg-2">{children}</dd>
  </>
);

/**
 * One tool: a single line (tick, name, its rule, chevron) that opens in place into what it is: its
 * description, id, verb and risk, inputs and current rule, with the link to per-agent rules.
 */
const ToolRow: React.FC<{
  tool: Tool;
  action: PermissionAction;
  cell: Cell;
  verbLabel: string;
  ownRules: Array<{ agent: PermissionAgent; decision: Decision }>;
  expanded: boolean;
  canEdit: boolean;
  busy: boolean;
  onToggle: () => void;
  onTick: (on: boolean) => void;
  onDecision: (decision: Decision) => void;
}> = ({ tool, action, cell, verbLabel, ownRules, expanded, canEdit, busy, onToggle, onTick, onDecision }) => {
  const on = isOn(cell);
  const detailsId = `tool-${action.id}-details`;
  // A custom JSON rule or a hand-written policy: shown, never changed here.
  const policyLocked = isLocked(cell);
  const editable = canEdit && !policyLocked;
  const risk = RISK_LABEL[action.riskTier] ?? action.riskTier;
  return (
    <li className="border-b border-gp-line last:border-b-0">
      {/* The whole line opens the row, like its chevron; the tick and the rule keep their own clicks. */}
      <div
        className={cx(
          'flex min-h-11 cursor-pointer items-center gap-3 px-4 py-1.5 transition-colors duration-gp-fast hover:bg-gp-fg-1/[0.03]',
          expanded && 'bg-gp-fg-1/[0.03]',
        )}
        onClick={(event) => {
          if (!(event.target as HTMLElement).closest('input, select, button, a, label')) onToggle();
        }}
      >
        <input
          type="checkbox"
          className="h-4 w-4 shrink-0 cursor-pointer accent-gp-primary disabled:cursor-not-allowed"
          checked={on}
          disabled={!editable || busy}
          onChange={(event) => onTick(event.target.checked)}
          aria-label={`${action.title}: ${on ? 'on' : 'off'}`}
        />
        <p className="flex min-w-0 flex-1 items-baseline gap-2">
          <span className={cx('truncate text-sm/snug', on ? 'text-gp-fg-1' : 'text-gp-fg-3')}>{action.title}</span>
          {ownRules.length ? (
            <span className="shrink-0 text-[12px]/normal text-gp-ask">
              {ownRules.length === 1 ? '1 agent has its own rule' : `${ownRules.length} agents have their own rule`}
            </span>
          ) : null}
        </p>
        {editable ? (
          <Select
            aria-label={`Rule for ${action.title}`}
            wrapperClassName="w-[9.5rem] shrink-0"
            // The field style sets the default text color; the rule's own color wins here.
            className={cx('!h-8 !text-[13px] font-medium max-md:!min-h-0', SELECT_TONE[cell.decision])}
            value={cell.decision}
            disabled={busy}
            onChange={(event) => onDecision(event.target.value as Decision)}
          >
            {(['allow', 'ask', 'block'] as Decision[]).map((decision) => (
              <option key={decision} value={decision}>
                {DECISION_META[decision].label}
              </option>
            ))}
          </Select>
        ) : (
          <span
            className={cx(
              'inline-flex w-[9.5rem] shrink-0 items-center justify-end gap-1.5 text-[13px]/normal font-medium',
              toneText[cell.decision],
            )}
          >
            {policyLocked ? <Lock aria-hidden="true" className="h-3.5 w-3.5 text-gp-fg-3" /> : null}
            {DECISION_META[cell.decision].label}
          </span>
        )}
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={expanded}
          aria-controls={detailsId}
          aria-label={`${expanded ? 'Hide' : 'Show'} details for ${action.title}`}
          className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-gp-fg-3 transition-colors hover:bg-gp-fg-1/[0.06] hover:text-gp-fg-1"
        >
          <ChevronDown aria-hidden="true" className={cx('h-4 w-4 transition-transform', expanded && 'rotate-180')} />
        </button>
      </div>
      {expanded ? (
        <div id={detailsId} className="bg-gp-fg-1/[0.03] px-4 pb-4 pl-11 pt-1">
          <dl className="grid grid-cols-[7rem_minmax(0,1fr)] gap-x-4 gap-y-2.5 max-md:grid-cols-1 max-md:gap-y-1">
            <DefinitionRow term="Description">{action.description ?? 'No description.'}</DefinitionRow>
            <DefinitionRow term="Tool ID">
              <span className="flex items-center gap-1.5">
                <code className="break-all font-mono text-[12px]/5 text-gp-fg-1">{action.id}</code>
                <CopyId value={action.id} />
              </span>
            </DefinitionRow>
            <DefinitionRow term="Type">
              {verbLabel} · {risk}
            </DefinitionRow>
            <DefinitionRow term="Inputs">
              {action.args.length
                ? action.args.map((arg, index) => (
                    <React.Fragment key={arg}>
                      {index ? ', ' : ''}
                      <code className="font-mono text-[12px] text-gp-fg-1">{arg}</code>
                    </React.Fragment>
                  ))
                : 'None'}
            </DefinitionRow>
            <DefinitionRow term="Current rule">
              <span className={cx('font-medium', toneText[cell.decision])}>{DECISION_META[cell.decision].label}</span>
              {cell.conditions.length
                ? ` with ${cell.conditions.length} ${cell.conditions.length === 1 ? 'condition' : 'conditions'}`
                : ''}{' '}
              for all agents · starts as {DECISION_META[action.defaultDecision].label}
              {ownRules.length ? (
                <span className="mt-0.5 block text-gp-ask">
                  Own rule, not changed here:{' '}
                  {ownRules.map(({ agent, decision }) => `${agent.name} (${DECISION_META[decision].label})`).join(', ')}
                </span>
              ) : null}
              {cell.overriddenBy ? (
                <span className="mt-0.5 block text-gp-ask">
                  A hand-written policy decides this tool. Change it in Permissions.
                </span>
              ) : null}
              {cell.custom ? (
                <span className="mt-0.5 block">
                  Part of this rule is a custom JSON policy, so it can only be changed in Permissions.
                </span>
              ) : null}
            </DefinitionRow>
          </dl>
          <Link
            to={`/permissions?${new URLSearchParams({ tool: tool.id, verb: action.verb }).toString()}`}
            className={cx(textLink, 'mt-3 inline-block !text-[13px]')}
          >
            Customize per agent or add a condition
          </Link>
        </div>
      ) : null}
    </li>
  );
};

const ToolActions: React.FC<{
  tool: Tool;
  actions: PermissionAction[];
  rules: RuleSet | null;
  /** The agents, to name the ones with a rule of their own for a tool. */
  agents: PermissionAgent[];
  canEdit: boolean;
  /** After a save: reload the rules from the gateway. */
  onSaved: () => void;
}> = ({ tool, actions, rules, agents, canEdit, onSaved }) => {
  const { toast } = useToast();
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  // Saved here, ahead of the reload: what the page shows until the gateway's answer replaces it.
  const [saved, setSaved] = useState<Record<string, Pick<Cell, 'decision' | 'conditions'>>>({});
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<PendingBulk | null>(null);
  // A tool with conditions waiting for "turn it off and remove them" to be confirmed.
  const [turningOff, setTurningOff] = useState<PermissionAction | null>(null);
  // Fresh rules from the gateway replace what was saved here.
  const [rulesSeen, setRulesSeen] = useState(rules);
  if (rules !== rulesSeen) {
    setRulesSeen(rules);
    setSaved({});
  }

  const own = useMemo(() => actions.filter((action) => action.toolId === tool.id), [actions, tool.id]);
  const cellOf = (action: PermissionAction): Cell => {
    const rule = rules ? ruleOf(rules, ALL_AGENTS, action.id) : null;
    const base: Cell = rule ?? { decision: action.defaultDecision, conditions: [], custom: false, overriddenBy: null };
    return saved[action.id] ? { ...base, ...saved[action.id] } : base;
  };

  const save = async (changes: Array<{ action: PermissionAction; cell: Pick<Cell, 'decision' | 'conditions'> }>) => {
    const real = changes.filter(({ action, cell }) => !sameCell(cellOf(action), cell));
    if (!real.length) return;
    const before = saved;
    setSaved((current) => ({ ...current, ...Object.fromEntries(real.map(({ action, cell }) => [action.id, cell])) }));
    setBusy(true);
    try {
      const wire: RuleChange[] = real.map(({ action, cell }) => ({
        actionId: action.id,
        decision: cell.decision,
        conditions: cell.conditions,
      }));
      await saveRuleChanges(ALL_AGENTS, wire);
      toast({
        title: real.length === 1 ? `${real[0].action.title}: saved` : `${real.length} tools saved`,
        tone: 'success',
      });
      onSaved();
    } catch (error) {
      setSaved(before);
      toast({
        title: "Couldn't save",
        description: error instanceof Error ? error.message : 'Try again.',
        tone: 'error',
      });
    } finally {
      setBusy(false);
    }
  };

  // Off is a Block with no conditions (a condition could still let a call through). Taking a tool's
  // conditions away asks first; on brings back its tier default.
  const turnOff = (action: PermissionAction) => void save([{ action, cell: { decision: 'block', conditions: [] } }]);
  const tick = (action: PermissionAction, on: boolean) => {
    if (on) void save([{ action, cell: { decision: onDecision(action), conditions: [] } }]);
    else if (cellOf(action).conditions.length) setTurningOff(action);
    else turnOff(action);
  };

  /** The agents with a rule of their own for this action, which the workspace default doesn't reach. */
  const ownRulesOf = (action: PermissionAction) =>
    rules
      ? agents.flatMap((agent) => {
          if (agent.id === ALL_AGENTS) return [];
          const rule = rules[agent.id]?.[action.id];
          return rule?.source === 'own' ? [{ agent, decision: rule.decision }] : [];
        })
      : [];
  const setDecision = (action: PermissionAction, decision: Decision) =>
    void save([{ action, cell: { decision, conditions: cellOf(action).conditions } }]);

  const startBulk = (verb: VerbId, bulk: Bulk) => {
    const group = own.filter((action) => action.verb === verb && !isLocked(cellOf(action)));
    const affected = group.filter((action) => !sameCell(cellOf(action), bulkTarget(bulk, action, cellOf(action))));
    if (!affected.length) {
      toast({ title: 'Nothing to change', description: 'Every tool in this group is already set that way.' });
      return;
    }
    setPending({ bulk, verb, affected, customized: affected.filter((action) => isCustomized(action, cellOf(action))) });
  };

  const runBulk = (keepCustomized: boolean) => {
    if (!pending) return;
    const targets = keepCustomized
      ? pending.affected.filter((action) => !pending.customized.includes(action))
      : pending.affected;
    setPending(null);
    void save(targets.map((action) => ({ action, cell: bulkTarget(pending.bulk, action, cellOf(action)) })));
  };

  const needle = query.trim().toLowerCase();
  const shown = own.filter(
    (action) =>
      !needle ||
      action.title.toLowerCase().includes(needle) ||
      action.id.toLowerCase().includes(needle) ||
      (action.description ?? '').toLowerCase().includes(needle),
  );
  // Alphabetical inside each verb, so a long list reads like an index.
  const groups = VERBS.map((verb) => ({
    verb,
    rows: shown
      .filter((action) => action.verb === verb.id)
      .sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' })),
  })).filter((group) => group.rows.length);
  const onCount = own.filter((action) => isOn(cellOf(action))).length;
  const toggleOpen = (id: string) =>
    setOpen((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const headingId = `tool-${tool.id}-actions`;

  return (
    <section aria-labelledby={headingId} className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h2 id={headingId} className="text-base/tight font-semibold text-gp-fg-1">
          Tools{' '}
          <span className="font-normal text-gp-fg-2">
            ({onCount} of {own.length} on)
          </span>
        </h2>
        <label className="relative w-60 max-md:w-full">
          <span className="sr-only">Search {tool.name} tools</span>
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gp-fg-3"
          />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search tools…"
            className={cx(fieldControl, '!h-9 w-full pl-9 !text-sm')}
          />
        </label>
      </div>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-[13px]/normal text-gp-fg-2">
        <p>
          {canEdit
            ? 'Workspace defaults. Unticked tools are blocked and hidden for every agent without a rule of its own.'
            : 'Only workspace admins can change these.'}
        </p>
        <Link to="/permissions" className={cx(textLink, '!text-[13px]')}>
          Advanced rules
        </Link>
      </div>

      {/* Scroll-contained, so a connector with dozens of tools doesn't push the page away. */}
      <div className={cx(card, 'overflow-hidden')}>
        <div className="max-h-[min(560px,70vh)] overflow-y-auto [scrollbar-color:rgb(var(--gp-fg-1)/0.18)_transparent] [scrollbar-width:thin]">
          {groups.length ? (
            groups.map(({ verb, rows }) => {
              const all = own.filter((action) => action.verb === verb.id);
              const on = all.filter((action) => isOn(cellOf(action))).length;
              return (
                <section key={verb.id} aria-label={`${verb.label} tools`}>
                  {/* A light section label, not a header bar: the rows are the content. */}
                  <div className="sticky top-0 z-[1] flex min-h-9 items-center justify-between gap-3 border-b border-gp-line bg-gp-card px-4 py-1">
                    <h3 className="text-[12px]/normal font-medium text-gp-fg-3">
                      <span className="text-gp-fg-2">{verb.label}</span> · {groupStatus(on, all.length)}
                    </h3>
                    {canEdit ? (
                      <Select
                        aria-label={`Change all ${verb.label} tools`}
                        title={`Change every ${verb.label} tool at once`}
                        wrapperClassName="w-36 shrink-0"
                        className="!h-7 !border-transparent !bg-transparent !pl-2 !text-[12px] !text-gp-fg-2 hover:!border-gp-line max-md:!min-h-0"
                        value=""
                        disabled={busy}
                        onChange={(event) => {
                          if (event.target.value) startBulk(verb.id, event.target.value as Bulk);
                        }}
                      >
                        <option value="">Change all…</option>
                        {(Object.keys(BULK_LABEL) as Bulk[]).map((bulk) => (
                          <option key={bulk} value={bulk}>
                            {BULK_LABEL[bulk]}
                          </option>
                        ))}
                      </Select>
                    ) : null}
                  </div>
                  <ul aria-label={`${verb.label} tools`}>
                    {rows.map((action) => (
                      <ToolRow
                        key={action.id}
                        tool={tool}
                        action={action}
                        cell={cellOf(action)}
                        verbLabel={verb.label}
                        ownRules={ownRulesOf(action)}
                        expanded={open.has(action.id)}
                        canEdit={canEdit}
                        busy={busy}
                        onToggle={() => toggleOpen(action.id)}
                        onTick={(next) => tick(action, next)}
                        onDecision={(decision) => setDecision(action, decision)}
                      />
                    ))}
                  </ul>
                </section>
              );
            })
          ) : (
            <p className="px-4 py-5 text-sm/normal text-gp-fg-2">
              {own.length ? 'No tools match your search.' : `Gatepoint lists no tools for ${tool.name}.`}
            </p>
          )}
        </div>
      </div>

      <Dialog
        open={pending !== null}
        onOpenChange={(next) => {
          if (!next) setPending(null);
        }}
        title={
          pending
            ? `${BULK_LABEL[pending.bulk]} for ${VERBS.find((verb) => verb.id === pending.verb)?.label ?? ''} tools?`
            : 'Change tools'
        }
        description={
          pending
            ? `This changes ${pending.affected.length} ${pending.affected.length === 1 ? 'tool' : 'tools'}, each in its own rule. Nothing is stored for the group.`
            : undefined
        }
        footer={
          pending ? (
            <>
              <DialogClose asChild>
                <Button variant="secondary">Cancel</Button>
              </DialogClose>
              {pending.customized.length ? (
                <>
                  <Button variant="secondary" onClick={() => runBulk(false)}>
                    Change all {pending.affected.length}
                  </Button>
                  {pending.customized.length < pending.affected.length ? (
                    <Button variant="primary" onClick={() => runBulk(true)}>
                      Keep my {pending.customized.length}, change the rest
                    </Button>
                  ) : null}
                </>
              ) : (
                <Button variant="primary" onClick={() => runBulk(false)}>
                  Change {pending.affected.length}
                </Button>
              )}
            </>
          ) : undefined
        }
      >
        {pending?.customized.length ? (
          <div>
            <p>
              You set these by hand. Keep them as they are?
              {pending.bulk === 'off' && pending.customized.some((action) => cellOf(action).conditions.length)
                ? ' Turning a tool off removes its conditions.'
                : ''}
            </p>
            <ul aria-label="Tools you set by hand" className="mt-2 flex flex-col gap-1">
              {pending.customized.map((action) => (
                <li key={action.id}>
                  <span className="text-gp-fg-1">{action.title}</span>: {DECISION_META[cellOf(action).decision].label}
                  {cellOf(action).conditions.length ? ', with conditions' : ''}
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <p>{pending?.affected.map((action) => action.title).join(', ')}.</p>
        )}
      </Dialog>

      <Dialog
        open={turningOff !== null}
        onOpenChange={(next) => {
          if (!next) setTurningOff(null);
        }}
        title={turningOff ? `Turn off ${turningOff.title}?` : 'Turn off'}
        description="Off blocks it for every agent without a rule of its own, and removes its conditions. Turning it back on brings back its starting rule, not the conditions."
        footer={
          <>
            <DialogClose asChild>
              <Button variant="secondary">Cancel</Button>
            </DialogClose>
            <Button
              variant="danger"
              onClick={() => {
                const action = turningOff;
                setTurningOff(null);
                if (action) turnOff(action);
              }}
            >
              Turn off and remove conditions
            </Button>
          </>
        }
      >
        {turningOff ? (
          <p>
            {turningOff.title} has {cellOf(turningOff).conditions.length}{' '}
            {cellOf(turningOff).conditions.length === 1 ? 'condition' : 'conditions'}. To keep them, set its rule to
            Block instead of unticking it.
          </p>
        ) : null}
      </Dialog>
    </section>
  );
};

export default ToolActions;
