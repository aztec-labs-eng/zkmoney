---
title: Recurring payment requests
---
# Recurring payment requests

A recurring request asks a contact for the same amount every week, every 2 weeks, or every month. It is built on [payment requests](xmtp.md#payment-requests): the series travels over XMTP once, and each period becomes an ordinary request row that an ordinary L2 send pays. Nothing is escrowed, and nothing is pulled from the payer. Every period is a payment the payer confirms. [`proposals/recurring-pulls.md`](../proposals/recurring-pulls.md) explains why the wallet does not use authwits for automatic pulls.

> Source of truth: `packages/sdk/src/xmtp/types.ts` and `recurringPeriod.ts` (wire kinds and period ids), `packages/front-core/src/core/paymentRequest/recurringSchedule.ts` and `recurringPeriods.ts` (due times and period rows), `packages/front-core/src/core/storages/RecurringRequestStorage.ts` (the series store), `packages/front-core/src/xmtp/RequestReceiver.ts` (receive gates), and `packages/web-wallet/src/features/requests/recurring/*` (flows and screens).

## The series

A series has an id (a random BN254 field), the requester and payer tags, a per-period amount in base units, the token, an interval (`{ unit: "week" | "month", every: 1–12 }`), the first period's due time, and an optional payment count or end time. With neither, the series runs until one side stops it. The wire caps a series at 1000 periods.

Period `i` falls due at `startAt + i × every` weeks, or `every × i` months later on the start's day of the month, clamped to the month's last day. Every date is UTC. Both wallets run the same function, so they agree on each period's index and due time.

Each side stores its series in `RecurringRequestStorage` with one of four statuses:

| Status | Meaning |
| --- | --- |
| `pending` | The payer has not answered. |
| `active` | The payer subscribed. The store records `subscribedAt`. |
| `declined` | The payer declined or unsubscribed. The store records `stoppedAt`. |
| `cancelled` | The requester stopped the series. The store records `stoppedAt`. |

`declined` and `cancelled` are terminal. No period that falls due after `stoppedAt` is requested.

## Wire kinds

The payment-request content type `obsidion.xyz/payment-request:1.0` carries two more kinds:

- `recurring-request` carries the series: `seriesId`, `requesterTag`, a positive `amountAtomic`, `token`, `decimals`, `networkId`, `interval`, `startAt`, and optional `count`, `endsAt`, `tokenSymbol` and `note`.
- `recurring-status` carries `seriesId`, `networkId`, and `status`: `subscribed` or `declined` from the payer, or `cancelled` from the requester.

The receiver accepts a `recurring-request` behind the same sender policy and Registry binding check as a one-off request. It accepts a `recurring-status` only when the authenticated peer owns the stored series' counterparty tag, and only when that side may send that status. A payer cannot cancel, and a requester cannot subscribe. An older wallet cannot decode the new kinds, and its inbox driver skips them.

## Periods

`recurringPeriodRequestId(seriesId, i)` is `sha256ToField("obsidion.recurring-period.v1" ‖ seriesId ‖ u32be(i))`. Both wallets derive it, so no message is sent per period.

The scheduler (`startRecurringRequestScheduler`) runs at start, on every series change, and every 15 minutes while the wallet is open. It stores each due period as a `PaymentRequest` row with the period id, `seriesId`, `periodIndex`, and the due time as `createdAt`. `addIfAbsent` makes this idempotent, so a paid or cancelled period stays as it is.

- The requester's wallet stores outgoing period rows from the first period. The fulfillment reconciler then joins each period's payment by its `Transfer.meta` reference, exactly as for a one-off contact request. The verified sender must be the payer.
- The payer's wallet stores incoming period rows only after the payer subscribes. Periods that fell due before the subscription are stored too, because the payer still owes them. Each new incoming row mints a "Payment due" notification. The row is the reminder, and paying it runs the normal send flow with the period id.

A period row behaves like any other request. It appears in Activity, Home and Requests. Remind on an outgoing period sends a plain `request` with the period id, so an older wallet can still pay it. Each row's detail sheet shows the cadence and the payment's place, for example "Monthly · payment 3 of 12".

## Payment from Ethereum

The requester can share a link for one unpaid period from the series sheet. The wallet takes a ready deposit address (a SIPA) from its pool, stores it on the period row with `RequestStorage.attachSipa`, and builds the usual `/pay/<tag>#<fragment>` link. A payer without zk.money pays it from an Ethereum wallet. The claimed deposit to that address marks the period paid through `reconcileSipaRequestFulfillments`. The share sheet and the pay page both say that an Ethereum payment is public on Ethereum.

## Screens

- **Create.** The contact request form has a Repeats choice (Once, Weekly, Every 2 weeks, Monthly). A repeat also takes the first payment's day (today starts now, a later day starts at local noon) and an optional number of payments.
- **Requests.** Each tab lists its direction's series above the unpaid requests, with the status, the next due day, and the number of unpaid periods. A series row opens its sheet.
- **Series sheet.** It shows the schedule, the status, and every due period with its status. The payer can subscribe, decline, unsubscribe, or pay a period. The requester can stop the series, send it again while the payer has not answered, or share a period's link.
- **Notifications.** "Recurring request" arrives with a new series, and "Payment due" with each period the payer owes. Both open the series sheet on Requests.

## Known gaps

- A series has one payer contact. A client without zk.money can pay each period's Ethereum link, but the series itself cannot target a person outside the contacts.
- The payer's rows come from their own device's schedule. A second device of the payer gets the series only through XMTP history sync.
- A series cannot be edited. Stop it and create a new one.
- The scheduler runs only while the wallet is open. A period that falls due while it is closed appears at the next start.
