import type { Pool } from "pg"
import type { Hex } from "viem"
import { HttpError } from "../httpError.js"

export const GOLDEN_TICKET_CAMP = "paylink"

/** A redeemed ticket and the name its live reduced grant is on, if any. */
export type RedeemedTicket = {
  nullifier: Hex
  userAddress: string | null
  boundNameHash: Hex | null
  boundDeadline: bigint | null
  /** Redeemed before binding existed and not attributable to a grant (migration 022). */
  unreconciled: boolean
}

type TicketRow = {
  nullifier: Buffer
  user_address: string | null
  unreconciled: boolean
  name_hash: Buffer | null
  last_deadline: string | null
}

const bufToHex = (b: Buffer): Hex => `0x${b.toString("hex")}`

/** Burns a ticket nullifier and grants the redeemer's entitlement in one transaction. */
export class PgGoldenTicketStore {
  constructor(private readonly pool: Pool) {}

  /** The tickets `subject` redeemed, oldest first, each with its live binding. */
  async ticketsFor(subject: string): Promise<RedeemedTicket[]> {
    const result = await this.pool.query<TicketRow>(
      `SELECT t.nullifier, t.user_address, t.unreconciled, g.name_hash, g.last_deadline
         FROM golden_tickets t
         LEFT JOIN terms_grants g ON g.ticket_nullifier = t.nullifier AND g.retired_at IS NULL
        WHERE t.subject = $1
        ORDER BY t.created_at, t.nullifier`,
      [subject.toLowerCase()],
    )
    return result.rows.map((r) => ({
      nullifier: bufToHex(r.nullifier),
      userAddress: r.user_address,
      boundNameHash: r.name_hash ? bufToHex(r.name_hash) : null,
      boundDeadline: r.last_deadline === null ? null : BigInt(r.last_deadline),
      unreconciled: r.unreconciled,
    }))
  }

  /** "created" on first redemption; "repeat" when the same subject presents the same ticket again. */
  async redeem(input: {
    nullifier: string
    subject: string
    owner: string
  }): Promise<"created" | "repeat"> {
    const nullifier = Buffer.from(input.nullifier.slice(2), "hex")
    const subject = input.subject.toLowerCase()
    const client = await this.pool.connect()
    try {
      await client.query("BEGIN")
      const inserted = await client.query(
        `INSERT INTO golden_tickets (nullifier, subject, owner) VALUES ($1, $2, $3)
         ON CONFLICT (nullifier) DO NOTHING RETURNING subject`,
        [nullifier, subject, input.owner.toLowerCase()],
      )
      if (inserted.rows.length === 0) {
        // A conflicting insert waits for its transaction. A new READ COMMITTED statement
        // sees that winner, including when it was invisible at the start of our INSERT.
        const existing = await client.query<{ subject: string }>(
          `SELECT subject FROM golden_tickets WHERE nullifier = $1`,
          [nullifier],
        )
        if (existing.rows[0]?.subject !== subject) throw new HttpError(409, "ticket_spent")
        await client.query("COMMIT")
        return "repeat"
      }
      await client.query(
        `INSERT INTO entitlements (subject, camp) VALUES ($1, $2) ON CONFLICT (subject) DO NOTHING`,
        [subject, GOLDEN_TICKET_CAMP],
      )
      await client.query("COMMIT")
      return "created"
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined)
      throw err
    } finally {
      client.release()
    }
  }
}
