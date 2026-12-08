import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { Info, Lock, Search, ShieldCheck, Users } from 'lucide-react';
import { Dialog, DialogClose, EmptyState, Skeleton } from '../../../ui';
import { fetchPermissions, removePolicies, saveRuleChanges } from '../../data/api';
import { ALL_AGENTS, type PermissionsData, type RuleChange, type VerbId } from '../../data/types';
import { useResource } from '../../data/useResource';
import PageHead from '../../shell/PageHead';
import { LoadError, Notice, Panel, Select } from '../../ui/kit';
import { button, cx, fieldControl, kbd } from '../../ui/styles';
import { useToast } from '../../ui/toastContext';
import { fetchConnections } from '../connections/api';
import ConnectorPanel from './ConnectorPanel';
import {
  PRESETS,
  affectedSentence,
  agentSummary,
  applyChanges,
  currentPreset,
  isBulk,
  planPreset,
  planReset,
  planVerbToggle,
  scopeName,
  toolChanged,
  toolMatches,
  type ChangePlan,
  type PresetId,
  type VerbCell,
} from './grid';
import OverviewTable from './OverviewTable';
import { applyRemoval, cellActions } from './rules';

/** A change waiting for the admin's confirmation. */
interface PendingPlan {
  title: string;
  plan: ChangePlan;
  agentId: string;
  success: string;
}

type SaveState = 'idle' | 'saving' | 'saved' | 'failed';

/** "#agent-<id>" from a link on the Agents page, or null. */
function agentFromHash(hash: string): string | null {
  if (!hash.startsWith('#agent-')) return null;
  try {
    return decodeURIComponent(hash.slice('#agent-'.length));
  } catch {
    return hash.slice('#agent-'.length);
  }
}

const toastMessage = (error: unknown) =>
  error instanceof Error && error.message ? error.message : 'The rules could not be saved. Try again.';

/** How rules work: the checkboxes, Ask first, the workspace default, conditions and the keyboard. */
const RuleHelp: React.FC<{ canEdit: boolean }> = ({ canEdit }) => {
  const heading = 'text-base/snug font-semibold text-gp-fg-1';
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
          <h3 className={heading}>Ticked, Ask first, off</h3>
          <p className="mt-1">
            A ticked action runs right away. Ticked with Ask first, it waits in Approvals until a person approves it.
            Unticked, it is blocked and never runs.
          </p>
        </section>
        <section>
          <h3 className={heading}>Verb columns</h3>
          <p className="mt-1">
            Each connector&apos;s actions fall under Read, Create, Update, Send / Share or Delete. A cell sums up the
            actions under its verb: Mixed means they differ, and ·2 means two conditions apply. Clicking it turns all of
            them on or off and keeps their conditions. When that changes more than one action, you see each one and
            apply it yourself. To set one action on its own, open the connector (›).
          </p>
        </section>
        <section>
          <h3 className={heading}>Workspace default and agents</h3>
          <p className="mt-1">
            The workspace default applies to every agent. Pick an agent to give it its own settings: values it takes
            from the default are dashed and marked default, values set for it are solid. Reset to default removes its
            own setting.
          </p>
        </section>
        <section>
          <h3 className={heading}>Conditions</h3>
          <p className="mt-1">
            A condition gives matching requests a different result, for example asking for approval when a recipient is
            outside your organization. Open a connector (›) to add or remove them. Each action offers the presets of its
            own facts, such as Only these repos where it names a repository. To use a condition on other actions too,
            copy it: only actions with the same fact can take it.
          </p>
        </section>
        {canEdit ? (
          <section>
            <h3 className={heading}>Keyboard</h3>
            <p className="mt-1">
              The arrow keys move between cells. <kbd className={kbd}>Space</kbd> toggles a cell,{' '}
              <kbd className={kbd}>Enter</kbd> opens its connector, <kbd className={kbd}>Delete</kbd> resets an
              agent&apos;s cell to the default, and <kbd className={kbd}>Esc</kbd> closes the panel.
            </p>
          </section>
        ) : null}
      </div>
    </Dialog>
  );
};

const PermissionsView: React.FC<{ onRetry: () => void }> = ({ onRetry }) => {
  const resource = useResource(fetchPermissions);
  const toast = useToast();
  const { hash } = useLocation();
  const navigate = useNavigate();
  // The rules as the page shows them: the last answer from the gateway, plus a save in flight.
  const [view, setView] = useState<PermissionsData | null>(null);
  const [agentId, setAgentId] = useState<string>(() => agentFromHash(hash) ?? ALL_AGENTS);
  const [query, setQuery] = useState('');
  const [onlyConnected, setOnlyConnected] = useState(false);
  const [onlyChanged, setOnlyChanged] = useState(false);
  const [panel, setPanel] = useState<{ toolId: string; verb: VerbId | null; n: number } | null>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  // A link to /permissions?tool=<id>&verb=<verb> (from a tool's page) opens that cell once the rules load.
  const [params] = useSearchParams();
  const [linkHandled, setLinkHandled] = useState(false);
  const [pending, setPending] = useState<PendingPlan | null>(null);
  const [saveState, setSaveState] = useState<SaveState>('idle');
  // Connected connector ids; null while loading, 'error' when the list could not be read.
  const [connected, setConnected] = useState<Set<string> | null | 'error'>(null);
  // Saves run one at a time; the rules reload from the gateway once none are left.
  const queue = useRef<Promise<void>>(Promise.resolve());
  const inFlight = useRef(0);
  // The rules as the gateway has confirmed them: shown again when a save fails and the reload does too.
  const confirmed = useRef<PermissionsData | null>(null);

  const loaded = resource.status === 'ready' ? resource.data : null;
  const data = view ?? loaded;

  useEffect(() => {
    let active = true;
    fetchConnections().then(
      (list) => active && setConnected(new Set(list.flatMap((connection) => connection.connectorIds))),
      () => active && setConnected('error'),
    );
    return () => {
      active = false;
    };
  }, []);

  // A link to /permissions#agent-<id> (from the Agents page) selects that agent, also when the
  // page is already open: the selection follows the hash whenever the hash changes.
  const [seenHash, setSeenHash] = useState(hash);
  if (hash !== seenHash) {
    setSeenHash(hash);
    const fromHash = agentFromHash(hash);
    if (fromHash) setAgentId(fromHash);
  }

  // An agent that does not exist (any more) falls back to the workspace default.
  const scopeId = data && data.agents.some((agent) => agent.id === agentId) ? agentId : ALL_AGENTS;

  const chooseAgent = (id: string) => {
    setAgentId(id);
    setPanelOpen(false);
    navigate({ hash: id === ALL_AGENTS ? '' : `agent-${encodeURIComponent(id)}` }, { replace: true });
  };

  const persist = useCallback(
    (target: string, job: { changes: RuleChange[] } | { removePolicyIds: string[] }, success: string) => {
      if ('changes' in job && job.changes.length) {
        setView((current) => {
          const base = current ?? loaded;
          return base ? { ...base, rules: applyChanges(base.rules, target, job.changes) } : current;
        });
      }
      setSaveState('saving');
      inFlight.current += 1;
      queue.current = queue.current.then(async () => {
        confirmed.current ??= loaded;
        let failed = false;
        try {
          // One request per job: the gateway saves every change of it, to this one row, or none.
          if ('changes' in job) await saveRuleChanges(target, job.changes);
          else await removePolicies(job.removePolicyIds);
          if ('changes' in job && confirmed.current) {
            confirmed.current = {
              ...confirmed.current,
              rules: applyChanges(confirmed.current.rules, target, job.changes),
            };
          }
          toast(success);
        } catch (error) {
          failed = true;
          toast(toastMessage(error), { tone: 'error' });
        } finally {
          inFlight.current -= 1;
        }
        if (inFlight.current > 0) return;
        try {
          const fresh = await fetchPermissions();
          confirmed.current = fresh;
          if (inFlight.current === 0) setView(fresh);
          setSaveState(failed ? 'failed' : 'saved');
        } catch (error) {
          if (failed && confirmed.current) setView(confirmed.current);
          setSaveState('failed');
          toast(`Could not reload the rules: ${toastMessage(error)}`, { tone: 'error' });
        }
      });
    },
    [loaded, toast],
  );

  const tools = useMemo(() => {
    if (!data) return [];
    const known = connected instanceof Set ? connected : null;
    return data.tools.map((tool) => (known ? { ...tool, connected: known.has(tool.id) } : tool));
  }, [data, connected]);

  if (!data) {
    return (
      <>
        <PageHead title="Permissions" lede="Choose what each agent may do in each connector." />
        {resource.status === 'error' ? (
          <Panel>
            <LoadError what="the rules" error={resource.error} onRetry={onRetry} />
          </Panel>
        ) : (
          <Panel aria-busy="true" aria-label="Loading the rules">
            <div className="flex flex-col gap-4 p-5">
              {[0, 1, 2].map((i) => (
                <Skeleton key={i} className="h-12 w-full" />
              ))}
            </div>
          </Panel>
        )}
      </>
    );
  }

  const isDefault = scopeId === ALL_AGENTS;
  const scope = scopeName(data, scopeId);
  const savedTo = isDefault ? 'Saved to the workspace default.' : `Saved for ${scope}.`;
  const shown = tools.filter(
    (tool) =>
      toolMatches(data, tool, query) &&
      (!onlyConnected || tool.connected === true) &&
      (!onlyChanged || toolChanged(data, data.rules, scopeId, tool.id)),
  );
  const preset = currentPreset(data, data.rules, scopeId);

  /**
   * Saves a plan to this scope. A change to more than one action is a bulk edit: the admin sees each
   * action it changes and confirms first. So does any change with a warning.
   */
  const run = (plan: ChangePlan, title: string, success = savedTo, alwaysConfirm = false) => {
    if (!plan.changes.length) {
      toast('Nothing to change: it is already set that way.');
      return;
    }
    if (plan.warnings.length || alwaysConfirm || isBulk(plan)) setPending({ title, plan, agentId: scopeId, success });
    else persist(scopeId, { changes: plan.changes }, success);
  };

  const refuse = () => toast('Only workspace admins can change rules.', { tone: 'error' });

  const openPanel = (toolId: string, verb: VerbId | null) => {
    setPanel((current) => ({ toolId, verb, n: (current?.n ?? 0) + 1 }));
    setPanelOpen(true);
  };

  if (!linkHandled) {
    setLinkHandled(true);
    const linkedTool = params.get('tool');
    const linkedVerb = params.get('verb');
    if (linkedTool && data.tools.some((tool) => tool.id === linkedTool)) {
      openPanel(linkedTool, data.verbs.find((verb) => verb.id === linkedVerb)?.id ?? null);
    }
  }

  const toggle = (cell: VerbCell) => {
    if (!data.canEdit) return refuse();
    if (cell.custom) {
      toast('Part of this cell is a custom JSON policy, which this page cannot change. Open the connector to see it.', {
        tone: 'error',
      });
      return;
    }
    if (cell.overriddenBy.length) {
      // A hand-written policy decides it, so a change here would not take effect; the panel says why.
      openPanel(cell.toolId, cell.verb);
      return;
    }
    const tool = data.tools.find((t) => t.id === cell.toolId)!;
    const verb = data.verbs.find((v) => v.id === cell.verb)!;
    run(planVerbToggle(data, scopeId, cell), `Change ${tool.name} · ${verb.label} for ${scope}?`);
  };

  const reset = (toolId: string, verb: VerbId | null) => {
    if (!data.canEdit) return refuse();
    const tool = data.tools.find((t) => t.id === toolId)!;
    const actions = verb ? cellActions(data, toolId, verb) : data.actions.filter((a) => a.toolId === toolId);
    run(
      planReset(data, data.rules, scopeId, actions),
      `Reset ${tool.name} for ${scope}?`,
      `${scope} follows the workspace default for ${tool.name}${verb ? ` · ${data.verbs.find((v) => v.id === verb)?.label}` : ''} again.`,
    );
  };

  const applyPreset = (id: PresetId) => {
    if (!data.canEdit) return refuse();
    const meta = PRESETS.find((p) => p.id === id)!;
    run(
      planPreset(data, data.rules, scopeId, id),
      `Apply ${meta.label} to ${scope}?`,
      `${meta.label} applied. ${savedTo}`,
      true,
    );
  };

  const confirmedNoun = data.agents.length > 1 ? null : 'Add an agent to give it settings of its own.';

  return (
    <>
      <PageHead
        title="Permissions"
        lede="Choose what each agent may do in each connector, one agent at a time."
        actions={<RuleHelp canEdit={data.canEdit} />}
      />
      {data.canEdit ? null : (
        <Notice icon={Lock} title="View only" role="note">
          Only workspace admins can change rules. You can open any connector to see its details.
        </Notice>
      )}

      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
          <label className="flex min-w-0 flex-col gap-1.5 max-md:w-full">
            <span className="text-sm/normal font-medium text-gp-fg-2">Agent</span>
            <Select
              aria-label="Agent"
              value={scopeId}
              onChange={(e) => chooseAgent(e.target.value)}
              wrapperClassName="min-w-[260px] max-md:w-full"
            >
              {data.agents.map((agent) => (
                <option key={agent.id} value={agent.id}>
                  {agent.id === ALL_AGENTS ? 'All agents (workspace default)' : agent.name}
                </option>
              ))}
            </Select>
          </label>
          {data.canEdit ? (
            <label className="flex min-w-0 flex-col gap-1.5 max-md:w-full">
              <span className="text-sm/normal font-medium text-gp-fg-2">Preset</span>
              <Select
                aria-label={`Preset for ${scope}`}
                value={preset}
                onChange={(e) => {
                  if (e.target.value !== 'custom') applyPreset(e.target.value as PresetId);
                }}
                wrapperClassName="min-w-[220px] max-md:w-full"
              >
                <option value="custom" disabled={preset !== 'custom'}>
                  Custom
                </option>
                {PRESETS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </Select>
            </label>
          ) : (
            <p className="pb-2 text-sm/normal text-gp-fg-2">
              Preset: {PRESETS.find((p) => p.id === preset)?.label ?? 'Custom'}
            </p>
          )}
          <p
            className="ml-auto pb-2 text-sm/normal text-gp-fg-2 max-md:ml-0"
            aria-live="polite"
            data-testid="save-state"
          >
            {saveState === 'saving'
              ? 'Saving…'
              : saveState === 'saved'
                ? 'All changes saved.'
                : saveState === 'failed'
                  ? 'The last change was not saved.'
                  : ''}
          </p>
        </div>

        <Notice
          icon={isDefault ? Users : Info}
          title={isDefault ? 'Editing the workspace default' : `Editing ${scope} only`}
          className="!py-3"
        >
          <span data-testid="scope-note">
            {isDefault
              ? `Every agent follows these unless it has its own setting. ${confirmedNoun ?? 'Pick an agent above to give it its own.'}`
              : `Changes save for ${scope} only. Dashed cells marked default come from the workspace default.`}
          </span>
        </Notice>

        <p
          className="rounded-md border border-gp-line bg-gp-card px-5 py-4 text-[15px]/normal text-gp-fg-1 max-md:px-4"
          data-testid="agent-summary"
        >
          {agentSummary(data, data.rules, scopeId)}
        </p>

        <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
          <label className="relative flex min-w-0 max-md:w-full">
            <span className="sr-only">Filter connectors and actions</span>
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gp-fg-2"
            />
            <input
              type="search"
              className={cx(fieldControl, 'w-[260px] pl-9 max-md:w-full')}
              placeholder="Filter connectors or actions"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          <label className="flex items-center gap-2 text-sm/normal text-gp-fg-1">
            <input
              type="checkbox"
              className="h-4 w-4 accent-gp-primary"
              checked={onlyConnected}
              disabled={connected === 'error'}
              onChange={(e) => setOnlyConnected(e.target.checked)}
            />
            Only connected
            {connected === 'error' ? <span className="text-gp-fg-2">(couldn&apos;t load connections)</span> : null}
          </label>
          <label className="flex items-center gap-2 text-sm/normal text-gp-fg-1">
            <input
              type="checkbox"
              className="h-4 w-4 accent-gp-primary"
              checked={onlyChanged}
              onChange={(e) => setOnlyChanged(e.target.checked)}
            />
            Only changed from default
          </label>
          <span className="ml-auto text-sm/normal text-gp-fg-2 max-md:ml-0">
            {shown.length === tools.length
              ? `${tools.length} ${tools.length === 1 ? 'connector' : 'connectors'}`
              : `${shown.length} of ${tools.length} connectors`}
          </span>
        </div>

        <Panel>
          {tools.length === 0 ? (
            <EmptyState
              icon={ShieldCheck}
              title="No connectors to set rules for yet"
              description="Once the gateway offers a connector, its actions appear here with workspace defaults."
              action={
                <Link to="/connections" className={button('primary')}>
                  Go to Connections
                </Link>
              }
            />
          ) : shown.length === 0 ? (
            <EmptyState
              icon={Search}
              title="No connectors match"
              description="Clear the filter or the toggles to see every connector."
              action={
                <button
                  type="button"
                  className={button('default')}
                  onClick={() => {
                    setQuery('');
                    setOnlyConnected(false);
                    setOnlyChanged(false);
                  }}
                >
                  Clear filters
                </button>
              }
            />
          ) : (
            <OverviewTable
              key={scopeId}
              data={data}
              agentId={scopeId}
              tools={shown}
              onToggle={toggle}
              onOpen={openPanel}
              onReset={reset}
            />
          )}
        </Panel>

        <p className="text-sm/normal text-gp-fg-2">
          Ticked runs right away, Ask asks for approval first, Off is blocked, Mixed means the actions differ and ·N
          counts conditions.
          {isDefault ? '' : ' Dashed cells marked default follow the workspace default.'}
        </p>
      </div>

      {panel ? (
        <ConnectorPanel
          key={`${scopeId}:${panel.toolId}:${panel.n}`}
          open={panelOpen}
          onOpenChange={setPanelOpen}
          data={data}
          agentId={scopeId}
          toolId={panel.toolId}
          focusVerb={panel.verb}
          onSave={(changes) => {
            persist(scopeId, { changes }, savedTo);
            setPanelOpen(false);
          }}
          onRemovePolicies={(policyIds) => {
            persist(scopeId, { removePolicyIds: policyIds }, 'Removed. New requests use the rules on this page now.');
            // What the gateway put in its place is only known once the rules reload.
            setView((current) => {
              const base = current ?? loaded;
              if (!base) return current;
              return {
                ...base,
                rules: policyIds.reduce(
                  (rules, policyId) => applyRemoval(rules, { policyId, replacedBy: null }),
                  base.rules,
                ),
              };
            });
            setPanelOpen(false);
          }}
        />
      ) : null}

      <Dialog
        open={pending !== null}
        onOpenChange={(next) => (next ? undefined : setPending(null))}
        title={pending?.title ?? 'Confirm'}
        footer={
          <>
            <button type="button" className={button('default')} onClick={() => setPending(null)}>
              Cancel
            </button>
            <button
              type="button"
              className={button('primary')}
              onClick={() => {
                if (pending) persist(pending.agentId, { changes: pending.plan.changes }, pending.success);
                setPending(null);
              }}
            >
              Apply
            </button>
          </>
        }
      >
        {pending && pending.plan.affected.length ? (
          <section className="mb-4" aria-labelledby="confirm-affected-heading">
            <h3 id="confirm-affected-heading" className="text-sm/normal font-semibold text-gp-fg-1">
              Changes {pending.plan.affected.length} {pending.plan.affected.length === 1 ? 'action' : 'actions'} for{' '}
              {scopeName(data, pending.agentId)}
            </h3>
            <ul className="mt-1.5 flex list-disc flex-col gap-1 pl-5" data-testid="confirm-affected">
              {pending.plan.affected.map((row) => (
                <li key={row.actionId}>{affectedSentence(row)}</li>
              ))}
            </ul>
          </section>
        ) : null}
        <ul className="flex list-disc flex-col gap-1.5 pl-5" data-testid="confirm-lines">
          {(pending?.plan.warnings ?? []).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </Dialog>
    </>
  );
};

/** The page; "Try again" after a failed load starts it over. */
const PermissionsPage: React.FC = () => {
  const [attempt, setAttempt] = useState(0);
  return <PermissionsView key={attempt} onRetry={() => setAttempt((n) => n + 1)} />;
};

export default PermissionsPage;
