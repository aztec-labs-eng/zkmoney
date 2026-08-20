alter table "push_subscription" add column "gone_at" date;

alter table "push_notification" add column "delivered_at" date;
alter table "push_notification" add column "clicked_at" date;
alter table "push_notification" add column "dismissed_at" date;
