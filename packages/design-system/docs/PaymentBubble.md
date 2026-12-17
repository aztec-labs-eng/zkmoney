---
category: Payments
---

One payment in a thread with a contact. A 12px line says what happened ("You sent", "@alex
requested", "Deposit from Rainbow"), then the amount in 22px, the note, and 11px small print with
the time or the state ("Sending…", "11:20 · Unpaid").

`side="out"` is the user's own payment: right-aligned in `--surface-bubble-out`. `side="in"` is the
contact's: left-aligned in `--surface-bubble-in`. Both surfaces are the muted `--surface-card`, as
Paper 01M7MVY8D397R5CKA340AJZYCC j2AE3 draws them, so the side says who sent it. Every corner takes
`--radius-18`. Lay bubbles out in a flex column and they align themselves.

`struck` and `metaTone="error"` mark a payment that failed or a request that was declined. `actions`
are 31px capsules under the note, as Decline and "Pay $50.25" on a request; mark the one that pays
`primary`. `onOpen` makes the whole bubble, its border and small print included, a button that opens
the payment's details, with `openLabel` as its name; the actions stay buttons of their own beside
it.
