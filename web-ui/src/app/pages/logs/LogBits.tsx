// Small pieces the Logs table and its drawer share: the status badge and the detector chips.
import React from 'react';
import type { LogFinding, LogStatus } from '../../data/logs';
import { Status } from '../../ui/kit';
import { cx, pillBase, pillNeutral } from '../../ui/styles';
import { LOG_STATUS } from './logsConfig';

/** A row's status as a dot and words, e.g. "Asked → denied". The words carry it; color only repeats it. */
export const LogStatusBadge: React.FC<{ status: LogStatus; className?: string }> = ({ status, className }) => {
  const meta = LOG_STATUS[status] ?? { label: status, tone: 'neutral' as const };
  return (
    <Status tone={meta.tone} className={cx('text-[13px]/normal', className)}>
      {meta.label}
    </Status>
  );
};

const FINDING_TONE: Record<NonNullable<LogFinding['action']>, string> = {
  flagged: 'border-gp-ask-tint/25 bg-gp-ask-tint/[0.1] text-gp-ask',
  redacted: 'border-gp-link/25 bg-gp-link/[0.08] text-gp-link',
  blocked: 'border-gp-block-tint/25 bg-gp-block-tint/[0.1] text-gp-block',
};

/** What a guardrail's detectors found on a row, one chip each ("Email address ×2 · redacted"). */
export const FindingChips: React.FC<{ findings: LogFinding[] | undefined }> = ({ findings }) => {
  if (!findings?.length) return null;
  return (
    <ul className="flex flex-wrap gap-1.5" aria-label="Detectors that fired">
      {findings.map((finding) => (
        <li
          key={`${finding.detector}:${finding.action ?? ''}`}
          className={cx(pillBase, finding.action ? FINDING_TONE[finding.action] : pillNeutral)}
        >
          {finding.label}
          {finding.count && finding.count > 1 ? ` ×${finding.count}` : ''}
          {finding.action ? ` · ${finding.action}` : ''}
        </li>
      ))}
    </ul>
  );
};
