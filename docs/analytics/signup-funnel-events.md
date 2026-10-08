---
title: Signup funnel events before consent
---

# Signup funnel events before consent

A new wallet signup is invisible to the dashboards today until the user grants analytics consent at the end of signup ([What consent lets the dashboards see](./dashboards.md#what-consent-lets-the-dashboards-see)). This page decides which signup steps the wallet sends before that answer, and in what form. Decision for the reviewer of ULT-1395: approve the five pre-consent steps below (four new events and the existing passkey result) before ULT-1412, ULT-1417 and ULT-1403 implement them.

The decision in one rule: **the wallet sends identifier-free counts from the landing until the account exists, and nothing after the consent answer except what that answer permits.** A user who says no sends nothing after the no. A user who has not been asked sends only counts that identify no person, browser or session.

## The rule and its mechanism

| Claim | Mechanism | Test that holds it |
| --- | --- | --- |
| A pre-consent event carries no identifier, no cookie and no viewport | `fireSignupEvent` sends no `session_id` and `credentials: "omit"` (`packages/web-wallet/src/lib/analytics.ts:349-361`) | `packages/web-wallet/test/handoffHealth.test.ts:161-169` (`credentials: "omit"`) and `test/analyticsGeography.test.ts:161` (no geography on the signup stream) |
| zkmoney-api keeps no user agent, no session id and no exact time | The route picks a projection by event name alone, before the generic path (`packages/backend/zkmoney-api/src/routes/events.ts:892-914`); the projection sets `session_id` and `user_agent` to null and stores the UTC hour (`events.ts:785-801`, `:813`) | An ingest test per new event, as for the hand-off events. ULT-1412 adds it |
| PostHog cannot order or link the rows | The hourly job sends closed hours only, shuffled, at the hour, under `distinct_id: "anonymous"` and a keyed uuid (`src/posthog/passkeyForward.ts:127-131`, `:253`) | Existing passkey forward tests; the new names join `PASSKEY_ROWS` (`passkeyForward.ts:75`) |
| No pre-consent event fires after the consent answer | Each event fires at a call site that runs before the prompt | ULT-1412 adds a component test: a declined answer sends no further `web-signup` event |

An event on the `web-signup` channel without a projection takes the ordinary path. That path keeps the user agent and the exact time in Postgres (`events.ts:915-935`). The campaign pings use that path today. Every new pre-consent event therefore needs its own projection; the channel name alone protects nothing.

## The table

Channel `web-signup` is the identifier-free stream that the wallet sends before consent. Channel `consented` is `fireEvent` with `platform: "web"`, which leaves the browser only when `analyticsConsent` is on (`analytics.ts:367-388`).

| # | Event | Channel | When it fires | Properties | Projection: what zkmoney-api keeps, how it buckets | Panel that reads it |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `signup_landing_view` (new) | `web-signup` | The "Create wallet" screen renders, once per page load | `source`: `email`, `x-post`, `x-ads`, `invite`, `direct` | Signup projection (see below) | Signup funnel: `landing`. Landings by source |
| 2 | `signup_create_attempted` (new) | `web-signup` | Each "Create wallet" click, a Try again included | `attempt`: `1`, `2+` (within the page load) | Signup projection | Signup funnel: `attempts`, `first_attempts` |
| 3 | `passkey_ceremony` (exists), `ceremony=create` | `web-signup` | The passkey step ends | The passkey-web vocabulary (`events.ts:557-632`). The projection drops `flow` off the `web` platform (`events.ts:674`) | Passkey projection: same terms as the signup projection (`events.ts:710-726`) | Signup funnel: `passkeys_created` (`outcome=succeeded`). Passkeys: "Wallet signup creation share by provider, weekly" (`seedSpec.ts:2091`) |
| 4 | `signup_create_failed` (new) | `web-signup` | An attempt ends without an account, outside the passkey step | `step`: `draw`, `account`. `code`: one `FailureCode` (`analytics.ts:503-547`), from `failureCode` (`analytics.ts:587`), which maps an unmatched error to `unknown` | Signup projection | Create failures, by `step` and `code` |
| 5 | `signup_wallet_created` (new) | `web-signup` | The account exists and the consent prompt is about to show | none | Signup projection | Signup funnel: `created`, and the denominator of `consent_share` |
| 6 | `wallet_entered` (exists) | consented | The signup leaves for Home with consent granted, once per account (`OnboardingScreen.tsx:681-688`) | `entry`: `campaign`, `link`, `direct`. `has_claim_link` | Consented projection (see below) | Signup funnel: `entered`, `consent_share`. Activation: "New wallet activation funnel" (`seedSpec.ts:1281`) |
| 7 | `deposit_sheet_opened` (exists) | consented | The deposit screen mounts (`DepositScreen.tsx:248`) | none | Consented projection | Signup funnel: `deposit_opened`. Deposit (SIPA): "Deposit funnel" |
| 8 | `name_sheet_opened` (new) | consented | The "Choose your name" sheet opens | `screen`: `deposit`, `settings` | Consented projection. `screen` gains the two values in `FORWARDED_PROPS` | Choose-your-name sheet |
| 9 | `name_checked` (new) | consented | The sheet shows an availability verdict, once per distinct name | `status`: `available`, `taken`, `blocked` | Consented projection. The values exist in `FORWARDED_PROPS.status` (`events.ts:405`) | Name-check verdicts (moves from the campaign dashboard, `seedSpec.ts:1623`) |
| 10 | `registration_deposit_shown` (exists) | consented | The registration deposit address shows, once per registration (`registrationFunnel.ts:37`) | `kind`: `standard`, `earned_tag`, plus the drawn-tag value that ULT-1417 adds | Consented projection. The ask is a fixed figure per kind (`packages/core/src/constants/registration.ts:24-27`), so no amount is sent | Signup funnel: `ask_shown`, by `kind`. Registration deposit: "Deposit-to-skip funnel" (`seedSpec.ts:765`) |
| 11 | `registration_deposit_funded` (exists) | consented | The deposit arrives (`registrationFunnel.ts:43`) | `duration_ms` | Consented projection | Signup funnel: `funded`. "Deposit funding time" |
| 12 | `registration_deposit_swept` (exists) | consented | The relayer sweeps the deposit (`registrationFunnel.ts:49`) | `duration_ms` | Consented projection | Signup funnel: `swept`. "Deposit funding time" |

**Signup projection.** Postgres keeps the event name, `platform = web-signup`, the build version, and only the vocabulary keys and values. It keeps `session_id` and `user_agent` null and `created_at` at the UTC hour. PostHog receives the closed hour from the hourly job: shuffled, at the hour, under `distinct_id: "anonymous"`, with `platform` and the vocabulary props, and with no build version and no country.

**Consented projection.** Postgres keeps the full row, with the device id, the user agent and the exact time. PostHog receives it at once under the device id as `distinct_id`, with only the `FORWARDED_PROPS` keys and values (`events.ts:157-425`), the platform, and the country and region (`events.ts:938`). The user agent stays in Postgres.

## How the dashboard reads the funnel

Pre-consent rows share one `distinct_id` and carry only the hour, so a PostHog person funnel over them collapses to one user. The "Signup funnel" panel is therefore a daily count ladder in HogQL, the same shape as the campaign "Waitlist funnel" (`seedSpec.ts:1584`). It counts events, not people, and a reload counts again. The hourly job can resend an hour, so the panel counts distinct `uuid`, as "Invite visits and signups by day" does (`seedSpec.ts:1872`).

Steps 1 to 5 count every signup. Steps 6 to 12 count only browsers that granted consent. `consent_share` is `entered / created` for the same day. The panel does not scale steps 6 to 12 by that share, because a user who declines can deposit at a different rate. The per-device path from entry to swept deposit stays on the consented events, in "New wallet activation funnel" and "Deposit-to-skip funnel".

## Candidates left out, and what each costs

| Candidate | Decision | Cost |
| --- | --- | --- |
| Tag drawn | Folded into steps 2 to 4: a failed draw is `signup_create_failed` with `step=draw`, and a passkey create follows only a drawn tag | The time between the draw response and the passkey prompt has no event. A tab closed in that gap counts as an attempt with no outcome |
| Pay chosen | Folded into step 10: Pay is the only route this round, so `registration_deposit_shown` with the chosen-tag kind follows each successful Pay. A failed Pay is `action_failed` | A Pay click that ends with no address and no error, such as a closed tab, is not counted. Add the event when a second route ships |
| `wallet_entered` on `web-signup` | Rejected: it fires after the consent answer, so a user who declined would send it after the no | Entries of users who declined are not counted. `signup_wallet_created` counts them one step earlier; only the prompt lies between |
| A new `entry=signup` value | Rejected: `wallet_entered` fires only from the signup exit (`OnboardingScreen.tsx:684`), so the value would label every row and split none. A Create wallet visitor reports `entry=direct` | None |
| Sheet opened, name checked and the ask on `web-signup` | Rejected: they happen on the deposit screen, after the answer | They count only browsers that granted consent |

## Referral credit and past-user claims are server-side facts

Both are server-side facts today, and neither has a browser event. Keep them server-side: a browser event would restate a fact that the server holds, and would need consent.

| Fact | Where the server records it | PostHog copy today | After the campaign site closes |
| --- | --- | --- | --- |
| Referral credited | Campaign Postgres: `invite_referral.reserved_at`, set when the invited friend first reserves a tag (`packages/launch-campaign-web/src/api/invites.ts:201-205`) | `campaign_invite_reserved` from the facts forwarder (`src/api/factsForward.ts:136-140`), day-truncated, under the constant `distinct_id` `campaign` | account-service keeps one `entitlements` row per person with `camp`, and the first camp recorded stands (`packages/backend/account-service/src/db/migrations/018_entitlements.sql`). It records that a tag was earned through invites, not each credit. Nothing forwards it to PostHog |
| Past user claimed | Campaign Postgres: `eligibility_claim` (`packages/launch-campaign-web/src/api/eligibility.ts:32`) | `campaign_eligibility_claimed` with `category` and `awarded` (`factsForward.ts:109-125`) | The same `entitlements` row, with the past-user camp. It is absent when the invites camp came first |

The wallet sends no referral or invite-code data: in `packages/web-wallet/src` and `packages/front-core/src`, "invite" names only the name step of signup. No server table records a swept registration deposit; only the browser event in step 12 reports it. A server-side count of swept registrations needs the on-chain registration events, which no job reads today.

## What implementation must change

- zkmoney-api: a vocabulary entry per new pre-consent event beside `HANDOFF_EVENT_PROPS` (`events.ts:734`), routed by name before the generic path. Add the names to `FORWARDED_EVENTS`, to `PASSKEY_ROWS`, and to a new partial index with exactly that predicate, as migration `014_signup_forward_index.sql` does.
- web-wallet: the new pre-consent events join `SignupEvent` (`analytics.ts:339`) and a vocabulary mirror like `SIGNUP_HANDOFF_VOCABULARY` (`analytics.ts:302`), with a drift test like `test/handoffHealth.test.ts:106`. They must not join `AnalyticsEvent`: `analyticsExportContract.test.ts` holds that union equal to `WALLET_USAGE_EVENTS` (`events.ts:25`), which gives consented rows a country.
- The wallet has no traffic-source capture today. Step 1 needs one that resolves only to the closed `source` values and stores nothing else.
- Seed: the new names join `KNOWN_EVENTS` (`seedSpec.ts:42`); `posthogSeed.test.ts` requires a panel for every exported event.
