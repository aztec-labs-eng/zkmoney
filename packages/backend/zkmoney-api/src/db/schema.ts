/**
 * Drizzle schema for the analytics store. `drizzle-kit generate` diffs this to produce the
 * migrations in ./migrations, so a schema change with no migration file fails CI.
 *
 * The reporting views carry their SQL verbatim rather than being rebuilt in the query builder:
 * their k-anonymity floors (`count(DISTINCT paylink_pid) >= 5`) and the earliest-row `DISTINCT ON`
 * dedup are the privacy design, and a builder rewrite is free to change what is being counted
 * while still returning plausible numbers.
 */
import { sql } from "drizzle-orm"
import {
  bigint,
  check,
  index,
  jsonb,
  pgTable,
  pgView,
  smallint,
  text,
  timestamp,
} from "drizzle-orm/pg-core"

/** Append-only. No IP/country columns by design: IP is used transiently for rate limiting only. */
export const events = pgTable(
  "events",
  {
    id: bigint("id", { mode: "bigint" }).generatedAlwaysAsIdentity().primaryKey(),
    event: text("event").notNull(),
    sessionId: text("session_id"),
    platform: text("platform"),
    appVersion: text("app_version"),
    userAgent: text("user_agent"),
    payload: jsonb("payload").notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("events_event_created_at_idx").on(t.event, t.createdAt),
    index("events_session_id_idx").on(t.sessionId),
  ],
)

/**
 * User-submitted error reports. message/detail are free text and may embed tags or addresses —
 * a debugging aid for user testing, so purge rows older than ~90 days.
 */
export const errorReports = pgTable(
  "error_reports",
  {
    id: bigint("id", { mode: "bigint" }).generatedAlwaysAsIdentity().primaryKey(),
    title: text("title").notNull(),
    message: text("message").notNull(),
    detail: text("detail"),
    context: text("context"),
    sessionId: text("session_id"),
    platform: text("platform"),
    appVersion: text("app_version"),
    userAgent: text("user_agent"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("error_reports_created_at_idx").on(t.createdAt)],
)

/**
 * Append-only, deliberately with no unique constraint. Coarsening is schema-enforced: only the
 * peppered pid, closed enums, a bucketed amount and an hour-truncated timestamp land here. The
 * CHECKs mirror the route's zod enums so the closed sets hold even for a writer that bypasses it.
 */
export const paylinkEvents = pgTable(
  "paylink_events",
  {
    id: bigint("id", { mode: "bigint" }).generatedAlwaysAsIdentity().primaryKey(),
    paylinkPid: text("paylink_pid").notNull(),
    stage: text("stage").notNull(),
    flavor: text("flavor").notNull(),
    amountBucket: text("amount_bucket").notNull(),
    appVersion: text("app_version"),
    pepperVersion: smallint("pepper_version").notNull().default(1),
    tsHour: timestamp("ts_hour", { withTimezone: true }).notNull(),
  },
  (t) => [
    index("paylink_events_stage_ts_hour_idx").on(t.stage, t.tsHour),
    check("paylink_events_stage_check", sql`${t.stage} IN ('created', 'claimed', 'refunded')`),
    check("paylink_events_flavor_check", sql`${t.flavor} IN ('direct', 'email', 'zk')`),
    check(
      "paylink_events_amount_bucket_check",
      sql`${t.amountBucket} IN ('<5', '<10', '<50', '<100', '<500', '<1k', '>=1k')`,
    ),
  ],
)

// ── Reporting views ────────────────────────────────────────────────────────────────────────────
// The zkmoney_reporting role reads the weekly views only, never the table or the deduped base.
// Views run with their owner's privileges, so that role needs no table access. The grant itself
// stays in a custom migration — it is conditional PL/pgSQL, not schema.

/**
 * Duplicates collapse to the earliest row per (pid, stage). DISTINCT ON keeps ts_hour and
 * amount_bucket from that SAME row — independent min()s would mix columns across rows, and
 * min(amount_bucket) on TEXT sorts lexicographically ('<10' < '<5'), not by value.
 */
export const paylinkEventsDeduped = pgView("paylink_events_deduped", {
    paylinkPid: text("paylink_pid"),
    stage: text("stage"),
    amountBucket: text("amount_bucket"),
    tsHour: timestamp("ts_hour", { withTimezone: true }),
  }).as(
  sql`
  SELECT DISTINCT ON (paylink_pid, stage)
    paylink_pid,
    stage,
    amount_bucket,
    ts_hour
  FROM paylink_events
  ORDER BY paylink_pid, stage, ts_hour, amount_bucket`,
)

export const paylinkFunnelWeekly = pgView("paylink_funnel_weekly", {
    week: timestamp("week", { withTimezone: true }),
    stage: text("stage"),
    amountBucket: text("amount_bucket"),
    paylinks: bigint("paylinks", { mode: "bigint" }),
  }).as(
  sql`
  SELECT
    date_trunc('week', ts_hour) AS week,
    stage,
    amount_bucket,
    count(DISTINCT paylink_pid) AS paylinks
  FROM paylink_events_deduped
  GROUP BY 1, 2, 3
  HAVING count(DISTINCT paylink_pid) >= 5`,
)

/**
 * ts_hour is hour-truncated, so deltas have ±1h resolution: a sub-hour claim crossing an hour
 * boundary lands in 1-24h by design. Negative deltas surface as 'out_of_order'.
 */
export const paylinkTimeToClaimWeekly = pgView("paylink_time_to_claim_weekly", {
    week: timestamp("week", { withTimezone: true }),
    bucket: text("bucket"),
    paylinks: bigint("paylinks", { mode: "bigint" }),
  }).as(
  sql`
  WITH pairs AS (
    SELECT
      cl.paylink_pid,
      date_trunc('week', cl.ts_hour) AS week,
      extract(epoch FROM (cl.ts_hour - c.ts_hour)) / 3600 AS delta_hours
    FROM paylink_events_deduped c
    JOIN paylink_events_deduped cl
      ON cl.paylink_pid = c.paylink_pid AND cl.stage = 'claimed'
    WHERE c.stage = 'created'
  )
  SELECT
    week,
    CASE
      WHEN delta_hours < 0 THEN 'out_of_order'
      WHEN delta_hours = 0 THEN 'same_hour'
      WHEN delta_hours <= 24 THEN '1-24h'
      WHEN delta_hours <= 72 THEN '1-3d'
      WHEN delta_hours <= 168 THEN '3-7d'
      ELSE '>7d'
    END AS bucket,
    count(DISTINCT paylink_pid) AS paylinks
  FROM pairs
  GROUP BY 1, 2
  HAVING count(DISTINCT paylink_pid) >= 5`,
)

/** 30 days mirrors CLAIM_WINDOW_SECONDS in packages/web-wallet/src/features/paylink/sponsoredPaylink.ts. */
export const paylinkExpiredWeekly = pgView("paylink_expired_weekly", {
    week: timestamp("week", { withTimezone: true }),
    amountBucket: text("amount_bucket"),
    paylinks: bigint("paylinks", { mode: "bigint" }),
  }).as(
  sql`
  SELECT
    date_trunc('week', c.ts_hour) AS week,
    c.amount_bucket,
    count(DISTINCT c.paylink_pid) AS paylinks
  FROM paylink_events_deduped c
  WHERE c.stage = 'created'
    AND c.ts_hour < now() - interval '30 days'
    AND NOT EXISTS (
      SELECT 1 FROM paylink_events_deduped s
      WHERE s.paylink_pid = c.paylink_pid AND s.stage IN ('claimed', 'refunded')
    )
  GROUP BY 1, 2
  HAVING count(DISTINCT c.paylink_pid) >= 5`,
)

/**
 * Pids where one stage carries contradictory amount buckets. Deliberately no k-anonymity floor:
 * it counts contradictions, not user behaviour, and suppressing small counts would hide exactly
 * the signal it exists for.
 */
export const paylinkConflictsWeekly = pgView("paylink_conflicts_weekly", {
    week: timestamp("week", { withTimezone: true }),
    conflictingPidStages: bigint("conflicting_pid_stages", { mode: "bigint" }),
  }).as(
  sql`
  SELECT
    date_trunc('week', min_ts) AS week,
    count(*) AS conflicting_pid_stages
  FROM (
    SELECT paylink_pid, stage, min(ts_hour) AS min_ts
    FROM paylink_events
    GROUP BY paylink_pid, stage
    HAVING count(DISTINCT amount_bucket) > 1
  ) conflicts
  GROUP BY 1`,
)

/** Claims with no created sibling: the creator declined consent. Makes one-sided consent measurable. */
export const paylinkOrphanClaimsWeekly = pgView("paylink_orphan_claims_weekly", {
    week: timestamp("week", { withTimezone: true }),
    paylinks: bigint("paylinks", { mode: "bigint" }),
  }).as(
  sql`
  SELECT
    date_trunc('week', cl.ts_hour) AS week,
    count(DISTINCT cl.paylink_pid) AS paylinks
  FROM paylink_events_deduped cl
  WHERE cl.stage = 'claimed'
    AND NOT EXISTS (
      SELECT 1 FROM paylink_events_deduped c
      WHERE c.paylink_pid = cl.paylink_pid AND c.stage = 'created'
    )
  GROUP BY 1
  HAVING count(DISTINCT cl.paylink_pid) >= 5`,
)
