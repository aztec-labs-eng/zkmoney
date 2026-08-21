create table "user" ("id" text not null primary key, "name" text not null, "email" text not null unique, "email_verified" boolean not null, "image" text, "created_at" timestamptz default CURRENT_TIMESTAMP not null, "updated_at" timestamptz default CURRENT_TIMESTAMP not null, "handle" text, "x_verified" boolean, "x_verified_type" text, "x_identity_verified" boolean, "x_parody" boolean, "x_subscription_type" text, "x_protected" boolean, "x_created_at" timestamptz, "x_description" text, "x_location" text, "x_url" text, "x_banner_url" text, "x_followers_count" integer, "x_following_count" integer, "x_post_count" integer, "x_listed_count" integer, "x_verified_followers_count" integer);

create table "session" ("id" text not null primary key, "expires_at" timestamptz not null, "token" text not null unique, "created_at" timestamptz default CURRENT_TIMESTAMP not null, "updated_at" timestamptz not null, "ip_address" text, "user_agent" text, "user_id" text not null references "user" ("id") on delete cascade);

create table "account" ("id" text not null primary key, "account_id" text not null, "provider_id" text not null, "user_id" text not null references "user" ("id") on delete cascade, "access_token" text, "refresh_token" text, "id_token" text, "access_token_expires_at" timestamptz, "refresh_token_expires_at" timestamptz, "scope" text, "password" text, "created_at" timestamptz default CURRENT_TIMESTAMP not null, "updated_at" timestamptz not null);

create table "verification" ("id" text not null primary key, "identifier" text not null, "value" text not null, "expires_at" timestamptz not null, "created_at" timestamptz default CURRENT_TIMESTAMP not null, "updated_at" timestamptz default CURRENT_TIMESTAMP not null);

create index "session_user_id_idx" on "session" ("user_id");

create index "account_user_id_idx" on "account" ("user_id");

create index "verification_identifier_idx" on "verification" ("identifier");