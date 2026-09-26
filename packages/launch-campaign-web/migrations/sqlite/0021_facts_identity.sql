-- Where each stream's exports without an event UUID end. Null: a cursor the forwarder has not
-- adopted yet, so everything up to it was sent without one. '': every export carried one.
-- `--reset` rewinds a stream to its floor, never past it (src/api/factsForward.ts).
alter table "posthog_facts_cursor" add column "floor_ts" text;

alter table "posthog_facts_cursor" add column "floor_id" text;

-- Where forwarders before 0022 kept the UUID key. The forwarder now takes the key from outside the
-- database, checks it against a row left here, and deletes the row (0022_facts_key_binding.sql).
create table "posthog_facts_key" ("id" integer not null primary key, "secret" text not null);
