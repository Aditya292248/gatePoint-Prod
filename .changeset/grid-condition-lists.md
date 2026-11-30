---
---

Permissions: a "contains any of" or recipient-domain condition now keeps each entry whole when a rule is edited. Before this release, the rules drawer re-split every list at its commas whenever anything on the cell was saved, so an entry such as "Acme, Inc." could have been stored as two entries, "Acme" and "Inc.", which match far more requests.

Admins upgrading should open each rule with a "contains any of" condition saved before this release and check its entries. Look for pieces of one phrase stored as separate entries, and fix them in the drawer. Removing the pieces and adding the phrase back keeps it as one entry. Typed text that has a comma now asks whether it is one entry or several. Recipient-domain lists were not affected, because a domain cannot contain a comma.
