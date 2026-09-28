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
  /** FRIENDS_FOR_FREE_TAG people who came through their invite links reserved a tag. */
  INVITES: "invites",
} as const

export type Camp = (typeof CAMP)[keyof typeof CAMP]

/**
 * Which camp `userId` is in, or null. Read from the rows that record the achievement itself: the
 * eligibility claim carries a globally unique nullifier, and a referral is stamped `reserved_at`
 * once, when the invited user first reserves a tag (one row per invited user). Neither stamp is
 * ever cleared, so a camp is never lost once reached: a friend's lapsed hold keeps the credit.
 */
export async function resolveCamp(db: Db, userId: string): Promise<Camp | null> {
  const claim = await dbGet<{ one: number }>(
    db,
    `select 1 as "one" from "eligibility_claim" where "user_id" = ? and "category" = ?`,
    [userId, ELIGIBLE_ADDRESS_CATEGORY_ID.ZKMONEY_USER],
  )
  if (claim) return CAMP.ZKMONEY
  return (await creditedReferrals(db, userId)) >= FRIENDS_FOR_FREE_TAG ? CAMP.INVITES : null
}

/** How many people who came through `userId`'s invite links have reserved a tag. */
export async function creditedReferrals(db: Db, userId: string): Promise<number> {
  const row = await dbGet<{ n: number | string }>(
    db,
    `select count(*) as "n" from "invite_referral"
     where "inviter_user_id" = ? and "reserved_at" is not null`,
    [userId],
  )
  return Number(row?.n ?? 0)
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
