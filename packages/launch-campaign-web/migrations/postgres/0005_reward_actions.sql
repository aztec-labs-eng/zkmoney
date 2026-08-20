create table "reward_action_type" ("id" text not null primary key, "label" text not null, "points" integer not null);

insert into "reward_action_type" ("id", "label", "points") values
  ('share-tag-on-x', 'Share your tag on X', 200),
  ('follow-on-x', 'Follow us on X', 100),
  ('past-zkmoney-user', 'Past zk.money user', 500),
  ('aztec-token-sale-participant', 'Aztec token sale participant', 500),
  ('enable-push-notifications', 'Enable web push notifications', 50),
  ('add-email', 'Add email address', 50),
  ('invite-signup', 'Invite link sign up', 250);

create table "reward_action" ("id" text not null primary key, "user_id" text not null references "user" ("id") on delete cascade, "type_id" text not null references "reward_action_type" ("id"), "email" text, "invited_user_id" text references "user" ("id") on delete set null, "invited_user_handle" text, "created_at" timestamptz default CURRENT_TIMESTAMP not null);

create unique index "reward_action_dedupe_uq" on "reward_action" ("user_id", "type_id", coalesce("invited_user_id", ''));

create index "reward_action_user_id_idx" on "reward_action" ("user_id");
