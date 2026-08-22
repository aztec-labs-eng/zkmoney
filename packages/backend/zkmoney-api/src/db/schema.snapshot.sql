SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;
SET default_tablespace = '';
SET default_table_access_method = heap;
CREATE TABLE public.error_reports (
    id bigint NOT NULL,
    title text NOT NULL,
    message text NOT NULL,
    detail text,
    context text,
    session_id text,
    platform text,
    app_version text,
    user_agent text,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);
ALTER TABLE public.error_reports ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.error_reports_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);
CREATE TABLE public.events (
    id bigint NOT NULL,
    event text NOT NULL,
    session_id text,
    platform text,
    app_version text,
    user_agent text,
    payload jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);
ALTER TABLE public.events ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.events_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);
CREATE TABLE public.paylink_events (
    id bigint NOT NULL,
    paylink_pid text NOT NULL,
    stage text NOT NULL,
    flavor text NOT NULL,
    amount_bucket text NOT NULL,
    app_version text,
    pepper_version smallint DEFAULT 1 NOT NULL,
    ts_hour timestamp with time zone NOT NULL,
    CONSTRAINT paylink_events_amount_bucket_check CHECK ((amount_bucket = ANY (ARRAY['<5'::text, '<10'::text, '<50'::text, '<100'::text, '<500'::text, '<1k'::text, '>=1k'::text]))),
    CONSTRAINT paylink_events_flavor_check CHECK ((flavor = ANY (ARRAY['direct'::text, 'email'::text, 'zk'::text]))),
    CONSTRAINT paylink_events_stage_check CHECK ((stage = ANY (ARRAY['created'::text, 'claimed'::text, 'refunded'::text])))
);
CREATE VIEW public.paylink_conflicts_weekly AS
 SELECT date_trunc('week'::text, min_ts) AS week,
    count(*) AS conflicting_pid_stages
   FROM ( SELECT paylink_events.paylink_pid,
            paylink_events.stage,
            min(paylink_events.ts_hour) AS min_ts
           FROM public.paylink_events
          GROUP BY paylink_events.paylink_pid, paylink_events.stage
         HAVING (count(DISTINCT paylink_events.amount_bucket) > 1)) conflicts
  GROUP BY (date_trunc('week'::text, min_ts));
CREATE VIEW public.paylink_events_deduped AS
 SELECT DISTINCT ON (paylink_pid, stage) paylink_pid,
    stage,
    amount_bucket,
    ts_hour
   FROM public.paylink_events
  ORDER BY paylink_pid, stage, ts_hour, amount_bucket;
ALTER TABLE public.paylink_events ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.paylink_events_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);
CREATE VIEW public.paylink_expired_weekly AS
 SELECT date_trunc('week'::text, ts_hour) AS week,
    amount_bucket,
    count(DISTINCT paylink_pid) AS paylinks
   FROM public.paylink_events_deduped c
  WHERE ((stage = 'created'::text) AND (ts_hour < (now() - '30 days'::interval)) AND (NOT (EXISTS ( SELECT 1
           FROM public.paylink_events_deduped s
          WHERE ((s.paylink_pid = c.paylink_pid) AND (s.stage = ANY (ARRAY['claimed'::text, 'refunded'::text])))))))
  GROUP BY (date_trunc('week'::text, ts_hour)), amount_bucket
 HAVING (count(DISTINCT paylink_pid) >= 5);
CREATE VIEW public.paylink_funnel_weekly AS
 SELECT date_trunc('week'::text, ts_hour) AS week,
    stage,
    amount_bucket,
    count(DISTINCT paylink_pid) AS paylinks
   FROM public.paylink_events_deduped
  GROUP BY (date_trunc('week'::text, ts_hour)), stage, amount_bucket
 HAVING (count(DISTINCT paylink_pid) >= 5);
CREATE VIEW public.paylink_orphan_claims_weekly AS
 SELECT date_trunc('week'::text, ts_hour) AS week,
    count(DISTINCT paylink_pid) AS paylinks
   FROM public.paylink_events_deduped cl
  WHERE ((stage = 'claimed'::text) AND (NOT (EXISTS ( SELECT 1
           FROM public.paylink_events_deduped c
          WHERE ((c.paylink_pid = cl.paylink_pid) AND (c.stage = 'created'::text))))))
  GROUP BY (date_trunc('week'::text, ts_hour))
 HAVING (count(DISTINCT paylink_pid) >= 5);
CREATE VIEW public.paylink_time_to_claim_weekly AS
 WITH pairs AS (
         SELECT cl.paylink_pid,
            date_trunc('week'::text, cl.ts_hour) AS week,
            (EXTRACT(epoch FROM (cl.ts_hour - c.ts_hour)) / (3600)::numeric) AS delta_hours
           FROM (public.paylink_events_deduped c
             JOIN public.paylink_events_deduped cl ON (((cl.paylink_pid = c.paylink_pid) AND (cl.stage = 'claimed'::text))))
          WHERE (c.stage = 'created'::text)
        )
 SELECT week,
        CASE
            WHEN (delta_hours < (0)::numeric) THEN 'out_of_order'::text
            WHEN (delta_hours = (0)::numeric) THEN 'same_hour'::text
            WHEN (delta_hours <= (24)::numeric) THEN '1-24h'::text
            WHEN (delta_hours <= (72)::numeric) THEN '1-3d'::text
            WHEN (delta_hours <= (168)::numeric) THEN '3-7d'::text
            ELSE '>7d'::text
        END AS bucket,
    count(DISTINCT paylink_pid) AS paylinks
   FROM pairs
  GROUP BY week,
        CASE
            WHEN (delta_hours < (0)::numeric) THEN 'out_of_order'::text
            WHEN (delta_hours = (0)::numeric) THEN 'same_hour'::text
            WHEN (delta_hours <= (24)::numeric) THEN '1-24h'::text
            WHEN (delta_hours <= (72)::numeric) THEN '1-3d'::text
            WHEN (delta_hours <= (168)::numeric) THEN '3-7d'::text
            ELSE '>7d'::text
        END
 HAVING (count(DISTINCT paylink_pid) >= 5);
CREATE TABLE public.schema_migrations (
    name text NOT NULL,
    applied_at timestamp with time zone DEFAULT now() NOT NULL
);
ALTER TABLE ONLY public.error_reports
    ADD CONSTRAINT error_reports_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.events
    ADD CONSTRAINT events_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.paylink_events
    ADD CONSTRAINT paylink_events_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.schema_migrations
    ADD CONSTRAINT schema_migrations_pkey PRIMARY KEY (name);
CREATE INDEX error_reports_created_at_idx ON public.error_reports USING btree (created_at);
CREATE INDEX events_event_created_at_idx ON public.events USING btree (event, created_at);
CREATE INDEX events_session_id_idx ON public.events USING btree (session_id);
CREATE INDEX paylink_events_stage_ts_hour_idx ON public.paylink_events USING btree (stage, ts_hour);
