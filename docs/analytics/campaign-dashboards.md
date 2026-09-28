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
| Total signups         | Campaign signups, running total                         | on pace for **~20,000** by campaign end | cumulative pace under the **7,804 floor** for 3 consecutive days |
| Signups/day by source | Daily campaign signups by source                        | any channel trending up week-over-week  | every channel flat or falling for 7 days                         |
| Reserve conversion    | `campaign_reserve_started` → `campaign_reserved`        | ≥ 70%                                   | < 50% (check Reserve failures and abandoned reservations)        |
| Granted → launch      | Not measured: pings carry no id, so no panel follows a grant to a later launch; Queue views, grant views and launch clicks shows same-day counts | ≥ 50% within 7 days of grant            | < 30% (grants not converting to wallet entries)                  |

## Dashboards

Same conventions as dashboards.md: Trends/Funnel insights over the named events unless a HogQL note
says otherwise. HogQL panels follow the dashboard date and property filters.

### 6. Campaign — waitlist funnel (client pings)

| Panel                    | Insight                                                                                                                                                           | Events                                                                                               |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Waitlist funnel          | HogQL — daily counts of landing → first name check → reserve → reserved, with `reserved_per_start`: a same-day ratio that can exceed 100%                         | `campaign_landing_view` → `campaign_name_checked` → `campaign_reserve_started` → `campaign_reserved` |
| Landing views by channel | Trends, breakdown `source`, split by `page` (landing vs invite) — acquisition mix at the top of the funnel                                                        | `campaign_landing_view`                                                                              |
| Reserve failures         | Trends, breakdown `code` (`taken \| blocked \| passkey_cancelled \| retry`) — which wall reserve hits                                                             | `campaign_reserve_failed`                                                                            |
| Name-check verdicts      | Trends, breakdown `status` — how often the first pick is already taken/blocked                                                                                    | `campaign_name_checked`                                                                              |
| Reservations by fee-waiver status | Trends, breakdown `fee_waived` — whether the reservation's terms waive the fee, recorded before any payment, so `false` does not mean the user paid        | `campaign_reserved`                                                                                  |
| Queue views, grant views and launch clicks | HogQL — daily counts, with `launches_per_grant_view`: a same-day ratio that does not follow a grant to a later launch and can exceed 100%; for wallet entries, compare with the wallet's `wallet_entered (entry=campaign)` Wallet entries by source panel (ULT-777; consenting signups only) for the cross-app read | `campaign_queue_viewed` → `campaign_granted_seen` → `campaign_launch_app_clicked`                    |
| Earned entries seen      | Trends over both — how often a visit reaches the past-user verified screen or the three-friends Tag Claimed screen; each fires once per page load                 | `campaign_verified_seen`, `campaign_tag_claimed_seen`                                                |

### 7. Campaign — queue mechanics (forwarded facts)

| Panel                      | Insight                                                                                                                                                                                                                                 | Events                                                                        |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Daily campaign signups by source | Trends, breakdown `source` — daily counts; the targets are running totals                                                                                                                                                         | `campaign_signup`                                                             |
| Campaign signups, running total | Trends, cumulative from the first signup, to compare with the 7,804 floor and the ~20k target; a dashboard date filter restarts the total at its first day                                                                          | `campaign_signup`                                                             |
| Signups by referral status | Trends, breakdown `referred` — invite-attributed vs organic signup counts                                                                                                                                                               | `campaign_signup`                                                             |
| Invite visits and signups by day | HogQL — `campaign_invite_visited` and `campaign_invite_converted` per day, with `signups_per_visit`; each event is dated to its own day, so this is not the conversion of a group of visitors and can exceed 100%            | `campaign_invite_visited`, `campaign_invite_converted`                        |
| Referred signup ratio, weekly | HogQL — `campaign_invite_converted / campaign_signup` per week: the share of signups that came from an invite. Not a K-factor: it does not count the new signups each signup brings in                                             | `campaign_invite_converted`, `campaign_signup`                                |
| Referral credit            | HogQL — `campaign_invite_reserved` vs `campaign_invite_converted` per day: invited signups that went on to reserve a tag, which is what credits the inviter; reserve dates lag signup dates, so compare cumulatively                    | `campaign_invite_converted`, `campaign_invite_reserved`                       |
| Admits by lane             | Trends, breakdown `lane` (`grant \| queue \| deposit`) — operator batches vs queue-front promotions vs paid entries; rows granted before lane stamping (or by the wallet's deposit path, which writes nothing back yet) carry no `lane` | `campaign_access_granted`                                                     |
| Verification split         | Trends, breakdown `category` (`past-zk-user \| aztec-sale`), split by `awarded` — "both" needs the per-user Postgres query below                                                                                                        | `campaign_eligibility_claimed`                                                |
| Reward mix                 | Trends, breakdown `type` — **label `share-tag-on-x` "client-asserted (soft)"** in the panel description: it stays self-reported until real share verification lands (ULT-453 scope)                                                     | `campaign_reward_awarded`                                                     |
| Push deliveries and clicks by day | HogQL — deliveries and clicks per day, each dated to its own event, with `clicks_per_delivery`: not a per-broadcast CTR, and it can exceed 100%; delivered counts are self-reported by service workers, so a missing delivery means unknown, not failed                                               | `campaign_push_delivered`, `campaign_push_clicked`                            |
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

Referred signup ratio over exact attribution:

```sql
select date_trunc('week', u."created_at") as week,
  count(*) filter (where u."referred_by_invite_code" is not null)::float / count(*) as referred_signup_ratio
from "user" u group by 1 order by 1;
```

## Operating the forwarder

- **Local / bastion:** `pnpm facts:forward [-- --dry | --reset | --limit N]` reads `DATABASE_URL`, the selected environment’s capture token, and `POSTHOG_HOST` from `.env`. `--dry` reports per-stream counts without sending or advancing cursors; `--reset` drops every cursor and replays facts from the selected environment’s database.
- **Deployed:** `pnpm facts:forward:aws <dev|staging|prod> -- [flags]` invokes the campaign API Lambda inside the VPC beside RDS. Schedule it with an EventBridge rule invoking `{"lcwTask":"lcw.facts-forward","argv":[]}` hourly; an absent capture token for the selected environment in the campaign secret disables forwarding, which is the dev default.
- **Idempotency:** each stream advances a `(last_ts, last_id)` cursor in `posthog_facts_cursor` only
  after PostHog accepts its batch; re-runs forward nothing new, a crash between send and advance
  re-sends at most one batch, and reward-dedupe semantics survive because the forwarder reads
  `reward_action` rows, never re-derives them.
