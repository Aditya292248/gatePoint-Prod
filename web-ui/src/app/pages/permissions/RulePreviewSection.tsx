import React, { useEffect, useState } from 'react';
import { ArrowRight, FlaskConical } from 'lucide-react';
import { previewRules } from '../../data/api';
import type { ActionRuleUpdate, PermissionAction, RulePreview } from '../../data/types';
import { DECISION_META } from '../../ui/decisions';
import { button, cx, toneText } from '../../ui/styles';
import { describePreviewChange } from './rules';

/** After an edit, wait this long for more edits before asking the gateway again. */
const DEBOUNCE_MS = 500;
/** How many changed calls the list shows; the counts above it cover all of them. */
const MAX_LISTED = 5;

const when = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

const callsWord = (n: number) => (n === 1 ? 'call' : 'calls');

/**
 * The last answer, and the agent and rules (as JSON) it is for; the preview is out of date while
 * that differs from what is being edited. A failed run clears the answer, so an old preview never
 * sits next to the error as if it were for the rules as edited now.
 */
type Run = { key: string | null; result: RulePreview | null; error: string | null };

/**
 * "With this change, N of the last M calls would have been decided differently": how the panel's
 * unsaved rules would have decided each changed action's latest calls (POST .../preview, which
 * saves nothing). It runs on its own, debounced, whenever the edit changes. `updates` holds only
 * the changed actions; `unavailable` says why there is nothing to preview right now.
 */
const RulePreviewSection: React.FC<{
  agentId: string;
  updates: ActionRuleUpdate[];
  actions: PermissionAction[];
  unavailable: string | null;
}> = ({ agentId, updates, actions, unavailable }) => {
  const [run, setRun] = useState<Run>({ key: null, result: null, error: null });
  const [nonce, setNonce] = useState(0);
  const key = JSON.stringify([agentId, updates]);
  const idle = Boolean(unavailable) || updates.length === 0;

  useEffect(() => {
    if (idle) return undefined;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      const [agent, edited] = JSON.parse(key) as [string, ActionRuleUpdate[]];
      previewRules(agent, edited, controller.signal).then(
        (result) => setRun({ key, result, error: null }),
        (error: unknown) => {
          if (controller.signal.aborted) return;
          setRun({
            key,
            result: null,
            error: error instanceof Error && error.message ? error.message : 'The preview could not be run.',
          });
        },
      );
    }, DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
    // `key` stands for the agent and `updates`; `nonce` is a retry.
  }, [idle, key, nonce]);

  const titleOf = (actionId: string) => actions.find((action) => action.id === actionId)?.title ?? actionId;
  const loading = !idle && run.key !== key;
  const result = idle ? null : run.result;
  const changed = result ? result.evaluated - result.unchanged : 0;

  return (
    <section
      aria-labelledby="rule-preview-heading"
      className="flex flex-col gap-3 rounded-md border border-gp-line p-4"
    >
      <h3 id="rule-preview-heading" className="flex items-center gap-2 text-base/snug font-semibold text-gp-fg-1">
        <FlaskConical className="h-4 w-4 text-gp-fg-2" aria-hidden="true" />
        Preview against recent calls
      </h3>

      <div aria-live="polite" className="flex flex-col gap-3">
        {unavailable ? (
          <p className="text-sm/normal text-gp-fg-2">{unavailable}</p>
        ) : updates.length === 0 ? (
          <p className="text-sm/normal text-gp-fg-2">
            Change something above to see how it would have decided recent calls. Nothing is saved until you choose
            Save.
          </p>
        ) : null}

        {loading ? (
          <p className="text-sm/normal text-gp-fg-2">
            {run.result ? 'Updating the preview…' : 'Checking recent calls…'}
          </p>
        ) : null}

        {run.error && !loading && !idle ? (
          <div className="flex flex-col items-start gap-2" role="alert">
            <p className="text-sm/normal text-gp-block">Could not run the preview: {run.error}</p>
            <button type="button" className={button('default', 'sm')} onClick={() => setNonce((n) => n + 1)}>
              Try again
            </button>
          </div>
        ) : null}

        {result ? (
          <div className={cx('flex flex-col gap-3', loading && 'opacity-60')} data-testid="preview-result">
            {result.evaluated === 0 ? (
              <p className="text-sm/normal text-gp-fg-1">No recent calls to check yet.</p>
            ) : changed === 0 ? (
              <p className="text-sm/normal text-gp-fg-1">
                With this change, none of the last {result.evaluated} {callsWord(result.evaluated)} would have been
                decided differently.
              </p>
            ) : (
              <>
                <p className="text-sm/normal font-semibold text-gp-fg-1">
                  With this change, {changed} of the last {result.evaluated} {callsWord(result.evaluated)} would have
                  been decided differently.
                </p>
                <ul className="flex flex-col gap-1" aria-label="What would change">
                  {result.changes.map((change) => (
                    <li key={`${change.actionId}:${change.from}:${change.to}`} className="text-sm/normal text-gp-fg-1">
                      {describePreviewChange(change, titleOf(change.actionId))}.
                    </li>
                  ))}
                </ul>
                <ul aria-label="Calls that would change" className="flex flex-col gap-1.5">
                  {result.calls.slice(0, MAX_LISTED).map((call) => (
                    <li
                      key={call.id}
                      className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1 rounded-md border border-gp-line bg-gp-well px-3 py-2"
                    >
                      <span className="min-w-0 text-sm/normal text-gp-fg-1">
                        {call.summary}
                        <span className="block text-[13px]/normal text-gp-fg-2">
                          {call.agentName} · {when(call.at)}
                        </span>
                      </span>
                      <span className="flex shrink-0 items-center gap-1.5 text-[13px]/normal font-semibold">
                        <span className="sr-only">Was </span>
                        <span className={toneText[call.then]}>{DECISION_META[call.then].label}</span>
                        <ArrowRight className="h-3 w-3 text-gp-fg-2" aria-hidden="true" />
                        <span className="sr-only">now </span>
                        <span className={toneText[call.now]}>{DECISION_META[call.now].label}</span>
                      </span>
                    </li>
                  ))}
                </ul>
                {result.calls.length > MAX_LISTED ? (
                  <p className="text-[13px]/normal text-gp-fg-2">and {result.calls.length - MAX_LISTED} more</p>
                ) : null}
              </>
            )}
            {result.skipped > 0 ? (
              <p className="text-[13px]/normal text-gp-fg-2">
                {result.skipped} older {result.skipped === 1 ? 'call was' : 'calls were'} left out: nothing was stored
                that lets them be checked again.
              </p>
            ) : null}
            {result.limits.length ? (
              <details className="text-[13px]/normal text-gp-fg-2">
                <summary className="w-fit cursor-pointer rounded hover:text-gp-fg-1">
                  What this preview can&apos;t tell you
                </summary>
                <ul className="mt-1.5 flex list-disc flex-col gap-1 pl-4">
                  {result.limits.map((limit) => (
                    <li key={limit}>{limit}</li>
                  ))}
                </ul>
              </details>
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
  );
};

export default RulePreviewSection;
