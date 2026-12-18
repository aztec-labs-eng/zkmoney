---
category: Status & Feedback
---

One notification in the bell's panel (Figma 2685:43538): a 36px disc in the solid accent
(`--accent-indigo`) with a white 18px glyph, the title (14px) over its description (12px), both
wrapping to as many lines as they need, and at the trailing edge the time (11px) followed by its
status. `status="unread"` shows the 6px green dot, `"pending"` a spinner for work still running.
Both end at the row's padding.

The clear button takes the dot's place while the pointer rests on it or it has keyboard focus, so it
never pushes the dot or the spinner inward. A touch screen, with no pointer to rest, shows no clear
button: the panel's Clear all clears there.

`chevron` ends an openable row with a chevron, for one that opens a page, such as where money
landed. `done` marks a finished row with no chevron: a 12px check in `--accent-green` takes the
chevron's place. Such a row may still open a detail.

`onOpen` makes the row a button that opens what the notification is about. Without it the row is a
status line, as a running send. Leave `onDismiss` off while the work runs: a live row leaves when it
settles. `detail` sits under the description, such as a running send's tab line.

Rows are full width, 12px 20px, so they go straight into the panel's list with no gap between them.
A layout with other inline padding sets `--zkm-notification-row-pad-x` so the clear button stays
centered on the dot.

`avatar` takes the disc's place, such as the avatar of the person a notification is about, and
`action` is a button of its own after the row, such as "Pay" on a split share still owed.

Its title and subtitle take the row text tokens for a 36px avatar, `--row-36-*` in `styles.css`: a
14px title on an 18px line, a 2px gap and a 12px subtitle on a 16px line.
