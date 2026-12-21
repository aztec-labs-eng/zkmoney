---
category: Sheets & Modals
---

Body of a guided-flow sheet, one decision per sheet: a hero mark, a title, a lead, the boxes the
step needs, then a primary capsule and an optional text button under it. `hero` sets the tone: `key`
for a step of the flow, `warning` for a wait or a fix, `error` for a failure, `success` when done,
`added` (the brand disc with a check) when something was saved, as a new contact. Leave out `hero`
for a step that opens on its title alone. `titleInset` sets the title at 24px and keeps it clear of
the host's back and close buttons when it shares their row. `primary.style: "plain"` gives the gray
capsule for a sheet whose only way on is to close it.

The actions follow the boxes and scroll with them; the shell pins nothing. A host that keeps the
primary in reach on a phone does it in its own styles, as the web wallet's `.ww-sheet__actions`
does. `note` is a line above the primary, kept with it.
