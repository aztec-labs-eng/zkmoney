---
category: Rows & Lists
---
The one transaction card (ULT-673 card library) — every surface that lists a transaction renders this; no per-screen row implementations. `status` drives the presentation: `processing` shows the neutral clock disc and an in-progress sub-label with no timestamp; `completed` shows the type-coloured disc (or a contact `avatar`) with the counterparty sub-label and a timestamp; `cancelled` shows the muted struck disc and renders the amount red with a strikethrough (failed transactions render as cancelled); `active` is an actionable pending item with a `chip` beside the amount ("You owe" / "Owes you" / "Unclaimed" / "Unpaid") and a two-button `actions` row — primary `actionStyle="gradient"` on the right, secondary "neutral" on the left. The amount string is signed: a `+` prefix renders green. `unread` adds a trailing dot; only the Notifications panel sets it.

Stack cards in a plain vertical list with 8px gaps on the dark canvas, grouped under date headers where the surface calls for it.
