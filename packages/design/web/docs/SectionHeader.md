---
category: Rows & Lists
---

A section's 18px heading (`h2` by default, `as="h3"` when nested), 12px above its content, as
"Accounts", "Explore" or "Move funds". `accessory` sits right after the title, as the Received and
Sent `SegmentedControl` beside "Requests". `tone="muted"` sets the title at 14px in the secondary
color, 10px above its content, for a group label over a list, as Contacts' "zk.money friends" and
"Wallet addresses"; its `action` link takes the secondary color too. `action` adds an underlined 14px text link with a chevron at the end, as the
"View all" that opens the full list (Figma 3256:2391). As a text link it has no hover at all: no
fill, no color change and no underline change.

Put it directly above the `MenuList`, `PromoCarousel` or list it names, inside a `Section`, which
adds no gap of its own, so the title's 12px stays smaller than the page's 24px between sections. The
page's own title is `PageHeader`.
