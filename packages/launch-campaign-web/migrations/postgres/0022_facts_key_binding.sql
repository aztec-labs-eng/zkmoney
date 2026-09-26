-- Ties this database to the key its fact UUIDs are derived from. The key lives outside the database
-- (FACTS_UUID_KEY); key_check is a keyed hash that cannot recover it. The forwarder refuses a key
-- whose check differs, so facts already exported keep their UUIDs (src/api/factsForward.ts).
-- bound_from: 'new', or 'posthog_facts_key' when the key was verified against that table's copy,
-- which the forwarder then deleted.
create table "posthog_facts_binding" ("id" integer not null primary key check ("id" = 1), "key_check" text not null, "bound_from" text not null, "bound_at" text not null);
