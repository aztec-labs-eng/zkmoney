---
category: Avatars
---

A row of `GradientInitialAvatar`s that overlap by 12px. Each avatar has a 2px ring cut out where the
next one overlaps it, so the background shows between two in place of an outline. `tone` colors
every avatar in the row, as for one `GradientInitialAvatar`: `"other"` for people not in your
contacts. Pass the `names` in the order they should read; a name given twice shows once, and only
the first `max` (default 3) show. It is decorative (`aria-hidden`), so name the people in the text
beside it.

Use it where a row stands for several people, as the Contacts card and the Requests page row for
requests from people not in your contacts. For one person use `GradientInitialAvatar`.
