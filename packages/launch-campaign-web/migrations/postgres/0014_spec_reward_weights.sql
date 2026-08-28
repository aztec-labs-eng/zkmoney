-- Queue-jump weights from the campaign spec: past zk.money largest, Aztec sale large, each
-- verified referral medium (stacks), notifications and the X share small (once each).
update "reward_action_type" set "points" = 750 where "id" = 'past-zkmoney-user';
update "reward_action_type" set "points" = 100 where "id" = 'share-tag-on-x';
