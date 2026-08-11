---
title: Web-wallet back-navigation audit (ULT-617)
date: 2026-08-11
ticket: https://linear.app/aztec-labs/issue/ULT-617/back-arrow-doesnt-go-back
---

# Web-wallet back-navigation audit (ULT-617)

Reported repro: send funds → land on the activity/history with that contact → back arrow → Contacts,
but the user started on Home. File references are to `packages/web-wallet/src/`.

## How navigation works

The web wallet is a plain `BrowserRouter` app (`App.tsx:233`) with real URL routes under a sidebar /
tab-bar shell (`ui/AppShell.tsx:95-107`): `/` (Home), `/activity`, `/contacts`, `/settings`, plus
flow routes (`/receive`, `/withdraw`, `/links/new`, `/link`, `/connect`, `/contacts/my-code`,
`/contacts/:idOrTag`, `/contacts/:idOrTag/{send,request}`).

**Every back arrow is a hardcoded "structural up", never history.** There is no `navigate(-1)`, no
`useNavigationType`, no `history.state` check anywhere in the package. Each `ScreenNavBar`'s
`onLeading` navigates to a fixed parent route. So the in-app back arrow agrees with the browser back
button only when the user happened to arrive from that fixed parent — any other entry path makes the
arrow "go somewhere I've never been".

Multi-step flows (`ContactPayScreen`, `WithdrawScreen`, `NewLinkScreen`, `ReceiveScreen`) keep their
step in component state (`phase`), not the URL. Back inside a flow is phase-conditional
(confirm → amount in state; amount/success → a fixed route). Browser back mid-flow leaves the whole
screen and, on re-entry, resets to the first phase.

## The ticket repro, traced

1. Home → **Send** quick action → `PickRecipientModal` (state overlay on Home,
   `ui/screens/HomeScreen.tsx:120`).
2. Pick a contact → `navigate("/contacts/:id/send")` (`ui/PickRecipientModal.tsx:33`) →
   `ContactPayScreen`. History so far: `/` → `/contacts/:id/send`.
3. amount → confirm → working → success. **Done** (or the close arrow) → `backToContact()` →
   **pushes** `/contacts/:id` (`features/contacts/ContactPayScreen.tsx:83-86`) — the contact detail
   screen, i.e. "my activity/history with them".
4. Back arrow on `ContactDetailScreen` → hardcoded `navigate("/contacts")`
   (`features/contacts/ContactDetailScreen.tsx:173`) → **the Contacts screen, which the user never
   visited**.

The browser back button at step 4 would have gone to `/contacts/:id/send` (itself odd — it re-enters
the pay flow at the amount phase). The in-app arrow and browser history disagree at every step.

## Back-arrow map

✅ linear (arrow lands where the user came from on every entry path) · ⚠️ linear only on some entry
paths · ❌ wrong.

| Screen | Back arrow target | Entry paths | Verdict |
| --- | --- | --- | --- |
| `ContactDetailScreen` | `/contacts` (`:173`, `:152`) | Contacts list ✅; ContactPay Done (from Home-Send or Activity-Send) ❌; ContactsScreen inline-add (`ContactsScreen.tsx:42`) ✅; ConnectReceive redirect ⚠️ | ❌ the ULT-617 screen |
| `ContactPayScreen` (amount/success) | `/contacts/:id` if the contact is saved, else `/activity` (`:83-86`) | contact detail "Send" ✅; PickRecipientModal from Home ❌ (never saw detail); Activity request-row Send (`ui/screens/useActivityEntries.tsx:242`) ❌ for saved contacts (came from Activity), ✅ for unsaved | ⚠️/❌ |
| `ContactPayScreen` (confirm) | phase → amount (`:158`) | — | ✅ |
| `MyCodeScreen` | `/contacts` (`:58`) | Contacts header QR ✅; **Home "Show my code"** (`HomeScreen.tsx:201`) ❌ | ⚠️ |
| `ReceiveScreen` | `/` (`:176`, `:243`) | Home "Add funds" only | ✅ today |
| `WithdrawScreen` (form/success) | `/` (`:146`) | Home "Withdraw" only | ✅ today |
| `WithdrawScreen` (confirm) | phase → form | — | ✅ |
| `NewLinkScreen` (amount/success) | `/` (`:114`) | Home "Create payment link" only | ✅ today |
| `ConnectReceiveScreen` | `/contacts` (`:158`) | external `/connect#…` link — no in-app origin | ✅ (structural home is right) |
| `LinkViewScreen` | `/` (`:242`) | external `/link#…` | ✅ |
| `ContactsScreen`, `ActivityScreen`, `HomeScreen`, `SettingsScreen` | no back (tab roots) | sidebar/tab bar | ✅ |

Also noted:

- `ContactPayScreen` success **pushes** the contact detail instead of replacing itself, so browser
  back from the detail re-enters the finished pay flow.
- The screens that are ✅ "today" are only linear because they each have a single entry point; the
  first new `navigate("/withdraw")` from anywhere else silently breaks them — same trap the contact
  screens already fell into.
- `SettingsScreen` logout → `navigate("/claim")` without `replace` (`:57`); harmless because
  `WalletGate` re-redirects, but the dead history entry remains.

## The fix (implemented alongside this audit)

Two small, mechanical changes — no new architecture needed, the browser already keeps the history:

1. **History-aware back with a structural fallback** — `useBack(fallback)` in `ui/hooks.ts`: pop
   the browser history when react-router's `history.state.idx > 0`, else navigate to the screen's
   structural parent. The fallback keeps deep links and refreshes working (a fresh tab on
   `/contacts/:id` still backs out to `/contacts`). Wired into every hardcoded `onLeading`:
   `ContactDetailScreen` (`/contacts`), `MyCodeScreen` (`/contacts`), `ContactPayScreen`'s
   amount-phase arrow (contact detail or `/activity`), `ReceiveScreen` (`/`), `WithdrawScreen`
   (`/`), `NewLinkScreen` (`/`). `ConnectReceiveScreen` and `LinkViewScreen` keep their fixed
   targets — both are external-link entry surfaces with no meaningful in-app history behind them.

2. **Flow completion replaces instead of pushing.** `ContactPayScreen`'s success exit (`finish`)
   lands on `/contacts/:id` with `replace: true`, so history reads `[origin, contactDetail]` and
   the detail's now-history-aware arrow returns to the true origin — Home for the Home-Send path,
   Activity for the activity-row path, Contacts for the contacts path. Entry *from* the contact
   detail (its Send button passes `state: { from: "detail" }`) pops instead, avoiding two adjacent
   detail entries. `NewLinkScreen`'s "View link" also replaces, so backing out of the created link
   view doesn't re-enter the blank creation form.

Covered by `test/useBack.test.tsx`; phase-internal backs (confirm → amount) stay component-state.
