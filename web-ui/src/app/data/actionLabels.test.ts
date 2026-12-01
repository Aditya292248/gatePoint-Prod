// Column names come from each connector's manifest (connectors[].verb_labels), so a new connector
// needs no web UI change. Negative case: a connector that names no verbs keeps the generic labels.
import { describe, expect, it } from 'vitest';
import { actionLabel } from './actionLabels';
import { toPermissionsData, type RulesResponse } from './api';

const response = (connectors: RulesResponse['connectors']): RulesResponse => ({
  can_edit: true,
  organization_domains: [],
  connectors,
  agents: [],
  actions: [],
  cells: [],
});

describe('actionLabel', () => {
  it("uses the connector's own name for a verb", () => {
    const [calendar] = toPermissionsData(
      response([
        { id: 'calendar', name: 'Google Calendar', verb_labels: { read: 'Read events', create: 'Add event' } },
      ]),
    ).tools;
    expect(actionLabel(calendar, 'read', 'Read')).toBe('Read events');
    expect(actionLabel(calendar, 'create', 'Create')).toBe('Add event');
  });

  it('falls back to the generic label for a verb the connector does not name, or a connector that names none', () => {
    const [calendar, drive] = toPermissionsData(
      response([
        { id: 'calendar', name: 'Google Calendar', verb_labels: { read: 'Read events' } },
        { id: 'drive', name: 'Google Drive' },
      ]),
    ).tools;
    expect(actionLabel(calendar, 'delete', 'Delete')).toBe('Delete');
    expect(actionLabel(drive, 'read', 'Read')).toBe('Read');
    expect(drive.connect).toBeNull();
    expect(drive.description).toBeNull();
  });
});
