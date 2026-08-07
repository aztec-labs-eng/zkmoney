# Metabase for zk.money usage metrics (ULT-591)

Metabase over the `zkmoney-api` Postgres, read through the `zkmoney_reporting` role — same first-party boundary as the Grafana edition (`../grafana/`), different audience: self-serve questions and scheduled dashboard subscriptions for the product/GTM weekly review.

A visual preview of the dashboard set as it renders in Metabase's UI is `preview.html`. Tile semantics, event names, and state machines are documented in `../posthog-dashboard-blueprint.html`.

## Layout

```
metabase/
  docker-compose.yml   # local Metabase (H2 app-db; use Postgres app-db in production)
  provision.mjs        # REST-API provisioning: collection + 19 questions + 3 dashboards
  preview.html         # mock of the Metabase UI rendering the full dashboard set
```

Metabase OSS has no file-based provisioning (serialization/export-import is a paid feature), so `provision.mjs` drives the REST API instead: it connects the reporting database, waits for schema sync, resolves field ids for the date field-filters, then creates the **zk.money Usage Metrics** collection with the three live-data dashboards — 1 Overview, 2 Onboarding, 3 Paylinks — wired to shared Date / Platform / App-version dashboard filters. Targets the v0.52 API.

## Run it

```sh
docker compose up                      # first run: create the admin user in the wizard
MB_HOST=http://localhost:3001 MB_USER=admin@zk.money MB_PASSWORD=... \
ZKMONEY_DB_HOST=... ZKMONEY_DB_PORT=5432 ZKMONEY_DB_NAME=zkmoney \
ZKMONEY_DB_USER=zkmoney_reporting ZKMONEY_DB_PASSWORD=... \
node provision.mjs                     # or MB_DATABASE_ID=n to reuse a connection
```

The script aborts if the collection already exists — archive it in Metabase to re-provision. As with Grafana, the reporting role needs `GRANT SELECT ON events` added (today it holds only the paylink views).

## After provisioning (manual, two minutes each)

- **Alerts** (bell icon on a question → "Get alerts"): *Poisoning monitor* — when above 0; *PXE boot success* — when below 98. Add *mined-as-original share* below 95 once `tx_terminal_state` ships.
- **Dashboard subscription** (dashboard → sharing → subscriptions): the weekly product/GTM review — e.g. Mondays 09:00 to `#zkmoney-metrics` and the review email list. This is the feature the Metabase choice is built around.

## Remaining dashboards

Dashboards 4–7 (Payments, Funding depth, Withdraw & Proving, Reliability & Retention) mostly await planned mobile events. Their queries live in `../grafana/sql/*.sql` and port to Metabase native questions mechanically:

- `$__timeFilter(created_at)` → a `{{created_at}}` field filter (date widget mapped to `events.created_at`).
- `platform LIKE '$platform'` → optional block `[[AND platform = {{platform}}]]`.
- `$__timeGroup(created_at,'1w')` → `date_trunc('week', created_at)`.

Add each as a native question in the collection, then drop it on the dashboard and map the shared filters.

## Conventions & caveats

- Event props are `payload` jsonb (`payload->>'duration_ms'`, cast explicitly).
- Funnels are session-scoped and presence-based (`bool_or` per step) — safe because each flow's UI cannot reach a later step without the earlier one in the same session. Display them with Metabase's native **Funnel** visualization.
- Paylink questions read the k-anonymous weekly views only; under-floor weeks are **absent, not zero** — gaps are suppression, not outages.
- Retention/MAU/TTFF need a stable anonymous install id; web `session_id` is per-tab (reads as 100% churn). Scope those questions to mobile until web carries one.
- Keep the reporting role's grants as the only access path — Metabase's own permissions are a second fence, not the fence.
