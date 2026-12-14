---
category: Charts
---

Bars of stacked segments over a legend, as the earnings calculator's "What you add" and "Earnings"
year by year. `series` names each segment and its `tone` (`"brand"`, the blue gradient
`--chart-brand`; `"positive"`, the green `--accent-green`), bottom first; each of `bars` carries one
value per series. Segments stand 4px apart with 6px corners, and a segment with a value is never
shorter than 4px, so a small first year's earnings still show.

`formatTick` adds the value axis on the left, its round ticks (steps of 1, 2, 2.5 or 5 at each power
of ten, from zero to at or above the tallest bar) formatted by the caller, as "$15k". Leave it out
on a phone, where the frame draws none. The first and the last bar's labels sit under the plot
("Year 1", "Year 10"). `size="sm"` is the 200px plot a phone uses; the default is 280px. The bars
share the width with 8px between them: the caller decides how many fit, grouping steps when they do
not.

Screen readers get a visually hidden table in place of the plot: `ariaLabel` is its caption, so say
what the bars show there, and each bar is a row of its values in `formatValue`'s format, one column
per series. The legend, the plot and the labels under it are hidden from them.
