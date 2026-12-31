---
category: Navigation
---

A page the user reached from another, such as Send, New request, Deposit or Withdraw. It draws a
`PageHeader` with its back button and title, then its children, 24px apart in one column, with no
card around them. The title row starts at the page's left edge, as on a primary page: a page is
never drawn as a modal.

`width` sets the column:

- `form` is one column at `--page-form-width` (480px), centered under the title row (Paper MPM-0),
  for a page filled in from top to bottom, as New request and Send. Above `--breakpoint-wide`
  (1180px), where the column sits clear of the side navigation, the title row moves over the column
  and starts at its left edge.
- `wide` is the primary pages' `--shell-content-width` (820px), for a page of several actions, as
  Deposit and Withdraw. It lines up with the content of Accounts and Wallet.

Below either width the column takes the full content width. `trailing` sits at the far end of the
title row, as Decline all on "Requests from non-contacts". `back.style = "link"` keeps PageHeader's
text link above the title, as "‹ Savings" over "Earnings calculator".

Use one per route, as the route's root. A primary page reached from the navigation uses `PageHeader`
alone.
