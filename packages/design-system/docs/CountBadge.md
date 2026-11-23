---
category: Status & Feedback
---

A brand-gradient capsule with a 13px count, as the number of requests waiting behind a row.
`size="sm"` is the 11px capsule inside a `PillButton`, as the filters applied on "Filters 3". Pass a
`label` that says what is counted, since the number alone means nothing to a screen reader.

Put it in a row's trailing slot, such as `MenuListRow`'s `value`, just before the chevron. For a
"needs attention" dot without a number use `AlertBadge`.

`tone="neutral"` is the quiet glass capsule beside a group label, as the "Received 2" and "Sent 3"
headings on Requests. It counts what a list holds rather than what waits on the person, so it does
not take the brand gradient.
