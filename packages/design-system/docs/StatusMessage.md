---
category: Status & Feedback
---

A page's one message, centered in its column, as the "link not ready" frames in Paper (UI Refactor
improvements, b6DI and b6DV) draw it. A 48px lead sits over the words, 20px apart: a turning
`ProgressSpinner` (the brand gradient over a `--surface-raised` track) for a wait that ends on its
own, or a 56px `--accent-indigo-soft` disc holding a 26px `--accent-indigo-text` glyph when the page
has something to say about the wait. A 24px `title` in `--text-primary` sits 8px over a 15px `body`
in `--text-muted`.

`checking` adds a capsule under the words, a 16px spinner beside a 13px label on `--surface-raised`,
for a page that keeps looking while it says so ("Still checking").

Use it where a page has nothing else to show, such as a link opened before it is on chain. A list
with nothing in it is `EmptyState`, and a note inside a page's content is `InfoBox`.
