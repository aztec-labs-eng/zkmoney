---
title: Launch-campaign metrics — dashboards, thresholds, and the facts forwarder
---

# Launch-campaign metrics — dashboards, thresholds, and the facts forwarder

Environment setup and release procedure: [Metrics environments](./environments.md). The existing project and all pre-release events belong to staging; production uses a separate project.

Companion to [dashboards.md](./dashboards.md) (the wallet funnels). The campaign feeds the shared
PostHog project through two pipes: the **identifier-free client pings** (`campaign_landing_view` …
`campaign_launch_app_clicked`, ULT-774 — counts only, no ids by construction) and the **server-side
facts forwarder** (`packages/launch-campaign-web/src/api/factsForward.ts`, ULT-776), which copies
the campaign Postgres milestones as `campaign_*` events. Postgres stays authoritative; the PostHog
copy is disposable and rebuildable (`--reset`). Forwarded facts carry day-truncated timestamps, a
constant `distinct_id` (`campaign`), and closed prop sets — never a handle, address, email, or
invite code — so every panel below reads counts and rates, deliberately not per-user paths.

## Go/no-go thresholds (launch window)

Initial thresholds against the campaign targets — revisit with the growth owner once a week of real
data exists:

| Metric                | Panel                                                   | Pass                                    | Review trigger                                                   |
| --------------------- | ------------------------------------------------------- | --------------------------------------- | ---------------------------------------------------------------- |
| Total signups         | `campaign_signup` cumulative                            | on pace for **~20,000** by campaign end | cumulative pace under the **7,804 floor** for 3 consecutive days |
| Signups/day by source | `campaign_signup` by `source`                           | any channel trending up week-over-week  | every channel flat or falling for 7 days                         |
| Reserve conversion    | `campaign_reserve_started` → `campaign_reserved`        | ≥ 70%                                   | < 50% (passkey ceremony is losing users)                         |
| Granted → launch      | `campaign_granted_seen` → `campaign_launch_app_clicked` | ≥ 50% within 7 days of grant            | < 30% (grants not converting to wallet entries)                  |

## Dashboards

Same conventions as dashboards.md: Trends/Funnel insights over the named events unless a HogQL note
says otherwise.

### 6. Campaign — waitlist funnel (client pings)

| Panel                    | Insight                                                                                                                                                           | Events                                                                                               |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Waitlist funnel          | Funnel — landing → first name check → reserve → reserved; the step-conversion rates ULT-451 leads with                                                            | `campaign_landing_view` → `campaign_name_checked` → `campaign_reserve_started` → `campaign_reserved` |
| Landing views by channel | Trends, breakdown `source`, split by `page` (landing vs invite) — acquisition mix at the top of the funnel                                                        | `campaign_landing_view`                                                                              |
| Reserve failures         | Trends, breakdown `code` (`taken \| blocked \| passkey_cancelled \| retry`) — which wall reserve hits                                                             | `campaign_reserve_failed`                                                                            |
| Name-check verdicts      | Trends, breakdown `status` — how often the first pick is already taken/blocked                                                                                    | `campaign_name_checked`                                                                              |
| Free-window share        | Trends, breakdown `fee_waived` — reserved under the waiver vs paying                                                                                              | `campaign_reserved`                                                                                  |
| Queue → granted → launch | Funnel — the post-reserve wait resolving into a wallet entry; compare with the wallet's `wallet_entered (entry=campaign)` Entry cohorts panel (ULT-777; consenting signups only) for the cross-app read | `campaign_queue_viewed` → `campaign_granted_seen` → `campaign_launch_app_clicked`                    |
| Earned entries seen      | Trends over both — how often a visit reaches the past-user verified screen or the three-friends Tag Claimed screen; each fires once per page load                 | `campaign_verified_seen`, `campaign_tag_claimed_seen`                                                |

### 7. Campaign — queue mechanics (forwarded facts)

| Panel                      | Insight                                                                                                                                                                                                                                 | Events                                                                        |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Signups/day vs targets     | Trends, breakdown `source`, with the 7,804 floor and ~20k target as horizontal markers                                                                                                                                                  | `campaign_signup`                                                             |
| Referred share             | Trends, breakdown `referred` — invite-attributed vs organic signups                                                                                                                                                                     | `campaign_signup`                                                             |
| Referral conversion        | HogQL — `campaign_invite_converted / campaign_invite_visited` per day; visit → signup conversion of invite links                                                                                                                        | `campaign_invite_visited`, `campaign_invite_converted`                        |
| K-factor                   | HogQL — `campaign_invite_converted / campaign_signup` per week: invited signups generated per signup                                                                                                                                    | `campaign_invite_converted`, `campaign_signup`                                |
| Referral credit            | HogQL — `campaign_invite_reserved` vs `campaign_invite_converted` per day: invited signups that went on to reserve a tag, which is what credits the inviter; reserve dates lag signup dates, so compare cumulatively                    | `campaign_invite_converted`, `campaign_invite_reserved`                       |
| Admits by lane             | Trends, breakdown `lane` (`grant \| queue \| deposit`) — operator batches vs queue-front promotions vs paid entries; rows granted before lane stamping (or by the wallet's deposit path, which writes nothing back yet) carry no `lane` | `campaign_access_granted`                                                     |
| Verification split         | Trends, breakdown `category` (`past-zk-user \| aztec-sale`), split by `awarded` — "both" needs the per-user Postgres query below                                                                                                        | `campaign_eligibility_claimed`                                                |
| Reward mix                 | Trends, breakdown `type` — **label `share-tag-on-x` "client-asserted (soft)"** in the panel description: it stays self-reported until real share verification lands (ULT-453 scope)                                                     | `campaign_reward_awarded`                                                     |
| Push funnel                | HogQL — `campaign_push_clicked / campaign_push_delivered` per broadcast day (CTR); delivered counts are self-reported by service workers, so a missing delivery means unknown, not failed                                               | `campaign_push_delivered`, `campaign_push_clicked`                            |
| Reserve → granted → launch | Funnel over day-level counts — `campaign_reserved` (ping) → `campaign_access_granted` (fact) → `campaign_launch_app_clicked` (ping); counts joined by date, not by person (no shared id exists, on purpose)                             | `campaign_reserved`, `campaign_access_granted`, `campaign_launch_app_clicked` |

### Passkey results

The campaign's passkey step (creation, including the laptop phone-reach check) sends one `passkey_ceremony` ping per attempt. Signing in no longer runs a ceremony here — it sends the person to the wallet, where the account lives — so campaign rows are creations. Its panels share the **Passkeys** dashboard with the wallet's passkey events; panels, rate definitions and caveats are in [dashboards.md §7](./dashboards.md#7-passkeys), and the campaign-only panels filter `platform = campaign-web`.

The wallet reports its own signups on the same footing, under `platform = web-signup`: no identifier, no consent asked, the same hourly batches. Nothing about the campaign's own collection changes.

## Data-quality caveats (write these into panel descriptions)

- **Share-on-X is client-asserted.** `campaign_reward_awarded · type=share-tag-on-x` and the
  `tagShared` UI state are self-reported until real verification ships — a soft number, labelled as
  such wherever it appears.
- **Seeded rows must be flagged.** If "fake numbers" seeding of the join counter or queue positions
  ever ships, seeded rows must carry a flag the forwarder strips or labels — otherwise every
  acquisition panel above is poisoned. Today no seeding exists; the forwarder treats every row as
  organic.
- **Counts, not people.** Forwarded facts share one constant `distinct_id`; PostHog can trend and
  ratio them but never build per-user funnels — that is the privacy design, and per-user questions
  belong in campaign Postgres (below).
- **Day truncation.** Fact timestamps are truncated to the day; intra-day ordering questions are
  Postgres questions.
- **Passkey pings count attempts, not people.** `passkey_ceremony` pings carry no identifier, and
  the API stores them at hour precision with no id of any kind; the distinct id `anonymous` is
  attached when they are sent. A visitor who retries counts once per attempt. Shuffling and the
  shared hour stamp keep one visitor's pings from being ordered against another's, but `attempt`
  (1 / 2 / 3+) orders the tries inside one visit, so in a sparse hour two pings from the same visit
  can be told apart.
- **Passkey pings arrive in hourly batches.** Each closed UTC hour reaches PostHog whole and
  shuffled, every ping at that hour, up to about 80 minutes after it was sent when nothing is
  waiting — a run sends at most 24 hours, so a backlog drains over several runs. Campaign passkey
  panels never include the current hour, and a resent ping keeps its event id. Wallet signup pings
  ride the same batches; the wallet's consent-gated passkey events forward in real time. Details in
  [dashboards.md §7](./dashboards.md#7-passkeys).

## Postgres precision queries (authoritative store)

Verification split including "both" (unanswerable in PostHog without per-user ids):

```sql
select case
    when past_zkmoney_user and aztec_token_sale_participant then 'both'
    when past_zkmoney_user then 'past-zk-user'
    when aztec_token_sale_participant then 'aztec-sale'
    else 'none' end as split,
  count(*)
from "user" group by 1;
```

K-factor over exact attribution:

```sql
select date_trunc('week', u."created_at") as week,
  count(*) filter (where u."referred_by_invite_code" is not null)::float / count(*) as k_factor
from "user" u group by 1 order by 1;
```

## Operating the forwarder

- **Local / bastion:** `pnpm facts:forward [-- --dry | --reset | --limit N]` reads `DATABASE_URL`, the selected environment’s capture token, and `POSTHOG_HOST` from `.env`. `--dry` reports per-stream counts without sending or advancing cursors; `--reset` drops every cursor and replays facts from the selected environment’s database.
- **Deployed:** `pnpm facts:forward:aws staging -- [flags]` invokes the dedicated `launch-campaign-facts-staging` Lambda inside the VPC; dev and production use the API task during the staging rollout. The hosted worker reads its selected capture destination from zkmoney-api SSM in `eu-west-2` each time and requires a capture key. Its hourly EventBridge Scheduler schedule stays disabled until staging dry/live and failure-queue verification is complete. Run `--dry` first, then repeat live invocations until every stream reports zero; the default limit is 5,000 per stream per invocation.
- **Failure recovery:** the shared facts failure queue receives Scheduler events that could not be handed to Lambda and accepted Lambda events whose handler failed. Scheduler makes two bounded delivery retries; Lambda makes zero function-error retries. Inspect the queue and the facts Lambda's logs, fix the cause, then invoke the operator command again. A cursor commits only after its PostHog batch is accepted; a failure can resend an accepted batch before its cursor commits. The advisory transaction lock serializes overlapping runs by blocking. The worker-error and failure-queue alarms cover failures; an invocation-absence alarm is enabled only when the schedule is activated.
- **Idempotency:** each stream advances a `(last_ts, last_id)` cursor in `posthog_facts_cursor` only
  after PostHog accepts its batch; re-runs forward nothing new, a crash between send and advance
  re-sends at most one batch, and reward-dedupe semantics survive because the forwarder reads
  `reward_action` rows, never re-derives them.
