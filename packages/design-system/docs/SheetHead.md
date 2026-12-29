---
category: Sheets & Modals
---

A sheet's top row: a back control at the start, a close control at the end, and the title between them. The title's first line is centered on the controls; a title too long for one line wraps, and the lines after the first run below the controls. Every sheet with a small title at the top uses it, so all of them line up alike.

`align="center"` (the default) keeps the title centered on the sheet: each control's slot holds its width even when it is empty, so a sheet with only a close button still centers its title. `align="start"` puts the title after the back control, left-aligned, as a picker's bar does; `aside` then sits beside the title. `controlSize` and `lineHeight` set the controls' height and the title's line height, which together place the first line: 40px controls and a 28px line by default. The title is an `h2` at 22px semibold; pass a styled node, such as a `GradientText`, to change its look, and it takes the head's line height.

The head stretches across the sheet's content box. A sheet puts its controls 24px from its edges by setting `--sheet-pad-top` and `--sheet-pad-x` to its padding, which the head's margins cancel.
