---
title: Onboarding funnel and usage analytics
---

# Onboarding funnel and usage analytics

The wallet's analytics split into two streams. The **onboarding funnel** is always on: every signup reports its steps, from the "Create wallet" screen to the confirmed tag, without an identifier and without a consent question. **Usage** analytics stay opt-in: everything after onboarding leaves the browser only when the user turns on "Share anonymous usage data". Decision owner: Theo reviews this split before ULT-1412, ULT-1417 and ULT-1403 implement it.

Today the wallet asks for consent at the end of signup and drops every event before the answer, so a first signup is invisible until it enters the wallet ([What consent lets the dashboards see](./dashboards.md#what-consent-lets-the-dashboards-see)). The campaign site, which counted first signups, closes with the campaign-into-wallet project.

## The two streams

| | Onboarding funnel | Usage |
| --- | --- | --- |
| Span | "Create wallet" screen to tag confirmed (rows 1 to 16 below) | Every other wallet event |
| Consent | None; no toggle | `analyticsConsent`, asked once after onboarding and in Settings |
| Identifier | None: no device id, no cookie, no viewport | The per-device id (`analytics.ts:234`) |
| What zkmoney-api keeps | Event name, platform, build version, and the closed vocabulary props. No session id, no user agent, the time at the UTC hour | The full row, with the device id, the user agent and the exact time |
| What PostHog receives | Closed hours from the hourly job, shuffled, at the hour, under `distinct_id: "anonymous"`, with no build version and no country | At once, under the device id, with `FORWARDED_PROPS` (`events.ts:157-425`), the country and the region |
| Dashboard shape | Daily count ladders, not per-person funnels | Per-device funnels |

The onboarding stream extends the existing identifier-free signup stream: `fireSignupEvent` (`packages/web-wallet/src/lib/analytics.ts:349-361`) and its projection in zkmoney-api (`packages/backend/zkmoney-api/src/routes/events.ts:734-801`, hourly job `src/posthog/passkeyForward.ts`). The campaign used the same footing: counts that identify no person process no personal data, so they need no consent surface (`packages/launch-campaign-web/README.md`, "Analytics and consent").

Three rules hold the split:

1. Each event belongs to one stream. An onboarding event never also goes on the usage stream, so nothing counts twice.
2. Each onboarding event has its own entry in the zkmoney-api projection, chosen by event name before the generic path (`events.ts:892-914`). Without one, the generic path keeps the user agent and the exact time (`events.ts:915-935`), as it does for the campaign pings today.
3. No onboarding event carries a tag, an address, an amount or free text. A price is implied by the route, and a duration is a rounded integer.

## The onboarding funnel

Status compares each step with today's wallet: **same** (the event exists and keeps its meaning; it only changes stream), **changed** (a new call site, property or meaning), **new** (no event exists).

| # | Event | Status | When it fires | Properties | Panel |
| --- | --- | --- | --- | --- | --- |
| 1 | `onboarding_started` | changed | The "Create wallet" screen shows, once per page load | `entry`: `direct`, `link`, `invite`. `source`: `email`, `x-post`, `x-ads`, `invite`, `direct` | Signup funnel; Landings by source |
| 2 | `onboarding_create_attempted` | new | Each "Create wallet" click, a Try again included | `attempt`: `1`, `2+` | Signup funnel |
| 3 | `onboarding_tag_drawn` | new | The claim server returns a drawn tag | none | Signup funnel |
| 4 | `passkey_ceremony`, `ceremony=create` | same | The passkey step ends | The passkey-web vocabulary (`events.ts:557-632`) | Signup funnel; Passkeys dashboard |
| 5 | `onboarding_account_created` | same | The account exists (`OnboardingScreen.tsx:862`) | `mode`, `duration_ms` | Signup funnel |
| 6 | `onboarding_oxide_stage` | same | Each registration stage (`OnboardingScreen.tsx:1126`) | `stage`, `prev_stage_ms` | Time before each Oxide stage |
| 7 | `onboarding_failed` | new | A signup step ends without its result, outside the passkey step | `step`: `draw`, `account`, `claim`. `code`: one `FailureCode` (`analytics.ts:503-547`) | Onboarding failures |
| 8 | `wallet_entered` | changed | The signup opens Home, once per account (`OnboardingScreen.tsx:681-688`) | `entry` as in row 1 | Signup funnel |
| 9 | `registration_deposit_opened` | new | The deposit screen opens while the registration is unpaid | none | Signup funnel |
| 10 | `name_sheet_opened` | new | The "Choose your name" sheet opens | `screen`: `deposit`, `settings` | Choose-your-name sheet |
| 11 | `onboarding_handle_checked` | changed | The sheet shows an availability verdict, once per distinct name | `status`: `available`, `taken`, `blocked` | Name-check verdicts |
| 12 | `name_route_chosen` | new | The user picks how to get the name | `route`: `pay`, `invite`, `past_user` | Choose-your-name sheet |
| 13 | `registration_deposit_shown` | changed | The registration deposit address shows, once per registration, on the deposit screen | `route`: `random`, `paid`, `invite`, `past_user`, `ticket` | Signup funnel by route |
| 14 | `registration_deposit_funded` | same | The deposit arrives (`registrationFunnel.ts:43`) | `duration_ms` | Signup funnel; Deposit funding time |
| 15 | `registration_deposit_swept` | same | The relayer sweeps it (`registrationFunnel.ts:49`) | `duration_ms` | Signup funnel; Deposit funding time |
| 16 | `onboarding_tag_claimed` | same | The tag is confirmed on the registry; onboarding ends | `custody_to_confirmed_ms` or `duration_ms` | Signup funnel; Tag confirmation delay |
| 17 | `registration_lapsed` | changed | A drawn or chosen tag expires unpaid | `phase` | Lapsed reservations |

`onboarding_tag_custody` and `onboarding_completed` stay on the onboarding stream with their current props, except that `onboarding_completed` drops `fee_waived`: every drawn tag takes the reduced schedule, so the value is always true. `route` replaces `kind` (`packages/core/src/types/registration.ts:58`), which cannot tell a random, paid, invite, past-user or ticket tag apart.

The invite and past-user routes add their own steps (invite link copied, past-user check result) when ULT-1396 and ULT-1393 settle those designs. They join this table on the same terms.

## How the dashboards read it

Onboarding rows share one `distinct_id` and carry only the hour, so the "Signup funnel" is a daily count ladder in HogQL, like the campaign "Waitlist funnel" (`packages/backend/zkmoney-api/src/posthog/seedSpec.ts:1584`). It counts events, not people: a reload counts again. The hourly job can resend an hour, so panels count distinct `uuid` (`seedSpec.ts:1872`).

Every signup reports, so the steps need no consent caveat and a missing step is drop-off. The per-device onboarding funnels ("Onboarding funnel", "Tag branch", "Deposit-to-skip funnel") become count ladders. The usage panels that start at `wallet_entered` ("New wallet activation funnel", `seedSpec.ts:1281`) need a usage-stream first step, because `wallet_entered` leaves the usage stream.

## What else changes from the old flow

| Area | Change |
| --- | --- |
| Campaign pings and facts | Deleted with the campaign (ULT-1402). Both campaign dashboards go dead (`seedSpec.ts:1579`, `:1838`) |
| Hand-off and admission | `handoff_received`, `handoff_adopted` and `admission_checked` are deleted with the bridge and the gate (ULT-1418, ULT-1419) |
| Terms sheet | `registration_terms_accepted` is deleted. "Deposit-to-skip funnel" and "Deposit intent at terms" (`seedSpec.ts:765`, `:775`) lose their first step |
| `entry` | `campaign` retires; `invite` is added for a friend's invite link (handoff frame 11) |
| Consent copy | `ANALYTICS_CONSENT_COPY` and `ANALYTICS_SETTINGS_COPY` (`analytics.ts:159-163`) name "onboarding progress" as opt-in. Both must describe usage only, and the privacy policy must disclose the always-on onboarding counts |
| Consent prompt | It leaves signup: "Create wallet" goes straight to Home. The wallet asks once after onboarding ends, and Settings keeps the toggle |
| Usage panels | Send, Withdraw, Deposit (SIPA), Paylink, Health and Wallet geography keep working unchanged |

The first deposit of a new account is a registration deposit. `deposit_swept` fires only from the SIPA deposit store (`packages/web-wallet/src/features/deposit/useSipaDeposits.ts:112`), so the usage "Deposit funnel" and the Activation panels may not see it. This is inferred, not verified.

## Server-side facts

Referral credit and past-user claims are server-side facts, and neither has a browser event. Today the campaign database records them (`invite_referral.reserved_at`, `packages/launch-campaign-web/src/api/invites.ts:201-205`; `eligibility_claim`, `src/api/eligibility.ts:32`), and the campaign facts forwarder copies them to PostHog (`src/api/factsForward.ts:109-140`). account-service keeps one `entitlements` row per person with the camp that earned the tag (`packages/backend/account-service/src/db/migrations/018_entitlements.sql`) and sends nothing to PostHog.

In the new flow the claim server owns invites, referral credit (now a friend's first deposit) and the past-user check. The claim server needs a facts forwarder of the same shape as the campaign's, with day-truncated timestamps, a keyed uuid and the constant `distinct_id`, for tag draws, referral credits and past-user claims. Without it the "Referral credit" and "Tags earned by route" panels have no source.

## Assumptions to confirm

| Assumption | If false |
| --- | --- |
| Onboarding ends at the confirmed tag (row 16) | If it ends at the first swept deposit, row 16 moves to usage |
| The consent prompt leaves signup and shows once after onboarding ends | If it stays at the end of signup, nothing in this table changes, but signup keeps one more screen |
| Durations as rounded integers are acceptable on the onboarding stream | Bucket them like the passkey `elapsed` values |

## Implementation issues

| Issue | Work | Needs |
| --- | --- | --- |
| ULT-1425 | zkmoney-api projections and the hourly forward for every onboarding event | none |
| ULT-1426 | Existing onboarding, `wallet_entered` and registration deposit events move to the onboarding stream | ULT-1425 |
| ULT-1412 | New events: create attempted, tag drawn, onboarding failed | ULT-1425 |
| ULT-1428 | Traffic source on `onboarding_started` | ULT-1425 |
| ULT-1417 | Deposit-screen and sheet events, and `route` on `registration_deposit_shown` | ULT-1425 |
| ULT-1427 | Consent prompt leaves signup; consent copy covers usage only | ULT-1426 |
| ULT-1429 | Claim-server facts forwarder: draws, referral credits, past-user claims | ULT-1396, ULT-1393 |
| ULT-1430 | A new account's first deposit in the usage deposit and activation panels | none |
| ULT-1423, ULT-1424 | Signup funnel dashboard; repoint wallet panels and retire the campaign dashboards | ULT-1426 |
