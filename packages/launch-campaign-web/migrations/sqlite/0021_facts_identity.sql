-- Where each stream's exports without an event UUID end. Null: a cursor the forwarder has not
-- adopted yet, so everything up to it was sent without one. '': every export carried one.
-- `--reset` rewinds a stream to its floor, never past it (src/api/factsForward.ts).
alter table "posthog_facts_cursor" add column "floor_ts" text;

alter table "posthog_facts_cursor" add column "floor_id" text;

-- The key the forwarder derives event UUIDs from. One row, created by the first send.
create table "posthog_facts_key" ("id" integer not null primary key, "secret" text not null);
