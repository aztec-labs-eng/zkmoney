import type { Pool } from "pg"
import { HttpError } from "../httpError.js"

export const PAST_USER_CAMP = "zkmoney"

export interface EligibilityClaim {
  category: number
  nullifier: bigint
}

const bytes32 = (v: bigint | string) => Buffer.from(BigInt(v).toString(16).padStart(64, "0"), "hex")

/** Burns a past-user nullifier and grants the claimant's entitlement in one transaction. */
export class PgEligibilityClaimStore {
  constructor(private readonly pool: Pool) {}

  /**
   * "created" on the first claim; "repeat" when the same subject claims the same nullifier again.
   * `entitle: false` burns the nullifier only, for a proof spent on a name grant with no subject.
   */
  async claim(
    input: EligibilityClaim & { subject: string | null; merkleRoot: string },
    { entitle = true }: { entitle?: boolean } = {},
  ): Promise<"created" | "repeat"> {
    const nullifier = bytes32(input.nullifier)
    const subject = input.subject?.toLowerCase() ?? null
    const client = await this.pool.connect()
    try {
      await client.query("BEGIN")
      const inserted = await client.query(
        `INSERT INTO eligibility_claims (category, nullifier, subject, merkle_root)
         VALUES ($1, $2, $3, $4) ON CONFLICT (category, nullifier) DO NOTHING RETURNING subject`,
        [input.category, nullifier, subject, bytes32(input.merkleRoot)],
      )
      if (inserted.rows.length === 0) {
        const existing = await client.query<{ subject: string | null }>(
          `SELECT subject FROM eligibility_claims WHERE category = $1 AND nullifier = $2`,
          [input.category, nullifier],
        )
        // A claim with no subject is never this caller's to repeat.
        if (subject === null || existing.rows[0]?.subject !== subject) {
          throw new HttpError(409, "past_user_claimed")
        }
        await client.query("COMMIT")
        return "repeat"
      }
      if (entitle) {
        await client.query(
          `INSERT INTO entitlements (subject, camp) VALUES ($1, $2) ON CONFLICT (subject) DO NOTHING`,
          [subject, PAST_USER_CAMP],
        )
      }
      await client.query("COMMIT")
      return "created"
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined)
      throw err
    } finally {
      client.release()
    }
  }

  /** What a nullifier was spent for: null when spent with no subject, undefined when unspent. */
  async subjectOf(category: number, nullifier: bigint): Promise<string | null | undefined> {
    const { rows } = await this.pool.query<{ subject: string | null }>(
      `SELECT subject FROM eligibility_claims WHERE category = $1 AND nullifier = $2`,
      [category, bytes32(nullifier)],
    )
    return rows[0]?.subject
  }

  /** Records nullifiers the campaign burned, with the claimant when known; returns how many were new. */
  async importClaims(claims: (EligibilityClaim & { subject?: string | null })[]): Promise<number> {
    const result = await this.pool.query(
      `INSERT INTO eligibility_claims (category, nullifier, subject)
       SELECT * FROM unnest($1::int[], $2::bytea[], $3::text[]) ON CONFLICT DO NOTHING`,
      [
        claims.map((c) => c.category),
        claims.map((c) => bytes32(c.nullifier)),
        claims.map((c) => c.subject?.toLowerCase() ?? null),
      ],
    )
    return result.rowCount ?? 0
  }
}
