-- Where each stream's exports without an event UUID end. Null: a cursor the forwarder has not
-- adopted yet, so everything up to it was sent without one. '': every export carried one.
-- `--reset` rewinds a stream to its floor, never past it (src/api/factsForward.ts).
alter table "posthog_facts_cursor" add column "floor_ts" text;

alter table "posthog_facts_cursor" add column "floor_id" text;

-- Binds the database to its SSM key without storing the key itself.
create table "posthog_facts_binding" ("id" integer not null primary key check ("id" = 1), "key_check" text not null, "bound_at" text not null);
