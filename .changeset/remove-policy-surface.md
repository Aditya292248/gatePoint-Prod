---
"@gatepoint/policy": minor
---

Remove `scope.surface`, `PolicySurface`, `policySurfaceSchema` and the evaluation context's `surface`: every policy applies to connector actions, and a stored `surface` key is ignored.
