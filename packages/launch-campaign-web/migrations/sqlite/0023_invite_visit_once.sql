alter table "invite_link_visit" add column "visit_key" text;

create unique index "invite_link_visit_once_uq" on "invite_link_visit" ("invite_link_id", "visit_key");
