---
title: ChoiceCardGroup
category: Forms
---
Radio group rendered as equal-weight cards, for decisions where no option is the house default and
the user must genuinely choose (self-submit vs relayer dispatch, passkey vs master-secret import).
Each option card takes a `title`, optional `description`, optional leading `icon`, right-aligned
`meta` (a cost, a duration), and `disabled`. Selection rings the card in brand purple with a faint
purple wash.

`columns={2}` lays a binary choice side by side (stacking again under 640px); the default stacks.
It is a controlled component: `value` is the selected option value or null, `onChange` fires with
the clicked value. Semantics are `radiogroup`/`radio`, so it is keyboard and screen-reader
friendly. For on/off settings use `GradientToggle`; this is for one-of-N commitments.
