-- When the campaign first saw the user earn their tag, and how (src/api/campaignStatus.ts CAMP).
-- Written once by the entitlement sync and exported by the facts forwarder. Null: not earned.
alter table "user" add column "tag_earned_at" date;

alter table "user" add column "tag_earned_camp" text;

-- Tags earned before this migration: the earlier of the user's past-user claim and their first
-- credited referral, with FRIENDS_FOR_FREE_TAG = 1. A claim wins a tie, as it does in resolveCamp.
with "earned" as (
  select u."id",
    (select min(ec."created_at") from "eligibility_claim" ec
      where ec."user_id" = u."id" and ec."category" = 1) as "claim_at",
    (select min(ir."reserved_at") from "invite_referral" ir
      where ir."inviter_user_id" = u."id" and ir."reserved_at" is not null) as "referral_at"
  from "user" u
)
update "user" set
  "tag_earned_at" = coalesce(min(e."claim_at", e."referral_at"), e."claim_at", e."referral_at"),
  "tag_earned_camp" = case
    when e."claim_at" is not null and (e."referral_at" is null or e."claim_at" <= e."referral_at")
      then 'zkmoney'
    else 'invites' end
from "earned" e
where e."id" = "user"."id" and (e."claim_at" is not null or e."referral_at" is not null);
