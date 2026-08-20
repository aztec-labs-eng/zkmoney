alter table "user" add column "points" integer not null default 0;

update "user" set "points" = coalesce((
  select sum(rat."points")
  from "reward_action" ra
  join "reward_action_type" rat on rat."id" = ra."type_id"
  where ra."user_id" = "user"."id"
), 0);
