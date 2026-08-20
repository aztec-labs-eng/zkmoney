create table "eligibility_claim" ("id" text not null primary key, "user_id" text not null references "user" ("id") on delete cascade, "category" integer not null, "nullifier" text not null, "merkle_root" text not null, "proof" text not null, "created_at" timestamptz default CURRENT_TIMESTAMP not null);

create unique index "eligibility_claim_category_nullifier_uq" on "eligibility_claim" ("category", "nullifier");

create index "eligibility_claim_user_id_idx" on "eligibility_claim" ("user_id");
