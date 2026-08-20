alter table "push_subscription" add column "gone_at" timestamptz;

alter table "push_notification" add column "delivered_at" timestamptz;
alter table "push_notification" add column "clicked_at" timestamptz;
alter table "push_notification" add column "dismissed_at" timestamptz;
