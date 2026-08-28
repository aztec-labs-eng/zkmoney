create table "walletAddress" ("id" text not null primary key, "user_id" text not null references "user" ("id") on delete cascade, "address" text not null, "chain_id" integer not null, "is_primary" boolean not null, "created_at" timestamptz not null);

create index "walletAddress_user_id_idx" on "walletAddress" ("user_id");
