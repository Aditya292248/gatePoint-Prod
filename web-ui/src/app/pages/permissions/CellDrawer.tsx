import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { FlaskConical, Hash, X } from 'lucide-react';
import { previewRule } from '../../data/api';
import {
  ALL_AGENTS,
  type Approver,
  type ConditionText,
  type Decision,
  type PermissionsData,
  type Rule,
  type RulePreview,
  type VerbId,
} from '../../data/types';
import { useShell } from '../../shell/useShell';
import { DecisionToggle, Meter, Switch, Tile } from '../../ui/primitives';
import { button, cx, iconButton } from '../../ui/styles';
import { describeRule, resolveRule, ruleKey, sameConditions, type ResolvedRule } from './rules';

export interface CellTarget {
  agentId: string;
  toolId: string;
  verb: VerbId;
}

const condRow = (on: boolean) =>
  cx(
    'flex cursor-pointer items-start gap-3 rounded-xl border px-4 py-3 transition-colors duration-150',
    on ? 'border-gp-primary/60 bg-gp-primary/10' : 'border-gp-muted/60 bg-[#0e0e0e] hover:border-gp-primary/40',
  );

const ConditionLabel: React.FC<{ text: ConditionText }> = ({ text }) => (
  <>
    {text.map((part, i) =>
      typeof part === 'string' ? (
        <React.Fragment key={i}>{part}</React.Fragment>
      ) : (
        <span
          key={i}
          className="rounded-md border border-dashed border-gp-primary/40 bg-[#070707] px-2 py-px font-mono text-xs/normal text-gp-primary"
        >
          {part.chip}
        </span>
      ),
    )}
  </>
);

const joinParts = (parts: React.ReactNode[]) =>
  parts.map((part, i) => (
    <React.Fragment key={i}>
      {i === 0 ? '' : i === parts.length - 1 ? ' and ' : ', '}
      {part}
    </React.Fragment>
  ));

const PreviewBox: React.FC<{
  preview: RulePreview | null | undefined;
  baseline: RulePreview | null | undefined;
  agentName: string;
  verbLabel: string;
}> = ({ preview, baseline, agentName, verbLabel }) => {
  const head = (
    <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.3em] text-gp-primary">
      <FlaskConical className="h-[15px] w-[15px]" aria-hidden="true" />
      Preview
    </div>
  );
  const box = 'flex flex-col gap-2.5 rounded-xl border border-gp-primary/30 bg-gp-primary/10 p-4';

  if (preview === undefined) return <div className={box}>{head}</div>;
  if (preview === null) {
    return (
      <div className={box}>
        {head}
        <p className="text-sm/normal text-gray-400">
          No requests yet. Connect this tool to see how this rule would have played out.
        </p>
      </div>
    );
  }
  if (preview.total === 0) {
    return (
      <div className={box}>
        {head}
        <p className="text-sm/normal text-gray-400">
          {agentName} hasn&apos;t tried this yet, so there&apos;s nothing to compare.
        </p>
      </div>
    );
  }

  const parts: React.ReactNode[] = [];
  if (preview.allow) parts.push(<b className="text-gp-allow">{preview.allow} allowed</b>);
  if (preview.ask) parts.push(<b className="text-gp-ask">{preview.ask} would ask</b>);
  if (preview.block) parts.push(<b className="text-gp-block">{preview.block} would be blocked</b>);

  let delta = '';
  if (baseline) {
    const dAsk = preview.ask - baseline.ask;
    const dBlock = preview.block - baseline.block;
    const bits: string[] = [];
    if (dAsk > 0) bits.push(`${dAsk} more would wait for you`);
    if (dAsk < 0) bits.push(`${-dAsk} fewer would wait for you`);
    if (dBlock > 0) bits.push(`${dBlock} more would be blocked`);
    if (dBlock < 0) bits.push(`${-dBlock} fewer would be blocked`);
    delta = bits.length ? `Compared with today: ${bits.join(', ')}.` : 'Same result as today.';
  }

  return (
    <div className={box}>
      {head}
      <Meter allow={preview.allow} ask={preview.ask} block={preview.block} />
      <p className="text-sm/normal leading-normal">
        Of the last {preview.total} {verbLabel.toLowerCase()} requests from {agentName}, {joinParts(parts)}.
      </p>
      {delta ? <p className="text-xs/normal text-gray-500">{delta}</p> : null}
    </div>
  );
};

/** The editor shown for one grid cell: decision, conditions, preview, approver and agent feedback. */
const CellDrawerBody: React.FC<{
  data: PermissionsData;
  target: CellTarget;
  base: ResolvedRule;
  onClose: () => void;
  onSave: (rule: Rule | null) => void;
}> = ({ data, target, base, onClose, onSave }) => {
  const key = ruleKey(target.toolId, target.verb);
  const tool = data.tools.find((t) => t.id === target.toolId)!;
  const agent = data.agents.find((a) => a.id === target.agentId)!;
  const verb = data.verbs.find((v) => v.id === target.verb)!;
  const phrase = data.phrases[key] ?? verb.label.toLowerCase();
  const options = data.conditions[target.verb] ?? [];
  const isDefaultRow = target.agentId === ALL_AGENTS;
  const { workspace } = useShell();

  const [decision, setDecision] = useState<Decision>(base.decision);
  const [conditions, setConditions] = useState<string[]>(base.conditions ?? []);
  const [inherit, setInherit] = useState(base.inherit);
  const defaultFeedback = data.feedback[target.verb] ?? '';
  const [approver, setApprover] = useState<Approver>(base.approver ?? 'owner');
  const [feedback, setFeedback] = useState(base.feedback ?? defaultFeedback);
  const [preview, setPreview] = useState<{ draft: RulePreview | null; base: RulePreview | null } | undefined>();

  useEffect(() => {
    let active = true;
    const ask = (d: Decision, c: string[]) =>
      previewRule({ agentId: target.agentId, toolId: target.toolId, verb: target.verb, decision: d, conditions: c });
    Promise.all([ask(decision, conditions), ask(base.decision, base.conditions ?? [])]).then(
      ([draft, baseline]) => {
        if (active) setPreview({ draft, base: baseline });
      },
      () => {
        if (active) setPreview({ draft: null, base: null });
      },
    );
    return () => {
      active = false;
    };
  }, [decision, conditions, base, target]);

  const sameAsBase = decision === base.decision && sameConditions(conditions, base.conditions);
  const insideOption = options.find((o) => o.id === 'inside');
  const insideDomain = insideOption?.text.find((p): p is { chip: string } => typeof p !== 'string')?.chip;
  let sentence = describeRule({ decision, long: sameAsBase ? base.long : undefined }, phrase);
  if (!(sameAsBase && base.long) && conditions.includes('inside') && decision !== 'allow' && insideDomain) {
    sentence = `${decision === 'ask' ? 'Asks you' : 'Blocked'} outside ${insideDomain}, allowed inside`;
  }

  // Any edit gives the agent its own rule, so Save keeps it.
  const chooseDecision = (next: Decision) => {
    setDecision(next);
    setInherit(false);
  };

  const chooseApprover = (next: Approver) => {
    setApprover(next);
    setInherit(false);
  };

  const editFeedback = (next: string) => {
    setFeedback(next);
    setInherit(false);
  };

  const toggleInherit = (next: boolean) => {
    setInherit(next);
    if (next) {
      const fallback = resolveRule(data.rules, ALL_AGENTS, key);
      setDecision(fallback.decision);
      setConditions(fallback.conditions ?? []);
      setApprover(fallback.approver ?? 'owner');
      setFeedback(fallback.feedback ?? defaultFeedback);
    }
  };

  const toggleCondition = (id: string, on: boolean) => {
    setConditions((list) => (on ? [...list, id] : list.filter((c) => c !== id)));
    setInherit(false);
  };

  const save = () => {
    if (inherit && !isDefaultRow) {
      onSave(null);
      return;
    }
    const rule: Rule = { decision, conditions: [...conditions] };
    if (approver !== 'owner') rule.approver = approver;
    if (feedback.trim() !== defaultFeedback.trim()) rule.feedback = feedback.trim();
    if (sameAsBase) {
      rule.short = base.short;
      rule.long = base.long;
    } else if (conditions.length) {
      rule.short = `${conditions.length} ${conditions.length === 1 ? 'condition' : 'conditions'}`;
    }
    onSave(rule);
  };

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
        {!isDefaultRow ? (
          <div className="flex items-center justify-between gap-3 rounded-xl border border-gp-muted/60 px-3.5 py-3">
            <span className="text-sm/normal">
              <b>Same as All agents</b>
              <span className="block text-xs/normal text-gray-500">Turn off to give {agent.name} its own rule.</span>
            </span>
            <Switch checked={inherit} onChange={toggleInherit} label="Same as All agents" />
          </div>
        ) : null}

        <div className="flex flex-col gap-2">
          <span className="text-sm/normal text-gray-300">
            When {isDefaultRow ? 'an agent' : 'this agent'} tries to {phrase}
          </span>
          <DecisionToggle value={decision} onChange={chooseDecision} large />
          <p className="mt-1 text-sm/normal text-gray-400">{sentence}.</p>
        </div>

        {options.length ? (
          <div className="flex flex-col gap-2">
            <span className="text-sm/normal text-gray-300">Conditions</span>
            <div className="flex flex-col gap-2">
              {options.map((option) => {
                const on = conditions.includes(option.id);
                return (
                  <label key={option.id} className={condRow(on)}>
                    <input
                      type="checkbox"
                      checked={on}
                      onChange={(e) => toggleCondition(option.id, e.target.checked)}
                      className="mt-[3px] h-4 w-4 shrink-0 accent-gp-primary"
                    />
                    <span>
                      <span className="text-sm/normal text-white">
                        <ConditionLabel text={option.text} />
                      </span>
                      {option.help ? (
                        <span className="mt-0.5 block text-xs/normal text-gray-400">{option.help}</span>
                      ) : null}
                    </span>
                  </label>
                );
              })}
            </div>
          </div>
        ) : null}

        <PreviewBox preview={preview?.draft} baseline={preview?.base} agentName={agent.name} verbLabel={verb.label} />

        <div className="flex flex-col gap-2">
          <span className="text-sm/normal text-gray-300">Who can approve</span>
          <div className="flex flex-col gap-2" role="radiogroup" aria-label="Who can approve">
            <label className={condRow(approver === 'owner')}>
              <input
                type="radio"
                name="approver"
                checked={approver === 'owner'}
                onChange={() => chooseApprover('owner')}
                className="mt-[3px] h-4 w-4 shrink-0 accent-gp-primary"
              />
              <span className="text-sm/normal text-white">{agent.owner}, who owns this agent</span>
            </label>
            <label className={condRow(approver === 'admins')}>
              <input
                type="radio"
                name="approver"
                checked={approver === 'admins'}
                onChange={() => chooseApprover('admins')}
                className="mt-[3px] h-4 w-4 shrink-0 accent-gp-primary"
              />
              <span className="text-sm/normal text-white">Any admin at {workspace.name}</span>
            </label>
          </div>
          <p className="mt-1 text-xs/normal text-gray-500">
            <Hash className="inline-block h-4 w-4 align-[-3px]" aria-hidden="true" /> Get these in Slack too.{' '}
            <Link to="/connections" className="text-gp-primary transition-colors hover:text-gp-highlight">
              Connect Slack
            </Link>
          </p>
        </div>

        <div className="flex flex-col gap-2">
          <label htmlFor="cell-feedback" className="text-sm/normal text-gray-300">
            If it&apos;s blocked or denied, tell the agent
          </label>
          <textarea
            id="cell-feedback"
            rows={3}
            value={feedback}
            onChange={(e) => editFeedback(e.target.value)}
            className="min-w-0 resize-y rounded-lg border border-gp-muted/70 bg-[#070707] px-3 py-2 text-sm/normal leading-normal text-white placeholder:text-gray-500 focus:border-gp-primary focus:outline-none"
          />
          <p className="text-xs/normal text-gray-500">The agent reads this and can try the allowed option instead.</p>
        </div>
      </div>

      <div className="flex items-center gap-3 border-t border-gp-muted/60 px-6 pb-[max(16px,env(safe-area-inset-bottom,0px))] pt-4">
        <span className="mr-auto text-xs/normal text-gray-500">Applies to new requests right away.</span>
        <button type="button" className={button('ghost')} onClick={onClose}>
          Cancel
        </button>
        <button type="button" className={button('primary')} onClick={save}>
          Save rule
        </button>
      </div>
    </>
  );
};

export default CellDrawerBody;
