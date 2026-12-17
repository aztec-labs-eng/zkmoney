---
category: Sheets & Modals
---

Indigo note (`--surface-info` behind `--accent-info` text) with an outlined info icon, a semibold
title and one or two lines under it, as Paper p-Q-5 a2KDS draws it: 12px padding, 8px corners, an
8px gap and 12px text on a 16px line, with no border. For something the user should know that is not
an error, such as links that stop working or a leftover passkey to clean up. Leave out `title` for a
note that is one paragraph, as the explainer over the requests from people not in your contacts.
`tone="success"` is the green note with a check, for a check that passed, such as "Valid address"
under a pasted address.

`icon` replaces the tone's icon, as the outlined clock for something still to happen. `action` puts
one small neutral button at the end of the box, styled as a row's Confirm, such as Remind beside
"Waiting for @ada to confirm".

`role="status"` makes a screen reader say a note that appears in answer to something, as Deposit's
note that the wallet option is off. `testId` reaches the box.
