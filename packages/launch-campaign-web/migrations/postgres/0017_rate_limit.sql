-- Per-IP request counters shared by every Lambda container, so N of them enforce one budget.
-- Mirrors account-service's rate_limit_counters: keys are stored only as a keyed hash, and rows
-- are short-lived, each holding one fixed window until a sweep reclaims it.
create table "rate_limit_counters" (
  "namespace" text not null,
  "key_hash" text not null,
  "hits" integer not null,
  "expires_at" text not null,
  primary key ("namespace", "key_hash")
);

create index "rate_limit_counters_expires_idx" on "rate_limit_counters" ("expires_at");
