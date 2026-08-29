alter table "user" add column "access_granted_lane" text;

create table "posthog_facts_cursor" ("stream" text not null primary key, "last_ts" text not null, "last_id" text not null default '');
