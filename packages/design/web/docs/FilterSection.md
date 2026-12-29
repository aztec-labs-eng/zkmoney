---
category: Navigation
---

A labeled group in a `FilterPanel`: a 12px `--text-secondary` label 10px above its controls, usually
a `FilterChips` with `variant="outline"`. The section is a `role="group"` named by its label through
`aria-labelledby`, so the `FilterChips` inside it needs no `ariaLabel`.

`nested` indents the section 12px behind a 2px `--border-panel` rule, with an 8px gap and a lighter
label, as Vault under Account. Put a nested section inside its parent's children, after the parent's
chips, and render it only while it applies (Vault only while Savings is chosen).

Use it for each filter dimension (Account, Type, Status, Date). Sections stack 20px apart inside
`FilterPanel`.
