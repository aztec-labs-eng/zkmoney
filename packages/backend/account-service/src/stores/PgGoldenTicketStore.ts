import type { Pool } from "pg"
import { HttpError } from "../httpError.js"

export const GOLDEN_TICKET_CAMP = "paylink"

/** Burns a ticket nullifier and grants the redeemer's entitlement in one transaction. */
export class PgGoldenTicketStore {
  constructor(private readonly pool: Pool) {}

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
