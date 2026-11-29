---
"@gatepoint/policy": minor
---

`summarizeRequestPolicies` now returns `exceptions`: the effects request rules from every applicable policy can lead to other than the default, strictest first. The consent screen uses it to say when rules treat some requests differently.
