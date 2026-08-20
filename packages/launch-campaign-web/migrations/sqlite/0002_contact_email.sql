alter table "user" rename column "email" to "sign_in_identifier";

alter table "user" add column "email" text;
