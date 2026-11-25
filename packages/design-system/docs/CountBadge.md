---
category: Status & Feedback
---

A flat indigo pill holding a count, 20px tall with an 11px count, as the number of requests waiting
behind a row (Figma 2841:7527, the count on the side navigation's Requests row). Every count the
wallet shows takes it: the side navigation's rows, the Requests and Paylinks rows on Wallet and
Activity, the unknown-sender requests beside Contacts and on the Requests page's "Not in your
contacts" row, and the notification panel's new count. `size="sm"` is the 16px pill inside a
`PillButton`, as the filters applied on "Filters 3". Pass a `label` that says what is counted, since
the number alone means nothing to a screen reader.

Put it in a row's trailing slot, such as `MenuListRow`'s `value`, just before the chevron. `text`
replaces the bare number when the pill reads more than a count, as the notification panel's "3 new".
For a "needs attention" dot without a number use `AlertBadge`.

`tone="neutral"` is the quiet glass capsule beside a group label, as the "Received 2" and "Sent 3"
headings on Requests. It counts what a list holds rather than what waits on the person, so it does
not take the indigo.

`tone="gradient"` puts the pill on the brand gradient with 8px either side, as the notification
panel's "4 new" (Figma 2685:43542).
