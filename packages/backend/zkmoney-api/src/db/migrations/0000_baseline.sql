CREATE TABLE "error_reports" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "error_reports_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"title" text NOT NULL,
	"message" text NOT NULL,
	"detail" text,
	"context" text,
	"session_id" text,
	"platform" text,
	"app_version" text,
	"user_agent" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "events" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"event" text NOT NULL,
	"session_id" text,
	"platform" text,
	"app_version" text,
	"user_agent" text,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "paylink_events" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "paylink_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"paylink_pid" text NOT NULL,
	"stage" text NOT NULL,
	"flavor" text NOT NULL,
	"amount_bucket" text NOT NULL,
	"app_version" text,
	"pepper_version" smallint DEFAULT 1 NOT NULL,
	"ts_hour" timestamp with time zone NOT NULL,
	CONSTRAINT "paylink_events_stage_check" CHECK ("paylink_events"."stage" IN ('created', 'claimed', 'refunded')),
	CONSTRAINT "paylink_events_flavor_check" CHECK ("paylink_events"."flavor" IN ('direct', 'email', 'zk')),
	CONSTRAINT "paylink_events_amount_bucket_check" CHECK ("paylink_events"."amount_bucket" IN ('<5', '<10', '<50', '<100', '<500', '<1k', '>=1k'))
);
--> statement-breakpoint
CREATE INDEX "error_reports_created_at_idx" ON "error_reports" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "events_event_created_at_idx" ON "events" USING btree ("event","created_at");--> statement-breakpoint
CREATE INDEX "events_session_id_idx" ON "events" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX "paylink_events_stage_ts_hour_idx" ON "paylink_events" USING btree ("stage","ts_hour");--> statement-breakpoint
CREATE VIEW "public"."paylink_conflicts_weekly" AS (
  SELECT
    date_trunc('week', min_ts) AS week,
    count(*) AS conflicting_pid_stages
  FROM (
    SELECT paylink_pid, stage, min(ts_hour) AS min_ts
    FROM paylink_events
    GROUP BY paylink_pid, stage
    HAVING count(DISTINCT amount_bucket) > 1
  ) conflicts
  GROUP BY 1);--> statement-breakpoint
CREATE VIEW "public"."paylink_events_deduped" AS (
  SELECT DISTINCT ON (paylink_pid, stage)
    paylink_pid,
    stage,
    amount_bucket,
    ts_hour
  FROM paylink_events
  ORDER BY paylink_pid, stage, ts_hour, amount_bucket);--> statement-breakpoint
CREATE VIEW "public"."paylink_expired_weekly" AS (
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
  HAVING count(DISTINCT c.paylink_pid) >= 5);--> statement-breakpoint
CREATE VIEW "public"."paylink_funnel_weekly" AS (
  SELECT
    date_trunc('week', ts_hour) AS week,
    stage,
    amount_bucket,
    count(DISTINCT paylink_pid) AS paylinks
  FROM paylink_events_deduped
  GROUP BY 1, 2, 3
  HAVING count(DISTINCT paylink_pid) >= 5);--> statement-breakpoint
CREATE VIEW "public"."paylink_orphan_claims_weekly" AS (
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
  HAVING count(DISTINCT cl.paylink_pid) >= 5);--> statement-breakpoint
CREATE VIEW "public"."paylink_time_to_claim_weekly" AS (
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
  HAVING count(DISTINCT paylink_pid) >= 5);