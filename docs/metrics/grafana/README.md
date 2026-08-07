# Grafana for zk.money usage metrics (ULT-591)

Grafana provisioning over the `zkmoney-api` Postgres, read through the `zkmoney_reporting` role — the same role-gated path the privacy design already sanctions (SELECT on `events` and the k-anonymous paylink weekly views; never the paylink base table). Nothing leaves the first-party boundary.

A visual preview of the full dashboard set (including panels that await mobile events) is `preview.html` in this directory. Event names, state machines, and per-tile recipes are documented in `../posthog-dashboard-blueprint.html` — the tiles map 1:1; only the recipe footers become SQL panels here.

## Layout

```
grafana/
  docker-compose.yml                      # local Grafana 11 against any Postgres with the schema
  provisioning/
    datasources/zkmoney.yml               # postgres datasource, uid zkmoney-pg, env-configured
    dashboards/zkmoney.yml                # file provider → folder "zk.money Usage Metrics"
  dashboards/
    zkm-overview.json                     # 1 · Overview — stats + WAU/activation (live events)
    zkm-onboarding.json                   # 2 · Onboarding — funnel, oxide stages, failures (live)
    zkm-paylinks.json                     # 3 · Paylinks — weekly views, TTC, ops monitors (live)
  sql/
    deposits.sql                          # SIPA funnel, resolve timing, channels, TTFF
    send.sql                              # send funnel, e2e timing, outcomes, requests
    withdraw_proving.sql                  # withdraw funnel, L1 wait, tx_timing phases
    reliability_retention.sql             # failure pareto, boot success, cohort retention
```

The three provisioned dashboards use only events that exist today (branch `next` + the paylink views). The `sql/` files hold the panel queries for the remaining dashboards — several depend on planned mobile events (marked PLANNED inline) and can be pasted into new panels as those land.

## Run it

```sh
ZKMONEY_DB_HOST=localhost:5432 \
ZKMONEY_DB_NAME=zkmoney \
ZKMONEY_DB_USER=zkmoney_reporting \
ZKMONEY_DB_PASSWORD=... \
docker compose up
```

Then http://localhost:3000 → folder **zk.money Usage Metrics**. Against staging RDS, point the env vars at the tier's DB with the reporting role (the role is created master-side by `rds-bootstrap.sh`; it needs an added `GRANT SELECT ON events` for the funnel panels — today it holds the paylink views only).

## Alert rules to create (Grafana Alerting → New rule, datasource zkmoney-pg)

| Alert | Query | Condition |
|---|---|---|
| Paylink poisoning | `SELECT COALESCE(sum(conflicting_pid_stages),0) FROM paylink_conflicts_weekly WHERE week > now() - interval '14 days'` | `> 0` |
| PXE boot success | boot-success query in `sql/reliability_retention.sql` over last 24h | `< 98` |
| Send terminal health | mined-as-original share from `sql/send.sql` (needs `tx_terminal_state`) | `< 95` |

## Conventions the queries rely on

- Event props live in the `payload` jsonb column (`payload->>'duration_ms'` etc.); casts are explicit.
- Funnels are session-scoped and presence-based (`bool_or` per step) — safe because each flow's UI cannot reach a later step without the earlier one in the same session.
- Template variables `$platform` / `$app_version` use `LIKE` with `allValue: "%"` so "All" needs no special-casing.
- Paylink panels read the weekly views only: k=5 suppression is enforced in the view, so under-floor weeks are **absent, not zero** — don't interpret gaps as outages.
- Retention/MAU/TTFF need a stable anonymous install id; web `session_id` is per-tab (reads as 100% churn). Scope those panels to mobile until web carries one. Swap `session_id` for `payload->>'install_id'` in `sql/` where commented.
- Step labels are prefixed `1 …`/`2 …` so bar-gauge ordering is stable without a sort column.
