import React, { useEffect, useRef, useState } from 'react';
import { ArrowRight, FlaskConical } from 'lucide-react';
import { previewRules } from '../../data/api';
import type { ActionRuleUpdate, PermissionAction, RulePreview } from '../../data/types';
import { DECISION_META } from '../../ui/decisions';
import { button, cx, toneText } from '../../ui/styles';
import { describePreviewChange } from './rules';

/** After an edit, wait this long for more typing before asking the gateway again. */
const DEBOUNCE_MS = 500;
/** How many changed requests the list shows; the counts above it cover all of them. */
const MAX_LISTED = 8;

const when = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/**
 * The last answer, and the agent and rule (as JSON) it is for; the preview is out of date while that
 * differs from what is being edited. A failed run clears the answer, so an old preview never sits next
 * to the error as if it were for the rule as edited now.
 */
type Run = { key: string | null; result: RulePreview | null; error: string | null };

/**
 * "Preview against recent calls": how the rule as edited would have decided the action's latest
 * requests, next to what was decided at the time. Nothing runs until the user asks; after that it
 * re-runs (debounced) as the rule is edited. Nothing is saved by it.
 *
 * `updates` is the rule being edited, one entry per action of the cell. `unavailable` says why
 * it cannot be previewed right now (an unfinished condition row, an agent following All agents).
 */
const RulePreviewSection: React.FC<{
  agentId: string;
  updates: ActionRuleUpdate[];
  actions: PermissionAction[];
  phrase: string;
  unavailable: string | null;
}> = ({ agentId, updates, actions, phrase, unavailable }) => {
  const [asked, setAsked] = useState(false);
  const [run, setRun] = useState<Run>({ key: null, result: null, error: null });
  // The first run (the button, or "Try again") starts at once; later ones wait for the typing to stop.
  const immediate = useRef(false);
  const [nonce, setNonce] = useState(0);
  const key = JSON.stringify({ agentId, updates });

  useEffect(() => {
    if (!asked || unavailable) return undefined;
    const controller = new AbortController();
    const delay = immediate.current ? 0 : DEBOUNCE_MS;
    immediate.current = false;
    const timer = window.setTimeout(() => {
      const asked = (JSON.parse(key) as { updates: ActionRuleUpdate[] }).updates;
      previewRules(agentId, asked, controller.signal).then(
        (result) => {
          // An answer for a rule that has since been edited (or a drawer since closed) is dropped.
          if (!controller.signal.aborted) setRun({ key, result, error: null });
        },
        (error: unknown) => {
          if (controller.signal.aborted) return;
          setRun({
            key,
            result: null,
            error: error instanceof Error && error.message ? error.message : 'The preview could not be run.',
          });
        },
      );
    }, delay);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
    // `key` stands for `updates`; `nonce` is a retry.
  }, [asked, unavailable, agentId, key, nonce]);

  const start = () => {
    immediate.current = true;
    setRun((current) => ({ ...current, key: null, error: null }));
    setAsked(true);
    setNonce((n) => n + 1);
  };

  const titleOf = (actionId: string) => actions.find((action) => action.id === actionId)?.title ?? actionId;
  const { result } = run;
  const loading = asked && !unavailable && run.key !== key;
  const settled = result && !loading && !unavailable;

  return (
    <section
      aria-labelledby="rule-preview-heading"
      className="flex flex-col gap-3 rounded-xl border border-gp-muted/60 p-4"
    >
      <div>
        <h3
          id="rule-preview-heading"
          className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.3em] text-gray-500"
        >
          <FlaskConical className="h-[15px] w-[15px]" aria-hidden="true" />
          Preview against recent calls
        </h3>
        <p className="mt-1.5 text-sm/normal text-gray-400">
          See how this rule would have decided the latest requests to {phrase}, before you save it. Nothing is changed
          or sent.
        </p>
      </div>

      {unavailable ? (
        <p className="text-sm/normal text-gray-300" role="note">
          {unavailable}
        </p>
      ) : !asked ? (
        <span>
          <button type="button" className={button('default', 'sm')} onClick={start}>
            Preview against recent calls
          </button>
        </span>
      ) : null}

      <div aria-live="polite" className="flex flex-col gap-3">
        {loading ? (
          <p className="text-sm/normal text-gray-400">
            {result ? 'Updating the preview…' : 'Checking recent requests…'}
          </p>
        ) : null}

        {run.error && !loading ? (
          <div className="flex flex-col items-start gap-2" role="alert">
            <p className="text-sm/normal text-gp-block">Could not run the preview: {run.error}</p>
            <button type="button" className={button('default', 'sm')} onClick={start}>
              Try again
            </button>
          </div>
        ) : null}

        {result && !unavailable ? (
          <div className={cx('flex flex-col gap-3', loading && 'opacity-60')}>
            {result.evaluated === 0 ? (
              <p className="text-sm/normal text-gray-300">
                No recent requests to check yet. Once agents start to {phrase}, you will see here how this rule would
                have decided them.
              </p>
            ) : result.changes.length === 0 ? (
              <p className="text-sm/normal text-gray-200">
                None of the last {result.evaluated} {result.evaluated === 1 ? 'request' : 'requests'} would have gone
                differently.
              </p>
            ) : (
              <>
                <ul className="flex flex-col gap-1" aria-label="What would change">
                  {result.changes.map((change) => (
                    <li key={`${change.actionId}:${change.from}:${change.to}`} className="text-sm/normal text-gray-100">
                      {describePreviewChange(change, titleOf(change.actionId))}.
                    </li>
                  ))}
                </ul>
                <p className="text-xs/normal text-gray-500">
                  Of the last {result.evaluated} {result.evaluated === 1 ? 'request' : 'requests'}, {result.unchanged}{' '}
                  would stay the same.
                </p>
                <ul aria-label="Requests that would change" className="flex flex-col gap-1.5">
                  {result.calls.slice(0, MAX_LISTED).map((call) => (
                    <li
                      key={call.id}
                      className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1 rounded-lg border border-gp-muted/60 bg-[#070707] px-3 py-2"
                    >
                      <span className="min-w-0 text-sm/normal text-gray-200">
                        {call.summary}
                        <span className="block text-xs/normal text-gray-500">
                          {call.agentName} · {when(call.at)}
                        </span>
                      </span>
                      <span className="flex shrink-0 items-center gap-1.5 text-xs/normal font-semibold">
                        <span className="sr-only">Was </span>
                        <span className={toneText[call.then]}>{DECISION_META[call.then].label}</span>
                        <ArrowRight className="h-3 w-3 text-gray-500" aria-hidden="true" />
                        <span className="sr-only">now </span>
                        <span className={toneText[call.now]}>{DECISION_META[call.now].label}</span>
                      </span>
                    </li>
                  ))}
                </ul>
                {result.calls.length > MAX_LISTED ? (
                  <p className="text-xs/normal text-gray-500">and {result.calls.length - MAX_LISTED} more</p>
                ) : null}
              </>
            )}

            {result.skipped > 0 ? (
              <p className="text-xs/normal text-gray-500">
                {result.skipped} older {result.skipped === 1 ? 'request was' : 'requests were'} left out: nothing was
                stored that lets them be checked again.
              </p>
            ) : null}
          </div>
        ) : null}
      </div>

      {settled ? (
        <details className="text-xs/normal text-gray-500">
          <summary className="w-fit cursor-pointer rounded text-gray-400 hover:text-gray-200">
            What this preview can&apos;t tell you
          </summary>
          <ul className="mt-1.5 flex list-disc flex-col gap-1 pl-4">
            {result.limits.map((limit) => (
              <li key={limit}>{limit}</li>
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
};

export default RulePreviewSection;
