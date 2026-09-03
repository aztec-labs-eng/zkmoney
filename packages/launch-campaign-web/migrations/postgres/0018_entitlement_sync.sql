-- Which entitlement we have already pushed to account-service, so the sync is a cheap read once
-- it has landed rather than a repeated write on every poll. Null means nothing pushed yet.
alter table "user" add column "entitlement_camp" text;
