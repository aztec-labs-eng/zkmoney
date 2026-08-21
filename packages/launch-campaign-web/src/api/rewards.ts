// Reward actions: one row per point-earning thing a user did. Point values live in
// reward_action_type (seeded by migration 0005, mirrored in lib/rewards/constants); the sum feeds
// the queue position function. Awarding is idempotent: the dedupe index on
// (user, type, invited-user) makes a repeat award a no-op, so callers never need to check first.
// Pure domain module: no h3/auth imports, so auth.ts hooks can use it without cycles.

import { randomUUID } from "node:crypto"
import {
  ELIGIBLE_ADDRESS_CATEGORY_ID,
  type EligibleAddressCategoryId,
} from "../../lib/eligibility/constants"
import { QUEUE_SPREAD_FACTOR, type RewardActionTypeId } from "../../lib/rewards/constants"
import { dbAll, dbGet, dbRun, dbTransaction, type Db } from "./db"

export interface RewardAward {
  userId: string
  typeId: RewardActionTypeId
  /** Inlined for add-email: the address the user entered. */
  email?: string
  /** Inlined for invite-signup: who signed up via the user's link. */
  invitedUserId?: string
  invitedUserHandle?: string
}

/** Reward type awarded when a verified eligibility proof grants the category. */
export const CATEGORY_REWARD_TYPE: Record<EligibleAddressCategoryId, RewardActionTypeId> = {
  [ELIGIBLE_ADDRESS_CATEGORY_ID.ZKMONEY_USER]: "past-zkmoney-user",
  [ELIGIBLE_ADDRESS_CATEGORY_ID.AZTEC_TOKEN_SALE_PARTICIPANT]: "aztec-token-sale-participant",
}

/** True when the action was recorded; false when it was already awarded. A recorded action also
 * adds the type's current point value to the user's running `points` total, atomically. */
export async function awardReward(db: Db, award: RewardAward): Promise<boolean> {
  return dbTransaction(db, async (tx) => {
    const changes = await dbRun(
      tx,
      `insert into "reward_action" ("id", "user_id", "type_id", "email", "invited_user_id", "invited_user_handle", "created_at")
       values (?, ?, ?, ?, ?, ?, ?) on conflict do nothing`,
      [
        randomUUID(),
        award.userId,
        award.typeId,
        award.email ?? null,
        award.invitedUserId ?? null,
        award.invitedUserHandle ?? null,
        new Date().toISOString(),
      ],
    )
    if (changes === 0) return false
    await dbRun(
      tx,
      `update "user" set "points" = "points" + (select "points" from "reward_action_type" where "id" = ?)
       where "id" = ?`,
      [award.typeId, award.userId],
    )
    return true
  })
}

/** What /api/rewards serves back to the inviter. The invited user's id and handle stay
 * server-side on purpose: they exist for dedupe and ops, and returning them would tell the
 * inviter exactly who followed a (possibly publicly posted) invite link. */
export interface RewardActionRow {
  typeId: RewardActionTypeId
  label: string
  points: number
  email: string | null
  createdAt: string
}

export async function listRewardActions(db: Db, userId: string): Promise<RewardActionRow[]> {
  return dbAll<RewardActionRow>(
    db,
    `select ra."type_id" as "typeId", rat."label", rat."points", ra."email",
            ra."created_at" as "createdAt"
     from "reward_action" ra
     join "reward_action_type" rat on rat."id" = ra."type_id"
     where ra."user_id" = ?
     order by ra."created_at"`,
    [userId],
  )
}

export function totalPoints(actions: RewardActionRow[]): number {
  return actions.reduce((sum, action) => sum + action.points, 0)
}

/** The queue position function: each user's score is their 1-based sign-up rank (created_at,
 * ties by id) times QUEUE_SPREAD_FACTOR minus their reward points, and the position is the
 * 1-based rank of that score ascending. Score ties go to the earlier sign-up, so overtaking
 * takes strictly more net points. One query, so every user is scored on the same snapshot.
 * Null when the user row is gone (deleted account with a live session). */
export async function queuePosition(db: Db, userId: string): Promise<number | null> {
  const row = await dbGet<{ position: number | string }>(
    db,
    `with scored as (
       select "id", "created_at",
              (row_number() over (order by "created_at", "id")) * ${QUEUE_SPREAD_FACTOR} - "points" as "score"
       from "user"
     )
     select count(*) as "position"
     from scored u, scored me
     where me."id" = ?
       and (u."score" < me."score"
         or (u."score" = me."score"
           and (u."created_at" < me."created_at"
             or (u."created_at" = me."created_at" and u."id" <= me."id"))))`,
    [userId],
  )
  const position = Number(row?.position ?? 0)
  return position > 0 ? position : null
}
