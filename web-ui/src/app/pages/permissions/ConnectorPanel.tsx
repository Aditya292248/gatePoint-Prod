import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Copy, Info, Lock, Plus, RotateCcw, X } from 'lucide-react';
import { Dialog, Drawer } from '../../../ui';
import { actionLabel } from '../../data/actionLabels';
import {
  ALL_AGENTS,
  type ActionRuleUpdate,
  type ConditionPreset,
  type PermissionAction,
  type PermissionsData,
  type RuleChange,
  type RuleCondition,
  type VerbId,
} from '../../data/types';
import { Switch } from '../../ui/primitives';
import BrandMark from '../../ui/BrandMark';
import { button, cx, iconButton } from '../../ui/styles';
import { connectorIcon } from '../connections/connectors';
import { ConditionRowEditor, RemoveAction } from './ConditionBuilder';
import ConditionPresets from './ConditionPresets';
import {
  MAX_CONDITIONS,
  agentSummary,
  applyChanges,
  copyCondition,
  copyTargets,
  decisionOf,
  defaultDraft,
  draftChanges,
  draftOf,
  tickDecision,
  riskSentence,
  scopeName,
  ROLL_UP_LABEL,
  stateOf,
  type CopyTarget,
  type DraftAction,
} from './grid';
import RulePreviewSection from './RulePreviewSection';
import {
  cellPresets,
  conditionSentence,
  describeCondition,
  draftToCondition,
  fieldOf,
  fitsField,
  hasPreset,
  looserThan,
  newDraftRow,
  presetConditionOf,
  presetDraftRow,
  ruleOf,
  sameCondition,
  type DraftRow,
} from './rules';

const secondary = 'text-[13px]/normal text-gp-fg-2';
const note = 'flex items-start gap-3 rounded-md border px-4 py-3 text-sm/normal [&>svg]:mt-0.5 [&>svg]:h-4 [&>svg]:w-4';

/** A condition as a chip: its sentence, where it comes from, and ✕ when it can be removed. */
const ConditionChip: React.FC<{
  condition: RuleCondition;
  action: PermissionAction;
  inherited?: boolean;
  onRemove?: () => void;
  /** Opens the explicit copy to the connector's other actions. */
  onCopy?: () => void;
}> = ({ condition, action, inherited, onRemove, onCopy }) => {
  const field = fieldOf([action], condition);
  const text = fitsField(condition, field) ? conditionSentence(condition, field) : describeCondition(condition);
  return (
    <li
      className={cx(
        'flex max-w-full items-center gap-1 rounded border py-0.5 pl-2.5 text-sm/normal',
        inherited
          ? 'border-dashed border-gp-fg-1/[0.16] text-gp-fg-2'
          : 'border-gp-fg-1/[0.14] bg-gp-raised text-gp-fg-1',
        onRemove || onCopy ? 'pr-0.5' : 'pr-2.5',
      )}
    >
      <span className="min-w-0 break-words">
        {text}
        {inherited ? <span className="text-gp-fg-3"> · from the workspace default</span> : null}
      </span>
      {onCopy ? (
        <button
          type="button"
          className={cx(iconButton, '!h-7 !w-7 shrink-0 max-md:!h-9 max-md:!w-9')}
          aria-label={`Copy condition from ${action.title} to other actions: ${text}`}
          title="Copy to other actions"
          onClick={onCopy}
        >
          <Copy aria-hidden="true" />
        </button>
      ) : null}
      {onRemove ? (
        <button
          type="button"
          className={cx(iconButton, '!h-7 !w-7 shrink-0 max-md:!h-9 max-md:!w-9')}
          aria-label={`Remove condition from ${action.title}: ${text}`}
          onClick={onRemove}
        >
          <X aria-hidden="true" />
        </button>
      ) : null}
    </li>
  );
};

/** A risky change waiting for the admin's confirmation. */
interface PendingRisk {
  actionId: string;
  next: DraftAction;
  sentence: string;
}

/** A condition being copied to other actions: where it comes from and the actions picked so far. */
interface Copying {
  source: PermissionAction;
  condition: RuleCondition;
  picked: string[];
}

const COPY_STATUS: Record<Exclude<CopyTarget['status'], 'ready'>, (target: CopyTarget, field: string) => string> = {
  'has-it': () => 'Already has this condition.',
  'no-field': (_target, field) => `Can't use it: this action has no “${field}” to check.`,
  custom: () => 'Custom JSON policy, which this page can’t change.',
  full: () => `Has ${MAX_CONDITIONS} conditions, the most a rule can have.`,
};

const keepsSentence = (keeps: number) =>
  keeps === 0
    ? 'Adds it as its first condition.'
    : `Adds it and keeps its ${keeps === 1 ? 'condition' : `${keeps} conditions`}.`;

/**
 * One connector's actions for one scope (the workspace default or one agent): a checkbox per
 * action, an Ask first switch once it is ticked, and its conditions as chips. Nothing is saved
 * until Save, which sends every changed action in one request to exactly this scope.
 */
const ConnectorPanel: React.FC<{
  open: boolean;
  onOpenChange: (open: boolean) => void;
  data: PermissionsData;
  agentId: string;
  toolId: string;
  /** The verb whose actions get focus when the panel opens (Enter on a cell). */
  focusVerb: VerbId | null;
  onSave: (changes: RuleChange[]) => void;
  onRemovePolicies: (policyIds: string[]) => void;
}> = ({ open, onOpenChange, data, agentId, toolId, focusVerb, onSave, onRemovePolicies }) => {
  const tool = data.tools.find((t) => t.id === toolId)!;
  const isDefault = agentId === ALL_AGENTS;
  const scope = scopeName(data, agentId);
  const toolActions = useMemo(() => data.actions.filter((action) => action.toolId === toolId), [data.actions, toolId]);
  const verbs = data.verbs.filter((verb) => toolActions.some((action) => action.verb === verb.id));
  const canEdit = data.canEdit;

  const [drafts, setDrafts] = useState<Record<string, DraftAction>>(() =>
    Object.fromEntries(toolActions.map((action) => [action.id, draftOf(data.rules, agentId, action)])),
  );
  // The condition being written for an action, if any ("+ Add condition" opens it).
  const [adding, setAdding] = useState<Record<string, { row: DraftRow; error: string | null }>>({});
  const nextKey = useRef(1);
  const [pendingRisk, setPendingRisk] = useState<PendingRisk | null>(null);
  const [confirmSave, setConfirmSave] = useState<string[] | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const [copying, setCopying] = useState<Copying | null>(null);
  const body = useRef<HTMLDivElement>(null);

  // Enter on a cell opens the panel at that verb: its first checkbox takes focus.
  useEffect(() => {
    if (!open || !focusVerb) return undefined;
    const timer = window.setTimeout(() => {
      const target = body.current?.querySelector<HTMLElement>(`[data-verb-section="${focusVerb}"] input`);
      target?.focus();
      target?.scrollIntoView?.({ block: 'nearest' });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [open, focusVerb]);

  const changes = draftChanges(data.rules, agentId, toolActions, drafts);
  const draftRules = applyChanges(data.rules, agentId, changes);
  const summary = agentSummary({ actions: toolActions, agents: data.agents }, draftRules, agentId);
  const previewUpdates: ActionRuleUpdate[] = changes.flatMap((change) => ('reset' in change ? [] : [change]));
  const resets = changes.filter((change) => 'reset' in change).length;
  const close = () => onOpenChange(false);

  const setDraft = (actionId: string, next: DraftAction) => setDrafts((all) => ({ ...all, [actionId]: next }));

  /** An edit: the agent gets a rule of its own for the action. Risky ones wait for a confirmation. */
  const edit = (action: PermissionAction, next: DraftAction) => {
    const current = drafts[action.id];
    const owned = { ...next, own: true };
    const sentence = riskSentence(data, agentId, action, current.decision, owned.decision);
    if (sentence) setPendingRisk({ actionId: action.id, next: owned, sentence });
    else setDraft(action.id, owned);
  };

  const startAdding = (action: PermissionAction) =>
    setAdding((all) => ({
      ...all,
      [action.id]: {
        row: newDraftRow(
          nextKey.current++,
          action.conditionFields,
          drafts[action.id].decision,
          data.organizationDomains,
        ),
        error: null,
      },
    }));

  const stopAdding = (actionId: string) =>
    setAdding((all) => {
      const { [actionId]: _gone, ...rest } = all;
      return rest;
    });

  /**
   * A preset of this action: one on a boolean fact is added as it is; "Only these repos" opens the
   * builder on its row, for the repositories.
   */
  const addPreset = (action: PermissionAction, preset: ConditionPreset) => {
    const condition = presetConditionOf(preset);
    if (!condition) {
      setAdding((all) => ({ ...all, [action.id]: { row: presetDraftRow(nextKey.current++, preset), error: null } }));
      return;
    }
    const draft = drafts[action.id];
    if (hasPreset(draft.conditions, preset)) return;
    setDraft(action.id, { ...draft, own: true, conditions: [...draft.conditions, condition] });
  };

  const copyList = copying
    ? copyTargets(data.rules, agentId, toolActions, drafts, copying.source.id, copying.condition)
    : [];
  const copyField = copying ? (fieldOf([copying.source], copying.condition)?.label ?? copying.condition.field) : '';
  const copyReady = copyList.filter(
    (target) => target.status === 'ready' && copying?.picked.includes(target.action.id),
  );

  const startCopy = (source: PermissionAction, condition: RuleCondition) =>
    setCopying({ source, condition, picked: [] });

  const finishCopy = () => {
    if (!copying) return;
    setDrafts((all) => copyCondition(all, copyList, copying.picked, copying.condition));
    setCopying(null);
  };

  const commitAdding = (action: PermissionAction) => {
    const entry = adding[action.id];
    if (!entry) return;
    const result = draftToCondition(entry.row, action.conditionFields);
    if ('error' in result) {
      setAdding((all) => ({ ...all, [action.id]: { ...entry, error: result.error } }));
      return;
    }
    const draft = drafts[action.id];
    if (!draft.conditions.some((condition) => sameCondition(condition, result.condition))) {
      setDraft(action.id, { ...draft, own: true, conditions: [...draft.conditions, result.condition] });
    }
    stopAdding(action.id);
  };

  const save = () => {
    if (!changes.length) {
      close();
      return;
    }
    // A reset drops the agent's own conditions with its rule: say so before saving.
    // A rule that keeps a looser condition is not fully what its checkbox says: say that too.
    const warnings = changes.flatMap((change) => {
      const action = toolActions.find((a) => a.id === change.actionId)!;
      const sentence = (condition: RuleCondition) => conditionSentence(condition, fieldOf([action], condition));
      if ('reset' in change) {
        return ruleOf(data.rules, agentId, action.id).conditions.map(
          (condition) => `Resetting ${action.title} removes the condition “${sentence(condition)}”.`,
        );
      }
      return looserThan(change.conditions, change.decision).map(
        (condition) =>
          `${action.title} is set to ${ROLL_UP_LABEL[stateOf(change.decision)]}, but its condition “${sentence(condition)}” still applies to matching requests.`,
      );
    });
    if (warnings.length) setConfirmSave(warnings);
    else onSave(changes);
  };

  const footer = canEdit ? (
    <>
      <span className={cx('mr-auto', secondary)} aria-live="polite">
        {changes.length === 0
          ? 'No changes yet.'
          : `${changes.length} ${changes.length === 1 ? 'change' : 'changes'}, saved together.`}
      </span>
      <button type="button" className={button('default')} onClick={close}>
        Cancel
      </button>
      <button type="button" className={button('primary')} onClick={save}>
        Save
      </button>
    </>
  ) : (
    <button type="button" className={button('default')} onClick={close}>
      Close
    </button>
  );

  return (
    <>
      <Drawer
        open={open}
        onOpenChange={onOpenChange}
        title={
          <span className="flex items-center gap-3">
            {/* Decorative here: the drawer's accessible name stays the connector's name. */}
            <BrandMark id={tool.id} fallback={connectorIcon(tool.icon)} size="sm" />
            {tool.name}
          </span>
        }
        description={
          <span data-testid="panel-scope">
            Editing:{' '}
            <span className="font-semibold text-gp-fg-1">
              {isDefault ? 'Workspace default (every agent without its own setting)' : `${scope} only`}
            </span>
          </span>
        }
        footer={footer}
        className="max-md:w-screen"
      >
        <div ref={body} className="flex flex-col gap-6">
          <p
            className="rounded-md border border-gp-line bg-gp-well px-4 py-3 text-[15px]/normal text-gp-fg-1"
            aria-live="polite"
          >
            {summary}
          </p>

          {!canEdit ? (
            <p className={cx(note, 'border-gp-line bg-gp-well text-gp-fg-2')} role="note">
              <Lock aria-hidden="true" />
              You can see these rules, but only workspace admins can change them.
            </p>
          ) : null}

          {verbs.map((verb) => (
            <section key={verb.id} data-verb-section={verb.id} aria-labelledby={`verb-${verb.id}-heading`}>
              <h3 id={`verb-${verb.id}-heading`} className="text-base/snug font-semibold text-gp-fg-1">
                {verb.label}
                {actionLabel(tool, verb.id, verb.label) !== verb.label ? (
                  <span className="font-normal text-gp-fg-2"> · {actionLabel(tool, verb.id, verb.label)}</span>
                ) : null}
              </h3>
              <ul className="mt-2 flex flex-col divide-y divide-gp-line rounded-md border border-gp-line">
                {toolActions
                  .filter((action) => action.verb === verb.id)
                  .map((action) => {
                    const rule = ruleOf(data.rules, agentId, action.id);
                    const draft = drafts[action.id];
                    const ticked = draft.decision !== 'block';
                    const askFirst = draft.decision === 'ask';
                    const readOnly = !canEdit || rule.custom;
                    const label = `${scope} · ${tool.name} · ${action.title}`;
                    const inherited = isDefault ? [] : rule.inheritedConditions;
                    const adder = adding[action.id];
                    const removeConsequence = `${scope} then can't ${action.title.charAt(0).toLowerCase()}${action.title.slice(1)} until you choose another rule here.`;
                    return (
                      <li key={action.id} className="flex flex-col gap-2.5 px-4 py-3" data-action={action.id}>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                          <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 has-[:disabled]:cursor-default">
                            <input
                              type="checkbox"
                              className="h-[18px] w-[18px] shrink-0 cursor-pointer accent-gp-primary disabled:cursor-not-allowed"
                              checked={ticked}
                              disabled={readOnly}
                              aria-label={label}
                              onChange={(e) =>
                                edit(action, { ...draft, decision: e.target.checked ? tickDecision(action) : 'block' })
                              }
                            />
                            <span className="min-w-0">
                              <span className="block text-[15px]/snug font-semibold text-gp-fg-1">{action.title}</span>
                              <span className={cx('block', secondary)}>
                                {rule.custom
                                  ? 'Custom JSON policy'
                                  : `${stateOf(draft.decision) === 'off' ? 'Off' : askFirst ? 'On, asks first' : 'On'}${
                                      isDefault ? '' : draft.own ? ` · set for ${scope}` : ' · default'
                                    }`}
                              </span>
                            </span>
                          </label>
                          {rule.custom ? <Lock className="h-4 w-4 text-gp-fg-2" aria-label="Read-only" /> : null}
                          {!isDefault && draft.own && !readOnly ? (
                            <button
                              type="button"
                              className={button('ghost', 'sm')}
                              aria-label={`Reset ${action.title} to the workspace default`}
                              onClick={() => setDraft(action.id, defaultDraft(data.rules, action))}
                            >
                              <RotateCcw aria-hidden="true" />
                              Reset to default
                            </button>
                          ) : null}
                        </div>

                        {ticked && !rule.custom ? (
                          <div className="flex items-center justify-between gap-3 pl-[30px]">
                            <span className="text-sm/normal text-gp-fg-2" aria-hidden="true">
                              Ask first
                            </span>
                            <Switch
                              checked={askFirst}
                              label={`${label}: ask first`}
                              disabled={readOnly}
                              onChange={(next) => edit(action, { ...draft, decision: decisionOf(true, next) })}
                            />
                          </div>
                        ) : null}

                        {rule.custom ? (
                          <div
                            className={cx(
                              note,
                              'ml-[30px] flex-col border-gp-ask-tint/30 bg-gp-ask-surface text-gp-fg-1',
                            )}
                            role="note"
                          >
                            <span>
                              This rule is a custom policy written as JSON (
                              <code className="font-mono text-[13px]/normal">{rule.policyId}</code>), which this page
                              can&apos;t edit. It stays in force until you remove it.
                            </span>
                            {canEdit ? (
                              <RemoveAction
                                label="Remove custom policy"
                                consequence={removeConsequence}
                                confirming={confirmRemove === action.id}
                                onAsk={() => setConfirmRemove(action.id)}
                                onCancel={() => setConfirmRemove(null)}
                                onConfirm={() => onRemovePolicies([rule.policyId])}
                              />
                            ) : null}
                          </div>
                        ) : null}

                        {rule.overriddenBy ? (
                          <p className={cx(note, 'ml-[30px] border-gp-line bg-gp-well text-gp-fg-2')} role="note">
                            <Info className="text-gp-link" aria-hidden="true" />
                            <span>
                              A hand-written policy (
                              <code className="font-mono text-[13px]/normal">{rule.overriddenBy}</code>) decides this
                              today, so a change here only takes effect once that policy no longer applies.
                            </span>
                          </p>
                        ) : null}

                        {!rule.custom && (draft.conditions.length || inherited.length) ? (
                          <ul className="flex flex-wrap gap-1.5 pl-[30px]" aria-label={`${action.title}: conditions`}>
                            {draft.conditions.map((condition) => (
                              <ConditionChip
                                key={JSON.stringify(condition)}
                                condition={condition}
                                action={action}
                                onCopy={
                                  readOnly || toolActions.length < 2 ? undefined : () => startCopy(action, condition)
                                }
                                onRemove={
                                  readOnly
                                    ? undefined
                                    : () =>
                                        setDraft(action.id, {
                                          ...draft,
                                          own: true,
                                          conditions: draft.conditions.filter((c) => !sameCondition(c, condition)),
                                        })
                                }
                              />
                            ))}
                            {inherited.map((condition) => (
                              <ConditionChip
                                key={`inherited:${JSON.stringify(condition)}`}
                                condition={condition}
                                action={action}
                                inherited
                              />
                            ))}
                          </ul>
                        ) : null}

                        {adder ? (
                          <div className="flex flex-col gap-2 pl-[30px]">
                            <ul aria-label={`${action.title}: new condition`}>
                              <ConditionRowEditor
                                index={draft.conditions.length}
                                row={adder.row}
                                fields={action.conditionFields}
                                organizationDomains={data.organizationDomains}
                                error={adder.error}
                                notes={[]}
                                readOnly={false}
                                onChange={(row) => setAdding((all) => ({ ...all, [action.id]: { row, error: null } }))}
                                onRemove={() => stopAdding(action.id)}
                              />
                            </ul>
                            <span className="flex gap-2">
                              <button
                                type="button"
                                className={button('primary', 'sm')}
                                onClick={() => commitAdding(action)}
                              >
                                Add condition
                              </button>
                              <button
                                type="button"
                                className={button('ghost', 'sm')}
                                onClick={() => stopAdding(action.id)}
                              >
                                Cancel
                              </button>
                            </span>
                          </div>
                        ) : !readOnly && action.conditionFields.length && draft.conditions.length < MAX_CONDITIONS ? (
                          <div className="flex flex-wrap items-center gap-2 pl-[30px]">
                            <button
                              type="button"
                              className={cx(button('ghost', 'sm'), '!px-2')}
                              aria-label={`Add a condition to ${action.title}`}
                              onClick={() => startAdding(action)}
                            >
                              <Plus aria-hidden="true" />
                              Add condition
                            </button>
                            <ConditionPresets
                              actionTitle={action.title}
                              presets={cellPresets(action.conditionFields)}
                              added={(preset) => hasPreset(draft.conditions, preset)}
                              onAdd={(preset) => addPreset(action, preset)}
                            />
                          </div>
                        ) : null}
                      </li>
                    );
                  })}
              </ul>
            </section>
          ))}

          {canEdit ? (
            <RulePreviewSection
              agentId={agentId}
              updates={previewUpdates}
              actions={toolActions}
              unavailable={
                resets && !previewUpdates.length
                  ? 'Resetting to the workspace default has no preview: the agent gets the default’s rule again.'
                  : null
              }
            />
          ) : null}
        </div>
      </Drawer>

      <Dialog
        open={pendingRisk !== null}
        onOpenChange={(next) => (next ? undefined : setPendingRisk(null))}
        title="Confirm this change"
        description={pendingRisk?.sentence}
        footer={
          <>
            <button type="button" className={button('default')} onClick={() => setPendingRisk(null)}>
              Keep it as it was
            </button>
            <button
              type="button"
              className={button('primary')}
              onClick={() => {
                if (pendingRisk) setDraft(pendingRisk.actionId, pendingRisk.next);
                setPendingRisk(null);
              }}
            >
              Yes, change it
            </button>
          </>
        }
      />

      <Dialog
        open={copying !== null}
        onOpenChange={(next) => (next ? undefined : setCopying(null))}
        title={`Copy a condition to other ${tool.name} actions`}
        description={
          copying ? (
            <span data-testid="copy-condition">
              “{conditionSentence(copying.condition, fieldOf([copying.source], copying.condition))}” from{' '}
              {copying.source.title}. Pick the actions to add it to. Their other conditions stay as they are.
            </span>
          ) : undefined
        }
        footer={
          <>
            <span className={cx('mr-auto', secondary)} aria-live="polite">
              {copyReady.length === 0
                ? 'Nothing picked yet.'
                : `Changes ${copyReady.length} ${copyReady.length === 1 ? 'action' : 'actions'}: ${copyReady.map((t) => t.action.title).join(', ')}.`}
            </span>
            <button type="button" className={button('default')} onClick={() => setCopying(null)}>
              Cancel
            </button>
            <button type="button" className={button('primary')} disabled={!copyReady.length} onClick={finishCopy}>
              {copyReady.length ? `Add to ${copyReady.length} ${copyReady.length === 1 ? 'action' : 'actions'}` : 'Add'}
            </button>
          </>
        }
      >
        <ul className="flex flex-col divide-y divide-gp-line rounded-md border border-gp-line" aria-label="Actions">
          {copyList.map((target) => {
            const ready = target.status === 'ready';
            const picked = copying?.picked.includes(target.action.id) ?? false;
            return (
              <li key={target.action.id} className="px-4 py-2.5" data-copy-target={target.action.id}>
                <label className={cx('flex items-start gap-3', ready ? 'cursor-pointer' : 'cursor-default')}>
                  <input
                    type="checkbox"
                    className="mt-0.5 h-[18px] w-[18px] shrink-0 accent-gp-primary disabled:cursor-not-allowed"
                    checked={ready && picked}
                    disabled={!ready}
                    aria-label={`Copy to ${target.action.title}`}
                    onChange={(e) =>
                      setCopying((current) =>
                        current
                          ? {
                              ...current,
                              picked: e.target.checked
                                ? [...current.picked, target.action.id]
                                : current.picked.filter((id) => id !== target.action.id),
                            }
                          : current,
                      )
                    }
                  />
                  <span className="min-w-0">
                    <span className={cx('block text-[15px]/snug', ready ? 'text-gp-fg-1' : 'text-gp-fg-2')}>
                      {target.action.title}
                    </span>
                    <span className={cx('block', secondary)}>
                      {target.status === 'ready'
                        ? keepsSentence(target.keeps)
                        : COPY_STATUS[target.status](target, copyField)}
                    </span>
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
        <p className={cx('mt-3', secondary)}>Nothing is saved until you press Save in the panel.</p>
      </Dialog>

      <Dialog
        open={confirmSave !== null}
        onOpenChange={(next) => (next ? undefined : setConfirmSave(null))}
        title="Save these changes?"
        footer={
          <>
            <button type="button" className={button('default')} onClick={() => setConfirmSave(null)}>
              Go back
            </button>
            <button
              type="button"
              className={button('primary')}
              onClick={() => {
                setConfirmSave(null);
                onSave(changes);
              }}
            >
              Save
            </button>
          </>
        }
      >
        <ul className="flex list-disc flex-col gap-1.5 pl-5">
          {(confirmSave ?? []).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </Dialog>
    </>
  );
};

export default ConnectorPanel;
