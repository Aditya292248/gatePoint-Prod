// One person's effective permissions, action by action: what the admin allows them (the workspace
// default, or a setting for this person), their own stricter setting, and the decision with the
// layer it came from. Two routes:
// - /my-permissions: the signed-in member. They may make any action stricter for themselves (never
//   looser: looser choices are disabled, "Your admin allows up to ..."), and ask to confirm a send
//   outside their organization. The gateway enforces the same limit.
// - /workspace/people/:userId: an admin's view of a member, where the admin sets that person's row.
import React, { useCallback, useState } from 'react';
import { useParams } from 'react-router-dom';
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

export const PersonPermissionsView: React.FC<{ userId: string; mine: boolean }> = ({ userId, mine }) => {
  const toast = useToast();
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

  return (
    <>
      <PageHead
        title={mine ? 'My permissions' : `Permissions for ${person.name || person.email}`}
        lede={
          mine
            ? 'What your agents may do. You can make any action stricter for yourself, never looser than your admin allows.'
            : 'What this person’s agents may do, and which setting decides it. Their own settings can only make an action stricter.'
        }
      />
      {catalog.tools.map((tool) => {
        const actions = catalog.actions.filter((action) => action.toolId === tool.id && byAction.has(action.id));
        if (actions.length === 0) return null;
        return (
          <Panel key={tool.id} title={tool.name} headingId={`perm-${tool.id}`}>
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
        );
      })}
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
