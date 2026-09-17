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
