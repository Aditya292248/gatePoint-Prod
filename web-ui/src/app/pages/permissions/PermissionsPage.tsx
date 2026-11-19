import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import {
  ChevronsLeftRight,
  ChevronsRightLeft,
  Eye,
  FilePlus,
  ListFilter,
  Lock,
  Pencil,
  Send,
  Trash2,
  type LucideIcon,
} from 'lucide-react';
import { clearRules, fetchPermissions, removePolicies, saveRules } from '../../data/api';
import {
  ALL_AGENTS,
  type Decision,
  type PermissionAgent,
  type PermissionsData,
  type RuleCondition,
  type Tool,
  type Verb,
  type VerbId,
} from '../../data/types';
import { useResource } from '../../data/useResource';
import PageHead from '../../shell/PageHead';
import { DECISION_META, DECISIONS } from '../../ui/decisions';
import Drawer from '../../ui/Drawer';
import { Dot, Pill, Tile } from '../../ui/primitives';
import { button, card, cx, iconButton, kbd, pillBase, pillNeutral, tone } from '../../ui/styles';
import { useToast } from '../../ui/toastContext';
import CellDrawerBody, { type CellSave, type CellTarget } from './CellDrawer';
import {
  applyRemoval,
  applyUpdates,
  cellConditionSentences,
  cellPhrase,
  cycledUpdates,
  describeDecision,
  resolveCell,
  type ResolvedCell,
} from './rules';

const VERB_ICONS: Record<VerbId, LucideIcon> = {
  read: Eye,
  create: FilePlus,
  update: Pencil,
  send: Send,
  delete: Trash2,
};

/** "Google Calendar and Drive": later names drop a first word they share with the first one. */
const listToolNames = (names: string[]) => {
  const prefix = names[0]?.split(' ')[0];
  const shortened = names.map((n, i) =>
    i > 0 && prefix && n.startsWith(`${prefix} `) && names.every((x) => x.startsWith(`${prefix} `))
      ? n.slice(prefix.length + 1)
      : n,
  );
  if (shortened.length <= 1) return shortened.join('');
  return `${shortened.slice(0, -1).join(', ')} and ${shortened[shortened.length - 1]}`;
};

const legendSwatch = 'h-3.5 w-3.5 rounded border';

const Legend: React.FC<{ canEdit: boolean }> = ({ canEdit }) => (
  <div className="flex flex-wrap items-center justify-between gap-3.5">
    <div className="flex flex-wrap gap-4">
      <span className="inline-flex items-center gap-1.5 text-[12.5px] text-gray-400">
        <span className={cx(legendSwatch, 'border-gp-allow-tint/30 bg-gp-allow-tint/10')} />
        Allow
      </span>
      <span className="inline-flex items-center gap-1.5 text-[12.5px] text-gray-400">
        <span className={cx(legendSwatch, 'border-gp-ask-tint/30 bg-gp-ask-tint/10')} />
        Ask me
      </span>
      <span className="inline-flex items-center gap-1.5 text-[12.5px] text-gray-400">
        <span className={cx(legendSwatch, 'border-gp-block-tint/30 bg-gp-block-tint/10')} />
        Block
      </span>
      <span className="inline-flex items-center gap-1.5 text-[12.5px] text-gray-400">
        <span className={cx(legendSwatch, 'border-dashed border-gray-500')} />
        Same as All agents
      </span>
    </div>
    <div className="flex flex-wrap gap-[18px] text-xs/normal text-gray-500 max-[640px]:hidden">
      <span className="inline-flex items-center gap-1.5">
        {canEdit ? 'Click a cell for conditions' : 'Click a cell for details'}
      </span>
      {canEdit ? (
        <span className="inline-flex items-center gap-1.5">
          <kbd className={kbd}>Space</kbd> cycles
        </span>
      ) : null}
      <span className="inline-flex items-center gap-1.5">
        <kbd className={kbd}>←</kbd>
        <kbd className={kbd}>→</kbd>
        <kbd className={kbd}>↑</kbd>
        <kbd className={kbd}>↓</kbd> move
      </span>
    </div>
  </div>
);

const dimClass = 'opacity-50 hover:opacity-[.85] focus-within:opacity-[.85]';

const ToolHeader: React.FC<{ tool: Tool; open: boolean; onToggle: () => void }> = ({ tool, open, onToggle }) => {
  if (!open) {
    return (
      <th
        rowSpan={2}
        scope="col"
        className="min-w-[170px] border-b border-l border-gp-muted/60 px-3.5 pb-2.5 pt-3.5 text-left align-top font-medium"
      >
        <span className="flex items-center gap-2.5 text-sm/normal font-semibold">
          <Tile icon={tool.icon} />
          <span>
            {tool.name}
            <span className="block text-xs/normal font-medium text-gray-500">Not connected</span>
          </span>
        </span>
        <button type="button" className={cx(button('ghost', 'sm'), 'mt-2')} onClick={onToggle}>
          <ChevronsLeftRight aria-hidden="true" />
          Set rules ahead
        </button>
      </th>
    );
  }
  return (
    <th
      colSpan={5}
      scope="colgroup"
      className={cx(
        'border-b border-l border-gp-muted/60 px-3 pb-2.5 pt-3.5 text-left align-middle font-medium',
        tool.connected === false && dimClass,
      )}
    >
      <span className="flex items-center gap-2.5 text-sm/normal font-semibold">
        <Tile icon={tool.icon} />
        {tool.name}
        {tool.connected === true ? (
          <Pill decision="allow" className="!h-[21px] !px-2 !py-0 !text-[11px]">
            <Dot decision="allow" />
            Connected
          </Pill>
        ) : tool.connected === false ? (
          <>
            <Link to="/connections" className={cx(pillBase, pillNeutral, '!h-[21px] !px-2 !py-0 !text-[11px]')}>
              Not connected
            </Link>
            <button
              type="button"
              className={cx(iconButton, 'ml-auto !h-[26px] !w-[26px]')}
              aria-label={`Collapse ${tool.name}`}
              onClick={onToggle}
            >
              <ChevronsRightLeft aria-hidden="true" />
            </button>
          </>
        ) : null}
      </span>
    </th>
  );
};

/** The short note under a cell's decision. */
function cellNote(cell: ResolvedCell): string {
  if (cell.custom) return 'edited as JSON';
  if (cell.overriddenBy.length) return 'set by a policy';
  if (cell.mixed) return 'varies by action';
  if (cell.conditionCount) return `${cell.conditionCount} ${cell.conditionCount === 1 ? 'condition' : 'conditions'}`;
  return cell.inherit ? 'default' : ' ';
}

const Cell: React.FC<{
  agent: PermissionAgent;
  tool: Tool;
  verb: Verb;
  cell: ResolvedCell;
  row: number;
  col: number;
}> = ({ agent, tool, verb, cell, row, col }) => {
  const position = {
    'data-agent': agent.id,
    'data-tool': tool.id,
    'data-verb': verb.id,
    'data-r': row,
    'data-c': col,
  };

  if (cell.decision === null) {
    return (
      <button
        type="button"
        {...position}
        aria-disabled="true"
        aria-label={`${agent.name}, ${tool.name} ${verb.label}: no actions yet`}
        title={`${tool.name} has no ${verb.label.toLowerCase()} actions yet`}
        className="flex w-full min-w-[84px] cursor-default flex-col items-start gap-px rounded-[9px] border border-dashed border-gp-muted/50 px-[9px] py-[7px] text-left"
      >
        <span className="text-[12.5px] font-semibold text-gray-600">—</span>
        <span className="text-[11px] leading-[1.3] text-gray-600">no actions yet</span>
      </button>
    );
  }

  const meta = DECISION_META[cell.decision];
  const Icon = meta.icon;
  const noteText = cellNote(cell);
  const extra = noteText.trim() && noteText !== 'default' ? `, ${noteText}` : '';
  // Condition rows in words, so the cell never reads as a plain Allow when some requests are asked about.
  const conditions = cell.conditionCount && !cell.custom ? cellConditionSentences(cell) : [];
  const conditionText = conditions.length ? `: ${conditions.join('; ')}` : '';
  const label = `${agent.name}, ${tool.name} ${verb.label}: ${meta.label}${extra}${conditionText}${cell.inherit ? ', same as All agents' : ''}`;
  const decisionText = describeDecision(cell.decision, cellPhrase(cell.actions, verb.label));
  return (
    <button
      type="button"
      {...position}
      aria-label={label}
      title={conditions.length ? `${decisionText}. ${conditions.join('. ')}.` : decisionText}
      className={cx(
        'flex w-full min-w-[84px] cursor-pointer flex-col items-start gap-px rounded-[9px] border px-[9px] py-[7px] text-left transition-[background-color,border-color,transform] duration-150 hover:-translate-y-px',
        tone[cell.decision],
        cell.inherit && '!border-dashed !bg-transparent',
      )}
    >
      <span
        className={cx(
          'inline-flex items-center gap-[5px] text-[12.5px] font-semibold [&_svg]:h-[13px] [&_svg]:w-[13px]',
          cell.inherit && 'opacity-[.78]',
        )}
      >
        {cell.custom ? <Lock strokeWidth={2.4} aria-hidden="true" /> : <Icon strokeWidth={2.4} aria-hidden="true" />}
        {meta.label}
      </span>
      {conditions.length ? (
        <span
          data-testid="condition-badge"
          className="inline-flex max-w-[120px] items-center gap-1 text-[11px] leading-[1.3] text-gray-300 [&_svg]:h-[11px] [&_svg]:w-[11px] [&_svg]:shrink-0"
        >
          <ListFilter aria-hidden="true" />
          <span className="truncate">{noteText}</span>
        </span>
      ) : (
        <span className="max-w-[120px] truncate text-[11px] leading-[1.3] text-gray-500">{noteText}</span>
      )}
    </button>
  );
};

const PermissionGrid: React.FC<{
  data: PermissionsData;
  onOpenCell: (target: CellTarget) => void;
  onCycle: (target: CellTarget) => void;
  flash: { row: number; col: number; n: number } | null;
}> = ({ data, onOpenCell, onCycle, flash }) => {
  const table = useRef<HTMLTableElement>(null);
  const [open, setOpen] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(data.tools.map((t) => [t.id, t.connected !== false])),
  );
  const toggle = (id: string) => setOpen((o) => ({ ...o, [id]: !o[id] }));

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

  const targetOf = (el: HTMLElement): CellTarget | null =>
    el.getAttribute('aria-disabled') === 'true'
      ? null
      : { agentId: el.dataset.agent!, toolId: el.dataset.tool!, verb: el.dataset.verb as VerbId };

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
      const target = targetOf(cell);
      if (target) onCycle(target);
    }
  };

  const onKeyUp = (event: React.KeyboardEvent<HTMLTableElement>) => {
    if (event.key === ' ' && (event.target as HTMLElement).closest('button[data-r]')) event.preventDefault();
  };

  const onClick = (event: React.MouseEvent<HTMLTableElement>) => {
    const cell = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-r]');
    const target = cell && targetOf(cell);
    if (target) onOpenCell(target);
  };

  return (
    <div className="overflow-x-auto rounded-2xl border border-gp-muted/60 bg-[#0e0e0e]">
      <table
        ref={table}
        className="w-full min-w-[980px] border-separate border-spacing-0"
        onKeyDown={onKeyDown}
        onKeyUp={onKeyUp}
        onClick={onClick}
      >
        <caption className="sr-only">Permissions by agent, tool and action</caption>
        <thead>
          <tr>
            <th
              rowSpan={2}
              scope="col"
              className="sticky left-0 z-[2] border-b border-r border-gp-muted/60 bg-[#0e0e0e] px-[18px] py-3.5 text-left align-middle text-xs/normal font-medium text-gray-500 max-[640px]:p-3"
            >
              Agent
            </th>
            {data.tools.map((tool) => (
              <ToolHeader key={tool.id} tool={tool} open={open[tool.id]} onToggle={() => toggle(tool.id)} />
            ))}
          </tr>
          <tr>
            {data.tools.flatMap((tool) =>
              open[tool.id]
                ? data.verbs.map((verb, i) => {
                    const Icon = VERB_ICONS[verb.id];
                    return (
                      <th
                        key={`${tool.id}.${verb.id}`}
                        scope="col"
                        className={cx(
                          'whitespace-nowrap border-b border-gp-muted/60 px-2 py-[9px] text-left align-middle text-[11.5px] font-medium tracking-[.02em] text-gray-500',
                          i === 0 && 'border-l',
                          tool.connected === false && dimClass,
                        )}
                      >
                        <span className="inline-flex items-center gap-[5px]">
                          <Icon className="h-[13px] w-[13px]" aria-hidden="true" />
                          {verb.label}
                        </span>
                      </th>
                    );
                  })
                : [],
            )}
          </tr>
        </thead>
        <tbody>
          {data.agents.map((agent, row) => {
            const isDefault = agent.id === ALL_AGENTS;
            const rowBorder = row > 0 && 'border-t border-gp-muted/60';
            let col = 0;
            return (
              <tr key={agent.id} id={`agent-${agent.id}`}>
                <td
                  className={cx(
                    'sticky left-0 z-[2] min-w-[210px] border-r border-gp-muted/60 px-[18px] py-3.5 align-middle max-[640px]:min-w-[132px] max-[640px]:p-3',
                    isDefault ? 'bg-[#0f1218]' : 'bg-[#0e0e0e]',
                    rowBorder,
                  )}
                >
                  <span className="flex items-center gap-2.5">
                    <Tile
                      icon={agent.icon}
                      className={cx(
                        'max-[640px]:hidden',
                        isDefault && '!border-gp-primary/30 !bg-gp-primary/20 !text-gp-primary',
                      )}
                    />
                    <span>
                      <b className="block text-sm/normal font-semibold">{agent.name}</b>
                      <span className="text-[11.5px] text-gray-500 max-[640px]:hidden">{agent.sub}</span>
                    </span>
                  </span>
                </td>
                {data.tools.map((tool) => {
                  if (!open[tool.id]) {
                    return (
                      <td
                        key={tool.id}
                        className={cx(
                          'border-l border-gp-muted/60 py-2 pl-2 pr-3.5 align-middle',
                          isDefault
                            ? 'bg-gp-primary/[0.035]'
                            : 'bg-[repeating-linear-gradient(135deg,transparent_0_8px,rgba(255,255,255,0.018)_8px_16px)]',
                          rowBorder,
                        )}
                      >
                        <span className="text-xs/normal text-gray-500">
                          {isDefault ? 'Defaults ready' : 'Same as All agents'}
                        </span>
                      </td>
                    );
                  }
                  return data.verbs.map((verb, i) => {
                    const cellCol = col++;
                    return (
                      <td
                        key={`${tool.id}.${verb.id}`}
                        className={cx(
                          'px-[5px] py-2 align-middle',
                          i === 0 && 'border-l border-gp-muted/60 pl-2',
                          isDefault && 'bg-gp-primary/[0.035]',
                          tool.connected === false && dimClass,
                          rowBorder,
                        )}
                      >
                        <Cell
                          agent={agent}
                          tool={tool}
                          verb={verb}
                          cell={resolveCell(data, data.rules, agent.id, tool.id, verb.id)}
                          row={row}
                          col={cellCol}
                        />
                      </td>
                    );
                  });
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};

const SUMMARY_TITLES: Record<Decision, string> = {
  allow: 'Runs on its own',
  ask: 'Asks you first',
  block: 'Blocked',
};

/** What the All agents row does, by decision: "Gmail: Read, Create". */
const SummaryRow: React.FC<{ data: PermissionsData }> = ({ data }) => (
  <div className="grid grid-cols-3 gap-3.5 max-[860px]:grid-cols-1">
    {DECISIONS.map((decision) => {
      const Icon = DECISION_META[decision].icon;
      const parts = data.tools.flatMap((tool) => {
        const verbs = data.verbs.filter((verb) => {
          const cell = resolveCell(data, data.rules, ALL_AGENTS, tool.id, verb.id);
          return cell.decision === decision && !cell.mixed;
        });
        return verbs.length ? [`${tool.name}: ${verbs.map((verb) => verb.label).join(', ')}`] : [];
      });
      return (
        <div key={decision} className={cx(card, 'flex items-start gap-3 px-[18px] py-4')}>
          <Pill decision={decision} className="!px-[7px] !py-0">
            <Icon aria-hidden="true" />
          </Pill>
          <div>
            <b className="block text-sm/normal">{SUMMARY_TITLES[decision]}</b>
            <p className="mt-0.5 text-[12.5px] text-gray-400">
              {parts.length ? `${parts.join(' · ')}, for every agent without its own rule.` : 'Nothing by default.'}
            </p>
          </div>
        </div>
      );
    })}
  </div>
);

const toastMessage = (error: unknown) =>
  error instanceof Error && error.message ? error.message : 'The rule could not be saved. Try again.';

const PermissionsPage: React.FC = () => {
  const resource = useResource(fetchPermissions);
  const toast = useToast();
  // The grid as the page shows it: the last answer from the gateway, plus saves still in flight.
  const [view, setView] = useState<PermissionsData | null>(null);
  const [editing, setEditing] = useState<{ target: CellTarget; n: number } | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [flash, setFlash] = useState<{ row: number; col: number; n: number } | null>(null);
  const lastCell = useRef<{ row: number; col: number } | null>(null);
  // Saves run one at a time, in order; the grid reloads from the gateway once none are left.
  const queue = useRef<Promise<void>>(Promise.resolve());
  const pending = useRef(0);
  // The grid as the gateway has confirmed it: the last load plus each write it accepted. Shown
  // when a reload fails, so a rule that was never saved does not stay on screen.
  const confirmed = useRef<PermissionsData | null>(null);
  // The first failure of the current run of saves; later successes do not hide its toast.
  const runError = useRef<string | null>(null);

  const data = view ?? (resource.status === 'ready' ? resource.data : null);

  const persist = useCallback(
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
              ? `${failed} The rules could not be reloaded either, so the grid shows what was last saved.`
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

  const closeDrawer = useCallback(() => setDrawerOpen(false), []);

  const cycle = (t: CellTarget) => {
    if (!data) return;
    if (!data.canEdit) {
      toast('Only workspace admins can change rules.', { tone: 'error' });
      return;
    }
    const cell = resolveCell(data, data.rules, t.agentId, t.toolId, t.verb);
    if (cell.custom) {
      toast('This rule was edited as JSON, so the grid cannot change it. Open it to remove the custom rule.', {
        tone: 'error',
      });
      return;
    }
    if (cell.ownConditionCount > 0 || cell.mixed || cell.overriddenBy.length) {
      // Its conditions were written for its current decision, its actions differ (one keypress would
      // give them all the same, maybe looser, decision), or a hand-written policy decides it so a
      // change would not take effect. The drawer explains each; change it there.
      openCell(t);
      return;
    }
    const updates = cycledUpdates(cell);
    persist(t.agentId, { kind: 'save', updates }, `${DECISION_META[updates[0].decision].label} · saved`);
    const pos = cellPosition(t);
    if (pos) setFlash((f) => ({ ...pos, n: (f?.n ?? 0) + 1 }));
  };

  if (!data) {
    return resource.status === 'error' ? (
      <p className="text-sm/normal text-gp-block" role="alert">
        Could not load the rules: {resource.error.message}
      </p>
    ) : null;
  }

  const unconnected = data.tools.filter((t) => t.connected === false).map((t) => t.name);

  return (
    <>
      <PageHead
        title="Permissions"
        lede={
          data.canEdit
            ? 'Choose what each agent may do in each tool. Start with the defaults in the top row; give an agent its own rule only where it needs one.'
            : 'What each agent may do in each tool. Only workspace admins can change these rules.'
        }
        actions={
          data.canEdit ? undefined : (
            <span className={cx(pillBase, pillNeutral, 'self-center')}>
              <Lock aria-hidden="true" />
              View only
            </span>
          )
        }
      />
      <SummaryRow data={data} />
      <Legend canEdit={data.canEdit} />
      <PermissionGrid data={data} onOpenCell={openCell} onCycle={cycle} flash={flash} />
      {unconnected.length ? (
        <p className="text-xs/normal text-gray-500">
          {listToolNames(unconnected)} {unconnected.length === 1 ? "isn't" : "aren't"} connected yet. Rules you set for
          them apply once someone connects them.
        </p>
      ) : null}

      <Drawer open={drawerOpen} onClose={closeDrawer} labelledBy="cell-drawer-title">
        {editing ? (
          <CellDrawerBody
            key={editing.n}
            data={data}
            target={editing.target}
            onClose={closeDrawer}
            onSave={(save) => {
              persist(
                editing.target.agentId,
                save,
                save.kind === 'remove'
                  ? 'Removed. New requests use the grid now.'
                  : 'Saved. New requests use this rule now.',
              );
              setDrawerOpen(false);
              const pos = lastCell.current;
              if (pos) window.setTimeout(() => setFlash((f) => ({ ...pos, n: (f?.n ?? 0) + 1 })), 0);
            }}
          />
        ) : null}
      </Drawer>
    </>
  );
};

export default PermissionsPage;
