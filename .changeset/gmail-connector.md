---
"@gatepoint/connectors": minor
"@gatepoint/policy": patch
---

Add `@gatepoint/connectors` with the connector action type, the Gmail connector's four actions (`gmail.search_messages`, `gmail.get_message`, `gmail.create_draft`, `gmail.forward`) and an in-memory `FakeGmailClient` with a demo mailbox. `@gatepoint/policy` now exports its recipient-domain parser so connector facts and the `any_domain_*` operators normalize domains the same way.
