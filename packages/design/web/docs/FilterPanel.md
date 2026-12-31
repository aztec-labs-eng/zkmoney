---
category: Navigation
---

The layout of a filter panel: a header with a 16px `title` and an optional end `action` text button
("Reset"), the sections as `children`, and a `footer`, usually a full-width `PrimaryGradientButton`
such as "Show results". Header, sections and footer sit 20px apart, and so do the sections. `onBack`
with `backLabel` puts a back chevron before the title for a second step, such as choosing a custom
date range.

It draws no surface, padding or outline of its own, so the same panel sits inside a `Popover` on
desktop, which supplies the card and its 20px padding, and inside the wallet's bottom sheet on a
phone, which supplies the grabber, the sheet surface and its padding. When the host limits its
height, the sections scroll and the header and footer stay in view.

The title is an `h2`; pass `titleId` and point the host dialog's `ariaLabelledBy` at it. The back
button has no visible text, so `backLabel` is its accessible name.
