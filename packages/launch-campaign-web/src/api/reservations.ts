// The campaign's record of a user's reservation: written by the reserve proxy when the claim
// server answers 200, and the only path that binds a handle to a user. Pure domain module.

import { RESERVATION_HOLD_DAYS } from "../../lib/registration/constants"
import { dbGet, dbRun, dbTransaction, type Db } from "./db"
import { confirmReferral } from "./invites"

export interface ReservationRecord {
  /** The bootstrap key the claim server reserved under (lowercased address). */
  keyId: string
  handle: string
  /** End of the claim server's hold, unix seconds, when it reported one. */
  holdDeadline: string | undefined
}

export interface RecordedReservation {
  userId: string
  /** The inviter credited by this reservation, when it was the invitee's first. */
  inviterId: string | null
}

/**
 * Binds `handle` to the user who signs in with `keyId` and credits their inviter when this is
 * their first reservation, in one transaction. A claim stamp stays only while the handle does, so
 * the wallet's report for one tag never silences another's reminder. Null when no campaign user
 * owns the key: the reservation still exists in the claim server, and nothing here is written for
 * it.
 */
export async function recordReservation(
  db: Db,
  record: ReservationRecord,
): Promise<RecordedReservation | null> {
  const owner = await dbGet<{ userId: string }>(
    db,
    `select "user_id" as "userId" from "walletAddress" where lower("address") = ?
     order by "is_primary" desc, "created_at" asc limit 1`,
    [record.keyId.toLowerCase()],
  )
  if (!owner) return null
  const now = Date.now()
  const endsAt =
    record.holdDeadline === undefined
      ? now + RESERVATION_HOLD_DAYS * 86_400_000
      : Number(record.holdDeadline) * 1000
  if (!Number.isFinite(endsAt) || endsAt <= now) throw new Error("Reservation hold has expired")
  return dbTransaction(db, async (tx) => {
    await dbRun(
      tx,
      `update "user" set "handle" = null, "reserved_at" = null, "reservation_ends_at" = null
       where lower("handle") = ? and "id" <> ? and "tag_claimed_at" is null`,
      [record.handle.toLowerCase(), owner.userId],
    )
    await dbRun(
      tx,
      `update "user" set "handle" = ?, "reserved_at" = ?, "reservation_ends_at" = ?,
         "tag_claimed_at" = case when lower("handle") = ? then "tag_claimed_at" end
       where "id" = ?`,
      [
        record.handle,
        new Date(now).toISOString(),
        new Date(endsAt).toISOString(),
        record.handle.toLowerCase(),
        owner.userId,
      ],
    )
    const inviterId = await confirmReferral(tx, owner.userId, record.handle)
    return { userId: owner.userId, inviterId }
  })
}

/** The handle the reserve proxy bound to `userId`, or null before any reservation. */
export async function reservedHandle(db: Db, userId: string): Promise<string | null> {
  const row = await dbGet<{ handle: string | null }>(
    db,
    `select "handle" from "user" where "id" = ?`,
    [userId],
  )
  return row?.handle ?? null
}
