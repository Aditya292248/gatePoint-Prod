// The numbered steps of one app's setup guide (clients.ts): each step's text, commands to copy, a
// link to the app's settings and a link inside the dashboard. Used by the Connect page and the
// hosted demo's setup page.
import React from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, ExternalLink } from 'lucide-react';
import { Button } from '../../../ui';
import CopyField from '../../ui/CopyField';
import type { ClientStep } from './clients';

const ClientSteps: React.FC<{ steps: readonly ClientStep[] }> = ({ steps }) => (
  <ol className="mt-2 flex flex-col gap-5">
    {steps.map((step, i) => (
      <li key={step.title} className="grid grid-cols-[34px_minmax(0,1fr)] gap-3.5">
        <span
          aria-hidden="true"
          className="grid h-[30px] w-[30px] place-items-center rounded-full border-[1.5px] border-gp-primary/60 text-[13px] font-semibold text-gp-primary"
        >
          {i + 1}
        </span>
        <div className="min-w-0">
          <h3 className="text-base/normal font-semibold text-white">{step.title}</h3>
          <p className="mt-0.5 text-sm/normal text-gray-400">{step.body}</p>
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
