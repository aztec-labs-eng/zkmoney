-- The inviter is credited when the invited user reserves a tag, not when they sign in.
-- invite_referral.reserved_at is that moment; null is a pending referral.
alter table "invite_referral" add column "reserved_at" timestamptz;

-- The user's own reservation, written by the reserve proxy on a claim server 200.
alter table "user" add column "reserved_at" timestamptz;

alter table "user" add column "reservation_ends_at" timestamptz;

-- Referrals credited under the sign-in rule keep their credit when the invited user already
-- holds a name.
update "invite_referral" set "reserved_at" = "created_at"
  where "reserved_at" is null
    and "invited_user_id" in (select "id" from "user" where "handle" is not null);

update "reward_action_type" set "label" = 'Invited friend reserved a tag' where "id" = 'invite-signup';

-- The tallies count reserved referrals. A referral counted at sign-in whose invited user never
-- reserved leaves the tally here and is counted when they do.
update "user" set
  "invite_count_general" = (
    select count(*) from "invite_referral" r join "invite_link" l on l."id" = r."invite_link_id"
    where r."inviter_user_id" = "user"."id" and r."reserved_at" is not null
      and l."source_type" = 'general-invite'),
  "invite_count_share_on_x" = (
    select count(*) from "invite_referral" r join "invite_link" l on l."id" = r."invite_link_id"
    where r."inviter_user_id" = "user"."id" and r."reserved_at" is not null
      and l."source_type" = 'share-tag-on-x');

-- The reward paid at sign-in for an invited user who never reserved is withdrawn: it is paid when
-- they reserve, and its row would otherwise dedupe that award away.
delete from "reward_action"
  where "type_id" = 'invite-signup'
    and "invited_user_id" in (select "invited_user_id" from "invite_referral" where "reserved_at" is null);

update "user" set "points" = coalesce((
  select sum(rat."points")
  from "reward_action" ra
  join "reward_action_type" rat on rat."id" = ra."type_id"
  where ra."user_id" = "user"."id"
), 0);
