---
category: Status & Feedback
---

How private sending to a destination is. `PrivacyRing` draws three arcs clockwise from the top, one
per question: was it used with zk.money, does it have transactions, and is it publicly named. Each
arc takes its answer's tone: `clear` (`--accent-green`), `weak` (`--privacy-weak-rgb`), `direct`
(`--accent-pink`) or `unknown` (`--privacy-unknown`). `mark` draws one arc in the text color, to
point at the question it answers, as the explainer's glyphs do.

`PrivacyRating` puts the level's name beside the ring: "High" when all three are clear, "Medium"
with one or more weak, "Low" with one or more direct. `variant="inline"` sits in a row's trailing
slot, with `chevron` when the row opens. `variant="pill"` is the 40px `--surface-segment` capsule,
with no outline, of a contact's header, and `hideLabel` shrinks it to the ring on a phone while the
label stays its accessible name. Pass `onClick` to open the explainer. Only the pill lights under
the pointer: an inline rating sits in a row, so under the pointer only its label brightens to the
primary text color.

Show a rating only when every answer is known. The ring never stands in for a guess.
