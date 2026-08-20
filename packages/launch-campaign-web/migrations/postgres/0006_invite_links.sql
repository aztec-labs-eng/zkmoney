create table "invite_link" ("id" text not null primary key, "code" text not null unique, "user_id" text references "user" ("id") on delete cascade, "source_type" text not null, "og_image_key" text, "created_at" timestamptz default CURRENT_TIMESTAMP not null);

create index "invite_link_user_id_idx" on "invite_link" ("user_id");

create unique index "invite_link_user_source_uq" on "invite_link" ("user_id", "source_type") where "user_id" is not null;

create table "invite_link_visit" ("id" text not null primary key, "invite_link_id" text not null references "invite_link" ("id") on delete cascade, "ip" text, "user_agent" text, "referer" text, "accept_language" text, "country" text, "city" text, "visited_at" timestamptz default CURRENT_TIMESTAMP not null);

create index "invite_link_visit_link_idx" on "invite_link_visit" ("invite_link_id");

create table "invite_referral" ("id" text not null primary key, "invite_link_id" text not null references "invite_link" ("id"), "inviter_user_id" text references "user" ("id") on delete set null, "invited_user_id" text not null unique references "user" ("id") on delete cascade, "created_at" timestamptz default CURRENT_TIMESTAMP not null);

alter table "user" add column "referred_by_invite_code" text;
