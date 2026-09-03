/**
 * Which users have earned their tag, and telling account-service so.
 *
 * account-service prices a name from its own `entitlements` table, so the campaign's job is to
 * write that row when a user reaches a qualifying state. It is the only party that can: the two
 * services hold separate databases, and nothing in account-service knows what an eligibility proof
 * or an invite tally is.
 */

import { ELIGIBLE_ADDRESS_CATEGORY_ID } from "../../lib/eligibility/constants"
import { FRIENDS_FOR_FREE_TAG } from "../../lib/rewards/constants"
import { dbGet, type Db } from "./db"

/** How a user earned the tag. Both waive the fee; neither waives the deposit floor. */
export const CAMP = {
  /** Proved ownership of a past zk.money deposit address. */
  ZKMONEY: "zkmoney",
  /** Brought FRIENDS_FOR_FREE_TAG sign-ups through their invite links. */
  INVITES: "invites",
} as const

export type Camp = (typeof CAMP)[keyof typeof CAMP]

/**
 * Which camp `userId` is in, or null. Read from the rows that record the achievement itself: the
 * eligibility claim carries a globally unique nullifier, and one invite-signup reward exists per
 * attributed friend (the dedupe index keys on the invited user). Both are add-only, so a camp is
 * never lost once reached.
 */
export async function resolveCamp(db: Db, userId: string): Promise<Camp | null> {
  const claim = await dbGet<{ one: number }>(
    db,
    `select 1 as "one" from "eligibility_claim" where "user_id" = ? and "category" = ?`,
    [userId, ELIGIBLE_ADDRESS_CATEGORY_ID.ZKMONEY_USER],
  )
  if (claim) return CAMP.ZKMONEY
  const friends = await dbGet<{ n: number | string }>(
    db,
    `select count(*) as "n" from "reward_action" where "user_id" = ? and "type_id" = 'invite-signup'`,
    [userId],
  )
  return Number(friends?.n ?? 0) >= FRIENDS_FOR_FREE_TAG ? CAMP.INVITES : null
}

/** The bootstrap address a user signs in with; the subject account-service keys entitlements on. */
export async function subjectAddress(db: Db, userId: string): Promise<string | null> {
  const row = await dbGet<{ address: string }>(
    db,
    `select "address" from "walletAddress" where "user_id" = ?
     order by "is_primary" desc, "created_at" asc limit 1`,
    [userId],
  )
  return row?.address.toLowerCase() ?? null
}
