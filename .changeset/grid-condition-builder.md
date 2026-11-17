---
"@gatepoint/policy": minor
"@gatepoint/connectors": minor
---

Add condition field kinds for the permission grid: `GRID_FIELD_KINDS`, `GRID_KIND_OPERATORS` and `gridConditionKindProblem` in `@gatepoint/policy`, and `facts` / `conditionArgs` on every connector action with `conditionFields()` in `@gatepoint/connectors`. `gmail.create_draft` now also derives `has_attachments`.
