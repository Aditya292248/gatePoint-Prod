import React from 'react';
import { Plus } from 'lucide-react';
import type { ConditionPreset } from '../../data/types';
import { button } from '../../ui/styles';
import type { DraftRow } from './rules';

/** Whether a boolean preset's row is already in the builder (a list preset can be added again). */
const alreadyAdded = (preset: ConditionPreset, rows: readonly DraftRow[]) =>
  preset.value !== null &&
  rows.some((row) => row.field === preset.field && row.operator === preset.operator && row.truth === preset.value);

/**
 * The builder's named conditions for a cell ("Only these repos", "Never the default branch"), as
 * buttons next to Add condition. Each adds an ordinary row the admin can still change.
 */
const ConditionPresets: React.FC<{
  presets: readonly ConditionPreset[];
  rows: readonly DraftRow[];
  onAdd: (preset: ConditionPreset) => void;
}> = ({ presets, rows, onAdd }) =>
  presets.length ? (
    <ul className="flex flex-wrap gap-2" aria-label="Presets">
      {presets.map((preset) => (
        <li key={preset.id}>
          <button
            type="button"
            className={button('default', 'sm')}
            aria-label={`Add preset: ${preset.label}`}
            title={preset.description}
            disabled={alreadyAdded(preset, rows)}
            onClick={() => onAdd(preset)}
          >
            <Plus aria-hidden="true" />
            {preset.label}
          </button>
        </li>
      ))}
    </ul>
  ) : null;

export default ConditionPresets;
