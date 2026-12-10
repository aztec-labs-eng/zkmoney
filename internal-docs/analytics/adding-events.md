# Adding a wallet analytics event

How to add a usage event to the web wallet so it stays anonymous, reaches PostHog and shows on a dashboard. [The dashboards](dashboards.md) describe what each stream holds and who consented to it.

## Consent

A usage event leaves the device only on the consented channel: `telemetry.event` in `wallet-features`, `analytics.fireEvent` in `web-wallet`. Both send nothing unless the browser's `analyticsConsent` is on. It is off by default, the wallet asks once when onboarding ends, and Settings keeps the toggle. Demo mode sends nothing. Events from before an answer are dropped, not kept for later.

Never send a usage event on the onboarding stream (`fireOnboardingEvent`, `telemetry.onboardingEvent`). That stream is always on and exists only for the signup steps, the landing and the daily wallet count. A new event that reports without consent needs a human's approval and a privacy policy review.

A visitor with no account is never asked. An event about something a visitor did reports only if the browser consented earlier, or through the account on the other side that consented, as a split's requester reports how its shares were paid.

## What an event may carry

Every prop is a closed enum, a boolean or a small integer. An event never carries:

- a tag, a name, a note, an email or any text a person typed
- an address, a transaction hash, a link, request or split id, a seed or a payment handle
- an exact amount: send `amountBucket(atomic, decimals)` from `front-core`, a range such as `<50`
- an error message: send the `WalletError` code
- any id that joins two devices, or an event to a record on chain

An event may describe what another person did only without naming them.

## Register it

1. Add the name to the `AnalyticsEvent` union in `packages/web-wallet/src/lib/analytics.ts`, with a comment that says when it fires.
2. Add the name to `WALLET_USAGE_EVENTS` in `packages/backend/zkmoney-api/src/routes/events.ts`, and every prop to `FORWARDED_PROPS` with its domain: `enumOf(...)`, `BOOL` or `INT`, and a comment naming the event. A prop name is shared by every event, so reuse one only when it means the same thing. A prop or value with no rule is stored in Postgres and never reaches PostHog.
3. `analyticsExportContract.test.ts` in `web-wallet` checks the literal props of every `fireEvent` call in `web-wallet`. It does not see `telemetry.event` calls in `wallet-features`: export the closed value lists the code sends and hold them to `FORWARDED_PROPS` there, as the split bill events do.

## Fire it once

- A screen's opening fires from its flow's `start`, behind a flag: a StrictMode replay starts it again.
- A record's change fires right after the write that saves it commits, on the device that saved it. Never fire from a read of the chain: a new device that reads its history back would report it again.
- An event built from records is a pure function, tested on its own. A flow test that already fakes `telemetry` asserts where it fires.

## Chart it

Add a panel to `packages/backend/zkmoney-api/src/posthog/seedSpec.ts` and the same panel to [the dashboards](dashboards.md). `posthogSeed.test.ts` fails on an exported event that no panel names, and on an event, prop or HogQL literal missing from `KNOWN_EVENTS`, `KNOWN_PROPS` or `WALLET_VALUES`.

## Change an event

An event's name and the meaning of its props are what dashboards and old rows rely on. Renaming one, or changing what a prop means, needs a human's approval. Add a new prop instead of changing what an existing value means.
