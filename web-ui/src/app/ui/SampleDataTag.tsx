import React from 'react';
import { Info } from 'lucide-react';
import { cx, pillBase } from './styles';

/** Marks a page that still shows sample data instead of the workspace's own. */
const SampleDataTag: React.FC = () => (
  <span
    className={cx(pillBase, 'self-center border-gp-highlight/30 bg-gp-highlight/10 text-gp-highlight')}
    title="This page shows example data until the gateway can supply your workspace's own."
  >
    <Info aria-hidden="true" />
    Sample data
  </span>
);

export default SampleDataTag;
