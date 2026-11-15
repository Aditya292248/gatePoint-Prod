import React, { useState } from 'react';
import { AlertTriangle, FlaskConical, Info, Lock, X } from 'lucide-react';
import { ALL_AGENTS, type Decision, type PermissionsData, type RuleCondition, type VerbId } from '../../data/types';
import { DECISION_META } from '../../ui/decisions';
import { DecisionToggle, Switch, Tile } from '../../ui/primitives';
import { button, cx, iconButton, toneText } from '../../ui/styles';
import {
  CONDITION_PRESETS,
  cellPhrase,
  cellUpdates,
  conditionText,
  describeCondition,
  describeDecision,
  looserThan,
  otherConditions,
  presetOn,
  presetsFor,
  resolveCell,
  ruleOf,
  sameCondition,
} from './rules';

export interface CellTarget {
  agentId: string;
  toolId: string;
  verb: VerbId;
}

/** What the drawer asks the page to save. */
export type CellSave =
  | { kind: 'save'; updates: ReturnType<typeof cellUpdates> }
  | { kind: 'clear'; actionIds: string[] }
  | { kind: 'remove'; policyIds: string[] };

const condRow = (on: boolean, disabled: boolean) =>
  cx(
    'flex items-start gap-3 rounded-xl border px-4 py-3 transition-colors duration-150',
    on ? 'border-gp-primary/60 bg-gp-primary/10' : 'border-gp-muted/60 bg-[#0e0e0e]',
    disabled ? 'cursor-not-allowed opacity-70' : 'cursor-pointer hover:border-gp-primary/40',
  );

const note = 'flex items-start gap-2.5 rounded-xl border px-3.5 py-3 text-sm/normal';

/**
 * A condition row in words: the preset's wording when there is one, else field, operator and value.
 * `looser` marks a row whose result is looser than the rule's decision; `onRemove` offers to drop it.
 */
const ConditionLine: React.FC<{ condition: RuleCondition; looser?: boolean; onRemove?: () => void }> = ({
  condition,
  looser,
  onRemove,
}) => {
  const preset = CONDITION_PRESETS.find((p) => sameCondition(p.condition, condition));
  const text = preset ? conditionText(preset.text) : describeCondition(condition);
  return (
    <li
      className={cx(
        'flex items-start justify-between gap-3 rounded-lg border bg-[#070707] px-3 py-2',
        looser ? 'border-gp-ask-tint/40' : 'border-gp-muted/60',
      )}
    >
      <span className={cx('text-sm/normal', preset ? 'text-gray-200' : 'font-mono text-xs/normal text-gray-300')}>
        {text}
        {looser ? (
          <span className="mt-0.5 block font-sans text-xs/normal text-gp-ask">Looser than this rule</span>
        ) : null}
      </span>
      <span className="flex shrink-0 items-center gap-2">
        <span className={cx('text-xs/normal font-semibold', toneText[condition.decision])}>
          {DECISION_META[condition.decision].label}
        </span>
        {onRemove ? (
          <button
            type="button"
            className={cx(iconButton, '!h-[26px] !w-[26px]')}
            aria-label={`Remove condition ${text}`}
            onClick={onRemove}
          >
            <X aria-hidden="true" />
          </button>
        ) : null}
      </span>
    </li>
  );
};

/** A button that removes hand-written policies, after the admin confirms what happens next. */
const RemoveAction: React.FC<{
  label: string;
  consequence: string;
  confirming: boolean;
  onAsk: () => void;
  onCancel: () => void;
  onConfirm: () => void;
}> = ({ label, consequence, confirming, onAsk, onCancel, onConfirm }) =>
  confirming ? (
    <span className="flex flex-col gap-2 pl-[26px]">
      <span className="text-sm/normal text-gray-200">{consequence} The change is recorded in the decision log.</span>
      <span className="flex gap-2">
        <button type="button" className={button('primary')} onClick={onConfirm}>
          Yes, {label.charAt(0).toLowerCase() + label.slice(1)}
        </button>
        <button type="button" className={button('ghost')} onClick={onCancel}>
          Keep it
        </button>
      </span>
    </span>
  ) : (
    <span className="pl-[26px]">
      <button type="button" className={button('ghost')} onClick={onAsk}>
        {label}
      </button>
    </span>
  );

/** The editor shown for one grid cell: its decision and the conditions the gateway supports today. */
const CellDrawerBody: React.FC<{
  data: PermissionsData;
  target: CellTarget;
  onClose: () => void;
  onSave: (save: CellSave) => void;
}> = ({ data, target, onClose, onSave }) => {
  const tool = data.tools.find((t) => t.id === target.toolId)!;
  const agent = data.agents.find((a) => a.id === target.agentId)!;
  const verb = data.verbs.find((v) => v.id === target.verb)!;
  const base = resolveCell(data, data.rules, target.agentId, target.toolId, target.verb);
  const fallback = resolveCell(data, data.rules, ALL_AGENTS, target.toolId, target.verb);
  const phrase = cellPhrase(base.actions, verb.label);
  const isDefaultRow = target.agentId === ALL_AGENTS;
  const presets = presetsFor(base.actions);
  const extras = otherConditions(base.perAction);
  const inheritedConditions = isDefaultRow
    ? []
    : base.perAction
        .flatMap((rule) => rule.inheritedConditions)
        .filter((condition, i, all) => all.findIndex((c) => sameCondition(c, condition)) === i);
  const readOnly = !data.canEdit || base.custom;
  const customPolicyIds = base.perAction.filter((rule) => rule.custom).map((rule) => rule.policyId);
  // Only the custom actions change when their rules are removed: each becomes this row's own Block.
  const customPhrase = cellPhrase(
    base.actions.filter((_, i) => base.perAction[i].custom),
    verb.label,
  );
  const removeConsequence = `${isDefaultRow ? 'Every agent without its own rule' : agent.name} then can't ${customPhrase} until you choose another rule here.`;
  // Which hand-written policies the admin asked to remove; nothing is sent until they confirm.
  const [confirmRemove, setConfirmRemove] = useState<'custom' | 'overriding' | null>(null);

  const [decision, setDecision] = useState<Decision>(base.decision ?? 'allow');
  const [inherit, setInherit] = useState(base.inherit);
  const [presetIds, setPresetIds] = useState<string[]>(() =>
    presets.filter((preset) => presetOn(preset, base.perAction)).map((preset) => preset.id),
  );
  // API-set condition rows the user chose to drop on save.
  const [removed, setRemoved] = useState<RuleCondition[]>([]);
  const keptExtras = extras.filter((condition) => !removed.some((r) => sameCondition(r, condition)));

  const visiblePresets = presets.filter((preset) => preset.when === decision);
  const activePresets = visiblePresets.filter((preset) => presetIds.includes(preset.id)).map((p) => p.id);
  const loadedPresets = presets
    .filter((preset) => preset.when === base.decision && presetOn(preset, base.perAction))
    .map((p) => p.id);
  const unchanged =
    inherit === base.inherit &&
    decision === base.decision &&
    !base.mixed &&
    removed.length === 0 &&
    activePresets.join() === loadedPresets.join();

  // Rows that give matching requests a looser result than `decision`: a matched condition applies
  // before the rule's own decision. Inherited rows only count once the agent has its own rule (when
  // it follows All agents, they are part of that rule). They cannot be removed here.
  const looserExtras = looserThan(keptExtras, decision);
  const looserInherited = inherit ? [] : looserThan(inheritedConditions, decision);
  const isLooser = (condition: RuleCondition) =>
    [...looserExtras, ...looserInherited].some((c) => sameCondition(c, condition));

  const removeExtra = (condition: RuleCondition) => {
    setRemoved((list) => [...list, condition]);
    setInherit(false);
  };

  // Any edit gives the agent its own rule, so Save keeps it.
  const chooseDecision = (next: Decision) => {
    setDecision(next);
    setInherit(false);
  };

  const toggleInherit = (next: boolean) => {
    setInherit(next);
    if (next) {
      setDecision(fallback.decision ?? 'allow');
      setPresetIds([]);
    }
  };

  const togglePreset = (id: string, on: boolean) => {
    setPresetIds((list) => (on ? [...list, id] : list.filter((p) => p !== id)));
    setInherit(false);
  };

  const save = () => {
    if (unchanged) {
      onClose();
      return;
    }
    if (inherit && !isDefaultRow) {
      const own = base.actions.filter((action) => ruleOf(data.rules, target.agentId, action.id).source === 'own');
      onSave({ kind: 'clear', actionIds: own.map((action) => action.id) });
      return;
    }
    onSave({ kind: 'save', updates: cellUpdates(base, decision, activePresets, removed) });
  };

  const sentence =
    describeDecision(decision, phrase) +
    visiblePresets
      .filter((preset) => activePresets.includes(preset.id))
      .map((preset) => preset.sentence)
      .join('');

  return (
    <>
      <div className="flex items-start gap-3 border-b border-gp-muted/60 px-6 py-5">
        <Tile icon={tool.icon} size="md" />
        <div className="min-w-0 flex-1">
          <h2 id="cell-drawer-title" className="text-balance text-lg/normal font-semibold leading-tight text-white">
            {verb.label} in {tool.name}
          </h2>
          <p className="text-sm/normal text-gray-500">
            {isDefaultRow ? 'Default for all agents' : `For ${agent.name}`} · {phrase}
          </p>
        </div>
        <button type="button" className={iconButton} aria-label="Close" onClick={onClose}>
          <X aria-hidden="true" />
        </button>
      </div>

      <div className="flex flex-1 flex-col gap-6 overflow-y-auto p-6">
        {!data.canEdit ? (
          <p className={cx(note, 'border-gp-muted/60 text-gray-300')} role="note">
            <Lock className="mt-0.5 h-4 w-4 shrink-0 text-gray-500" aria-hidden="true" />
            You can see this rule, but only workspace admins can change it.
          </p>
        ) : base.custom ? (
          <div className={cx(note, 'flex-col border-gp-ask-tint/30 bg-gp-ask-tint/5 text-gray-200')} role="note">
            <span className="flex items-start gap-2.5">
              <Lock className="mt-0.5 h-4 w-4 shrink-0 text-gp-ask" aria-hidden="true" />
              <span>
                This rule was written as a JSON policy (
                <code className="font-mono text-xs/normal">{customPolicyIds.join(', ')}</code>), which the grid cannot
                edit. It stays in force until you remove it.
              </span>
            </span>
            <RemoveAction
              label="Remove custom rule"
              consequence={removeConsequence}
              confirming={confirmRemove === 'custom'}
              onAsk={() => setConfirmRemove('custom')}
              onCancel={() => setConfirmRemove(null)}
              onConfirm={() => onSave({ kind: 'remove', policyIds: customPolicyIds })}
            />
          </div>
        ) : null}

        {base.overriddenBy.length ? (
          <div className={cx(note, 'flex-col border-gp-muted/60 text-gray-300')} role="note">
            <span className="flex items-start gap-2.5">
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-gray-500" aria-hidden="true" />
              <span>
                A hand-written policy (<code className="font-mono text-xs/normal">{base.overriddenBy.join(', ')}</code>)
                decides this today, so a change here only takes effect once that policy no longer applies.
              </span>
            </span>
            {data.canEdit ? (
              <RemoveAction
                label={base.overriddenBy.length === 1 ? 'Remove that policy' : 'Remove those policies'}
                consequence="It stops applying to every agent and action it covers, and the grid's rules decide them instead."
                confirming={confirmRemove === 'overriding'}
                onAsk={() => setConfirmRemove('overriding')}
                onCancel={() => setConfirmRemove(null)}
                onConfirm={() => onSave({ kind: 'remove', policyIds: base.overriddenBy })}
              />
            ) : null}
          </div>
        ) : null}

        {base.actions.length > 1 ? (
          <div className="flex flex-col gap-2">
            <span className="text-sm/normal text-gray-300">This rule covers</span>
            <ul className="flex flex-col gap-1.5">
              {base.actions.map((action, i) => (
                <li key={action.id} className="flex items-center justify-between gap-3 text-sm/normal">
                  <span className="text-gray-200">{action.title}</span>
                  {base.mixed ? (
                    <span className={cx('text-xs/normal font-semibold', toneText[base.perAction[i].decision])}>
                      {DECISION_META[base.perAction[i].decision].label} now
                    </span>
                  ) : null}
                </li>
              ))}
            </ul>
            {base.mixed ? (
              <p className="text-xs/normal text-gray-500">These differ today. Saving gives them all the same rule.</p>
            ) : null}
          </div>
        ) : null}

        {!isDefaultRow ? (
          <div className="flex items-center justify-between gap-3 rounded-xl border border-gp-muted/60 px-3.5 py-3">
            <span className="text-sm/normal">
              <b>Same as All agents</b>
              <span className="block text-xs/normal text-gray-500">Turn off to give {agent.name} its own rule.</span>
            </span>
            <Switch checked={inherit} onChange={toggleInherit} label="Same as All agents" disabled={readOnly} />
          </div>
        ) : null}

        <div className="flex flex-col gap-2">
          <span className="text-sm/normal text-gray-300">
            When {isDefaultRow ? 'an agent' : 'this agent'} tries to {phrase}
          </span>
          <DecisionToggle value={decision} onChange={chooseDecision} large disabled={readOnly} />
          <p className="mt-1 text-sm/normal text-gray-400">{sentence}.</p>
          {looserExtras.length || looserInherited.length ? (
            <p className={cx(note, 'mt-1 border-gp-ask-tint/30 bg-gp-ask-tint/5 text-gray-200')} role="note">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-gp-ask" aria-hidden="true" />
              <span>
                Not every request gets {DECISION_META[decision].label}: a request that matches a condition marked looser
                below gets that condition&apos;s result instead.
                {looserExtras.length ? ' Remove those conditions to apply this rule to every request.' : ''}
                {looserInherited.length ? ' Conditions from All agents can only be changed on the All agents row.' : ''}
              </span>
            </p>
          ) : null}
        </div>

        {visiblePresets.length || keptExtras.length || inheritedConditions.length ? (
          <div className="flex flex-col gap-2">
            <span className="text-sm/normal text-gray-300">Conditions</span>
            {visiblePresets.map((preset) => {
              const on = presetIds.includes(preset.id);
              return (
                <label key={preset.id} className={condRow(on, readOnly)}>
                  <input
                    type="checkbox"
                    checked={on}
                    disabled={readOnly}
                    onChange={(e) => togglePreset(preset.id, e.target.checked)}
                    className="mt-[3px] h-4 w-4 shrink-0 accent-gp-primary"
                  />
                  <span>
                    <span className="text-sm/normal text-white">{conditionText(preset.text)}</span>
                    {preset.help ? (
                      <span className="mt-0.5 block text-xs/normal text-gray-400">{preset.help}</span>
                    ) : null}
                  </span>
                </label>
              );
            })}
            {keptExtras.length ? (
              <>
                <span className="mt-1 text-xs/normal text-gray-500">
                  Set through the API. Saving here keeps them unless you remove them.
                </span>
                <ul className="flex flex-col gap-1.5" aria-label="Other conditions">
                  {keptExtras.map((condition) => (
                    <ConditionLine
                      key={describeCondition(condition) + condition.decision}
                      condition={condition}
                      looser={isLooser(condition)}
                      onRemove={readOnly ? undefined : () => removeExtra(condition)}
                    />
                  ))}
                </ul>
              </>
            ) : null}
            {inheritedConditions.length ? (
              <>
                <span className="mt-1 text-xs/normal text-gray-500">
                  From All agents, these apply to {agent.name} too:
                </span>
                <ul className="flex flex-col gap-1.5" aria-label="Conditions from All agents">
                  {inheritedConditions.map((condition) => (
                    <ConditionLine
                      key={describeCondition(condition) + condition.decision}
                      condition={condition}
                      looser={isLooser(condition)}
                    />
                  ))}
                </ul>
              </>
            ) : null}
          </div>
        ) : null}

        <div className="flex flex-col gap-1.5 rounded-xl border border-dashed border-gp-muted/70 p-4">
          <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.3em] text-gray-500">
            <FlaskConical className="h-[15px] w-[15px]" aria-hidden="true" />
            Preview · not available yet
          </div>
          <p className="text-sm/normal text-gray-500">
            Seeing how recent requests would have gone under this rule is coming in a later release.
          </p>
        </div>
      </div>

      <div className="flex items-center gap-3 border-t border-gp-muted/60 px-6 pb-[max(16px,env(safe-area-inset-bottom,0px))] pt-4">
        {readOnly ? (
          <button type="button" className={cx(button('ghost'), 'ml-auto')} onClick={onClose}>
            Close
          </button>
        ) : (
          <>
            <span className="mr-auto text-xs/normal text-gray-500">Applies to new requests right away.</span>
            <button type="button" className={button('ghost')} onClick={onClose}>
              Cancel
            </button>
            <button type="button" className={button('primary')} onClick={save}>
              Save rule
            </button>
          </>
        )}
      </div>
    </>
  );
};

export default CellDrawerBody;
