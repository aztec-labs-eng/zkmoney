# Web-wallet usage metrics — dashboards and views

Environment setup and release procedure: [Metrics environments](./environments.md). The existing project and all pre-release events belong to staging; production uses a separate project.

The reporting layer for the wallet-first usage metrics (ULT-733, closing the ULT-719 gaps). Every
measurable outcome in ULT-719 maps to a named PostHog dashboard panel or a gated Postgres view. The
data flows: the wallet emits allowlisted events to zkmoney-api, zkmoney-api dual-writes to PostHog
server-side, and the paylink stream reaches PostHog only as the 24h-delayed degraded copy — the k=5
Postgres views remain the precision path. The launch campaign's funnel and queue-mechanics panels live in
[campaign-dashboards.md](./campaign-dashboards.md).

## Two read paths

| Path               | Data                                                                                                       | Access                        |
| ------------------ | ---------------------------------------------------------------------------------------------------------- | ----------------------------- |
| PostHog dashboards | `/events` passthrough (near-realtime) + degraded paylink copy (~24h delay, day-truncated, HMAC'd link ids) | PostHog project members       |
| Postgres k=5 views | `paylink_events` weekly aggregates, k=5 floor                                                              | `zkmoney_reporting` role only |

PostHog event names: `/events` rows arrive under their wallet event name (`distinct_id` = the
wallet's persistent anonymous device id). Cohort caveat: on 2026-08-28 (ULT-740) the device id
became a derivation of a local base id and every existing device's id rotated once — devices first
seen before that date reappear as new devices, so retention curves spanning the cutover undercount.
Degraded paylink rows arrive as `paylink_funnel` with a `stage` property (`created` / `link_opened`
/ `claimed` / `refunded`) and `distinct_id` = the peppered link id — deliberately a different id
space, never joinable to a device.

## Dashboards

Six dashboards — one per funnel, plus the cross-flow activation spine. Panels are Trends/Funnel
insights over the named events unless a HogQL note says otherwise.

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
`onboarding_tag_claimed`. No event carries an address or an amount (the floor is a fixed $5). The
shown/funded/swept laps latch per registration, so multiple surfaces and reloads never double-count.

| Panel                   | Insight                                                                                                                                                                         | Events                                                                                                                      |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Deposit-to-skip funnel  | Funnel — the terms decision through the sweep; shown→funded is the drop-off that decides deposit-to-skip revenue                                                                | `registration_terms_accepted` → `registration_deposit_shown` → `registration_deposit_funded` → `registration_deposit_swept` |
| Deposit intent at terms | Trends, breakdown by `deposit_intent`, split by `fee_waived` (the hand-off hint) — who chooses the deposit at the fork                                                          | `registration_terms_accepted`                                                                                               |
| Funding lap             | Trends, avg `duration_ms` on funded (shown→funded) and swept (funded→swept, the relayer-latency ops lap)                                                                        | `registration_deposit_funded`, `registration_deposit_swept`                                                                 |
| Lapsed reservations     | Trends, breakdown by `phase` — reservations that hit their deadline unfunded, previously completely silent                                                                      | `registration_lapsed`                                                                                                       |
| Registration failures   | Trends, breakdown by `code`, filtered `action` in (`registration_deposit`, `admission_check`) — includes `reservation_lapsed`, `deposit_below_minimum`, `admission_unreachable` | `action_failed`                                                                                                             |
| Passkey refusals        | Trends, breakdown by `code`, filtered `action` in (`enter`, `enter_passkey`, `create_account`, `identity:unlock`, `pending_retry`, `registration_deposit`, `deposit:self-sweep`, `deposit:recover`) — the web passkey policy's refusals: `passkey_wrong_device`, `passkey_device_bound`, `passkey_no_key_material`, `passkey_no_wallet`, `passkey_unsupported_provider`, `passkey_phone_unreachable` | `action_failed`                                                                                                             |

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

### Cross-cutting (pinned to every dashboard)

| Panel                     | Insight                                                                                                                                                                                                                                     | Events                         |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| Proving health            | Funnel-adjacent trends: `proving_cancelled`, `proving_abandoned`, `retry_clicked` by `flow` and by `stage` — filter `stage = proving` for true mid-prove exits vs building/submitting/sign-in; success baseline from `tx_timing` (`status`) | proving outcomes + `tx_timing` |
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
