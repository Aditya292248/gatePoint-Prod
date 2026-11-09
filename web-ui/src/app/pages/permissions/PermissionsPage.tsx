import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ChevronsLeftRight,
  ChevronsRightLeft,
  Eye,
  FilePlus,
  Pencil,
  Send,
  Trash2,
  type LucideIcon,
} from 'lucide-react';
import { fetchPermissions, SAMPLE_DATA, saveRule } from '../../data/api';
import {
  ALL_AGENTS,
  type PermissionAgent,
  type PermissionsData,
  type Rule,
  type RuleSet,
  type Tool,
  type Verb,
  type VerbId,
} from '../../data/types';
import { useResource } from '../../data/useResource';
import PageHead from '../../shell/PageHead';
import { DECISION_META } from '../../ui/decisions';
import Drawer from '../../ui/Drawer';
import SampleDataTag from '../../ui/SampleDataTag';
import { Dot, Pill, Tile } from '../../ui/primitives';
import { button, card, cx, iconButton, kbd, pillBase, pillNeutral, tone } from '../../ui/styles';
import { useToast } from '../../ui/toastContext';
import CellDrawerBody, { type CellTarget } from './CellDrawer';
import { cycledRule, describeRule, resolveRule, ruleKey, type ResolvedRule } from './rules';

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

const Legend = () => (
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
      <span className="inline-flex items-center gap-1.5">Click a cell for conditions</span>
      <span className="inline-flex items-center gap-1.5">
        <kbd className={kbd}>Space</kbd> cycles
      </span>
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
        !tool.connected && dimClass,
      )}
    >
      <span className="flex items-center gap-2.5 text-sm/normal font-semibold">
        <Tile icon={tool.icon} />
        {tool.name}
        {tool.connected ? (
          <Pill decision="allow" className="!h-[21px] !px-2 !py-0 !text-[11px]">
            <Dot decision="allow" />
            Connected
          </Pill>
        ) : (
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
        )}
      </span>
    </th>
  );
};

const Cell: React.FC<{
  agent: PermissionAgent;
  tool: Tool;
  verb: Verb;
  rules: RuleSet;
  phrase: string;
  row: number;
  col: number;
}> = ({ agent, tool, verb, rules, phrase, row, col }) => {
  const r = resolveRule(rules, agent.id, ruleKey(tool.id, verb.id));
  const meta = DECISION_META[r.decision];
  const Icon = meta.icon;
  const label = `${agent.name}, ${tool.name} ${verb.label}: ${meta.label}${r.short ? `, ${r.short}` : ''}${
    r.inherit ? ', same as All agents' : ''
  }`;
  return (
    <button
      type="button"
      data-agent={agent.id}
      data-tool={tool.id}
      data-verb={verb.id}
      data-r={row}
      data-c={col}
      aria-label={label}
      title={describeRule(r, phrase)}
      className={cx(
        'flex w-full min-w-[84px] cursor-pointer flex-col items-start gap-px rounded-[9px] border px-[9px] py-[7px] text-left transition-[background-color,border-color,transform] duration-150 hover:-translate-y-px',
        tone[r.decision],
        r.inherit && '!border-dashed !bg-transparent',
      )}
    >
      <span
        className={cx(
          'inline-flex items-center gap-[5px] text-[12.5px] font-semibold [&_svg]:h-[13px] [&_svg]:w-[13px]',
          r.inherit && 'opacity-[.78]',
        )}
      >
        <Icon strokeWidth={2.4} aria-hidden="true" />
        {meta.label}
      </span>
      <span className="max-w-[120px] truncate text-[11px] leading-[1.3] text-gray-500">
        {r.short || (r.inherit ? 'default' : ' ')}
      </span>
    </button>
  );
};

const PermissionGrid: React.FC<{
  data: PermissionsData;
  rules: RuleSet;
  onOpenCell: (target: CellTarget) => void;
  onCycle: (target: CellTarget) => void;
  flash: { row: number; col: number; n: number } | null;
}> = ({ data, rules, onOpenCell, onCycle, flash }) => {
  const table = useRef<HTMLTableElement>(null);
  const [open, setOpen] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(data.tools.map((t) => [t.id, t.connected])),
  );
  const toggle = (id: string) => setOpen((o) => ({ ...o, [id]: !o[id] }));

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
                          !tool.connected && dimClass,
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
              <tr key={agent.id}>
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
                    const key = ruleKey(tool.id, verb.id);
                    const cellCol = col++;
                    return (
                      <td
                        key={key}
                        className={cx(
                          'px-[5px] py-2 align-middle',
                          i === 0 && 'border-l border-gp-muted/60 pl-2',
                          isDefault && 'bg-gp-primary/[0.035]',
                          !tool.connected && dimClass,
                          rowBorder,
                        )}
                      >
                        <Cell
                          agent={agent}
                          tool={tool}
                          verb={verb}
                          rules={rules}
                          phrase={data.phrases[key] ?? verb.label.toLowerCase()}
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

const SummaryRow: React.FC<{ data: PermissionsData }> = ({ data }) => (
  <div className="grid grid-cols-3 gap-3.5 max-[860px]:grid-cols-1">
    {data.summary.map((item) => {
      const Icon = DECISION_META[item.decision].icon;
      return (
        <div key={item.title} className={cx(card, 'flex items-start gap-3 px-[18px] py-4')}>
          <Pill decision={item.decision} className="!px-[7px] !py-0">
            <Icon aria-hidden="true" />
          </Pill>
          <div>
            <b className="block text-sm/normal">{item.title}</b>
            <p className="mt-0.5 text-[12.5px] text-gray-400">{item.body}</p>
          </div>
        </div>
      );
    })}
  </div>
);

const PermissionsPage: React.FC = () => {
  const resource = useResource(fetchPermissions);
  const toast = useToast();
  const [rules, setRules] = useState<RuleSet | null>(null);
  const [editing, setEditing] = useState<{ target: CellTarget; base: ResolvedRule; n: number } | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [flash, setFlash] = useState<{ row: number; col: number; n: number } | null>(null);
  const lastCell = useRef<{ row: number; col: number } | null>(null);

  const data = resource.status === 'ready' ? resource.data : null;
  const currentRules = rules ?? data?.rules ?? null;

  const writeRule = useCallback(
    (agentId: string, key: string, rule: Rule | null) => {
      setRules((prev) => {
        const base = prev ?? data?.rules ?? {};
        const agentRules = { ...base[agentId] };
        if (rule) agentRules[key] = rule;
        else delete agentRules[key];
        return { ...base, [agentId]: agentRules };
      });
      void saveRule(agentId, key, rule);
    },
    [data],
  );

  const cellPosition = (t: CellTarget) => {
    const el = document.querySelector<HTMLElement>(
      `button[data-agent="${t.agentId}"][data-tool="${t.toolId}"][data-verb="${t.verb}"]`,
    );
    return el ? { row: Number(el.dataset.r), col: Number(el.dataset.c) } : null;
  };

  const openCell = (t: CellTarget) => {
    if (!currentRules) return;
    lastCell.current = cellPosition(t);
    const base = resolveRule(currentRules, t.agentId, ruleKey(t.toolId, t.verb));
    setEditing((e) => ({ target: t, base, n: (e?.n ?? 0) + 1 }));
    setDrawerOpen(true);
  };

  const closeDrawer = useCallback(() => setDrawerOpen(false), []);

  const cycle = (t: CellTarget) => {
    if (!currentRules) return;
    const key = ruleKey(t.toolId, t.verb);
    const rule = cycledRule(resolveRule(currentRules, t.agentId, key), resolveRule(data?.rules ?? {}, t.agentId, key));
    const next = rule.decision;
    writeRule(t.agentId, key, rule);
    const pos = cellPosition(t);
    if (pos) setFlash((f) => ({ ...pos, n: (f?.n ?? 0) + 1 }));
    toast(`${DECISION_META[next].label} · saved`);
  };

  if (!data || !currentRules) {
    return resource.status === 'error' ? (
      <p className="text-sm/normal text-gp-block">{resource.error.message}</p>
    ) : null;
  }

  const unconnected = data.tools.filter((t) => !t.connected).map((t) => t.name);

  return (
    <>
      <PageHead
        title="Permissions"
        lede="Choose what each agent may do in each tool. Start with the defaults in the top row; give an agent its own rule only where it needs one."
        actions={SAMPLE_DATA.permissions ? <SampleDataTag /> : undefined}
      />
      <SummaryRow data={data} />
      <Legend />
      <PermissionGrid data={data} rules={currentRules} onOpenCell={openCell} onCycle={cycle} flash={flash} />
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
            data={{ ...data, rules: currentRules }}
            target={editing.target}
            base={editing.base}
            onClose={closeDrawer}
            onSave={(rule) => {
              writeRule(editing.target.agentId, ruleKey(editing.target.toolId, editing.target.verb), rule);
              setDrawerOpen(false);
              toast('Saved. New requests use this rule now.');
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
