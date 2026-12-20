// Small pieces the Logs table and its drawer share: the status badge and the detector chips.
import React from 'react';
import type { LogFinding, LogStatus } from '../../data/logs';
import { Status } from '../../ui/kit';
import { cx } from '../../ui/styles';
import { LOG_STATUS } from './logsConfig';

const chip =
  'inline-flex items-center whitespace-nowrap rounded-md border border-gp-fg-1/10 bg-gp-fg-1/[0.05] px-2 py-0.5 text-[13px]/5 font-medium text-gp-fg-2';

/** A row's status as a dot and words, e.g. "Asked → denied". The words carry it; color only repeats it. */
export const LogStatusBadge: React.FC<{ status: LogStatus; className?: string }> = ({ status, className }) => {
  // A status from a newer gateway than this page still shows, in its own words.
  const meta = LOG_STATUS[status] ?? { label: status, tone: 'neutral' as const };
  return (
    <Status tone={meta.tone} className={cx('text-[13px]/normal', className)}>
      {meta.label}
    </Status>
  );
};

/** What a guardrail's detectors found on a row, one chip each ("Email address ×2 · redacted"). */
export const FindingChips: React.FC<{ findings: LogFinding[] | undefined }> = ({ findings }) => {
  if (!findings?.length) return null;
  return (
    <ul className="flex flex-wrap gap-1.5" aria-label="Detectors that fired">
      {findings.map((finding) => (
        <li key={`${finding.detector}:${finding.action ?? ''}`} className={chip}>
          {finding.label}
          {finding.count && finding.count > 1 ? ` ×${finding.count}` : ''}
          {finding.action ? ` · ${finding.action}` : ''}
        </li>
      ))}
    </ul>
  );
};
