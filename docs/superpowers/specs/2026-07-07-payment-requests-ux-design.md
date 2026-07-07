---
title: Payment Requests — UX completion (design)
date: 2026-07-07
branch: theo/ult-327-payment-requests-79c4
status: approved
---

# Payment Requests — UX completion (design)

The payment-request logic layer landed in `461acb23c` (ULT-327): XMTP
delivery/fulfillment/decline signals, the inline request-link codec, `RequestStorage` lifecycle,
and the `usePaymentFlow` accept path (`fulfillsRequestId` → send → `signalFulfilled`). This spec
covers the missing UX so requests are fully visible and actionable, matching six Figma frames
(file `zs3tOmdrtUhPbpkREm4Mky`, nodes 7645-4203, 7645-4792, 7649-5548, 7787-4728, 8296-9487,
8296-9632).

## Current state (verified)

- Incoming requests surface ONLY as chat bubbles inside the contact-detail chat. Nothing on Home
  or Activity.
- Opening a `…/request#<fragment>` link drops the payer straight into the Send confirm overlay
  (`PaymentLandingScreen` `openRequestParam` effect) with bare `Alert`s for invalid/expired links.
  No branded intercept surface.
- Declining exists only from the chat-bubble detail sheet; it has zero visual feedback.
- The native `ActivityListRow` ALREADY renders request rows (gold "You owe"/"Owes you" badges via
  `StatusBadgeView`, `TransactionRowAction` buttons) — but only in SwiftUI previews:
  `NativeHomeTransactionDTO` has no `actions` field and no RN transform emits request rows.
- `usePaymentRequests` is a plain `useState` list with no subscription — UI can't react to XMTP
  arrivals/flips.
- Paylink refund is a root-mounted provider (`RefundFlowProvider` in `app/_layout.tsx`;
  `useRefundFlow().startRefund(claimURL, amount)`) with per-tab `NativeSendFundsLinkView` overlays
  already on Home and Activity. Sent-paylink tx rows carry the claim URL as `tx.paylink`.
- Outgoing link-request rows persist every field `encodeRequestInline` needs (`id`,
  `amountAtomic`, `note`, `expiresAt`, `networkId`; requester tag = own tag), so the share URL can
  be re-minted without storing it.

## Locked decisions

1. **One accept surface**: every "Send" on a request (Home card, Pending row, Activity row,
   intercepted link) opens the new frame-4 review sheet. Chat-bubble accept keeps its current
   `ContactAmountFlow` path.
2. **Decline is immediate** (Figma-literal): local flip + fire-and-forget `signalDeclined`, then
   the "Request declined!" sheet. No confirmation step.
3. **Sent-paylink pending rows get Cancel + Share row actions** (frame 2), wired to the existing
   refund provider and `Share.share(tx.paylink)`.

   **Implementation deviation:** Cancel ended up gated to `expirationStatus === "Expired"` rows
   only, not every pending row as drafted above. The escrow only accepts a sender reclaim once
   the claim window has closed (`refund_pre_claim`/`refund_post_claim` are timestamp-gated; see
   DESIGN.md §3.4's cancel-from-history paragraph) — a non-expired row has no on-chain path to
   cancel regardless of what the UI offers. Share stays available on both "Awaiting claim" and
   "Expired" rows.

## 1. `RequestPay` sheet (frame 4 — the unified accept surface)

New native module `NativeRequestPay` (Bridge Module + ExpoView, ViewModel + ContentView under
`modules/native-ui/ios/Screens/Payments/RequestPay/`), hosted by `PaymentLandingScreen` and driven
by the existing `usePaymentFlow` instance — NOT a second root-mounted send pipeline
(`usePaymentFlow` needs the account/token/wallet context that lives in the payments route).

Steps: `review → sending → success | declined | error`.

- **review**: mirrors the paylink-claim confirm overlay (`ClaimPaylinkContentView.confirmOverlay`):
  floating dark sheet over scrim, grabber, back circle button, "You owe 🪙" pill
  (`LiquidGlassPill`), 50pt `$amount`, "Payment requested" title, "Review the details below, then
  tap send." subtitle, "Request from | @tag" gradient-border card, details card with Date /
  Amount / Note (conditional) / Expiry duration (conditional) / divider / Status "• Pending"
  (gold), then Decline (neutral) + Send (gradient) buttons.
- **Send** resolves the lazy-start confirm gate: `paymentFlow.startConfirm({ mode:"send", contact,
  amount, fulfillsRequestId })` is called when the sheet OPENS (speculative prepare overlaps
  review dwell, same as the send confirm modal), and the sheet's Send fires the confirm-tap
  handler. **sending** renders `PaylinkProvingSheet(title:"Sending...", paused: signing)` with
  Cancel wired to the existing in-flow cancel leg. Proving props (`provingStage`,
  `provingElapsed`, `signing`) come straight from `usePaymentFlow`.
- **success** = `PaylinkLinkReadySheet(title:"Money sent!")` (frame 5 — the Figma tile is the
  success Lottie's baked-in card), auto-dismissing; then return to the originating screen and
  `paymentFlow.onDone` housekeeping. `signalFulfilled` + optimistic local flip already happen
  inside `usePaymentFlow`.
- **Decline** (review step): immediate per decision 2 → **declined** step renders the same sheet
  chrome with a new `RequestDeclinedTile` (SwiftUI-drawn gradient circle + X matching the success
  Lottie card geometry, exact Figma vector) → auto-dismiss.
- **error**: send failures land here (message + Close/Retry → `onRetry`), mirroring the claim
  sheet. Pre-sheet validation (undecodable / expired link) keeps today's `Alert`s.

Entry points into the payments route:

- `?openRequest=<fragment>` (existing link intercept, `PaymentRequestClaimMount`): reworked to
  open the sheet at review instead of the send overlay — for fixed-amount links. **Any-amount
  links (`amountAtomic 0`) keep today's amount-entry flow** (the sheet has no amount input).
- `?openRequestId=<id>` (new): stored pending incoming request by id, used by the Home card and
  Pending/Activity row Send actions. Resolves the row from `RequestStorage`, builds the synthetic
  contact from `contactTag`, opens the sheet.

## 2. Home latest-request card (frame 1)

New `HomeRequestCard` SwiftUI view in `HomeGetStartedView`, between the balance section and the
transactions card, visible when a pending, non-expired incoming request exists (newest wins).
Layout: gradient-border card, contact `GradientInitialAvatar`, `@tag`, created-at date line,
signed amount (`-$50.25`), "You owe 🪙" gold badge, Decline (neutral) / Send (gradient) buttons.

Wire: new `latestRequest` JSON prop on `NativeHomeViewProps` (`{id, tag, dateLabel, amountLabel}`
or null) + `onRequestCardAction {id, action: "send"|"decline"}` event. Send → `router.navigate` to
payments with `openRequestId`. Decline → shared decline hook + result sheet (§4).

## 3. Pending + Activity request rows (frames 2, 3)

Pure plumbing — the native row already renders everything.

- **DTO/bridge**: `NativeHomeTransactionDTO` gains
  `actions?: {id, title, style: "neutral"|"gradient", icon?: "share"}[]` and kind
  `outgoingRequest`; new `onTransactionAction {txId, actionId}` event on BOTH `NativeHomeView` and
  `NativeActivityView` (generic event, no per-action prop explosion). Native
  DTO→`HomeTransaction` mapping builds `TransactionRowAction` closures that dispatch the event.
  `TransactionRowAction` gains an optional icon (Share glyph per Figma).
- **RN transforms**: new `transformPaymentRequests(requests)` produces rows for both feeds — Home
  Pending tab (via the `splitHomeTransactions` merge; the Pending count badge updates for free)
  and the Activity merged list:
  - incoming contact request (pending, non-expired) → counterparty `@tag`, signed `-$X`, badge
    "You owe", actions `Decline / Send`
  - outgoing contact request (pending) → `@tag`, `+$X`, badge "Owes you", actions `Cancel /
    Remind`
  - outgoing link request (pending) → "Requested via link", link glyph avatar, `+$X` (or "Any
    amount"), badge "Pending", actions `Cancel / Share`
- **Action handlers** (shared between Home and Activity hosts): Send → navigate `openRequestId`;
  Decline → shared decline hook (§4); Cancel (request rows) → `RequestStorage` local flip only (no
  cancel kind exists in the XMTP codec — matches chat cancel); Remind → re-`announce` over the
  existing `RequestDelivery` seam (fire-and-forget); Share (link request) → re-mint fragment via
  `encodeRequestInline` from the stored row → `Share.share`.
- **Sent-paylink pending rows** (decision 3): actions `Cancel / Share` — Cancel →
  `useRefundFlow().startRefund(tx.paylink, amount)` (per-tab refund overlays already exist),
  Share → `Share.share(tx.paylink)`.
- Fulfilled/declined/cancelled request rows do NOT appear in the feeds (pending-only surfacing;
  fulfilled requests are represented by the real transfer row).

## 4. In-place decline + result sheet (frame 6)

- Shared `useDeclineRequest` hook extracted from `PaymentLandingScreen.handleDeclineRequest`:
  local `decline` flip → `tagService.resolveL2(contactTag)` → `RequestBroadcaster.signalDeclined`
  (warn-log on failure; local flip always applies).
- Shared SwiftUI `RequestResultCard(title, variant: .sent | .declined, onFinished)` — dark sheet,
  grabber, title, tile (success Lottie for `.sent`; `RequestDeclinedTile` for `.declined`),
  auto-dismiss with a one-shot guard (same pattern as `PaylinkLinkReadySheet`).
- Small `NativeRequestResultSheet` module rendered **per-tab** (Home + Activity hosts) from a root
  React context — following the refund-flow precedent of "no root-hosted native modals". The
  RequestPay sheet renders `RequestResultCard` internally for its own success/declined steps.

## 5. Reactivity

`RequestStorage` gains a module-level change emitter (notify after every successful write);
`usePaymentRequests` subscribes and refreshes. Home card and both row feeds therefore appear when
an XMTP request arrives and vanish on decline/fulfill/cancel without polling.

## 6. Error handling

- Undecodable link → existing "Invalid request link" Alert; expired link → existing "Request
  expired" Alert (both pre-sheet).
- Send failure → sheet error step with Retry/Close (maps to `usePaymentFlow` `onRetry` /
  dismiss-cancel semantics).
- Decline/remind signal failures → warn-log; local state still applied (today's semantics;
  `RequestBroadcaster` never throws).
- `openRequestId` pointing at a missing/non-pending row → silently drop the param (row raced to
  fulfilled/declined elsewhere).

## 7. Testing

- Vitest: `transformPaymentRequests` (all four row shapes + expiry filtering + signed amounts),
  `RequestStorage` emitter (notify on write, unsubscribe), share re-mint round-trip
  (`encodeRequestInline` → `decodeRequestInline` equality with the stored row).
- Native: `#Preview` blocks for `HomeRequestCard`, RequestPay steps, `RequestResultCard` (both
  variants); NativeUI scheme build; PreviewApp renders.
- Manual: request-link cold/warm open, accept end-to-end on device (proving), decline from Home
  card, remind/share/cancel row actions.

## Scope exclusions

Chat-bubble accept path unchanged; any-amount links keep the amount-entry flow; no expired-row
surfacing; no XMTP cancel signal; requestee-side persistence of dismissed link opens stays absent.

## Build notes

New `.swift` files ⇒ one `pod install` before device builds (stale-Pods failure otherwise) and
`ruby generate.rb` for PreviewApp. DESIGN.md §3.4 must be updated in the same change.
