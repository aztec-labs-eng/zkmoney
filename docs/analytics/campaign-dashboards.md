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
| Queue → granted → launch | Funnel — the post-reserve wait resolving into a wallet entry; join with the wallet's `onboarding_started (entry=campaign)` panel (ULT-777) for the cross-app read | `campaign_queue_viewed` → `campaign_granted_seen` → `campaign_launch_app_clicked`                    |

### 7. Campaign — queue mechanics (forwarded facts)

| Panel                      | Insight                                                                                                                                                                                                                                 | Events                                                                        |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Signups/day vs targets     | Trends, breakdown `source`, with the 7,804 floor and ~20k target as horizontal markers                                                                                                                                                  | `campaign_signup`                                                             |
| Referred share             | Trends, breakdown `referred` — invite-attributed vs organic signups                                                                                                                                                                     | `campaign_signup`                                                             |
| Referral conversion        | HogQL — `campaign_invite_converted / campaign_invite_visited` per day; visit → signup conversion of invite links                                                                                                                        | `campaign_invite_visited`, `campaign_invite_converted`                        |
| K-factor                   | HogQL — `campaign_invite_converted / campaign_signup` per week: invited signups generated per signup                                                                                                                                    | `campaign_invite_converted`, `campaign_signup`                                |
| Admits by lane             | Trends, breakdown `lane` (`grant \| queue \| deposit`) — operator batches vs queue-front promotions vs paid entries; rows granted before lane stamping (or by the wallet's deposit path, which writes nothing back yet) carry no `lane` | `campaign_access_granted`                                                     |
| Verification split         | Trends, breakdown `category` (`past-zk-user \| aztec-sale`), split by `awarded` — "both" needs the per-user Postgres query below                                                                                                        | `campaign_eligibility_claimed`                                                |
| Reward mix                 | Trends, breakdown `type` — **label `share-tag-on-x` "client-asserted (soft)"** in the panel description: it stays self-reported until real share verification lands (ULT-453 scope)                                                     | `campaign_reward_awarded`                                                     |
| Push funnel                | HogQL — `campaign_push_clicked / campaign_push_delivered` per broadcast day (CTR); delivered counts are self-reported by service workers, so a missing delivery means unknown, not failed                                               | `campaign_push_delivered`, `campaign_push_clicked`                            |
| Reserve → granted → launch | Funnel over day-level counts — `campaign_reserved` (ping) → `campaign_access_granted` (fact) → `campaign_launch_app_clicked` (ping); counts joined by date, not by person (no shared id exists, on purpose)                             | `campaign_reserved`, `campaign_access_granted`, `campaign_launch_app_clicked` |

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
- **Deployed:** `pnpm facts:forward:aws <staging|prod> -- [flags]` invokes `launch-campaign-facts-<env>` inside the campaign VPC. The default schedule is hourly and uses no flags. Hosted token and project configuration come from SSM on every invocation; missing values fail readiness and execution. Dev continues to invoke its API task and stays opt-in.
- **Cursors:** each stream advances its `(last_ts, last_id)` cursor after PostHog accepts its batch, with all stream updates committed in one transaction. Successful subsequent runs send only pending records. A failure before commit can resend accepted batches from that invocation; this is retryable delivery, not exactly-once ingestion. Postgres remains authoritative and rewards are read from `reward_action`, never recalculated.

## Rollout verification and recovery

Normal deployment provisions the worker and schedule, pauses scheduling, updates the worker, waits for Lambda, runs migrations, checks the worker with `--dry`, then activates through Terraform. Readiness is repeated before activation against the deployed code digest. No console-created schedule, PostHog secret copy, or manual historical backfill is required. The coordinated infrastructure/backend release intentionally requires successful facts readiness and activation before frontend publishing. A metrics-only configuration failure blocks that frontend publish and marks the campaign release failed; frontend-only dispatch does not run this gate. See the [campaign infrastructure runbook](../../iac/launch-campaign/README.md#facts-forwarding) for resource outputs and pause controls.

After staging deployment, record the deployed commit, UTC window, `facts_schedule` output, worker code digest, SSM region, and project ID. Repeat these checks through the normal production release; do not claim live delivery from local tests or a dry run.

1. Confirm the schedule is `ENABLED`, uses `rate(1 hour)`, targets the matching environment's worker, and retains the empty `argv` payload. Review recent `AWS/Scheduler` `InvocationAttemptCount` in the dedicated `ScheduleGroup`. The API Lambda's traffic is unrelated.
2. Observe a scheduled invocation and the worker's JSON `status=success`, per-stream `sent` counts, and `durationMs`. Only a completed live transaction emits `Success` in `LaunchCampaign/Facts/<staging|prod>`. A dry run emits `status=dry-run`, which never satisfies the heartbeat. Scheduler delivery acceptance alone does not prove the worker succeeded.
3. Compare pending database facts with PostHog in the selected project after ingestion delay. Check representative `campaign_signup`, `campaign_access_granted`, reward, eligibility, referral, and push events where records exist. Require their original day-truncated timestamps, `distinct_id=campaign`, selected `metrics_environment`, and existing closed properties. Do not add identifying test fields. PostHog capture acceptance alone is not proof that events arrived.
4. Let the ordinary per-stream limit recover the backlog across runs. A subsequent run with no new facts must send no batches and still emit live success. Do not use `--reset` for recovery. Accepted batches can repeat after a failed transaction; compare against the authoritative database when assessing totals.
5. Check `Duration` and Lambda `Duration` against the 300-second timeout using the actual backlog and network conditions. The regression fixture covers 48,000 historical facts over two normal capped runs and an empty run with SQLite and mocked HTTP. It does not measure RDS Proxy, SSM, network latency, cold starts, or production concurrency.
6. Inspect explicit task `Failure`, Lambda `Errors`/`AsyncEventsDropped`/`DestinationDeliveryFailures`, Scheduler `TargetErrorCount`/`InvocationDroppedCount`, and the separate delivery/execution queues. The `missing-success` alarm uses two hourly periods and exists when scheduling is enabled or `facts_absence_alarm_enabled=true` retains monitoring during a pause. Verify these alarm definitions and controlled failures in staging before relying on production detection.
7. Inspect `facts_alarm_actions`. The default is an empty list: CloudWatch detects failures, but no recipient is configured. For a configured SNS destination, confirm its subscriptions and perform an approved notification-delivery test. An ALARM state alone does not prove a person received a notification.

Fix missing configuration or permissions and rerun normal deployment to resume. The workflow leaves the schedule paused after any failure following provisioning, re-pausing it when the activation apply or its verification fails; it does not automatically undo code or migrations. After the first activation, normal deployments retain the missing-success alarm while forwarding is paused, including failures in builds, code updates, migrations or readiness. Initial provisioning has no absence alarm until activation. A pause lasting two hourly periods therefore remains detectable; notifications still require configured and verified alarm actions. Failure-queue messages are diagnostic records, not a separate replay algorithm. Preserve the queues while investigating and use ordinary scheduled runs to recover facts.
