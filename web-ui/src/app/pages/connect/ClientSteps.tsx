// The numbered steps of one client's setup guide (clients.ts): each step's text, commands to copy, a
// link to the client's settings and a link inside the dashboard. Used by the Add agent page and the
// hosted demo's setup page.
import React from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, ExternalLink } from 'lucide-react';
import { Button } from '../../../ui';
import CopyField from '../../ui/CopyField';
import type { ClientStep } from './clients';

const ClientSteps: React.FC<{ steps: readonly ClientStep[] }> = ({ steps }) => (
  <ol className="flex flex-col divide-y divide-gp-line">
    {steps.map((step, i) => (
      <li key={step.title} className="grid grid-cols-[24px_minmax(0,1fr)] gap-3 py-4 first:pt-0 last:pb-0">
        <span aria-hidden="true" className="pt-px text-sm/normal font-semibold tabular-nums text-gp-link">
          {i + 1}
        </span>
        <div className="min-w-0">
          <h3 className="text-base/snug font-semibold text-gp-fg-1">{step.title}</h3>
          <p className="mt-1 max-w-[60ch] text-sm/normal text-gp-fg-2">{step.body}</p>
          {step.commands?.map((command) => (
            <CopyField key={command.value} value={command.value} label={command.label} className="mt-3" />
          ))}
          {step.link || step.internal ? (
            <div className="mt-3 flex flex-wrap gap-2">
              {step.link ? (
                <Button asChild size="sm">
                  <a href={step.link.href} target="_blank" rel="noreferrer">
                    <ExternalLink aria-hidden="true" />
                    {step.link.label}
                    <span className="sr-only"> (opens in a new tab)</span>
                  </a>
                </Button>
              ) : null}
              {step.internal ? (
                <Button asChild size="sm" variant="ghost">
                  <Link to={step.internal.to}>
                    {step.internal.label}
                    <ArrowRight aria-hidden="true" />
                  </Link>
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      </li>
    ))}
  </ol>
);

export default ClientSteps;
