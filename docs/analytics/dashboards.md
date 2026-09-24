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

## Dashboards

Seven dashboards — one per funnel, the cross-flow activation spine, and passkey results. Panels are
Trends/Funnel insights over the named events unless a HogQL note says otherwise.

### 1. Onboarding

| Panel                             | Insight                                                                                                                                                                                                                                                                                 | Events                                                                                                         |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Onboarding funnel                 | Funnel, per-step drop-off, breakdown by `named` on the last step — the spine is only what EVERY completion emits: the handle check and the tag events are branch steps, since nameless entries skip both and passkey hand-offs skip the handle check (a named hand-off still claims)    | `onboarding_started` → `onboarding_account_created` → `onboarding_completed`                                   |
| Entry cohorts (campaign crossing) | Trends + the funnel above, breakdown by `entry` (`campaign` \| `link` \| `direct`) — campaign hand-offs vs shared claim links vs direct arrivals; `entry=campaign` comes from the hand-off's constant `src=campaign` label, so the split is cohort-level, never per-user                | `onboarding_started`                                                                                           |
| Campaign-to-first-payment funnel  | Funnel — the ULT-505 read: campaign entrants through completion to their first send. Per-device via the persistent device id; 30-day window since the first payment can lag onboarding                                                                                                  | `onboarding_started` (filtered `entry = campaign`) → `onboarding_completed` → `send_submitted`                 |
| Admission outcomes                | Trends, breakdown by `outcome` (`granted` \| `queued` \| `unknown` \| `unreachable`), split by `surface` (`gate` \| `enter` \| `onboarding`) — how often a verify admits vs bounces, and where; `gate` rows are the WalletGate bounce, which runs no verify and reports `unknown`       | `admission_checked`                                                                                            |
| Paid vs free completions          | Trends, breakdown by `fee_waived` on completions — the free-window cohort vs paying users on every onboarding panel                                                                                                                                                                     | `onboarding_completed`                                                                                         |
| Handle checks                     | Trends, breakdown by `claim_status` (`reserved` vs `claimed`) — the availability check on the invite step; not a spine step because nameless and hand-off entries never run it                                                                                                          | `onboarding_handle_checked`                                                                                    |
| Tag branch                        | Funnel over the named completions only (`onboarding_completed` filtered `named = true`)                                                                                                                                                                                                 | `onboarding_account_created` → `onboarding_tag_claimed` (or `onboarding_tag_custody`) → `onboarding_completed` |
| Oxide stage laps                  | Trends, avg of `prev_stage_ms` broken down by `stage` (`derive` / `claim` / `broadcast`)                                                                                                                                                                                                | `onboarding_oxide_stage`                                                                                       |
| Onboarding failures               | Trends, breakdown by `code`, filtered `action` in (`unlock_access`, `claim_tag`, `enter`, `enter_passkey`, `create_account`, `check_pending`, `pending_retry`, `reregister_check`, `identity:unlock`) — the onboarding/entry action names (`enter` is the returning-user passkey entry) | `action_failed`                                                                                                |
| Tag custody → confirmed lag       | Trends, avg `custody_to_confirmed_ms`                                                                                                                                                                                                                                                   | `onboarding_tag_claimed`                                                                                       |

### 1b. Registration deposit (deposit-to-skip)

The campaign's paid admission path, between `onboarding_account_created` and
`onboarding_tag_claimed`. No event carries an address or an amount (the ask is a fixed figure per
kind). The shown/funded/swept laps latch per registration, so multiple surfaces and reloads never
double-count.

| Panel                   | Insight                                                                                                                                                                         | Events                                                                                                                      |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Deposit-to-skip funnel  | Funnel — the terms decision through the sweep; shown→funded is the drop-off that decides deposit-to-skip revenue                                                                | `registration_terms_accepted` → `registration_deposit_shown` → `registration_deposit_funded` → `registration_deposit_swept` |
| Deposit intent at terms | Trends, breakdown by `deposit_intent`, split by `fee_waived` (the hand-off hint) — who chooses the deposit at the fork                                                          | `registration_terms_accepted`                                                                                               |
| Funding lap             | Trends, avg `duration_ms` on funded (shown→funded) and swept (funded→swept, the relayer-latency ops lap)                                                                        | `registration_deposit_funded`, `registration_deposit_swept`                                                                 |
| Lapsed reservations     | Trends, breakdown by `phase` — reservations that hit their deadline unfunded, previously completely silent                                                                      | `registration_lapsed`                                                                                                       |
| Registration failures   | Trends, breakdown by `code`, filtered `action` in (`registration_deposit`, `admission_check`) — includes `reservation_lapsed`, `deposit_below_minimum`, `admission_unreachable` | `action_failed`                                                                                                             |
| Passkey refusals        | Trends, breakdown by `code`, filtered `action` in (`enter`, `enter_passkey`, `create_account`, `identity:unlock`, `pending_retry`, `registration_deposit`, `deposit:self-sweep`, `deposit:recover`) — the web passkey policy's refusals: `passkey_wrong_device`, `passkey_device_bound`, `passkey_no_key_material`, `passkey_incomplete_creation`, `passkey_no_wallet`, `passkey_unsupported_provider`, `passkey_phone_unreachable` | `action_failed`                                                                                                             |

### 2. Send (contact send + pay-a-request)

| Panel                             | Insight                                                                                                                                                                              | Events                                                               |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------- |
| Contact-send funnel               | Funnel: contact → amount → send, with `send_submitted` filtered `fulfills_request = false` — fulfilling sends enter via `request_opened` and never emit steps 1–2                    | `send_contact_selected` → `send_amount_confirmed` → `send_submitted` |
| Send duration                     | Trends, percentiles of `duration_ms` (confirm→mine); all sends, fulfilling included                                                                                                  | `send_submitted`                                                     |
| Send volume by bucket             | Trends, breakdown by `amount_bucket`                                                                                                                                                 | `send_submitted`                                                     |
| Request creation                  | Trends by `source` — a separate panel because `request_created` fires on the requester's device while open/pay/decline fire on the payer's, so a distinct_id funnel cannot join them | `request_created`                                                    |
| Pay-a-request funnel (payer side) | Funnel, breakdown by `source` (`contact` / `link`)                                                                                                                                   | `request_opened` → `request_paid`                                    |
| Decline rate                      | HogQL: `request_declined` / (`request_paid` + `request_declined`) per week                                                                                                           | `request_declined`, `request_paid`                                   |
| Created→paid rate                 | HogQL: weekly count(`request_paid`) / count(`request_created`) — a cross-device _rate_, not a per-request join                                                                       | `request_created`, `request_paid`                                    |
| Send failures                     | Trends, breakdown by `code`, `action` in (`contact:send`, `contact:request`)                                                                                                         | `action_failed`                                                      |

### 3. Withdraw

| Panel                | Insight                                                                     | Events                                                                                                                 |
| -------------------- | --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Withdraw funnel      | Funnel                                                                      | `withdraw_opened` → `withdraw_confirmed` → `withdraw_submitted` → `withdraw_finalization_ready` → `withdraw_finalized` |
| Ready lag            | Trends, percentiles of `since_confirm_ms` (L2 confirm → L1 leg finalizable) | `withdraw_finalization_ready`                                                                                          |
| L1 wait distribution | Trends, percentiles of `l1_wait_ms`                                         | `withdraw_finalized`                                                                                                   |
| Self-finalize share  | HogQL: `withdrawal_self_finalized` / `withdraw_finalized` per week          | both                                                                                                                   |
| Withdraw failures    | Trends, breakdown by `code`, `action` = `withdraw:submit`                   | `action_failed`                                                                                                        |
| Swap exit outcome    | Trends, breakdown by `reason` (`unswappable` / `stuck`)                     | `withdrawal_swap_executed`, `withdrawal_swap_recovered`                                                                |
| Swap exit failures   | Trends, breakdown by `code`, `action` in (`withdrawal:swap-execute`, `withdrawal:swap-recover`) | `action_failed`                                                                                     |

### 4. Deposit (SIPA)

| Panel                    | Insight                                                                                                                                                                                               | Events                                                                                |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Deposit funnel           | Funnel — the spine is display → funded → swept, agnostic to where the address came from                                                                                                               | `deposit_sheet_opened` → `deposit_address_shown` → `deposit_funded` → `deposit_swept` |
| Address source split     | Trends, breakdown by `pooled` on `deposit_address_shown` (pool hit vs Generate fallback) and by `funding` on `deposit_funded` (connected-wallet send vs external transfer caught by the funding poll) | `deposit_address_shown`, `deposit_funded`                                             |
| Generate fallback        | Funnel over the empty-pool path only — a Generate click, or the connected-wallet CTA when no address exists yet                                                                                       | `address_resolve_started` → `address_resolve_succeeded` → `address_published`         |
| Resolve stage laps       | Trends, avg `prev_stage_ms` by `stage`                                                                                                                                                                | `deposit_resolve_stage`                                                               |
| Publish latency          | Trends, percentiles of `duration_ms`                                                                                                                                                                  | `address_published`                                                                   |
| Resolve/publish failures | Trends                                                                                                                                                                                                | `address_resolve_failed`, `address_publish_failed`                                    |
| Recovery + self-sweep    | Trends, breakdown by `reason` (`registration` = manual registration sweep, `stuck` = plain deposit, `unsweepable` = recovered because the relayer can never sweep it)                                 | `deposit_recovered`, `deposit_self_swept`                                             |

### 5. Paylink (degraded copy + landing beacon)

| Panel                       | Insight                                                                                           | Events                                                                                   |
| --------------------------- | ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Lifecycle funnel (degraded) | Funnel over `paylink_funnel` by `stage`: `link_opened` → `claimed`; `created` as a separate trend | `paylink_funnel`                                                                         |
| Time-to-claim buckets       | Trends, breakdown by `time_to_claim` (`<1h` / `<1d` / `<1w` / `>=1w`)                             | `paylink_funnel` (stage=`claimed`)                                                       |
| Create per-step funnel      | Funnel (realtime, `/events` side)                                                                 | `paylink_create_opened` → `paylink_create_amount_confirmed` → `paylink_create_submitted` |
| Landing page views          | Trends, breakdown by `path` (`/claim` vs `/request`)                                              | `paylink_landing_view`                                                                   |
| Visitor route split         | Trends, breakdown by `choice` (`account` vs `ethereum`)                                           | `paylink_visitor_chose`                                                                  |
| Claim failures              | Trends, breakdown by `code`, `action` in (`paylink:create`, `paylink:claim`, `paylink:reclaim`)   | `action_failed`                                                                          |

Precision counterpart: weekly open→claim conversion lives in Postgres
(`paylink_open_to_claim_weekly`, k=5 floors, `zkmoney_reporting` only). The PostHog panel trends the
shape; the view carries the number.

### 6. Activation (cross-flow)

The spine across flows: does a booted device reach funding and a first send, and how fast. Real
per-device reads — every step carries the persistent anonymous device id. Week-active devices anchor
on `pxe_boot_completed` (fires every wallet boot), which keeps the identifier-free campaign/paylink
streams out of the denominator.

| Panel                       | Insight                                                                                                                                                                                                  | Events                                                    |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| Session funnel              | Funnel, 30-day window — the ULT-719 "started → deposit → payment" sequence; funding and the first send can lag the boot by days                                                                          | `pxe_boot_completed` → `deposit_swept` → `send_submitted` |
| First-send share            | HogQL: devices that booted that week whose first-ever send also lands that week / that week's booted devices — the numerator is a subset of the denominator by construction                              | `send_submitted`, `pxe_boot_completed`                    |
| Time-to-first-funding       | HogQL: per device, first `onboarding_completed` → first `deposit_funded` (p50/p90 hours), with the swept lap alongside — ULT-354's headline metric, reframed onboard→funded since the web has no install | `onboarding_completed`, `deposit_funded`, `deposit_swept` |
| First-receive approximation | HogQL: devices that booted that week whose first-ever `deposit_swept` also lands that week / that week's booted devices — an approximation on purpose: no dedicated first-receive event exists           | `deposit_swept`, `pxe_boot_completed`                     |

### 7. Passkeys

Every passkey action in the launch campaign and the web wallet ends in at most one
`passkey_ceremony` event: ceremony, outcome and reason, provider, whether a credential was created,
route, request count (`prompts`), attempt number, last request duration (`elapsed`), device class,
and OS and browser families with majors. The values are the closed list in
`packages/passkey-web/src/policy/passkeyTelemetryVocabulary.ts`.

This data sits on two footings, and `platform` is what tells them apart. A passkey step that the
signup flow opened is identifier-free and no consent is asked for it — `campaign-web` on the
campaign, `web-signup` in the wallet. Both are stored at hour precision and sent to PostHog in
hourly batches under the distinct id `anonymous`, once the hour has closed. Every other passkey step
in the wallet — signing in, unlocking, approving an ordinary transaction — is `web`: it goes through
the consent-gated channel with the per-browser id, in real time, and only from a browser that
agreed. The rule is about what opened the attempt, not which screen someone is on: a signup funded
by a payment link counts as signup even when it finishes on the home screen, and a registration
deposit swept by hand stays behind the opt-in even though it happens mid-signup.

Every panel is HogQL and applies the dashboard's date and property filters, so filtering `platform`
separates the three; panels marked campaign or wallet below filter it already. Rate panels compute a numerator and a denominator
per group, then hide groups whose denominator is under 5 events. A chart draws at most seven series;
complete results are in a table.

| Panel | Insight | Events |
| --- | --- | --- |
| Passkey attempts, last 7 days | Big number, headline: actions that showed at least one passkey request (`prompts` `1` or `2+`) | `passkey_ceremony` |
| Passkey success rate, last 7 days | Big number, headline: `succeeded` / actions with `prompts` ≥ 1, excluding `abandoned` | `passkey_ceremony` |
| First passkey attempt success, last 7 days | Big number, headline and launch loss: `succeeded` / `attempt = 1` | `passkey_ceremony` |
| Credentials created, last 7 days | Big number, headline: `credential_created = yes`, whatever the final outcome | `passkey_ceremony` |
| Campaign creation share by provider, weekly | 100% stacked bar per week, provider policy: campaign `create` actions with `credential_created = yes` (any final outcome) per provider / all providers that week. Seven series: the top four named providers, `other` (every remaining named provider), `not_reported` and `unknown`, which are never folded | `passkey_ceremony` (campaign) |
| Wallet signup creation share by provider, weekly | The same chart for the wallet's own signups, ranked within its own volume. Identifier-free, so it counts creations and cannot be read per person | `passkey_ceremony` (wallet signup) |
| Creation share by provider, complete | Table, provider policy: every provider, including `not_reported` and `unknown`, with count and share per week **and front**, so one front's volume never sets the other's denominator | `passkey_ceremony` (both fronts) |
| Refusals by reason and provider | Table, provider policy: `refused` counts, reason rows × provider columns | `passkey_ceremony` |
| Phone-reach refusals by browser version | Table sorted by rate, browser floors: `reason = phone_unreachable` / laptop `create` and `sign_in` actions per OS × browser × browser major | `passkey_ceremony` |
| Laptop route share by browser | 100% stacked bar per browser, segmented by route, laptop routes: laptop actions with `prompts` ≥ 1 per route / per browser | `passkey_ceremony` |
| Laptop outcome by browser and route | Table, laptop routes: success, cancel, refusal and failure rates with counts per browser × route / laptop actions with `prompts` ≥ 1 | `passkey_ceremony` |
| Success rate by OS and browser, weekly | Line per OS × browser pair for the seven pairs with the most actions, breakage detection: `succeeded` / actions with `prompts` ≥ 1, excluding `abandoned` | `passkey_ceremony` |
| Success rate by OS and browser, current week | Table, breakage detection: the same rate for every pair this week | `passkey_ceremony` |
| Campaign passkey step outcome split | Stacked bar per day by outcome, launch loss: campaign passkey actions, including those that ended before a request. Recent days are creations — the campaign no longer signs anyone in — and the `sign_in` filter only reaches days before that change | `passkey_ceremony` (campaign) |
| First passkey attempt success, weekly | Line, launch loss: `succeeded` / `attempt = 1` | `passkey_ceremony` |
| Sign-in second-request rate | Weekly line, launch loss: `sign_in` with `prompts = 2+` / `sign_in` with `prompts` ≥ 1 | `passkey_ceremony` |
| Last request duration by route | Stacked bar of `elapsed` buckets per route × outcome, breakage detection: `prompts = 1` actions only, because `route` describes the first answered request and `elapsed` the last | `passkey_ceremony` |
| Wallet approve_tx outcomes by flow | Stacked bar per flow by outcome, breakage detection: wallet `approve_tx` actions | `passkey_ceremony` (wallet) |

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
  include both for a while. Wallet signup rows (`web-signup`) ride those same batches; only the
  consent-gated `web` rows arrive in real time.
- **Only `in_app_cancel` is certainly the user's choice.** `prompt_closed` is the browser's
  `NotAllowedError`, which covers a user dismissal, a timeout and "no eligible passkey" alike.
- **Provider is reported only on creation.** Assertions carry no AAGUID, so sign-in, unlock and
  approval events report `unknown`.
- **`not_reported` readings are hypotheses.** An all-zero AAGUID names no provider (security keys
  under `attestation: "none"` report one); panels always show its raw share.
- **OS versions are as reported.** iOS versions come from the user agent, where iOS 26 Safari
  reports 18; macOS, Windows and Android majors come only from client hints.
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

Staging check (operator, not CI): seed with `pnpm posthog:seed --env staging --dry --prune` first and read what it would remove, then `pnpm posthog:seed --env staging --prune` (see [Metrics environments](./environments.md#dashboards)). The seeder matches insights by name, so without `--prune` a renamed panel — the wallet creation chart among them — leaves its predecessor published beside the new one. Then send a fixture set to the staging `/events`
endpoint that includes a `SecurityError` creation, a created credential followed by a cancelled
chained assertion, a failed create followed by a successful sign-in in one page load, a group under
5 events, more than seven provider groups, and deliberately unequal route volumes (for example 990
`phone_qr` and 10 `security_key` actions on one browser). Run each panel's query with its date
filter, then open the seeded dashboard and compare the rendered values with the query results,
including series count, percentage formatting, axis assignment, and the values after a date-filter
change. Campaign fixtures reach PostHog only after their hour has closed; wait for them first.

Apply migration `010_posthog_passkey_cursor.sql` before deploying the API. It adds the cursor and
index the hourly campaign send reads; without them the send logs `[posthog-passkey] forward failed`
every run and sends nothing, while ingest is unaffected.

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

### Cross-cutting (pinned to every dashboard)

| Panel                     | Insight                                                                                                                                                                                                                                     | Events                         |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| Proving health            | Funnel-adjacent trends: `proving_cancelled`, `proving_abandoned`, `proving_leave_prompted`, `retry_clicked` by `flow` and by `stage` — use `stage` for the coarse flow phase, which can include signing; success baseline from `tx_timing` (`status`) | proving outcomes + `tx_timing` |
| Tx phase durations        | Trends, percentiles of `sync_ms` / `simulation_ms` / `enclave_ms` / `user_witgen_ms` / `kernel_witgen_ms` / `proving_ms` by `flow`                                                                                                          | `tx_timing`                    |
| Error rate by FailureCode | Trends, breakdown by `code`                                                                                                                                                                                                                 | `action_failed`                |
| Screening blocks          | Trends by `flow`                                                                                                                                                                                                                            | `screening_blocked`            |
| Retention / repeat use    | PostHog Retention insight on any wallet event (the persistent device id makes D1/D7/D30 computable)                                                                                                                                         | all `/events` events           |
| Viewport split            | Trends, breakdown by `viewport` (`sm` / `md` / `lg`)                                                                                                                                                                                        | all `/events` events           |
| PXE boot health           | Trends: `pxe_boot_completed` vs `pxe_boot_failed`                                                                                                                                                                                           | both                           |

## ULT-719 requirement mapping

| ULT-719 measurable outcome                           | Where it's answered                                                                                                                                                  |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Session funnel: started → deposit → payment          | Activation §6 — Session funnel                                                                                                                                       |
| Share of devices reaching first Send/Receive         | Activation §6 — First-send share; first receive approximated by First-receive approximation (first `deposit_swept`) — there is no dedicated first-receive event      |
| Time-to-action                                       | Tx phase durations + per-funnel duration panels                                                                                                                      |
| Conversion by traffic source (`campaign_id`)         | Entry cohorts panel (`onboarding_started · entry`, ULT-777) for the campaign↔wallet crossing; acquisition-channel splits live campaign-side (the ULT-773 dashboards) |
| Volume counts by path                                | Send volume, Withdraw funnel, Deposit funnel, Paylink lifecycle                                                                                                      |
| Withdrawal completion rate                           | Withdraw funnel (`withdraw_submitted` → `withdraw_finalized`)                                                                                                        |
| Paylink landing sessions / conversion                | Landing page views + Lifecycle funnel; precision in `paylink_open_to_claim_weekly`                                                                                   |
| Retention / repeat use                               | Retention panel (persistent anonymous device id)                                                                                                                     |
| Onboarding step funnel + drop-off                    | Onboarding funnel                                                                                                                                                    |
| Paylink creation funnel per step                     | Create per-step funnel                                                                                                                                               |
| Contact send funnel                                  | Contact-send funnel                                                                                                                                                  |
| Pay-a-request funnel + decline rate                  | Pay-a-request funnel + Decline rate                                                                                                                                  |
| Cancel rate on in-flight transactions                | Proving health (`proving_cancelled` / `proving_abandoned`)                                                                                                           |
| Receive / claim / withdraw / deposit completion      | Respective funnels                                                                                                                                                   |
| Proving success/failure, duration, cancel, try-again | Proving health + Tx phase durations                                                                                                                                  |
| Error/empty-state impressions                        | **Not instrumented** — error _rates_ come from `action_failed` by FailureCode; state-impression counting would need new events (open in ULT-719)                     |
| Device / breakpoint split                            | Viewport split                                                                                                                                                       |

Proving outcomes cover an attempt while its initiating screen owns it. `proving_cancelled` records an accepted user cancellation or an in-app exit before handoff or completion; `proving_abandoned` records page teardown during that interval. Normal handoffs to background proving and successful or failed completion emit neither. `proving_leave_prompted` fires when the browser's leave prompt is raised over a running proof, before or after handoff; it carries `flow` only. These events do not confirm that a proof or on-chain transaction was cancelled. The `proving` stage also covers signing in sponsored flows, so it is not a precise proof-execution boundary. Dismissing the passkey prompt is currently reported as a failure, not `proving_cancelled`, so these rates do not include every user abort. Builds before ULT-857 can count normal handoffs as cancellations; use the Postgres `app_version` column to separate those builds when comparing rates. Deployed builds use commit-SHA versions, which the PostHog export allowlist currently drops; that build comparison is not available in PostHog.

## Postgres k=5 views (precision path)

All in `packages/backend/zkmoney-api/src/db/migrations/` — weekly ISO aggregation, groups under five
distinct pids suppressed, readable only by `zkmoney_reporting`:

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
- `paylink_expired_weekly` — created, 30 days old, no claim/refund sibling.
- `paylink_orphan_claims_weekly` — claims whose creator never consented.
- `paylink_conflicts_weekly` — contradictory-row poisoning signal (deliberately un-floored).

## Error reports (ULT-827)

Each environment's analytics Postgres database stores error reports, and staff read them in the cloud-console. The wallet error modal's Report action and the campaign's "Report this issue" link submit the original diagnostics to `POST /v1/usage/error-reports`. Each accepted submission creates one `error_reports` row with its metadata and the `report_environment` that the server selects from its deployment tier. A report can carry an `env` device description: device class, OS and browser families and majors, and the passkey provider, in the `passkey_ceremony` vocabulary. Ingest stores a valid `env` in the `env` column and stores NULL for an invalid one; an invalid `env` never rejects the report. zkmoney-api does not export reports to PostHog, including when the environment's capture key is configured. Usage forwarding and the delayed paylink export use that key and are not affected.

The Report click is the submission consent, so it works with analytics consent enabled or disabled. The wallet sends a report-scoped identifier that differs from its analytics identifier, and it sends no reports in demo mode. Campaign reports use `platform=campaign-web`. The campaign cannot read the response, so confirm campaign reports in Postgres, not by their dispatch. Mobile opens the native share sheet, and `/feedback` sends email only; neither creates a report row.

### Reading reports

The cloud-console reads the `cloud_console_error_reports` view in each database through a separate restricted reader login. The [read contract](../cloud-console-read-contract.md) defines the view columns, the visibility policy and the reader privileges. The view does not include `env`. Staff sign in with a verified `aztec-labs.com` Google Workspace account and select staging or production explicitly. The console shows the original diagnostics as inert text. Counts are submissions, not distinct bugs or users. Missing metadata appears as Unknown, and reports have no stored severity.

Monitor reports with console and source checks: sign-in, availability of the selected environment, list, detail and summary responses, query latency, the last refresh time, and the visibility of a new report after refresh. An unavailable environment stays visibly unavailable and never shows another environment's rows. Keep the ingestion health checks, and confirm one stored row per accepted Report action.

### Retention

The read view hides reports older than 90 days on every query. zkmoney-api does not delete reports on a schedule. Physical deletion and legacy classification are manual operator commands described in [report maintenance](../cloud-console-maintenance.md). Deleted rows remain in database backups until those backups expire.

### Dormant schema and legacy rows

Keep `report_environment`, the historical migrations, and the `posthog_*` columns and indexes from migration `008_error_report_delivery.sql`. No code reads or writes the delivery columns. Rows that show pending delivery are not exported; do not deliver or clear them. The migration runner replays every SQL file, so a migration that drops these columns would add and drop them again on every run. Removing them requires a separate migration ledger with a verified baseline for existing databases and fresh-install tests.

Rows with a NULL `report_environment` stay hidden until verified provenance identifies their environment. Do not infer an environment from timestamps or defaults. Classify them only with the maintenance procedure, after the [cutover record](../cloud-console-cutover.md#per-environment-cutover-record) shows that every worker-enabled task has stopped. Leave ambiguous rows unclassified. ULT-829's staging provenance applies only to the database and interval that its evidence identifies.

### PostHog report history

PostHog projects can hold `error_reported` events, a seeded **Error reports** dashboard and the Passkeys insight **Error reports by provider and browser** from deployments that ran the report export worker. The seeder does not define those objects, and the seed specification test fails if a definition is added. The [cutover runbook](../cloud-console-cutover.md#retire-the-posthog-report-objects) lists the exact objects, the retirement procedure and the decision record for historical events. Retiring panels does not delete events.

### Verification

`pnpm test` in `packages/backend/zkmoney-api` checks report validation, `env` storage, environment routing, usage forwarding, the paylink export and the seed specification. `pnpm test:pg` runs the real app for staging and production with both capture keys set, and checks report persistence, zero report exports, unchanged delivery state on existing rows, delivery state kept across migration replay, and continued usage and paylink exports. `pnpm test:reports` in `packages/web-wallet` clicks the real Report action with analytics consent on and off, and checks persistence, identity, `env`, demo suppression, and the restricted reader view and its denials. `pnpm test:reports` in `packages/launch-campaign-web` sends real campaign reports and checks persistence, `env`, the restricted reader view and invalid-report rejection. Both suites assert zero report exports and continued usage and paylink exports. These suites use one disposable Postgres container, so run them one at a time or give each run its own `ZKMONEY_API_TEST_DB_CONTAINER` and `ZKMONEY_API_TEST_DB_PORT`. The capture endpoint in these tests is a local server; it does not show live PostHog behavior. Hosted verification for each environment is part of the [cutover record](../cloud-console-cutover.md#per-environment-cutover-record).
