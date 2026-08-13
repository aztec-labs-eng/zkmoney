create table "push_subscription" ("id" text not null primary key, "user_id" text not null references "user" ("id") on delete cascade, "endpoint" text not null unique, "p256dh" text not null, "auth" text not null, "expiration_time" bigint, "user_agent" text, "created_at" timestamptz default CURRENT_TIMESTAMP not null, "updated_at" timestamptz default CURRENT_TIMESTAMP not null);

create index "push_subscription_user_id_idx" on "push_subscription" ("user_id");

create table "push_notification" ("id" text not null primary key, "user_id" text not null references "user" ("id") on delete cascade, "subscription_id" text references "push_subscription" ("id") on delete set null, "title" text not null, "body" text, "url" text, "status" text not null, "error" text, "sqs_message_id" text, "created_at" timestamptz default CURRENT_TIMESTAMP not null, "sent_at" timestamptz);

create index "push_notification_user_id_idx" on "push_notification" ("user_id");

create index "push_notification_status_idx" on "push_notification" ("status");
