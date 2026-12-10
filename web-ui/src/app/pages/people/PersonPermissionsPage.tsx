// One person's effective permissions. First a grid of apps (each tool's logo, how its actions end for
// this person and how many are set specially); choosing one (?app=<tool id>) shows that app's
// actions: what the admin allows (the workspace default, or a setting for this person), their own
// stricter setting, and the decision with the layer it came from. Two routes:
// - /my-permissions: the signed-in member. They may make any action stricter for themselves (never
//   looser: looser choices are disabled, "Your admin allows up to ..."), and ask to confirm a send
//   outside their organization. The gateway enforces the same limit.
// - /workspace/people/:userId: an admin's view of a member, where the admin sets that person's row.
import React, { useCallback, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import BrandMark from '../../ui/BrandMark';
import { connectorIcon } from '../connections/connectors';
import PageHead from '../../shell/PageHead';
import { LoadError, Panel, Select } from '../../ui/kit';
import { cellSub, cellTitle, cx, table, tableScroll, td, th } from '../../ui/styles';
import { useToast } from '../../ui/toastContext';
import { fetchPermissions, fetchTenant } from '../../data/api';
import { useReloadableResource } from '../../data/useReloadableResource';
import {
  EFFECT_LABELS,
  LAYER_LABELS,
  clearPersonRule,
  clearSelfRule,
  fetchPersonPermissions,
  savePersonRule,
  saveSelfRule,
  selfChoices,
  type ActionPermission,
  type Condition,
  type Effect,
  type LayerEffect,
  type PersonPermissions,
} from '../../data/people';
import type { PermissionsData } from '../../data/types';

/** The self condition the page offers: confirm before anything goes outside the organization. */
const ASK_OUTSIDE: Condition = {
  field: 'derived.external_recipients',
  operator: 'equals',
  value: true,
  effect: 'ASK',
};

const isAskOutside = (conditions: Condition[]) =>
  conditions.length === 1 &&
  conditions[0].field === ASK_OUTSIDE.field &&
  conditions[0].value === true &&
  conditions[0].effect === 'ASK';

const effectTone: Record<Effect, string> = { ALLOW: 'text-gp-allow', ASK: 'text-gp-ask', BLOCK: 'text-gp-block' };

const LayerLine: React.FC<{ value: LayerEffect; self?: boolean }> = ({ value, self }) => (
  <>
    <span className={cx(cellTitle, effectTone[value.effect])}>{EFFECT_LABELS[value.effect]}</span>
    <span className={cellSub}>
      {value.layer === null
        ? 'No rule applies'
        : self && value.layer === 'self'
          ? 'Your own setting'
          : LAYER_LABELS[value.layer]}
    </span>
  </>
);

/** Why some choices are disabled: what the admin's level allows. */
const limitNote = (limit: Effect) =>
  limit === 'BLOCK' ? 'Your admin blocks this.' : `Your admin allows up to ${EFFECT_LABELS[limit]}.`;

const RANK: Record<Effect, number> = { ALLOW: 0, ASK: 1, BLOCK: 2 };
const stricterOf = (a: Effect, b: Effect): Effect => (RANK[a] >= RANK[b] ? a : b);

/**
 * The person's own setting for one action: Allow / Ask / Block, with anything looser than the
 * admin's level disabled. Allow means "no setting of my own".
 */
export const SelfControl: React.FC<{
  action: ActionPermission;
  title: string;
  /** Whether the action can tell a recipient outside the organization (offers "Ask before sending outside"). */
  hasOutsideFact: boolean;
  busy: boolean;
  onChange: (effect: Effect, conditions: Condition[]) => void;
}> = ({ action, title, hasOutsideFact, busy, onChange }) => {
  // What applies to them now: their own setting, or the admin's level when they have none (or theirs
  // was saved before the admin tightened past it). Never a choice the admin's level disables.
  const current: Effect = stricterOf(action.self?.effect ?? 'ALLOW', action.admin.effect);
  const choices = selfChoices(action.admin.effect);
  const limited = choices.some((choice) => choice.disabled);
  const askOutside = action.self !== null && isAskOutside(action.self.conditions);
  return (
    <fieldset className="min-w-0" disabled={busy}>
      <legend className="sr-only">Your setting for {title}</legend>
      <div className="inline-flex overflow-hidden rounded-md border border-gp-line">
        {choices.map((choice) => (
          <label
            key={choice.effect}
            title={choice.hint}
            className={cx(
              'flex cursor-pointer items-center gap-1.5 px-3 py-1.5 text-sm',
              choice.effect === current && 'bg-gp-fg-1/10 font-semibold text-gp-fg-1',
              choice.disabled && 'cursor-not-allowed text-gp-fg-3 opacity-50',
            )}
          >
            <input
              type="radio"
              className="sr-only"
              name={`self-${action.actionId}`}
              value={choice.effect}
              checked={choice.effect === current}
              disabled={choice.disabled}
              aria-label={`${EFFECT_LABELS[choice.effect]}${choice.hint ? ` (${choice.hint})` : ''}`}
              onChange={() => onChange(choice.effect, [])}
            />
            {EFFECT_LABELS[choice.effect]}
          </label>
        ))}
      </div>
      {limited ? <p className="mt-1 text-[13px] text-gp-fg-2">{limitNote(action.admin.effect)}</p> : null}
      {hasOutsideFact && current === 'ALLOW' ? (
        <label className="mt-1.5 flex items-center gap-2 text-[13px] text-gp-fg-2">
          <input
            type="checkbox"
            checked={askOutside}
            onChange={(event) => onChange('ALLOW', event.target.checked ? [ASK_OUTSIDE] : [])}
          />
          Ask me before it sends outside my organization
        </label>
      ) : null}
    </fieldset>
  );
};

/** An admin's setting for this person: the workspace default, or Allow / Ask / Block for them. */
const AdminControl: React.FC<{
  action: ActionPermission;
  title: string;
  busy: boolean;
  onChange: (effect: Effect | null) => void;
}> = ({ action, title, busy, onChange }) => (
  <Select
    aria-label={`Admin setting for ${title}`}
    disabled={busy}
    value={action.person?.effect ?? ''}
    onChange={(event) => onChange(event.target.value === '' ? null : (event.target.value as Effect))}
  >
    <option value="">Default ({EFFECT_LABELS[action.workspace.effect]})</option>
    {(['ALLOW', 'ASK', 'BLOCK'] as const).map((effect) => (
      <option key={effect} value={effect}>
        {EFFECT_LABELS[effect]}
      </option>
    ))}
  </Select>
);

interface Loaded {
  permissions: PersonPermissions;
  catalog: PermissionsData;
}

/** How many of an app's actions end in each decision for this person. */
function tally(actions: ActionPermission[]) {
  const counts: Record<Effect, number> = { ALLOW: 0, ASK: 0, BLOCK: 0 };
  for (const action of actions) counts[action.effective.effect] += 1;
  return {
    counts,
    person: actions.filter((action) => action.person !== null).length,
    self: actions.filter((action) => action.self !== null).length,
  };
}

const dot: Record<Effect, string> = { ALLOW: 'bg-gp-allow-dot', ASK: 'bg-gp-ask-dot', BLOCK: 'bg-gp-block-dot' };

/** One app on the picker: its logo and name, how its actions end, and how many are set specially. */
const AppTile: React.FC<{
  tool: PermissionsData['tools'][number];
  actions: ActionPermission[];
  mine: boolean;
  onOpen: () => void;
}> = ({ tool, actions, mine, onOpen }) => {
  const { counts, person, self } = tally(actions);
  const special = [
    person > 0 ? `${person} set for ${mine ? 'you' : 'this person'}` : null,
    self > 0 ? `${self} ${mine ? 'of your own' : 'of their own'}` : null,
  ].filter(Boolean);
  return (
    <button
      type="button"
      onClick={onOpen}
      className="group flex w-full min-w-0 items-start gap-3 rounded-lg border border-gp-line bg-gp-card p-4 text-left transition-colors hover:border-gp-fg-1/25 hover:bg-gp-fg-1/[0.03] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gp-focus/40"
    >
      <BrandMark id={tool.id} fallback={connectorIcon(tool.icon)} />
      <span className="min-w-0 flex-1">
        <span className="flex items-center justify-between gap-2">
          <span className="truncate font-semibold text-gp-fg-1">{tool.name}</span>
          <ChevronRight aria-hidden="true" className="h-4 w-4 shrink-0 text-gp-fg-3 group-hover:text-gp-fg-2" />
        </span>
        <span className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-[13px] text-gp-fg-2">
          {(['ALLOW', 'ASK', 'BLOCK'] as const)
            .filter((effect) => counts[effect] > 0)
            .map((effect) => (
              <span key={effect} className="inline-flex items-center gap-1.5">
                <span aria-hidden="true" className={cx('h-2 w-2 rounded-full', dot[effect])} />
                {counts[effect]} {EFFECT_LABELS[effect]}
              </span>
            ))}
        </span>
        {special.length > 0 ? <span className="mt-1 block text-[13px] text-gp-link">{special.join(' · ')}</span> : null}
      </span>
    </button>
  );
};

export const PersonPermissionsView: React.FC<{ userId: string; mine: boolean }> = ({ userId, mine }) => {
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const load = useCallback(async (): Promise<Loaded> => {
    const [permissions, catalog] = await Promise.all([fetchPersonPermissions(userId), fetchPermissions()]);
    return { permissions, catalog };
  }, [userId]);
  const [state, reload] = useReloadableResource(load);
  const [busy, setBusy] = useState<string | null>(null);

  const run = async (actionId: string, work: () => Promise<void>) => {
    setBusy(actionId);
    try {
      await work();
      await reload();
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not save it. Try again.', { tone: 'error' });
    } finally {
      setBusy(null);
    }
  };

  if (state.status === 'error')
    return <LoadError what="these permissions" error={state.error} onRetry={() => void reload()} />;
  if (state.status === 'loading') return <p className="text-sm text-gp-fg-2">Loading…</p>;

  const { permissions, catalog } = state.data;
  const person = permissions.person;
  const byAction = new Map(permissions.actions.map((action) => [action.actionId, action]));
  const agentName = new Map(permissions.agents.map((agent) => [agent.id, agent.name ?? 'Unnamed agent']));
  const apps = catalog.tools
    .map((tool) => ({ tool, metas: catalog.actions.filter((a) => a.toolId === tool.id && byAction.has(a.id)) }))
    .filter((app) => app.metas.length > 0);
  const open = apps.find((app) => app.tool.id === params.get('app'));
  const who = person.name || person.email;
  const openApp = (id: string | null) => {
    const next = new URLSearchParams(params);
    if (id) next.set('app', id);
    else next.delete('app');
    setParams(next);
  };

  if (!open) {
    return (
      <>
        <PageHead
          title={mine ? 'My permissions' : `Permissions for ${who}`}
          lede={
            mine
              ? 'Choose an app to see what your agents may do there. You can make any action stricter for yourself, never looser than your admin allows.'
              : 'Choose an app to see what this person’s agents may do there, and set it for them. Their own settings can only make an action stricter.'
          }
        />
        <ul aria-label="Apps" className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-3">
          {apps.map(({ tool, metas }) => (
            <li key={tool.id} className="flex">
              <AppTile
                tool={tool}
                actions={metas.map((meta) => byAction.get(meta.id)!)}
                mine={mine}
                onOpen={() => openApp(tool.id)}
              />
            </li>
          ))}
        </ul>
      </>
    );
  }

  const { tool, metas: actions } = open;
  return (
    <>
      <button
        type="button"
        onClick={() => openApp(null)}
        className="-mb-2 inline-flex w-fit items-center gap-1 rounded-sm text-sm text-gp-fg-2 hover:text-gp-fg-1"
      >
        <ChevronLeft aria-hidden="true" className="h-4 w-4" /> All apps
      </button>
      <div className="flex items-center gap-4">
        <BrandMark id={tool.id} fallback={connectorIcon(tool.icon)} size="lg" />
        <PageHead
          eyebrow={mine ? 'My permissions' : `Permissions for ${who}`}
          title={tool.name}
          lede={tool.description ?? undefined}
        />
      </div>
      <Panel aria-label={`${tool.name} permissions`}>
        <div className={tableScroll}>
          <table className={cx(table, 'table-fixed')}>
            <thead>
              <tr>
                <th className={cx(th, 'w-[26%]')}>Action</th>
                <th className={cx(th, 'w-[18%]')}>Admin allows</th>
                {permissions.canEditAdmin ? <th className={cx(th, 'w-[20%]')}>Setting for this person</th> : null}
                <th className={th}>{mine ? 'Your setting' : 'Their own setting'}</th>
                <th className={cx(th, 'w-[18%]')}>Decision</th>
              </tr>
            </thead>
            <tbody>
              {actions.map((meta) => {
                const action = byAction.get(meta.id)!;
                const hasOutsideFact = meta.conditionFields.some((field) => field.field === ASK_OUTSIDE.field);
                return (
                  <tr key={meta.id}>
                    <td className={td}>
                      <span className={cellTitle}>{meta.title}</span>
                      {action.agents.length > 0 ? (
                        <span className={cellSub}>
                          {action.agents
                            .map(
                              (agent) =>
                                `${agentName.get(agent.agentId) ?? 'An agent'}: ${EFFECT_LABELS[agent.effect]}`,
                            )
                            .join(' · ')}
                        </span>
                      ) : null}
                    </td>
                    <td className={td}>
                      <LayerLine value={action.admin} />
                    </td>
                    {permissions.canEditAdmin ? (
                      <td className={td}>
                        <AdminControl
                          action={action}
                          title={meta.title}
                          busy={busy === meta.id}
                          onChange={(effect) =>
                            void run(meta.id, () =>
                              effect === null
                                ? clearPersonRule(userId, meta.id)
                                : savePersonRule(userId, meta.id, effect),
                            )
                          }
                        />
                      </td>
                    ) : null}
                    <td className={td}>
                      {permissions.canEditSelf ? (
                        <SelfControl
                          action={action}
                          title={meta.title}
                          hasOutsideFact={hasOutsideFact}
                          busy={busy === meta.id}
                          onChange={(effect, conditions) =>
                            void run(meta.id, () =>
                              effect === 'ALLOW' && conditions.length === 0
                                ? action.self
                                  ? clearSelfRule(userId, meta.id)
                                  : Promise.resolve()
                                : saveSelfRule(userId, meta.id, effect, conditions),
                            )
                          }
                        />
                      ) : action.self ? (
                        <>
                          <span className={cellTitle}>{EFFECT_LABELS[action.self.effect]}</span>
                          {action.self.conditions.length > 0 ? (
                            <span className={cellSub}>
                              {isAskOutside(action.self.conditions)
                                ? 'Asks before sending outside the organization'
                                : `${action.self.conditions.length} condition${action.self.conditions.length === 1 ? '' : 's'}`}
                            </span>
                          ) : null}
                        </>
                      ) : (
                        <span className="text-gp-fg-2">None</span>
                      )}
                    </td>
                    <td className={td}>
                      <LayerLine value={action.effective} self={mine} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Panel>
    </>
  );
};

/** /my-permissions: the signed-in member's own. */
export const MyPermissionsPage: React.FC = () => {
  const loadTenant = useCallback(() => fetchTenant(), []);
  const [tenant] = useReloadableResource(loadTenant);
  if (tenant.status === 'error') return <LoadError what="your account" error={tenant.error} />;
  if (tenant.status === 'loading') return <p className="text-sm text-gp-fg-2">Loading…</p>;
  if (!tenant.data.userId) return <p className="text-sm text-gp-fg-2">Sign in to see your permissions.</p>;
  return <PersonPermissionsView userId={tenant.data.userId} mine />;
};

/** /workspace/people/:userId: a member's, for admins. */
const PersonPermissionsPage: React.FC = () => {
  const { userId } = useParams();
  return userId ? <PersonPermissionsView userId={userId} mine={false} /> : null;
};

export default PersonPermissionsPage;
