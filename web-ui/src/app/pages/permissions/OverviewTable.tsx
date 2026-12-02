import React, { useRef, useState } from 'react';
import {
  Calendar,
  Check,
  ChevronRight,
  Github,
  HardDrive,
  Lock,
  Mail,
  Minus,
  Plug,
  RotateCcw,
  type LucideIcon,
} from 'lucide-react';
import { actionLabel } from '../../data/actionLabels';
import { ALL_AGENTS, type PermissionsData, type Tool, type VerbId } from '../../data/types';
import { Status } from '../../ui/kit';
import { button, cx, iconButton, tableScroll } from '../../ui/styles';
import { ROLL_UP_LABEL, scopeName, toolChanged, verbCell, type VerbCell } from './grid';

const TOOL_ICONS: Record<string, LucideIcon> = {
  gmail: Mail,
  github: Github,
  calendar: Calendar,
  drive: HardDrive,
};

/** What the cell's accessible name adds after its position: its state, where it comes from, its conditions. */
function cellStatus(cell: VerbCell, isDefault: boolean): string {
  const parts: string[] = [ROLL_UP_LABEL[cell.rollUp].toLowerCase()];
  if (cell.custom) parts.push('custom JSON policy, read-only');
  else if (cell.overriddenBy.length) parts.push('decided by a hand-written policy');
  if (!isDefault) {
    if (cell.inherits === 'all') parts.push('from the workspace default');
    else if (cell.inherits === 'some') parts.push('partly set for this agent');
    else parts.push('set for this agent');
  }
  if (cell.conditionCount)
    parts.push(`${cell.conditionCount} ${cell.conditionCount === 1 ? 'condition' : 'conditions'}`);
  return parts.join(', ');
}

/** The checkbox drawing: empty (off), ticked (on), a dash (mixed). The label next to it says which. */
const Box: React.FC<{ cell: VerbCell }> = ({ cell }) => (
  <span
    aria-hidden="true"
    className={cx(
      'grid h-[18px] w-[18px] shrink-0 place-items-center rounded-[4px] border-2 [&_svg]:h-3 [&_svg]:w-3',
      cell.rollUp === 'off'
        ? 'border-white/40 bg-transparent'
        : cell.rollUp === 'mixed'
          ? 'border-gp-link bg-transparent text-gp-link'
          : 'border-gp-primary bg-gp-primary text-white',
    )}
  >
    {cell.rollUp === 'mixed' ? <Minus strokeWidth={3.5} /> : cell.rollUp === 'off' ? null : <Check strokeWidth={3.5} />}
  </span>
);

const LABEL_TONE: Record<VerbCell['rollUp'], string> = {
  none: 'text-gp-fg-3',
  off: 'text-gp-fg-2',
  allow: 'text-white',
  ask: 'text-gp-ask',
  mixed: 'text-white',
};

export interface CellTarget {
  toolId: string;
  verb: VerbId;
}

/**
 * The overview for one scope: one row per connector, one checkbox cell per verb. Arrow keys move
 * between cells, Space toggles one, Enter opens the connector's panel at that verb, and Delete
 * (on an agent) resets a cell to the workspace default.
 */
const OverviewTable: React.FC<{
  data: PermissionsData;
  agentId: string;
  tools: Tool[];
  onToggle: (cell: VerbCell) => void;
  onOpen: (toolId: string, verb: VerbId | null) => void;
  onReset: (toolId: string, verb: VerbId | null) => void;
}> = ({ data, agentId, tools, onToggle, onOpen, onReset }) => {
  const table = useRef<HTMLTableElement>(null);
  const isDefault = agentId === ALL_AGENTS;
  const scope = scopeName(data, agentId);
  const [active, setActive] = useState<{ row: number; col: number }>({ row: 0, col: 0 });

  const cells = tools.map((tool) => data.verbs.map((verb) => verbCell(data, data.rules, agentId, tool.id, verb.id)));
  const focusable = (row: number, col: number) => cells[row]?.[col] && cells[row][col].rollUp !== 'none';
  // The one cell in the tab order: the last one used, or the first that has actions.
  const first = (() => {
    if (focusable(active.row, active.col)) return active;
    for (let row = 0; row < cells.length; row++) {
      for (let col = 0; col < data.verbs.length; col++) if (focusable(row, col)) return { row, col };
    }
    return null;
  })();

  const focusCell = (row: number, col: number) => {
    setActive({ row, col });
    table.current?.querySelector<HTMLElement>(`[data-r="${row}"][data-c="${col}"]`)?.focus();
  };

  const move = (row: number, col: number, dRow: number, dCol: number) => {
    let r = row + dRow;
    let c = col + dCol;
    while (r >= 0 && r < cells.length && c >= 0 && c < data.verbs.length) {
      if (focusable(r, c)) {
        focusCell(r, c);
        return;
      }
      r += dRow;
      c += dCol;
    }
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, row: number, col: number) => {
    const cell = cells[row][col];
    const step = ({ ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0] } as const)[
      event.key as 'ArrowLeft'
    ];
    if (step) {
      event.preventDefault();
      move(row, col, step[0], step[1]);
    } else if (event.key === ' ') {
      // Space toggles here, not on keyup as a button's click would.
      event.preventDefault();
      onToggle(cell);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      onOpen(cell.toolId, cell.verb);
    } else if ((event.key === 'Delete' || event.key === 'Backspace') && !isDefault && cell.inherits !== 'all') {
      event.preventDefault();
      onReset(cell.toolId, cell.verb);
    }
  };

  return (
    <div className={tableScroll}>
      <table ref={table} className="w-full min-w-[860px] border-collapse text-left">
        <caption className="sr-only">
          {scope}: what each connector&apos;s actions may do, by verb. Space toggles a cell, Enter opens its details.
        </caption>
        <thead>
          <tr>
            <th
              scope="col"
              className="sticky left-0 z-[1] bg-gp-raised px-5 py-2.5 text-[13px]/normal font-medium text-gp-fg-2"
            >
              Connector
            </th>
            {data.verbs.map((verb) => (
              <th
                key={verb.id}
                scope="col"
                className="whitespace-nowrap bg-gp-raised px-2 py-2.5 text-[13px]/normal font-medium text-gp-fg-2"
              >
                {verb.label}
              </th>
            ))}
            <th scope="col" className="bg-gp-raised px-5 py-2.5">
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {tools.map((tool, row) => {
            const Icon = TOOL_ICONS[tool.id] ?? Plug;
            const changed = !isDefault && toolChanged(data, data.rules, agentId, tool.id);
            return (
              <tr key={tool.id} className="border-t border-gp-line" data-tool-row={tool.id}>
                <th
                  scope="row"
                  className="sticky left-0 z-[1] min-w-[190px] bg-gp-card px-5 py-3 text-left align-middle font-normal max-md:min-w-[150px] max-md:px-4"
                >
                  <span className="flex items-center gap-3">
                    <span
                      aria-hidden="true"
                      className="grid h-8 w-8 shrink-0 place-items-center rounded-md border border-gp-line bg-gp-well text-gp-fg-2 [&_svg]:h-4 [&_svg]:w-4 max-md:hidden"
                    >
                      <Icon />
                    </span>
                    <span className="min-w-0">
                      <span className="block text-[15px]/snug font-semibold text-white">{tool.name}</span>
                      {tool.connected === undefined ? null : (
                        <Status tone={tool.connected ? 'done' : 'neutral'} className="!text-[13px]">
                          {tool.connected ? 'Connected' : 'Not connected'}
                        </Status>
                      )}
                    </span>
                  </span>
                </th>
                {cells[row].map((cell, col) => {
                  const verb = data.verbs[col];
                  if (cell.rollUp === 'none') {
                    return (
                      <td key={verb.id} className="px-2 py-2 align-middle">
                        <span
                          className="block px-3 text-sm/normal text-gp-fg-3"
                          title={`${tool.name} has no ${verb.label} actions`}
                        >
                          <span aria-hidden="true">–</span>
                          <span className="sr-only">
                            {tool.name} has no {verb.label} actions
                          </span>
                        </span>
                      </td>
                    );
                  }
                  const inherited = !isDefault && cell.inherits === 'all';
                  const readOnly = !data.canEdit || cell.custom;
                  const named = actionLabel(tool, verb.id, verb.label);
                  const isActive = first?.row === row && first?.col === col;
                  return (
                    <td key={verb.id} className="px-2 py-2 align-middle">
                      <button
                        type="button"
                        role="checkbox"
                        aria-checked={cell.rollUp === 'mixed' ? 'mixed' : cell.allTicked ? 'true' : 'false'}
                        aria-readonly={readOnly || undefined}
                        aria-label={`${scope} · ${tool.name} · ${verb.label}: ${cellStatus(cell, isDefault)}`}
                        title={`${named}: ${cell.actions.map((a) => a.title).join(', ')}`}
                        tabIndex={isActive ? 0 : -1}
                        data-r={row}
                        data-c={col}
                        data-cell={`${tool.id}.${verb.id}`}
                        onFocus={() => setActive({ row, col })}
                        onClick={() => onToggle(cell)}
                        onKeyDown={(event) => onKeyDown(event, row, col)}
                        onKeyUp={(event) => {
                          if (event.key === ' ') event.preventDefault();
                        }}
                        className={cx(
                          'flex min-h-[48px] w-full min-w-[112px] items-center gap-2.5 rounded-md border px-3 py-1.5 text-left transition-colors duration-gp-fast motion-reduce:transition-none',
                          inherited
                            ? 'border-dashed border-white/[0.14] opacity-70 hover:opacity-100'
                            : 'border-white/[0.1] bg-white/[0.03] hover:border-white/25',
                          readOnly && 'cursor-default',
                        )}
                      >
                        {cell.custom ? (
                          <Lock className="h-4 w-4 shrink-0 text-gp-fg-2" aria-hidden="true" />
                        ) : (
                          <Box cell={cell} />
                        )}
                        <span className="min-w-0" aria-hidden="true">
                          <span
                            className={cx(
                              'flex items-center gap-1 whitespace-nowrap text-sm/snug font-semibold',
                              LABEL_TONE[cell.rollUp],
                            )}
                          >
                            {cell.rollUp === 'ask' ? 'Ask' : ROLL_UP_LABEL[cell.rollUp]}
                            {cell.conditionCount ? (
                              <span className="font-medium text-gp-link" data-testid="condition-count">
                                ·{cell.conditionCount}
                              </span>
                            ) : null}
                          </span>
                          {isDefault ? null : (
                            <span className="block whitespace-nowrap text-[13px]/snug text-gp-fg-2">
                              {cell.inherits === 'all'
                                ? 'default'
                                : cell.inherits === 'some'
                                  ? 'partly set'
                                  : 'set here'}
                            </span>
                          )}
                        </span>
                      </button>
                    </td>
                  );
                })}
                <td className="whitespace-nowrap px-5 py-2 text-right align-middle max-md:px-3">
                  <span className="inline-flex items-center gap-1">
                    {changed && data.canEdit ? (
                      <button
                        type="button"
                        className={button('ghost', 'sm')}
                        aria-label={`Reset ${tool.name} to the workspace default for ${scope}`}
                        onClick={() => onReset(tool.id, null)}
                      >
                        <RotateCcw aria-hidden="true" />
                        <span className="max-lg:sr-only">Reset to default</span>
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className={iconButton}
                      aria-label={`Open ${tool.name} details`}
                      onClick={() => onOpen(tool.id, null)}
                    >
                      <ChevronRight aria-hidden="true" />
                    </button>
                  </span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};

export default OverviewTable;
