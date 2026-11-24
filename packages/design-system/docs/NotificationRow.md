---
category: Status & Feedback
---

One notification in the bell's panel (Figma 2685:43538): a 36px disc on the brand gradient with an
18px glyph, the title (14px) over its description (12px, up to three lines), and at the trailing
edge the time (11px) followed by its status. `status="unread"` shows the 6px green dot, `"pending"`
a spinner for work still running. The clear button comes after them, as the last thing in the row;
it shows on hover or focus, and always on a touch screen.

`onOpen` makes the row a button that opens what the notification is about. Without it the row is a
status line, as a running send. Leave `onDismiss` off while the work runs: a live row leaves when it
settles, and its slot stays empty so every row's time and status line up. `detail` sits under the
description, such as a running send's tab line.

Rows are full width, 12px 20px, so they go straight into the panel's list with no gap between them.
