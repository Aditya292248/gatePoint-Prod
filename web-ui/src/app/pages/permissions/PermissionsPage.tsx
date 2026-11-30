import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Lock, ShieldCheck } from 'lucide-react';
import { Dialog, DialogClose, EmptyState, Skeleton } from '../../../ui';
import { clearRules, fetchPermissions, removePolicies, saveRules } from '../../data/api';
import { actionLabel } from '../../data/actionLabels';
import {
  ALL_AGENTS,
  type PermissionAgent,
  type PermissionsData,
  type RuleCondition,
  type VerbId,
} from '../../data/types';
import { useResource } from '../../data/useResource';
import PageHead from '../../shell/PageHead';
import { DECISION_META } from '../../ui/decisions';
import { LoadError, Notice, Panel, Select } from '../../ui/kit';
import { button, cx, kbd, tableScroll, tone } from '../../ui/styles';
import { useToast } from '../../ui/toastContext';
import CellDrawer, { type CellSave, type CellTarget } from './CellDrawer';
import {
  applyRemoval,
  applyUpdates,
  cellActions,
  cellConditionSentences,
  cellPhrase,
  cycledUpdates,
  describeDecision,
  resolveCell,
  type ResolvedCell,
} from './rules';

type Scope = 'all' | 'defaults';

/** What the table calls a row: the workspace default, or the agent by name. */
const rowName = (agent: PermissionAgent) => (agent.id === ALL_AGENTS ? 'Workspace default' : agent.name);
const rowSub = (agent: PermissionAgent) => (agent.id === ALL_AGENTS ? 'Every agent unless overridden' : agent.sub);

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The small notes under a cell's decision: why it reads as it does. */
function cellNotes(cell: ResolvedCell, isDefault: boolean): string[] {
  const notes: string[] = [];
  if (!isDefault && !cell.inherit) notes.push('Exception');
  if (cell.custom) notes.push('Custom policy');
  else if (cell.overriddenBy.length) notes.push('Set by a policy');
  if (cell.mixed) notes.push('Varies by action');
  if (cell.conditionCount && !cell.custom && !cell.inherit) {
    notes.push(plural(cell.conditionCount, 'condition', 'conditions'));
  }
  return notes;
}

/**
 * One cell of the table, as a button that opens the editor. The workspace default row shows its
 * decision; an agent shows "Inherited" while it follows the default, else its exception's decision.
 */
const RuleCell: React.FC<{
  agent: PermissionAgent;
  toolId: string;
  verb: VerbId;
  action: string;
  cell: ResolvedCell;
  row: number;
  col: number;
}> = ({ agent, toolId, verb, action, cell, row, col }) => {
  if (cell.decision === null) return null;
  const isDefault = agent.id === ALL_AGENTS;
  const decision = DECISION_META[cell.decision].label;
  const notes = cellNotes(cell, isDefault);
  // Condition rows in words, so the cell never reads as a plain Allow when some requests are asked about.
  const conditions = cell.conditionCount && !cell.custom ? cellConditionSentences(cell) : [];
  const conditionText = conditions.length ? `: ${conditions.join('; ')}` : '';
  const status = cell.inherit ? `Inherited: ${decision}` : decision;
  const extra = [
    !isDefault && !cell.inherit ? 'exception' : null,
    cell.custom ? 'custom policy' : cell.overriddenBy.length ? 'set by a policy' : null,
    cell.mixed ? 'varies by action' : null,
    conditions.length ? plural(cell.conditionCount, 'condition', 'conditions') : null,
  ].filter(Boolean);
  const label = `${rowName(agent)}, ${action}: ${[status, ...extra].join(', ')}${conditionText}`;
  const sentence = describeDecision(cell.decision, cellPhrase(cell.actions, action));
  const title = [cell.inherit ? `Follows the workspace default. ${sentence}` : sentence, ...conditions].join('. ');

  return (
    <button
      type="button"
      data-agent={agent.id}
      data-tool={toolId}
      data-verb={verb}
      data-r={row}
      data-c={col}
      aria-label={label}
      title={`${title}.`}
      className={cx(
        'inline-flex min-h-9 max-w-full flex-col items-start justify-center rounded-md border px-3 py-1.5 text-left transition-colors duration-gp-fast max-md:min-h-[44px] max-md:items-end max-md:text-right',
        cell.inherit
          ? 'border-transparent text-gp-fg-2 hover:bg-white/[0.05] hover:text-white'
          : cx(tone[cell.decision], 'hover:brightness-125'),
      )}
    >
      <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-sm/snug font-semibold">
        {cell.custom ? <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /> : null}
        {cell.inherit ? 'Inherited' : decision}
      </span>
      {notes.length ? (
        <span
          data-testid={cell.conditionCount && !cell.custom && !cell.inherit ? 'condition-badge' : undefined}
          className="mt-0.5 whitespace-nowrap text-[13px]/snug font-normal text-gp-fg-2"
        >
          {notes.join(' · ')}
        </span>
      ) : null}
    </button>
  );
};

const RulesTable: React.FC<{
  data: PermissionsData;
  toolId: string;
  scope: Scope;
  onOpenCell: (target: CellTarget) => void;
  onCycle: (target: CellTarget) => void;
  flash: { row: number; col: number; n: number } | null;
}> = ({ data, toolId, scope, onOpenCell, onCycle, flash }) => {
  const table = useRef<HTMLTableElement>(null);
  const tool = data.tools.find((t) => t.id === toolId)!;
  // One column per verb the tool has actions for: Gmail has none to update or delete.
  const verbs = data.verbs.filter((verb) => cellActions(data, toolId, verb.id).length > 0);
  const defaults = data.agents.filter((agent) => agent.id === ALL_AGENTS);
  const rows = scope === 'defaults' ? defaults : [...defaults, ...data.agents.filter((a) => a.id !== ALL_AGENTS)];

  // A link like /permissions#agent-<id> (from the Agents page) brings that agent's row into view.
  const { hash } = useLocation();
  useEffect(() => {
    if (!hash.startsWith('#agent-')) return;
    let id = hash.slice(1);
    try {
      id = decodeURIComponent(id);
    } catch {
      // A malformed link: use it as it is.
    }
    document.getElementById(id)?.scrollIntoView?.({ block: 'center' });
  }, [hash]);

  useEffect(() => {
    if (!flash) return;
    const el = table.current?.querySelector<HTMLButtonElement>(`[data-r="${flash.row}"][data-c="${flash.col}"]`);
    if (!el) return;
    el.focus();
    el.classList.remove('gp-cell-flash');
    void el.offsetWidth;
    el.classList.add('gp-cell-flash');
  }, [flash]);

  const targetOf = (el: HTMLElement): CellTarget => ({
    agentId: el.dataset.agent!,
    toolId: el.dataset.tool!,
    verb: el.dataset.verb as VerbId,
  });

  const onKeyDown = (event: React.KeyboardEvent<HTMLTableElement>) => {
    const cell = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-r]');
    if (!cell) return;
    const row = Number(cell.dataset.r);
    const col = Number(cell.dataset.c);
    const move = ({ ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0] } as const)[
      event.key as 'ArrowLeft'
    ];
    if (move) {
      event.preventDefault();
      table.current
        ?.querySelector<HTMLButtonElement>(`[data-r="${row + move[0]}"][data-c="${col + move[1]}"]`)
        ?.focus();
    } else if (event.key === ' ') {
      event.preventDefault();
      onCycle(targetOf(cell));
    }
  };

  const onKeyUp = (event: React.KeyboardEvent<HTMLTableElement>) => {
    if (event.key === ' ' && (event.target as HTMLElement).closest('button[data-r]')) event.preventDefault();
  };

  const onClick = (event: React.MouseEvent<HTMLTableElement>) => {
    const cell = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-r]');
    if (cell) onOpenCell(targetOf(cell));
  };

  if (!verbs.length) {
    return (
      <EmptyState
        icon={ShieldCheck}
        title={`${tool.name} has no actions yet`}
        description="Rules appear here once the connector offers actions agents can request."
      />
    );
  }

  return (
    <div className={tableScroll}>
      <table
        ref={table}
        className="w-full border-collapse text-left max-md:block"
        onKeyDown={onKeyDown}
        onKeyUp={onKeyUp}
        onClick={onClick}
      >
        <caption className="sr-only">{tool.name} permissions: the workspace default and each agent, by action</caption>
        <thead className="max-md:hidden">
          <tr>
            <th scope="col" className="bg-gp-raised px-5 py-2.5 text-[13px]/normal font-medium text-gp-fg-2">
              Applies to
            </th>
            {verbs.map((verb) => (
              <th
                key={verb.id}
                scope="col"
                className="whitespace-nowrap bg-gp-raised px-4 py-2.5 text-[13px]/normal font-medium text-gp-fg-2 last:pr-5"
              >
                {actionLabel(tool.id, verb.id, verb.label)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="max-md:block">
          {rows.map((agent, row) => (
            <tr
              key={agent.id}
              id={`agent-${agent.id}`}
              className="border-t border-gp-line first:border-t-0 md:first:border-t max-md:block"
            >
              <th
                scope="row"
                className="min-w-[200px] px-5 py-3.5 text-left align-middle font-normal max-md:block max-md:min-w-0 max-md:bg-gp-raised max-md:px-4"
              >
                <span className="block text-[15px]/snug font-semibold text-white">{rowName(agent)}</span>
                <span className="mt-0.5 block text-[13px]/normal text-gp-fg-2">{rowSub(agent)}</span>
              </th>
              {verbs.map((verb, col) => {
                const action = actionLabel(tool.id, verb.id, verb.label);
                return (
                  <td
                    key={verb.id}
                    className="px-4 py-3 align-middle last:pr-5 max-md:flex max-md:items-center max-md:justify-between max-md:gap-4 max-md:border-t max-md:border-gp-line max-md:py-2 max-md:pl-4 max-md:pr-4"
                  >
                    <span aria-hidden="true" className="text-sm/normal text-gp-fg-2 md:hidden">
                      {action}
                    </span>
                    <RuleCell
                      agent={agent}
                      toolId={tool.id}
                      verb={verb.id}
                      action={action}
                      cell={resolveCell(data, data.rules, agent.id, tool.id, verb.id)}
                      row={row}
                      col={col}
                    />
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};

/** "How rules work": the three decisions, and how the workspace default and exceptions combine. */
const RuleHelp: React.FC<{ canEdit: boolean }> = ({ canEdit }) => {
  const heading = 'text-base/snug font-semibold text-white';
  return (
    <Dialog
      trigger={
        <button type="button" className={button('ghost')}>
          How rules work
        </button>
      }
      title="How rules work"
      footer={
        <DialogClose asChild>
          <button type="button" className={button('default')}>
            Done
          </button>
        </DialogClose>
      }
    >
      <div className="flex flex-col gap-5">
        <section>
          <h3 className={heading}>Allow</h3>
          <p className="mt-1">The agent&apos;s request runs right away, without asking anyone.</p>
        </section>
        <section>
          <h3 className={heading}>Ask for approval</h3>
          <p className="mt-1">
            The request waits in Approvals until a person approves or denies it. Nothing runs before that.
          </p>
        </section>
        <section>
          <h3 className={heading}>Block</h3>
          <p className="mt-1">The request is refused and never runs.</p>
        </section>
        <section>
          <h3 className={heading}>Workspace default and exceptions</h3>
          <p className="mt-1">
            The workspace default applies to every agent. An agent shows Inherited while it follows the default; give it
            an exception to decide differently for that agent only. Turn on Same as workspace default in the editor to
            remove an exception.
          </p>
        </section>
        <section>
          <h3 className={heading}>Conditions</h3>
          <p className="mt-1">
            A condition gives matching requests a different result, for example asking for approval when a recipient is
            outside your organization. Conditions on the workspace default apply to agents that inherit it.
          </p>
        </section>
        {canEdit ? (
          <section>
            <h3 className={heading}>Keyboard</h3>
            <p className="mt-1">
              <kbd className={kbd}>Space</kbd> moves a cell to its next decision. The arrow keys move between cells.
            </p>
          </section>
        ) : null}
      </div>
    </Dialog>
  );
};

const toastMessage = (error: unknown) =>
  error instanceof Error && error.message ? error.message : 'The rule could not be saved. Try again.';

const PermissionsView: React.FC<{ onRetry: () => void }> = ({ onRetry }) => {
  const resource = useResource(fetchPermissions);
  const toast = useToast();
  // The table as the page shows it: the last answer from the gateway, plus saves still in flight.
  const [view, setView] = useState<PermissionsData | null>(null);
  const [editing, setEditing] = useState<{ target: CellTarget; n: number } | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [flash, setFlash] = useState<{ row: number; col: number; n: number } | null>(null);
  const [toolId, setToolId] = useState<string | null>(null);
  const [scope, setScope] = useState<Scope>('all');
  const lastCell = useRef<{ row: number; col: number } | null>(null);
  // Saves run one at a time, in order; the table reloads from the gateway once none are left.
  const queue = useRef<Promise<void>>(Promise.resolve());
  const pending = useRef(0);
  // The rules as the gateway has confirmed them: the last load plus each write it accepted. Shown
  // when a reload fails, so a rule that was never saved does not stay on screen.
  const confirmed = useRef<PermissionsData | null>(null);
  // The first failure of the current run of saves; later successes do not hide its toast.
  const runError = useRef<string | null>(null);

  const data = view ?? (resource.status === 'ready' ? resource.data : null);

  const persist = useCallback(
    // `agentId` is the scope being saved: ALL_AGENTS for the workspace default, else that agent's exception.
    (agentId: string, save: CellSave, success: string) => {
      const loaded = resource.status === 'ready' ? resource.data : null;
      // What a removed policy leaves behind is only known once the gateway answers, so it is not shown early.
      const updates =
        save.kind === 'save'
          ? save.updates
          : save.kind === 'clear'
            ? save.actionIds.map((actionId) => ({ actionId, decision: null, conditions: [] as RuleCondition[] }))
            : [];
      if (updates.length) {
        setView((current) => {
          const base = current ?? loaded;
          return base ? { ...base, rules: applyUpdates(base.rules, agentId, updates) } : current;
        });
      }

      pending.current += 1;
      queue.current = queue.current.then(async () => {
        confirmed.current ??= loaded;
        const accepted = (index: number) => {
          const known = confirmed.current;
          if (known) confirmed.current = { ...known, rules: applyUpdates(known.rules, agentId, [updates[index]]) };
        };
        try {
          if (save.kind === 'save') await saveRules(agentId, save.updates, accepted);
          else if (save.kind === 'clear') await clearRules(agentId, save.actionIds, accepted);
          else
            await removePolicies(save.policyIds, (removed) => {
              // Shown if the reload below fails, so a removed custom rule does not come back on screen.
              const known = confirmed.current;
              if (known) confirmed.current = { ...known, rules: applyRemoval(known.rules, removed) };
            });
          if (!runError.current) toast(success);
        } catch (error) {
          runError.current ??= toastMessage(error);
          toast(runError.current, { tone: 'error' });
        } finally {
          pending.current -= 1;
        }
        if (pending.current > 0) return;

        const failed = runError.current;
        runError.current = null;
        try {
          const fresh = await fetchPermissions();
          confirmed.current = fresh;
          if (pending.current === 0) setView(fresh);
        } catch (error) {
          if (pending.current === 0 && confirmed.current) setView(confirmed.current);
          toast(
            failed
              ? `${failed} The rules could not be reloaded either, so the table shows what was last saved.`
              : `Could not reload the rules: ${toastMessage(error)}`,
            { tone: 'error' },
          );
        }
      });
    },
    [resource, toast],
  );

  const cellPosition = (t: CellTarget) => {
    const el = document.querySelector<HTMLElement>(
      `button[data-agent="${CSS.escape(t.agentId)}"][data-tool="${CSS.escape(t.toolId)}"][data-verb="${t.verb}"]`,
    );
    return el ? { row: Number(el.dataset.r), col: Number(el.dataset.c) } : null;
  };

  const openCell = (t: CellTarget) => {
    lastCell.current = cellPosition(t);
    setEditing((e) => ({ target: t, n: (e?.n ?? 0) + 1 }));
    setDrawerOpen(true);
  };

  const cycle = (t: CellTarget) => {
    if (!data) return;
    if (!data.canEdit) {
      toast('Only workspace admins can change rules.', { tone: 'error' });
      return;
    }
    const cell = resolveCell(data, data.rules, t.agentId, t.toolId, t.verb);
    if (cell.custom) {
      toast('This rule is a custom policy edited as JSON, so it cannot be changed here. Open it to remove it.', {
        tone: 'error',
      });
      return;
    }
    if (cell.ownConditionCount > 0 || cell.mixed || cell.overriddenBy.length) {
      // Its conditions were written for its current decision, its actions differ (one keypress would
      // give them all the same, maybe looser, decision), or a hand-written policy decides it so a
      // change would not take effect. The editor explains each; change it there.
      openCell(t);
      return;
    }
    const updates = cycledUpdates(cell);
    persist(t.agentId, { kind: 'save', updates }, `${DECISION_META[updates[0].decision].label} · saved`);
    const pos = cellPosition(t);
    if (pos) setFlash((f) => ({ ...pos, n: (f?.n ?? 0) + 1 }));
  };

  const head = <PageHead title="Permissions" lede="Set workspace defaults and agent-specific exceptions." />;

  if (!data) {
    return (
      <>
        {head}
        {resource.status === 'error' ? (
          <Panel>
            <LoadError what="the rules" error={resource.error} onRetry={onRetry} />
          </Panel>
        ) : (
          <Panel aria-busy="true" aria-label="Loading the rules">
            <div className="flex flex-col gap-4 p-5">
              {[0, 1, 2].map((i) => (
                <Skeleton key={i} className="h-10 w-full" />
              ))}
            </div>
          </Panel>
        )}
      </>
    );
  }

  const tool = data.tools.find((t) => t.id === toolId) ?? data.tools[0];

  return (
    <>
      {head}
      {data.canEdit ? null : (
        <Notice icon={Lock} title="View only" role="note">
          Only workspace admins can change rules. You can open any rule to see its details.
        </Notice>
      )}

      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            {tool ? (
              <Select aria-label="Tool" value={tool.id} onChange={(e) => setToolId(e.target.value)}>
                {data.tools.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </Select>
            ) : null}
            <Select aria-label="Scope" value={scope} onChange={(e) => setScope(e.target.value as Scope)}>
              <option value="all">All agents</option>
              <option value="defaults">Workspace defaults</option>
            </Select>
          </div>
          <RuleHelp canEdit={data.canEdit} />
        </div>

        <Panel>
          {tool ? (
            <RulesTable
              data={data}
              toolId={tool.id}
              scope={scope}
              onOpenCell={openCell}
              onCycle={cycle}
              flash={flash}
            />
          ) : (
            <EmptyState
              icon={ShieldCheck}
              title="No tools to set rules for yet"
              description="Connect a tool account first. Its actions then appear here with workspace defaults."
              action={
                <Link to="/connections" className={button('primary')}>
                  Go to Connections
                </Link>
              }
            />
          )}
        </Panel>

        {tool ? (
          <p className="text-sm/normal text-gp-fg-2">
            Inherited follows the workspace default. Select a cell to{' '}
            {data.canEdit ? 'change it or add conditions' : 'see its details'}.
            {tool.connected === false
              ? ` ${tool.name} isn't connected yet; rules you set apply once someone connects it.`
              : ''}
          </p>
        ) : null}
      </div>

      {editing ? (
        <CellDrawer
          key={editing.n}
          open={drawerOpen}
          onOpenChange={setDrawerOpen}
          data={data}
          target={editing.target}
          onSave={(save) => {
            // Saved to the scope the editor was opened for: the workspace default or this agent only.
            persist(
              editing.target.agentId,
              save,
              save.kind === 'remove'
                ? 'Removed. New requests use the rules on this page now.'
                : 'Saved. New requests use this rule now.',
            );
            setDrawerOpen(false);
            const pos = lastCell.current;
            if (pos) window.setTimeout(() => setFlash((f) => ({ ...pos, n: (f?.n ?? 0) + 1 })), 0);
          }}
        />
      ) : null}
    </>
  );
};

/** The page; "Try again" after a failed load starts it over. */
const PermissionsPage: React.FC = () => {
  const [attempt, setAttempt] = useState(0);
  return <PermissionsView key={attempt} onRetry={() => setAttempt((n) => n + 1)} />;
};

export default PermissionsPage;
