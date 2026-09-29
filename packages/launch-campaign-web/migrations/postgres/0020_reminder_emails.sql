-- Reminder emails (ULT-1048): opt-in state on the user, the claimed stop signal, and a ledger of
-- sends, one row per (user, type, reservation deadline). A row is owed (sent_at null) until the
-- provider accepts the mail; lease_id names the one attempt in flight, and claimed_at is when a
-- send was last tried (null: never).
alter table "user" add column "reminder_opted_in_at" timestamptz;

alter table "user" add column "reminder_unsubscribed_at" timestamptz;

-- IANA zone captured at opt-in; null renders the expiry in UTC.
alter table "user" add column "reminder_timezone" text;

alter table "user" add column "reminder_unsubscribe_token" text;

create unique index "user_reminder_unsubscribe_token_idx" on "user" ("reminder_unsubscribe_token");

-- Stamped by POST /api/registration/claimed for the reserved handle and cleared when the user
-- reserves another; a claimed tag receives no expiry reminder.
alter table "user" add column "tag_claimed_at" timestamptz;

create table "reminder_email" ("id" text not null primary key, "user_id" text not null references "user" ("id") on delete cascade, "type" text not null, "expiry_at" timestamptz not null, "claimed_at" timestamptz, "lease_id" text, "sent_at" timestamptz);

create unique index "reminder_email_once_idx" on "reminder_email" ("user_id", "type", "expiry_at");
