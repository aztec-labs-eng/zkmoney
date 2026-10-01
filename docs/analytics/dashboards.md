# Web-wallet usage metrics — dashboards and views

Environment setup and release procedure: [Metrics environments](./environments.md). The existing project and all pre-release events belong to staging; production uses a separate project.

The reporting layer for the wallet-first usage metrics (ULT-733, closing the ULT-719 gaps). Every
measurable outcome in ULT-719 maps to a named PostHog dashboard panel or a gated Postgres view. The
data flows: the wallet emits allowlisted events to zkmoney-api, zkmoney-api dual-writes to PostHog
server-side, and the paylink stream reaches PostHog only as the 24h-delayed degraded copy — the k=5
Postgres views remain the precision path. The launch campaign's funnel and queue-mechanics panels live in
[campaign-dashboards.md](./campaign-dashboards.md).

## Two read paths

| Path               | Data                                                                                                                                      | Access                        |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| PostHog dashboards | `/events` passthrough (near-realtime; campaign passkey pings hourly) + degraded paylink copy (~24h delay, day-truncated, HMAC'd link ids) | PostHog project members       |
| Postgres k=5 views | `paylink_events` weekly aggregates, k=5 floor                                                                                             | `zkmoney_reporting` role only |

PostHog event names: `/events` rows arrive under their wallet event name (`distinct_id` = the
wallet's persistent anonymous device id). Cohort caveat: on 2026-08-28 (ULT-740) the device id
became a derivation of a local base id and every existing device's id rotated once — devices first
seen before that date reappear as new devices, so retention curves spanning the cutover undercount.
Degraded paylink rows arrive as `paylink_funnel` with a `stage` property (`created` / `link_opened`
/ `claimed` / `refunded`) and `distinct_id` = the peppered link id — deliberately a different id
space, never joinable to a device.

## What consent lets the dashboards see

Ordinary wallet events and paylink lifecycle events leave the device only from a browser whose `analyticsConsent` is on. It is off by default, and the wallet asks for it once, at the end of signup. Events from before an answer are dropped, not buffered, and are never sent later. Only the identifier-free signup stream (signup passkey results, the campaign hand-off diagnostics and the passkey divergence diagnostic), the paylink-web landing beacon and the campaign pings report without it.

So every device panel counts consenting browsers, and a missing step is not drop-off unless the same browser had consented before that step. In particular:

- A first signup is invisible until its end. `onboarding_started`, `onboarding_account_created`, the tag events, `onboarding_completed` and the registration deposit steps are sent only from a browser that answered the prompt before this signup began (a second wallet, or a name registered later). A first signup is first seen at `wallet_entered`, which fires as it leaves for the wallet with consent granted; a signup that declined sends nothing. A signup resumed after a reload sends it when its registration lets it into the wallet. A browser sends it once per account: a registration it already entered, pending or after logging out of it, sends nothing more. The resumed exit asks nothing, so a resumed signup is counted only from a browser that had already consented, and one that finishes through sign-in (`/enter`) is not counted.
- A first boot is invisible: `pxe_boot_completed` for a new wallet fires before its consent answer, so its first recorded session starts at a later boot.
- A visitor without an account is never asked. Their link open, route choice and cash-out to Ethereum report only if the browser consented earlier (for example, it holds or held another wallet). A pending cash-out report is kept with the browser's active account data, so one that signs up or in before the burn mines is not reported. A first-time visitor who signs up to receive a link is seen from the Home claim prompt on, after the signup's answer.
- A golden-ticket signup claims its link during signup, so that claim is not sent.
- A returning user who signs in on a new browser is never asked; they report only after turning analytics on in Settings.

The campaign hand-off diagnostics, `handoff_received` and `handoff_adopted`, go on that same identifier-free signup stream whatever the answer: closed props, no session id, no cookie, stored at the hour. They count hand-off receipts and key sources in aggregate and are never a signup ([Campaign dashboards](./campaign-dashboards.md), Hand-off health).

`passkey_divergence` goes on the same stream, on the same footing, from a sign-in or an unlock, including in a browser that declined analytics or was never asked. The wallet sends it when this computer's own copy of a passkey looks diverged (see [Passkeys](#7-passkeys), Divergence). It carries six closed props and nothing else: `reason`, `ceremony`, `os`, `os_version`, `browser` and `extension_present`. Like the other rows on this stream, it is stored with the wallet's build version, which stays in Postgres and is left off the PostHog copy. It is collected with no identifier, which is not the same as unlinkable: a browser that did agree to analytics also sends those values on its identified `passkey_ceremony` row, so in a quiet hour the two can be matched by value and hour. The match adds nothing to what the identified row already holds.

Consented wallet events also carry the browser's approximate country and first-level region (see [Wallet geography](#8-wallet-geography)). No other stream carries them, whatever its consent answer.

Nothing here can be recovered by replaying earlier behavior after consent, and the wallet does not try. Measuring first-signup conversion would need an identifier-free stream designed for it, as the signup passkey results already have; no such stream exists for the signup steps.

## Dashboards

Nine dashboards — one per funnel, cross-flow activation, passkey results, and wallet geography — plus the Health panels. Panels are Trends/Funnel insights over the named events unless a HogQL note says otherwise.

### 1. Onboarding

| Panel                             | Insight                                                                                                                                                                                                                                                                                 | Events                                                                                                         |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Onboarding funnel                 | Funnel, per-step drop-off, breakdown by `named` on the last step — the steps are only what EVERY completion emits: the handle check and the tag events are branch steps, since nameless entries skip both and passkey hand-offs skip the handle check (a named hand-off still claims). Browsers that answered the consent prompt before this signup only; a first signup is not in it | `onboarding_started` → `onboarding_account_created` → `onboarding_completed`                                   |
| Wallet entries by source          | Trends, breakdown by `entry` (`campaign` \| `link` \| `direct`) — finished signups entering the wallet with consent, by campaign hand-off, shared claim link or direct arrival; `entry=campaign` comes from the hand-off's constant `src=campaign` label, so the split is cohort-level, never per-user | `wallet_entered`                                                                                               |
| Campaign entry to send funnel     | Funnel — the ULT-505 read: campaign signups entering the wallet with consent, to a send within 30 days. Per-device via the persistent device id. The send is the first one seen after the entry; sends from other browsers or without consent are not seen, so it is not proven to be the account's first | `wallet_entered` (filtered `entry = campaign`) → `send_submitted`                                              |
| Admission outcomes                | Trends, breakdown by `outcome` (`granted` \| `queued` \| `unknown` \| `unreachable`), split by `surface` (`gate` \| `enter` \| `onboarding`) — how often a verify admits vs bounces, and where; `gate` rows are the WalletGate bounce, which runs no verify and reports `unknown`       | `admission_checked`                                                                                            |
| Completions by fee-waiver status  | Trends, breakdown by `fee_waived` on completions, read from the saved registration terms. It records whether the terms waived the fee, not whether anyone paid; a completion without saved terms (custody path or no tag) leaves it unset, which means unknown | `onboarding_completed`                                                                                         |
| Handle checks                     | Trends, breakdown by `claim_status` (`reserved` vs `claimed`) — the availability check on the invite step; not a main funnel step because nameless and hand-off entries never run it                                                                                                          | `onboarding_handle_checked`                                                                                    |
| Tag branch                        | Funnel: account created → tag claim confirmed during signup → completion filtered `named = true`. `onboarding_account_created` does not say whether the signup has a tag, so step 1 counts every observed account creation and the conversion is a share of all account creations, not of tagged signups; a claim the bundler still held shows as step-2 drop-off here | `onboarding_account_created` → `onboarding_tag_claimed` → `onboarding_completed`                               |
| Tag branch (custody path)         | The same funnel through the optimistic path: the claim was with the bundler at completion, and its confirmation arrives later as `onboarding_tag_claimed`. Step 1 is again every observed account creation                                                                            | `onboarding_account_created` → `onboarding_tag_custody` → `onboarding_completed`                               |
| Time before each Oxide stage      | Trends, avg of `prev_stage_ms` broken down by `stage` (`derive` / `claim` / `broadcast`). The event for a stage fires when that stage starts, so its value is the time since the previous stage (or since the claim started), not the time spent in the named stage | `onboarding_oxide_stage`                                                                                       |
| Onboarding failures               | Trends, breakdown by `code`, filtered `action` in (`unlock_access`, `claim_tag`, `enter`, `enter_passkey`, `create_account`, `check_pending`, `pending_retry`, `reregister_check`, `identity:unlock`) — the onboarding/entry action names (`enter` is the returning-user passkey entry) | `action_failed`                                                                                                |
| Tag confirmation delay            | Trends, avg `custody_to_confirmed_ms`                                                                                                                                                                                                                                                   | `onboarding_tag_claimed`                                                                                       |
| Find my passkey by tag            | Trends, breakdown by `code` — lookups that found the tag's passkey (`resolved`, which carries no code) beside the `enter:by-tag` failures                                                                                                                                             | `passkey_by_tag_lookup_resolved`, `action_failed`                                                              |

### 1b. Registration deposit

The campaign's paid admission path: after creating the account and before the tag is claimed, the user can pay a deposit to skip the waitlist. No event carries an address or an amount (the ask is a fixed figure per
kind). The shown, funded and swept events are sent once per registration, so multiple surfaces and reloads never
double-count. A first signup answers the consent prompt only at its end, so its terms and deposit steps are not sent (a sweep landing after the answer can be); read these panels as browsers that had opted in before the signup.

| Panel                   | Insight                                                                                                                                                                         | Events                                                                                                                      |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Deposit-to-skip funnel  | Funnel — the terms decision through the sweep, per device                                                                                                                       | `registration_terms_accepted` → `registration_deposit_shown` → `registration_deposit_funded` → `registration_deposit_swept` |
| Deposit intent at terms | Trends, breakdown by `deposit_intent`, split by `fee_waived` (the hand-off hint) — who chooses the deposit at the fork                                                          | `registration_terms_accepted`                                                                                               |
| Deposit funding time    | Trends, avg `duration_ms` on funded (shown→funded) and swept (funded→swept, the relayer's delay)                                                                           | `registration_deposit_funded`, `registration_deposit_swept`                                                                 |
| Lapsed reservations     | Trends, breakdown by `phase` — reservations that hit their deadline unfunded, previously completely silent                                                                      | `registration_lapsed`                                                                                                       |
| Registration failures   | Trends, breakdown by `code`, filtered `action` in (`registration_deposit`, `admission_check`) — includes `reservation_lapsed`, `deposit_below_minimum`, `admission_unreachable` | `action_failed`                                                                                                             |
| Passkey refusals        | Trends, breakdown by `code`, filtered `action` in (`enter`, `enter_passkey`, `create_account`, `identity:unlock`, `pending_retry`, `registration_deposit`, `deposit:self-sweep`, `deposit:recover`) — the web passkey policy's refusals: `passkey_wrong_device`, `passkey_device_bound`, `passkey_no_key_material`, `passkey_incomplete_creation`, `passkey_no_wallet`, `passkey_unsupported_provider`, `passkey_phone_unreachable` | `action_failed`                                                                                                             |

### 2. Send (contact send + pay-a-request)

| Panel                             | Insight                                                                                                                                                                              | Events                                                               |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------- |
| Contact-send funnel               | Funnel: contact → amount → send, with `send_submitted` filtered `fulfills_request = false` — fulfilling sends enter via `request_opened` and never emit steps 1–2                    | `send_contact_selected` → `send_amount_confirmed` → `send_submitted` |
| Send duration                     | Trends, percentiles of `duration_ms` (confirm→mine); all sends, fulfilling included                                                                                                  | `send_submitted`                                                     |
| Send count by amount range        | Trends, breakdown by `amount_bucket` — counts sends, not the funds sent                                                                                                              | `send_submitted`                                                     |
| Request creation                  | Trends by `source` — a separate panel because `request_created` fires on the requester's device while open/pay/decline fire on the payer's, so a distinct_id funnel cannot join them | `request_created`                                                    |
| Pay-a-request funnel (payer side) | Funnel, breakdown by `source` (`contact` / `link`)                                                                                                                                   | `request_opened` → `request_paid`                                    |
| Decline rate                      | HogQL: `request_declined` / (`request_paid` + `request_declined`) per week                                                                                                           | `request_declined`, `request_paid`                                   |
| Created→paid rate                 | HogQL: weekly count(`request_paid`) / count(`request_created`) — a cross-device _rate_, not a per-request join                                                                       | `request_created`, `request_paid`                                    |
| Send failures                     | Trends, breakdown by `code`, `action` in (`contact:send`, `contact:request`)                                                                                                         | `action_failed`                                                      |

### 3. Withdraw

| Panel                | Insight                                                                     | Events                                                                                                                 |
| -------------------- | --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Withdraw funnel      | Funnel                                                                      | `withdraw_opened` → `withdraw_confirmed` → `withdraw_submitted` → `withdraw_finalization_ready` → `withdraw_finalized` |
| Time until ready to finalize | Trends, percentiles of `since_confirm_ms`: from the withdrawal's start, before its proof and submission, until the L1 leg can be finalized. Despite the property name, it does not start at the L2 confirmation | `withdraw_finalization_ready`                                                                                          |
| L1 wait time         | Trends, median and p90 of `l1_wait_ms`: from ready to finalize until finalized on Ethereum | `withdraw_finalized`                                                                                                   |
| Self-finalize share  | HogQL: `withdrawal_self_finalized` / `withdraw_finalized` per week          | both                                                                                                                   |
| Withdraw failures    | Trends, breakdown by `code`, `action` = `withdraw:submit`                   | `action_failed`                                                                                                        |
| Swap exit outcome    | Trends, breakdown by `reason` (`unswappable` / `stuck`)                     | `withdrawal_swap_executed`, `withdrawal_swap_recovered`                                                                |
| Swap exit failures   | Trends, breakdown by `code`, `action` in (`withdrawal:swap-execute`, `withdrawal:swap-recover`) | `action_failed`                                                                                     |

### 4. Deposit (SIPA)

| Panel                    | Insight                                                                                                                                                                                               | Events                                                                                |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Deposit funnel           | Funnel — the main path is display → funded → swept, agnostic to where the address came from                                                                                                               | `deposit_sheet_opened` → `deposit_address_shown` → `deposit_funded` → `deposit_swept` |
| Address source split     | Trends, breakdown by `pooled` on `deposit_address_shown` (pool hit vs Generate fallback) and by `funding` on `deposit_funded` (connected-wallet send vs external transfer caught by the funding poll) | `deposit_address_shown`, `deposit_funded`                                             |
| Generate fallback        | Funnel over the empty-pool path only — a Generate click, or the connected-wallet CTA when no address exists yet                                                                                       | `address_resolve_started` → `address_resolve_succeeded` → `address_published`         |
| Time before each resolve stage | Trends, avg `prev_stage_ms` by `stage`: time since the previous stage (or since the resolve started), not time spent in the named stage                                                     | `deposit_resolve_stage`                                                               |
| Publish latency          | Trends, percentiles of `duration_ms`                                                                                                                                                                  | `address_published`                                                                   |
| Resolve/publish failures | Trends                                                                                                                                                                                                | `address_resolve_failed`, `address_publish_failed`                                    |
| Recovered and self-swept deposits  | Trends, breakdown by `reason` (`registration` = manual registration sweep, `stuck` = plain deposit, `unsweepable` = recovered because the relayer can never sweep it)                                 | `deposit_recovered`, `deposit_self_swept`                                             |

### 5. Paylink (degraded copy + landing beacon)

Two streams that are never joined. `paylink_funnel` is the delayed copy of `paylink_events`: one event per lifecycle stage under the link's second-HMAC id, exported about 24 hours after the stage, timestamped at UTC midnight of its original day, and carrying no `platform`, so a Today range or a `platform = web` filter hides it. The create and visitor events are ordinary device events. Both need the browser's consent (see [What consent lets the dashboards see](#what-consent-lets-the-dashboards-see)). The landing beacon is a third source: it carries no identifier and is sent without consent. Panels over `paylink_funnel` are titled (delayed).

Lifecycle stages: `created` (the funding transaction mined), `link_opened` (the /link page or Home's claim prompt showed the link), `claimed` (the escrow was spent on L2 by this browser's claim — into an account, or to an Ethereum address by a signed-in claim or a no-account cash-out; the L1 payout is the withdraw funnel's, on the device stream) and `refunded` (the creator cancelled in the refund window or reclaimed after expiry). An Ethereum claim is saved as its burn starts and sent when the burn's withdrawal record shows it mined; the browser sends it at most once, also after a recovered burn or a reload, and like every wallet event the POST is not acknowledged, so a network failure can still lose it. `amount_bucket` is a range, or `unknown` when the browser could not read the amount: every `link_opened`, a claim whose note read failed, a refund without its create row.

| Panel                       | Insight                                                                                           | Events                                                                                   |
| --------------------------- | ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Lifecycle funnel (delayed)  | Funnel over `paylink_funnel` by `stage`: `link_opened` → `claimed`, per link. A first-time visitor's open and a claim made without consent are missing, not drop-off | `paylink_funnel`                                                                         |
| Paylinks created (delayed)  | Trends, unique links per day at the `created` stage                                                | `paylink_funnel` (stage=`created`)                                                       |
| Claimed paylinks (delayed)  | Trends, unique links per day at the `claimed` stage, with or without an observed open. Only consenting browsers send it, so it is fewer than the on-chain claims | `paylink_funnel` (stage=`claimed`)                                                       |
| Refunded links (delayed)    | Trends, unique links per week at the `refunded` stage                                              | `paylink_funnel` (stage=`refunded`)                                                      |
| Time-to-claim buckets       | Trends, breakdown by `time_to_claim` (`<1h` / `<1d` / `<1w` / `>=1w` / `out_of_order`) — created → claimed, not opened → claimed, at hour resolution; a claim whose creation was never observed carries no bucket | `paylink_funnel` (stage=`claimed`)                                                       |
| Paylink create funnel       | Funnel (realtime, `/events` side). It ends at the create click: a created link exists only in `paylink_funnel`, which is never joined to a device | `paylink_create_opened` → `paylink_create_amount_confirmed` → `paylink_create_submitted` |
| Create clicks vs created links | Trends, weekly: create clicks (retries count again) beside unique created links. Two separate counts from unjoined streams, not a conversion rate; the latest days of created links arrive 24 to 48 hours late | `paylink_create_submitted`, `paylink_funnel` (stage=`created`)                           |
| Visitor route split         | Trends, breakdown by `choice` (`account` vs `ethereum`) and `ticket` (whether the network offered to pay the registration; unset on an Ethereum choice made before that was known) | `paylink_visitor_chose`                                                                  |
| Ticket signups paused       | Trends, weekly — ticket signups that went on without their ticket because the network paused tickets | `paylink_ticket_paused`                                                                  |
| Landing page views (request and legacy claim links) | Trends, breakdown by `path`. `/request` is payment requests; `/claim` is only older paylinks shared through paylink-web. Current paylinks open at the wallet's own `/link`, so this is no denominator for paylink opens | `paylink_landing_view`                                                                   |
| Paylink failures            | Trends, breakdown by `action` and `code`, `action` in (`paylink:create`, `paylink:claim`, `paylink:claim-l1`, `paylink:reclaim`, `paylink:cancel`, `paylink_settle`). A user cancellation is not a failure (it is `proving_cancelled`), and `error_reported` counts reports people submit, not failures | `action_failed`                                                                          |

Precision counterpart: weekly open→claim conversion lives in Postgres
(`paylink_open_to_claim_weekly`, k=5 floors, `zkmoney_reporting` only). The PostHog panel trends the
shape; the view carries the number.

### 6. Activation (cross-flow)

Across flows: does a device reach funding and a send, and how fast. Real
per-device reads — every step carries the persistent anonymous device id. Week-active devices anchor
on `pxe_boot_completed` (fires every wallet boot), which keeps the identifier-free campaign/paylink
streams out of the denominator. A new wallet is first seen at `wallet_entered`: its signup and first boot precede its consent answer. "First" in these panels means first observed: a first event is looked up over all exported history, and events before consent or from another browser are not seen. The HogQL panels follow the dashboard date and property filters for the rows they report (boot weeks, or the week of the first observed funding), never for the first-event lookups.

| Panel                       | Insight                                                                                                                                                                                                  | Events                                                    |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| Wallet boot → deposit → send (30 days) | Funnel, 30-day window — the ULT-719 "started → deposit → payment" sequence, per device; funding and the send can lag the boot by days, so the steps can span several visits and this is not a session. A new wallet is seen from its first boot after consent | `pxe_boot_completed` → `deposit_swept` → `send_submitted` |
| New wallet activation funnel | Funnel, 30-day window — signups entering the wallet with consent, to a swept deposit and a send                                                                                                         | `wallet_entered` → `deposit_swept` → `send_submitted`     |
| First observed send share   | HogQL: devices that booted that week whose first observed send also lands that week / that week's booted devices — the numerator is a subset of the denominator by construction                          | `send_submitted`, `pxe_boot_completed`                    |
| Time to first observed funding | HogQL: per device, first observed `wallet_entered` → first observed `deposit_funded` (p50/p90 hours), with the time to the first swept deposit alongside, by week of funding — ULT-354's headline metric, reframed entry→funded since the web has no install; a device funded before it entered is excluded | `wallet_entered`, `deposit_funded`, `deposit_swept`       |
| First observed swept deposit share | HogQL: devices that booted that week whose first observed `deposit_swept` also lands that week / that week's booted devices — stands in for a first receive on purpose: no dedicated first-receive event exists | `deposit_swept`, `pxe_boot_completed`                     |

### 7. Passkeys

Every passkey action in the launch campaign and the web wallet ends in at most one
`passkey_ceremony` event: ceremony, outcome and reason, provider, whether a credential was created,
route, request count (`prompts`), attempt number, last request duration (`elapsed`), on laptop
creations the phone-route check (`phone_reach`), on laptop sign-ins and unlocks whether the page's
passkey call had been replaced (`extension_present`), device class, OS and browser families with
majors, and the OS version to the minor (`os_version`, such as `26.2`, never a patch). The values
are the closed list in `packages/passkey-web/src/policy/passkeyTelemetryVocabulary.ts`.

This data comes from two collection methods, and `platform` tells them apart. A passkey step that the
signup flow opened is identifier-free and no consent is asked for it — `campaign-web` on the
campaign, `web-signup` in the wallet. Both are stored at hour precision and sent to PostHog in
hourly batches under the distinct id `anonymous`, once the hour has closed. Every other passkey step
in the wallet — signing in, unlocking, approving an ordinary transaction — is `web`: it goes through
the consent-gated channel with the per-browser id, in real time, and only from a browser that
agreed. The rule is about what opened the attempt, not which screen someone is on: a signup funded
by a payment link counts as signup even when it finishes on the home screen, and a registration
deposit swept by hand stays behind the opt-in even though it happens mid-signup.

Every panel is HogQL and applies the dashboard's date and property filters, so filtering `platform`
separates the three. The four headline numbers default to the last 7 days; panels marked campaign or wallet below filter it already. Rate panels compute a numerator and a denominator
per group, then hide groups whose denominator is under 5 events. A chart draws at most seven series;
complete results are in a table.

| Panel | Insight | Events |
| --- | --- | --- |
| Passkey attempts | Big number, headline: actions that showed at least one passkey request (`prompts` `1` or `2+`) | `passkey_ceremony` |
| Passkey success rate | Big number, headline: `succeeded` / actions with `prompts` ≥ 1, excluding `abandoned` | `passkey_ceremony` |
| First passkey attempt success | Big number, headline and launch loss: `succeeded` / `attempt = 1`, abandoned first attempts included, unlike Passkey success rate | `passkey_ceremony` |
| Credentials created | Big number, headline: `credential_created = yes`, whatever the final outcome | `passkey_ceremony` |
| Campaign creation share by provider, weekly | 100% stacked bar per week, provider policy: campaign `create` actions with `credential_created = yes` (any final outcome) per provider / all providers that week. Seven series: the top four named providers, `other` (every remaining named provider), `not_reported` and `unknown`, which are never folded | `passkey_ceremony` (campaign) |
| Wallet signup creation share by provider, weekly | The same chart for the wallet's own signups, ranked within its own volume. Identifier-free, so it counts creations and cannot be read per person | `passkey_ceremony` (wallet signup) |
| Creation share by provider, complete | Table, provider policy: every provider, including `not_reported` and `unknown`, with count and share per week **and front**, so one front's volume never sets the other's denominator | `passkey_ceremony` (both fronts) |
| Refusals by reason and provider | Table, provider policy: `refused` counts, reason rows × provider columns | `passkey_ceremony` |
| Phone-reach refusals by browser version | Table sorted by rate, browser floors: `reason = phone_unreachable` / laptop `create` and `sign_in` actions per OS × browser × browser major | `passkey_ceremony` |
| Laptop sign-ups by phone check | Table, laptop routes: laptop `create` attempts per OS × `phone_reach`, with successes, first-request closes (nothing created, one prompt) split under 10 s / 10 s or more, and follow-up closes (after a passkey was made) | `passkey_ceremony` |
| Laptop route share by browser | 100% stacked bar per browser, segmented by route, laptop routes: laptop actions with `prompts` ≥ 1 per route / per browser | `passkey_ceremony` |
| Laptop outcome by browser and route | Table, laptop routes: success, cancel, refusal and failure rates with counts per browser × route / laptop actions with `prompts` ≥ 1 | `passkey_ceremony` |
| Success rate by OS and browser, weekly | Line per OS × browser pair for the seven pairs with the most actions, breakage detection: `succeeded` / actions with `prompts` ≥ 1, excluding `abandoned` | `passkey_ceremony` |
| Success rate by OS and browser, current week | Table, breakage detection: the same rate for every pair in the current calendar week, which a wider date filter does not extend | `passkey_ceremony` |
| Campaign passkey step outcome split | Stacked bar per day by outcome, launch loss: campaign passkey actions, including those that ended before a request. Recent days are creations — the campaign no longer signs anyone in — and the `sign_in` filter only reaches days before that change | `passkey_ceremony` (campaign) |
| First passkey attempt success, weekly | Line, launch loss: `succeeded` / `attempt = 1`, abandoned first attempts included | `passkey_ceremony` |
| Sign-in second-request rate | Weekly line, launch loss: `sign_in` with `prompts = 2+` / `sign_in` with `prompts` ≥ 1 | `passkey_ceremony` |
| Last request duration by route | Stacked bar of `elapsed` buckets per route × outcome, breakage detection: `prompts = 1` actions only, because `route` describes the first answered request and `elapsed` the last | `passkey_ceremony` |
| Wallet transaction-approval outcomes by flow | Stacked bar per flow by outcome, breakage detection: wallet `approve_tx` actions | `passkey_ceremony` (wallet) |

PostHog SQL charts stack bars only vertically, so the route share is a vertical bar per browser.
Chart groups that pair two fields join them into one label, such as `macos · safari` or
`phone_qr · succeeded`.

Caveats:

- **Campaign pings arrive in hourly batches.** The API sends a campaign ping to PostHog only after
  its UTC hour has closed, on the first 15-minute run at least five minutes later, so it arrives up
  to about 80 minutes after it was sent when nothing is waiting. A run sends at most 24 hours, so a
  backlog drains over several runs, and an hour PostHog refuses holds up every hour behind it (see
  the recovery note below). Each closed hour goes out whole and shuffled, every ping at the hour
  with an event id that does not follow arrival order, so the order in which different visitors'
  pings arrived is not recoverable — but `attempt` still says which try each ping was inside one
  visit, which matters most in a sparse hour. Campaign panels do not include the current hour. A
  ping sent again after an unacknowledged delivery keeps its event id, hour, event name and distinct
  id; PostHog treats such copies as duplicates but merges them only eventually, so a count can
  include both for a while. Wallet signup rows (`web-signup`) ride those same batches, and so do
  the wallet's hand-off diagnostics (`handoff_received`, `handoff_adopted`) and `passkey_divergence`;
  only the consent-gated `web` rows arrive in real time.
- **Only `in_app_cancel` is certainly the user's choice.** `prompt_closed` is the browser's
  `NotAllowedError`, which covers a user dismissal, a timeout and "no eligible passkey" alike.
- **`phone_reach` sizes laptops that cannot reach a phone; it does not explain closed QR sheets.**
  It is what the browser answered (`ok`, `no_hybrid`, `unknown`) on a laptop creation the check
  let start. A `no_hybrid` laptop is offered only a security key, so every closed QR sheet reads
  `ok` or `unknown`; whether a switched-off radio reads `no_hybrid` is not known. It is empty on
  phones, on rows from builds before it, and on the wallet's steps-sheet cancels. A cancel before
  any request is sent once per page load, so its `phone_reach` is that first cancel's. The
  campaign's "What happened?" answers (campaign dashboards) are the direct read on why sheets close.
- **Provider is reported only on creation.** Assertions carry no AAGUID, so sign-in, unlock and
  approval events report `unknown`.
- **`not_reported` readings are hypotheses.** An all-zero AAGUID names no provider (security keys
  under `attestation: "none"` report one); panels always show its raw share.
- **OS versions are as reported.** iOS versions come from the user agent, where iOS 26 Safari
  reports 18; macOS, Windows and Android majors come only from client hints. `os_major` keeps that
  meaning, so an iOS 26 Safari row reads `os_major = 18`.
- **`os_version` is sent only where the browser tells the truth.** macOS and Android: Client Hints,
  so Chrome, Brave and Edge only; Safari and Firefox on a Mac send none. iOS: Safari only. From
  Safari 26 it is Safari's own version, which ships with iOS and stands in for it; below that it is
  the user agent's OS version, which is real there. Other iOS browsers, Windows, Linux and ChromeOS
  send none. It never carries a patch, so `15.7` covers macOS 15.7.0 to 15.7.4 and 15.7.5 alike.
  Rows from builds before it lack it.
- **`extension_present` says what the page looked like, not who answered.** It is read once, when
  a laptop sign-in's or unlock's first request goes out. `no` means the page's passkey call looked
  native; `yes` means something had replaced it, which is how a password manager's extension steps
  in, but not that the extension answered. It is absent when the call could not be inspected. On a
  Chrome-family Mac, `no` still leaves iCloud Keychain, Google Password Manager and the Chrome
  profile; on Safari it is most likely iCloud Keychain, though a manager that answers through the
  system's own sheet reads the same. A macOS version (Chrome only) and a likely manager (Safari
  only) never land on one row.
- **Browser families are as detected.** Brave is counted only when its brand is exposed, so Brave
  counts are incomplete, and Brave's majors are Chromium's.
- **Attempts are per page load.** `attempt = 1` is the first action in a page load that showed a
  request, and a reload counts from 1 again. A refusal before any request is sent once per page
  load per ceremony and reason.
- **An attempt number can be spent on an event that never arrives.** An action that showed a
  prompt takes its number even when it sends nothing — a screen replacing a running attempt
  suppresses it — so the first event of a page load can report `attempt = 2`. Read `attempt = 1`
  as "nothing counted before it", not as "the user's first try".
- **An action that never asks and succeeds sends nothing.** The wallet's arrival probe and the
  campaign hand-off's attempt on page load take a key already in hand, with no prompt. Succeeding
  there is no ceremony, so no event is sent; only a refusal that material itself earns is, with
  `prompts = 0`. Success counts therefore cover prompted actions only.
- **Prompt counts follow the attempt that asked.** `prompts`, `route` and `elapsed` describe the
  requests an attempt made, and both fronts name the attempt behind each request, so a creation
  replaced mid-ceremony keeps its own prompts rather than lending them to the attempt that replaced
  it. Two exceptions, both narrow: a request made with no attempt running is its own `untracked`
  event, and a second unlock that joins an unlock already asking is reported as that first attempt.
- **Who lands in the signup numbers, besides first-time signups.** A browser that turned analytics
  off in settings is still counted there: the ping carries no identifier of ours, so the switch is
  not what permits it — but that is not what the person pictured, so read the number as "signup
  steps", not "people who agreed to be counted". An existing wallet with no `@name` registering one
  also walks back through signup, so its ceremony lands here. That last one is narrower than it
  sounds: the creation-share panels count only ceremonies that actually made a credential, and a
  name registration is an assertion, so it moves attempt counts, the mix of routes and first-attempt
  success rather than provider share.
- **What is missing from them.** Three passkey steps happen during signup and are not counted as
  signup, because of the label their attempt carries — or the absence of one. A signup that cannot
  find its key recovers through the sign-in screen, labelled `enter`. A registration deposit swept
  by hand is labelled `deposit`. The registration refund path opens no attempt at all, so its
  requests are reported separately with no flow, or not at all when it succeeds from material
  already in hand; if another attempt happens to be open, the request joins that one and is counted
  wherever it is. The first two are consent-gated, so neither appears unless that person consented.
- **Three ways into a wallet signup, pooled together.** Starting from the wallet, being handed over
  from the campaign, and opening a payment link and choosing to receive it into an account. The
  numbers do not separate them.
- **The campaign no longer signs anyone in.** Its sign-in sends the person to the wallet, where the
  account lives, so `campaign-web` rows are creations and every sign-in belongs to the wallet.
- **The 5-event floor is display-only.** Rate panels hide small groups, but the raw events stay
  queryable by PostHog project members.

**Divergence.** A Mac reading its iCloud-synced copy of a passkey made on an iPhone can return the wrong key ([secret-key.md](../account/secret-key.md#known-prf-issues), issue 1). Two things report it, and they are never added together.

- `passkey_ceremony` with `reason = local_copy_wrong_key` is the certain verdict: a laptop whose own copy answered with a key that does not open the account. It is reached two ways. Where this browser holds the account's record (an unlock, or a sign-in to a remembered account), the slot the record is bound to was read and did not reproduce the recorded address. On a sign-in pinned to a typed tag, both key slots were read, the answer is the account's own passkey and the account has one key. The weaker "this attempt didn't open it" keeps `passkey_mismatch`. These rows are sign-ins and unlocks, so they come only from a browser that agreed to analytics, and a browser that has only ever signed in was never asked. Zero rows is not evidence of absence.
- `passkey_divergence` is the count to read. It is sent with no identifier, whatever the consent answer, with a `reason`:
  - `local_copy_wrong_key`: the same certain verdict.
  - `no_wallet_for_passkey`: a sign-in on a Mac laptop that this computer answered with its own copy and that found no wallet. This is a profile, not proof: picking a passkey that has no wallet looks the same.

  An ordinary `passkey_mismatch` sends none; it mostly means the wrong passkey was picked.

The event counts attempts, not people: every retry that ends the same way sends another, and nothing ties two events together. The `no_wallet_for_passkey` reason is sent when the sign-in ends, before the sign-in screen checks the tag the visitor typed, so it includes sign-ins the screen then showed to be a different passkey or a record the registry could not confirm. One fault can land under both reasons: the wrong-key card, then Show passkeys answered by the same copy. Safari on an iPad reports itself as a Mac, so Safari rows, which never carry `os_version`, include tablets.

No panel reads `passkey_divergence` yet. Query it by `reason`, `os_version`, `browser` and `extension_present`. For scale on the signup stream, count `passkey_ceremony` rows with `reason = no_wallet_for_passkey`, `ceremony = sign_in`, `platform = web-signup`, `route = same_device` and `os = macos`, and give their share of all rows with those filters minus the reason. `flow` is not stored on `web-signup` rows, so those are every sign-in the signup flow opened, the campaign hand-off's fallback and a passkey reused during signup alike; they cannot isolate hand-offs.

What neither can see: Safari on a Mac from 18.6 up to 26 reports every answer as another device's, so a local read there sends no verdict, no divergence event and no `same_device` route. Safari 26.0 to 26.3 is taken at its word, though which device it says answered has not been measured there. Two other places where the same miss can surface keep `passkey_mismatch` and send no event: a stored-record mismatch inside the campaign hand-off, and unlocks on the deposit and pending-registration paths.

Staging check (operator, not CI): seed with `pnpm posthog:seed --env staging --dry --prune` first and read what it would remove, then `pnpm posthog:seed --env staging --prune` (see [Metrics environments](./environments.md#dashboards)). The seeder matches insights by name. A panel whose spec lists its former names is renamed in place; a renamed panel without them — the wallet creation chart among them — leaves its predecessor published beside the new one until `--prune`. Then send a fixture set to the staging `/events`
endpoint that includes a `SecurityError` creation, a created credential followed by a cancelled
chained assertion, a failed create followed by a successful sign-in in one page load, a group under
5 events, more than seven provider groups, and deliberately unequal route volumes (for example 990
`phone_qr` and 10 `security_key` actions on one browser). Run each panel's query with its date
filter, then open the seeded dashboard and compare the rendered values with the query results,
including series count, percentage formatting, axis assignment, and the values after a date-filter
change. Campaign fixtures reach PostHog only after their hour has closed; wait for them first.

Apply migrations `010_posthog_passkey_cursor.sql`, `014_signup_forward_index.sql` and
`015_identifier_free_forward_index.sql` before deploying the API. They add the cursor and the index
the hourly send reads (015's, which also covers `passkey_divergence`); without them the send
logs `[posthog-passkey] forward failed` every run and sends nothing, while ingest is unaffected.

Recovery (campaign send): the job keeps its state in the single `posthog_passkey_cursor` row —
`next_hour`, the oldest hour not yet sent, plus `attempts` and `last_error`. Its structured logs
name the service and the metrics environment:

| Log `event` | Meaning |
| --- | --- |
| `posthog.passkey.hour_blocked` | PostHog did not acknowledge that hour. It is retried every run and every later hour waits behind it; `hours_waiting` counts them. Alert on repeated attempts. |
| `posthog.passkey.rows_behind` | Rows arrived in an hour already sent. They are never sent; Postgres keeps them. |
| `posthog.passkey.hour_truncated` | The hour held more rows than the job ships (200,000). The rest stay in Postgres only. |
| `posthog.passkey.cursor_stale` | Another writer moved the cursor mid-run; the run stops and the next one resumes. |

Postgres holds every row either way, so a block is recoverable: fix the cause (usually the capture
key or a quota) and the next run drains the backlog. To step over an hour that can never be
accepted, move the cursor past it by hand — its rows are then never sent:

```sql
UPDATE posthog_passkey_cursor
SET next_hour = timestamptz '2026-09-16T10:00:00Z' + interval '1 hour',
    attempts = 0, last_error = 'skipped by operator';
```

### 8. Wallet geography

Consented wallet events carry two properties that zkmoney-api sets, in the Postgres `events.payload` and in the PostHog copy alike:

| Property | Value | Source |
| --- | --- | --- |
| `geo_country` | ISO 3166-1 alpha-2 code, such as `US` | CloudFront `CloudFront-Viewer-Country` |
| `geo_region` | The first-level ISO 3166-2 subdivision, qualified by its country, such as `US-CA` or `JP-13`. Absent when CloudFront gave no region | CloudFront `CloudFront-Viewer-Country-Region` |

Nothing finer is kept. The raw IP address, city, postal code, coordinates, time zone and ASN are not stored or exported, no identifier is added, the browser is never asked for its location, and the export still sets `$geoip_disable` and turns person profiles off, so PostHog adds no location of its own.

Which events carry them. An event gets them only when it arrives on the wallet's consent-gated channel: its name is one of the wallet's own events (`WALLET_USAGE_EVENTS` in `packages/backend/zkmoney-api/src/routes/events.ts`, held to the wallet's `AnalyticsEvent` list by a test), `platform` is `web`, the session id is a wallet analytics id (a UUID) and the build version is a wallet version. Wallet `passkey_ceremony` results on that channel carry them too. Campaign pings and facts, the paylink-web landing beacon, signup passkey results, the hand-off diagnostics, paylink lifecycle events and their delayed copy, error reports and feedback never carry them, whatever envelope a request claims. Client-sent `geo_country` or `geo_region` properties are dropped from every event before it is stored.

The consent check itself happens in the wallet: it sends these events only after `analyticsConsent` is on, and never in demo mode. The API cannot see consent. A modified client or a hand-made request with the same envelope would get the country and region of its own connection.

How the value gets there. CloudFront adds its viewer location headers on the wallet distribution's `/svc/*` behavior (managed `AllViewerExceptHostHeader` policy). Because that policy adds them, CloudFront replaces any header of the same name that the viewer sent ([Lambda@Edge restrictions, CloudFront headers](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/lambda-at-edge-function-restrictions.html#lambda-at-edge-restrictions-cloudfront-headers)). The `/svc` proxy Lambda builds its upstream request from scratch and copies only the country and region, and only for `POST /svc/usage/events`, into one `x-viewer-geo` header (`CC` or `CC-RRR`). Malformed or repeated values are dropped. The API's CloudFront forwards `x-viewer-geo`, and the API reads it only behind the ingest key, which only the proxy holds. That CloudFront's WAF redacts `x-viewer-geo` from its logs, because the proxy sends it on every usage event, including those the API keeps no geography for. CloudFront documents that it does not add `CloudFront-Viewer-Country-Region` for requests from the AWS network; it does not say what then happens to a region header the viewer sent. The staging acceptance check in [Metrics environments](./environments.md#wallet-geography-rollout) covers that case.

Coverage. Events stored before the rollout have no geography, and nothing backfills them. A missing country shows as `unknown`. The location is the connection's, so a VPN or relay reports its exit, and one device seen in two countries counts in both.

The dashboard reads only consenting wallet devices. It does not count campaign visitors, first signups before their consent answer, or any signup that declined. It has no dashboard filter, so the other dashboards stay as they are.

| Panel | Insight | Events |
| --- | --- | --- |
| Active wallet devices by country | Table: devices that booted the wallet with analytics on in the range, by the country on that boot, with an `unknown` row | `pxe_boot_completed` |
| Active wallet devices by region | Table: the same boots by `geo_region`, for boots that carry one | `pxe_boot_completed` |
| Entries, deposits and sends by country | Table: per country, devices with each event in the range, counted separately. Not a funnel and not a conversion rate | `wallet_entered`, `deposit_swept`, `send_submitted` |
| Wallet events with a country, weekly | Line: share of `platform = web` events that carry a country — the coverage the other panels have | all wallet events |

The tables hide groups under 5 devices, except `unknown`, and the entries, deposits and sends table also blanks each count under 5. That is a display choice for the dashboard, not anonymization: the events keep every value, and project members can query them.

### Health (pinned to every dashboard)

| Panel                     | Insight                                                                                                                                                                                                                                     | Events                         |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| Proving health            | Funnel-adjacent trends: `proving_cancelled`, `proving_abandoned`, `proving_leave_prompted`, `retry_clicked` by `flow` and by `stage` — use `stage` for the coarse flow phase, which can include signing. Event counts: one operation can send several, and successes are not shown (`tx_timing` with `status = ok` counts them) | proving outcomes |
| Tx phase durations        | Trends, medians of `sync_ms` / `simulation_ms` / `enclave_ms` / `user_witgen_ms` / `kernel_witgen_ms` / `proving_ms` by `flow`                                                                                                          | `tx_timing`                    |
| Failures by code          | Trends, breakdown by `code` — failure counts; attempts are not counted, so this is not a failure rate                                                                                                                                      | `action_failed`                |
| Screening blocks          | Trends by `flow`                                                                                                                                                                                                                            | `screening_blocked`            |
| Repeat use                | PostHog recurring Retention insight, daily, day 0 to day 30: a device joins the cohort of each day it booted and returns on each later day it boots (the persistent device id makes D1/D7/D30 computable). Not retention from signup      | `pxe_boot_completed`           |
| Wallet events by viewport | Trends, breakdown by `viewport` (`sm` / `md` / `lg`), filtered to those values so only wallet events count. Event counts, not devices                                                                                                     | all `/events` events           |
| PXE boot health           | Trends: `pxe_boot_completed` vs `pxe_boot_failed`                                                                                                                                                                                           | both                           |
| Boot identity checks      | Trends: `node_identity_unverified` (L1 gave no identity; the default node taken at its word) vs `profile_rollup_skew` (boot refused: profile and pinned rollup version disagree)                                                           | both                           |

## ULT-719 requirement mapping

| ULT-719 measurable outcome                           | Where it's answered                                                                                                                                                  |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Session funnel: started → deposit → payment          | Activation §6 — Wallet boot → deposit → send (30 days)                                                                                                               |
| Share of devices reaching first Send/Receive         | Activation §6 — First observed send share; first receive approximated by First observed swept deposit share — there is no dedicated first-receive event              |
| Time-to-action                                       | Tx phase durations + per-funnel duration panels                                                                                                                      |
| Conversion by traffic source (`campaign_id`)         | Wallet entries by source panel (`wallet_entered · entry`, ULT-777; consenting signups only) for the campaign↔wallet crossing; acquisition-channel splits live campaign-side (the ULT-773 dashboards) |
| Volume counts by path                                | Send count by amount range, Withdraw funnel, Deposit funnel, Paylink lifecycle                                                                                       |
| Withdrawal completion rate                           | Withdraw funnel (`withdraw_submitted` → `withdraw_finalized`)                                                                                                        |
| Paylink landing sessions / conversion                | Lifecycle funnel (consenting browsers); precision in `paylink_open_to_claim_weekly`. Landing page views count request links and older `/claim` links only           |
| Retention / repeat use                               | Repeat use panel (persistent anonymous device id)                                                                                                                    |
| Onboarding step funnel + drop-off                    | Onboarding funnel — **browsers that consented before the signup only**; first-signup conversion is not measurable (see What consent lets the dashboards see)        |
| Paylink creation funnel per step                     | Paylink create funnel                                                                                                                                                |
| Contact send funnel                                  | Contact-send funnel                                                                                                                                                  |
| Pay-a-request funnel + decline rate                  | Pay-a-request funnel + Decline rate                                                                                                                                  |
| Cancel rate on in-flight transactions                | Proving health (`proving_cancelled` / `proving_abandoned`)                                                                                                           |
| Receive / claim / withdraw / deposit completion      | Respective funnels; paylink claims include claims to Ethereum (the escrow spent on L2)                                                                              |
| Proving success/failure, duration, cancel, try-again | Proving health + Tx phase durations                                                                                                                                  |
| Error/empty-state impressions                        | **Not instrumented** — failure counts come from `action_failed` by code (no attempt denominator); state-impression counting would need new events (open in ULT-719)                     |
| Device / breakpoint split                            | Wallet events by viewport (event counts, not devices)                                                                                                                |

Proving outcomes cover an attempt while its initiating screen owns it. `proving_cancelled` records an accepted user cancellation or an in-app exit before handoff or completion; `proving_abandoned` records page teardown during that interval. Normal handoffs to background proving and successful or failed completion emit neither. `proving_leave_prompted` fires when the browser's leave prompt is raised over a running proof, before or after handoff; it carries `flow` only. These events do not confirm that a proof or on-chain transaction was cancelled. The `proving` stage also covers signing in sponsored flows, so it is not a precise proof-execution boundary. Dismissing the passkey prompt is currently reported as a failure, not `proving_cancelled`, so these rates do not include every user abort. Builds before ULT-857 can count normal handoffs as cancellations; use the Postgres `app_version` column to separate those builds when comparing rates. Deployed builds use commit-SHA versions, which the PostHog export allowlist currently drops; that build comparison is not available in PostHog.

## Postgres k=5 views (precision path)

All in `packages/backend/zkmoney-api/src/db/migrations/` — weekly ISO aggregation, groups under five
distinct pids suppressed, readable only by `zkmoney_reporting`:

Every view counts links from consenting browsers only, and `amount_bucket` includes `unknown` for an event whose amount the browser could not read.

- `paylink_funnel_weekly` — pids per week × stage × amount bucket. `link_opened` is deliberately
  excluded: an exact opened cell beside an exact claimed cell would reveal a sub-k complement by
  subtraction; open→claim numbers come only from the jointly-suppressed view below.
- `paylink_open_to_claim_weekly` — opened pids and opened→claimed pids per week × flavor. Both
  counts are **k=5 floors**: rounded down to a multiple of 5, so a published value `v` means "the
  true count is in [v, v+4]" — consumers must treat every value as "≥", never exact. A rate computed
  from two floors is NOT a bound in either direction (5/5 can publish 100% when the truth is 6
  opened / 5 claimed = 83%); the safe conversion-rate interval from floors `Fo`, `Fc` is
  `[Fc / (Fo + 4), min(1, (Fc + 4) / Fo)]`. Flooring is unconditional (not per-regime suppression)
  because exact counts here would recombine with the exact claimed cells other views publish and
  reveal a sub-5 unclaimed complement by subtraction; a floor makes that certification impossible
  while the near-100% regime stays readable (20 opened / 19 claimed reads 20 / 15, never NULL).
  Ordering has hour resolution (`ts_hour` is all the table stores): a claim in an earlier hour than
  the open is excluded, and a same-hour claim counts as after — the same ±1h semantics as
  `paylink_time_to_claim_weekly`'s `same_hour` bucket.
- `paylink_time_to_claim_weekly` — create→claim delta buckets.
- `paylink_expired_weekly` — links created more than 30 days ago with no observed claim or refund. 30 days is the longest claim window the wallet offers (1, 7 or 30 days), and the events carry no expiry, so a 1- or 7-day link appears only once 30 days have passed. A claim or refund made without consent is never observed, so its link counts here too: read it as "unsettled as far as we saw", not as expired links.
- `paylink_orphan_claims_weekly` — claims whose creator never consented.
- `paylink_conflicts_weekly` — contradictory-row poisoning signal (deliberately un-floored). `unknown` beside a range is not a contradiction.

### Paylink export delivery and recovery

The hourly export posts each batch (at most 500 rows, 20 batches a run) directly to PostHog's historical capture path and moves `posthog_paylink_cursor.last_forwarded_id` only over a batch PostHog acknowledged (`{"status":1}` or `{"status":"Ok"}`). A refused batch stays unsent, and every later row waits behind it; Postgres keeps them all. Each event carries a uuid derived from its row id with `POSTHOG_PAYLINK_PEPPER`, so a batch resent after a lost acknowledgement or a failed cursor write has the same uuid, event, timestamp and distinct id, and PostHog deduplicates it (eventually, like every PostHog deduplication). One replica runs the job at a time, through a Postgres advisory lock.

Apply migrations `012_paylink_amount_unknown.sql`, `012a_paylink_amount_check_validate.sql` and `013_posthog_paylink_delivery.sql` before deploying the API. Without 012 this build answers every open (and every claim or refund of unknown amount) with a 500 and logs `[paylink-events] insert failed: 23514`, because the old CHECK refuses the row; builds before this change answered 400. Without 013 each run resends its first batch and then fails with `[posthog-paylink] forward failed: 42703`, so the cursor never moves; ingest is unaffected.

| Log | Meaning |
| --- | --- |
| `posthog.paylink.batch_blocked` | PostHog did not acknowledge a batch. It is retried every hour; `attempts` counts the tries (also stored on the cursor row with `last_error`). Alert on repeated attempts. |
| `posthog.paylink.cursor_stale` | Another writer moved the cursor mid-run; the run stops and the next one resumes. |
| `[posthog-paylink] forward failed: <code>` | A database error; the next run starts again from the cursor. |

To step over a batch PostHog can never accept, move the cursor past it by hand — its rows are then never exported:

```sql
UPDATE posthog_paylink_cursor
SET last_forwarded_id = <last id of the batch>, attempts = 0, last_error = 'skipped by operator';
```

Earlier API builds advanced the cursor before PostHog confirmed anything and dropped a batch after one failed retry, so some rows before the upgrade may never have reached PostHog. They are still in Postgres, but moving the cursor back to resend them also resends rows those builds did deliver, and those copies had no stable uuid, so PostHog cannot deduplicate them. Do not rewind the cursor unless duplicate rows in the degraded copy are acceptable; the k=5 views are unaffected either way. Opens rejected by the route before 012 were never stored and cannot be recovered.

## Error reports (ULT-827)

Each environment's analytics Postgres database stores error reports, and staff read them in the cloud-console. The wallet error modal's Report action and the campaign's "Report this issue" link submit the original diagnostics to `POST /v1/usage/error-reports`. Each accepted submission creates one `error_reports` row with its metadata and the `report_environment` that the server selects from its deployment tier. A report can carry an `env` device description: device class, OS and browser families and majors, and the passkey provider, in the `passkey_ceremony` vocabulary. When that provider is `other` and the page saw its passkey on this visit, `env` also carries the passkey's `aaguid`, so triage can tell which authenticator it was. Ingest stores a valid `env` in the `env` column and stores NULL for an invalid one; an invalid `env` never rejects the report. zkmoney-api does not export reports to PostHog, including when the environment's capture key is configured. Usage forwarding and the delayed paylink export use that key and are not affected.

The Report click is the submission consent, so it works with analytics consent enabled or disabled. The wallet sends a report-scoped identifier that differs from its analytics identifier, and it sends no reports in demo mode. Campaign reports use `platform=campaign-web`. The campaign cannot read the response, so confirm campaign reports in Postgres, not by their dispatch. Mobile opens the native share sheet, and `/feedback` sends email only; neither creates a report row.

### Reading reports

The cloud-console reads the `cloud_console_error_reports` view in each database through a separate restricted reader login. The [read contract](../cloud-console-read-contract.md) defines the view columns, the visibility policy and the reader privileges. The view does not include `env`. Staff sign in with a verified `aztec-labs.com` Google Workspace account and select staging or production explicitly. The console shows the original diagnostics as inert text. Counts are submissions, not distinct bugs or users. Missing metadata appears as Unknown, and reports have no stored severity.

Monitor reports with console and source checks: sign-in, availability of the selected environment, list, detail and summary responses, query latency, the last refresh time, and the visibility of a new report after refresh. An unavailable environment stays visibly unavailable and never shows another environment's rows. Keep the ingestion health checks, and confirm one stored row per accepted Report action.

### Retention

The read view hides reports older than 90 days on every query. zkmoney-api does not delete reports on a schedule. Physical deletion and legacy classification are manual operator commands described in [report maintenance](../cloud-console-maintenance.md). Deleted rows remain in database backups until those backups expire.

### Dormant schema and legacy rows

Keep `report_environment`, the historical migrations, and the `posthog_*` columns and indexes from migration `008_error_report_delivery.sql`. No code reads or writes the delivery columns. Rows that show pending delivery are not exported; do not deliver or clear them. The migration runner replays every SQL file, so a migration that drops these columns would add and drop them again on every run. Removing them requires a separate migration ledger with a verified baseline for existing databases and fresh-install tests.

Rows with a NULL `report_environment` stay hidden. Only the legacy classification in [report maintenance](../cloud-console-maintenance.md) can assign their environment, from verified provenance and after the [cutover record](../cloud-console-cutover.md#per-environment-cutover-record) shows that every worker-enabled task has stopped. ULT-829's staging provenance applies only to the database and interval that its evidence identifies.

### PostHog report history

Deployments that ran the report export worker left `error_reported` events and seeded report panels in each PostHog project. The seeder does not define those panels, and the seed specification test fails if a definition is added. The [cutover runbook](../cloud-console-cutover.md#retire-the-posthog-report-objects) lists the exact objects, how to retire them and the decision on historical events.

### Verification

`pnpm test` in `packages/backend/zkmoney-api` checks report validation, `env` storage, environment routing and the seed specification without Docker. Three suites need Docker and `python3`: `pnpm test:pg` in the same package, and `pnpm test:reports` in `packages/web-wallet` and in `packages/launch-campaign-web`. They run the real zkmoney-api app for staging and production with both capture keys set, submit reports, and assert zero report exports and continued usage and paylink exports. The two report suites also read each accepted report back through that environment's `cloud_console_error_reports` view. By default the three suites use the same Postgres container name and port, and each suite removes an existing container with that name when it starts. Run them one at a time, or give each run its own `ZKMONEY_API_TEST_DB_CONTAINER` and `ZKMONEY_API_TEST_DB_PORT`; [Tests](../cloud-console-read-contract.md#tests) lists the defaults. The Postgres CI workflow runs all three suites, and before the report suites it runs `pnpm typecheck:reports` in `packages/launch-campaign-web`, because the campaign's `typecheck` does not cover its report suite. The PostHog capture endpoint in these tests is a local test server, so the tests do not show live PostHog behavior. Hosted verification for each environment is part of the [cutover record](../cloud-console-cutover.md#per-environment-cutover-record).
