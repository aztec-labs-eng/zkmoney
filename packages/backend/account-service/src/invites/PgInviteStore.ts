import { randomBytes } from "crypto"
import type { Pool, PoolClient } from "pg"

import { HttpError } from "../httpError.js"
import type { IdentityHasher } from "../stores/identityHash.js"

/** The campaign's code format, so codes copied from it stay valid. */
const ALPHABET = "bcdfghjkmnpqrstvwxz23456789"
const LENGTH = 7
export const INVITE_CODE = new RegExp(`^[${ALPHABET}]{${LENGTH}}$`)

// 243 is the largest multiple of 27 below 256; rejecting bytes above it keeps the draw uniform.
const UNIFORM_BELOW = 243
const MAX_DRAWS = 8

export function drawInviteCode(): string {
  let code = ""
  while (code.length < LENGTH) {
    for (const byte of randomBytes(16)) {
      if (byte < UNIFORM_BELOW && code.length < LENGTH) code += ALPHABET[byte % ALPHABET.length]
    }
  }
  return code
}

export class PgInviteStore {
  constructor(
    private readonly pool: Pool,
    private readonly hasher: IdentityHasher,
    private readonly draw = drawInviteCode,
  ) {}

  private digest(subject: string): string {
    return this.hasher.hash("referrals:invited-subject", Buffer.from(subject)).toString("hex")
  }

  /** The subject's code, created on first call. An empty result is a collision or a concurrent
   * create; the next statement sees either. */
  async codeFor(subject: string): Promise<string> {
    for (let i = 0; i < MAX_DRAWS; i++) {
      const { rows } = await this.pool.query<{ code: string }>(
        `WITH created AS (
           INSERT INTO invite_codes (code, subject) VALUES ($2, $1) ON CONFLICT DO NOTHING RETURNING code
         )
         SELECT code FROM created
         UNION ALL SELECT code FROM invite_codes WHERE subject = $1 AND canonical`,
        [subject, this.draw()],
      )
      if (rows[0]) return rows[0].code
    }
    throw new Error("invite code draws exhausted")
  }

  async attribute(subject: string, code: string): Promise<boolean> {
    const { rows } = await this.pool.query<{ subject: string }>(
      `SELECT subject FROM invite_codes WHERE code = $1`,
      [code],
    )
    const inviter = rows[0]?.subject
    if (!inviter) throw new HttpError(404, "invite_code_unknown")
    if (inviter === subject) throw new HttpError(403, "self_referral")
    const digest = this.digest(subject)
    return this.underInviteeLock(digest, async (client) => {
      const inserted = await client.query(
        `INSERT INTO referrals (invited_subject, code, inviter_subject)
         SELECT $1, $2, $3 WHERE NOT EXISTS (SELECT 1 FROM referrals WHERE invited_subject = $4)
         ON CONFLICT DO NOTHING`,
        [subject, code, inviter, digest],
      )
      return (inserted.rowCount ?? 0) > 0
    })
  }

  /** Serializes one invitee's attribution and credit: the credit rekeys the row to its digest, and
   * an attribution reading the old key meanwhile would insert a second row. */
  private async underInviteeLock<T>(
    digest: string,
    run: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    const client = await this.pool.connect()
    try {
      await client.query("BEGIN")
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
        `referrals:${digest}`,
      ])
      const result = await run(client)
      await client.query("COMMIT")
      return result
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined)
      throw err
    } finally {
      client.release()
    }
  }

  async statusFor(inviter: string): Promise<{ pending: number; credited: number }> {
    const { rows } = await this.pool.query<{ pending: number; credited: number }>(
      `SELECT count(*) FILTER (WHERE credited_at IS NULL)::int AS pending,
              count(*) FILTER (WHERE credited_at IS NOT NULL)::int AS credited
         FROM referrals WHERE inviter_subject = $1`,
      [inviter],
    )
    return rows[0]!
  }

  async pendingInvitees(): Promise<string[]> {
    const { rows } = await this.pool.query<{ invited_subject: string }>(
      `SELECT invited_subject FROM referrals WHERE credited_at IS NULL`,
    )
    return rows.map((r) => r.invited_subject)
  }

  /** Marks the referral credited, keeps only a digest of the invitee, and grants the inviter's
   * entitlement, in one transaction. False when the referral was already credited or deleted. */
  async credit(invitee: string): Promise<boolean> {
    const digest = this.digest(invitee)
    return this.underInviteeLock(digest, async (client) => {
      const { rows } = await client.query<{ inviter_subject: string }>(
        `UPDATE referrals SET credited_at = now(), invited_subject = $2
          WHERE invited_subject = $1 AND credited_at IS NULL RETURNING inviter_subject`,
        [invitee, digest],
      )
      if (rows[0]) {
        await client.query(
          `INSERT INTO entitlements (subject, camp) VALUES ($1, 'invites') ON CONFLICT DO NOTHING`,
          [rows[0].inviter_subject],
        )
      }
      return rows.length > 0
    })
  }

  /** Where `subject` moved on a tag change, or undefined. */
  async movedTo(subject: string): Promise<string | undefined> {
    const { rows } = await this.pool.query<{ moved_to: string }>(
      `SELECT moved_to FROM subject_moves WHERE subject = $1`,
      [subject],
    )
    return rows[0]?.moved_to
  }

  /**
   * Carries `from`'s invite codes, referrals, entitlement and past-user claims to `to` and marks
   * `from` moved, in one transaction. "repeat" when `from` already moved to `to`. A referral's
   * credit and this move serialize on the referral row, so a credit lands on whichever subject
   * holds it.
   */
  async transfer(from: string, to: string): Promise<"created" | "repeat"> {
    if (from === to) throw new HttpError(400, "transfer_to_self")
    const client = await this.pool.connect()
    try {
      await client.query("BEGIN")
      // Both ends, in a fixed order: A→B and B→C at once would strand A's rows on a moved B.
      for (const subject of [from, to].sort()) {
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
          `subject-move:${subject}`,
        ])
      }
      const { rows } = await client.query<{ subject: string; moved_to: string }>(
        `SELECT subject, moved_to FROM subject_moves WHERE subject IN ($1, $2)`,
        [from, to],
      )
      const prior = rows.find((r) => r.subject === from)
      if (prior?.moved_to === to) {
        await client.query("COMMIT")
        return "repeat"
      }
      if (prior) throw new HttpError(409, "subject_moved")
      if (rows.length > 0) throw new HttpError(409, "target_moved")

      await client.query(`INSERT INTO subject_moves (subject, moved_to) VALUES ($1, $2)`, [
        from,
        to,
      ])
      // The shared code stays canonical unless `to` already has one.
      await client.query(
        `UPDATE invite_codes SET subject = $2,
                canonical = canonical AND NOT EXISTS
                  (SELECT 1 FROM invite_codes WHERE subject = $2 AND canonical)
          WHERE subject = $1`,
        [from, to],
      )
      await client.query(`UPDATE referrals SET inviter_subject = $2 WHERE inviter_subject = $1`, [
        from,
        to,
      ])
      await client.query(
        `INSERT INTO entitlements (subject, camp, granted_at)
         SELECT $2, camp, granted_at FROM entitlements WHERE subject = $1
         ON CONFLICT (subject) DO NOTHING`,
        [from, to],
      )
      await client.query(`DELETE FROM entitlements WHERE subject = $1`, [from])
      await client.query(`UPDATE eligibility_claims SET subject = $2 WHERE subject = $1`, [
        from,
        to,
      ])
      await client.query("COMMIT")
      return "created"
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined)
      throw err
    } finally {
      client.release()
    }
  }

  async deleteExpiredPending(): Promise<number> {
    const result = await this.pool.query(
      `DELETE FROM referrals WHERE credited_at IS NULL AND attributed_at < now() - interval '30 days'`,
    )
    return result.rowCount ?? 0
  }
}
