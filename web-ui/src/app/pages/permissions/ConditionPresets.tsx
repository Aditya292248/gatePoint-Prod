import React from 'react';
import { Plus } from 'lucide-react';
import type { ConditionPreset } from '../../data/types';
import { button } from '../../ui/styles';

/**
 * One action's named conditions ("Only these repos", "Ask before targeting the default branch"), as
 * buttons next to Add condition. They come from that action's own fields, so an action is only
 * offered a preset on a fact it has. Each adds an ordinary condition the admin can still change.
 */
const ConditionPresets: React.FC<{
  /** The action the presets belong to, for the buttons' names. */
  actionTitle: string;
  presets: readonly ConditionPreset[];
  /** Whether the preset's condition is already on the action (a boolean preset is added once). */
  added: (preset: ConditionPreset) => boolean;
  onAdd: (preset: ConditionPreset) => void;
}> = ({ actionTitle, presets, added, onAdd }) =>
  presets.length ? (
    <ul className="flex flex-wrap gap-2" aria-label={`${actionTitle}: presets`}>
      {presets.map((preset) => (
        <li key={preset.id}>
          <button
            type="button"
            className={button('default', 'sm')}
            aria-label={`Add preset to ${actionTitle}: ${preset.label}`}
            title={preset.description}
            disabled={added(preset)}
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
