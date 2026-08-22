/**
 * PgNamePolicyStore — the global name-availability gate `/domain/sign` checks before issuing a
 * NameClaim (registration-fee.md Campaign), plus the campaign fee-waiver ledger (C6).
 *
 * domain_claims (PgClaimStore) keys on (key_id, name_hash) — one row per device+name — so it can
 * only ever answer "did THIS device already claim this name", never "does ANY device hold it".
 * `name_reservations` is the missing global lock: one row per name_hash, atomically claimed or
 * refreshed by `checkAndReserve` in a single upsert. `name_blocklist` is a pure operator-seeded deny
 * list. `waiver_grants` is a durable, idempotent record of which names got a free registration,
 * gating the ACCOUNT_FREE_WAIVER_MAX cap.
 */

import type { Pool } from "pg"
import type { Hex } from "viem"

/** Rows removed per sweep pass; bounds the statement's cost. */
const CLEANUP_BATCH = 1_000
/** Mirrors PgClaimStore's grace: deadline is chain time, the sweep runs on wall time. */
const RETENTION_GRACE_SECONDS = 86_400

export type ReservationOutcome = "ok" | "blocked" | "held-by-other"
export type WaiverOutcome = "eligible" | "cap-reached"

const hexToBuf = (h: Hex): Buffer => Buffer.from(h.slice(2), "hex")

export class PgNamePolicyStore {
  constructor(private readonly pool: Pool) {}

  /**
   * Blocklist check, then an atomic claim-or-refresh of the global reservation. The upsert's WHERE
   * guard is what makes this one round trip rather than a lock-then-branch transaction: it updates
   * (and so "wins") only when the same key_id already holds the row, or the existing deadline has
   * lapsed — anything else leaves the row untouched and reports `held-by-other`.
   */
  async checkAndReserve(
    nameHash: Hex,
    keyId: string,
    deadline: bigint,
    nowSeconds: number,
  ): Promise<ReservationOutcome> {
    const blocked = await this.pool.query(`SELECT 1 FROM name_blocklist WHERE name_hash = $1`, [
      hexToBuf(nameHash),
    ])
    if (blocked.rows.length > 0) return "blocked"

    const result = await this.pool.query(
      `INSERT INTO name_reservations (name_hash, key_id, deadline)
       VALUES ($1, $2, $3)
       ON CONFLICT (name_hash) DO UPDATE
         SET key_id = EXCLUDED.key_id, deadline = EXCLUDED.deadline, created_at = now()
         WHERE name_reservations.key_id = EXCLUDED.key_id OR name_reservations.deadline < $4
       RETURNING name_hash`,
      [hexToBuf(nameHash), keyId, deadline.toString(), nowSeconds],
    )
    return (result.rowCount ?? 0) > 0 ? "ok" : "held-by-other"
  }

  /**
   * Idempotent per name_hash: a name already granted stays eligible regardless of the cap (a
   * replay must not un-waive a name the caller was already told is free). `max <= 0` disables
   * issuance entirely. The re-check after a failed insert closes the race against a concurrent
   * grant of the SAME name; it does not close the (accepted) race between two DIFFERENT names each
   * reading the cap as not-yet-full — a soft campaign cap, not a security boundary.
   */
  async tryGrantWaiver(nameHash: Hex, max: number): Promise<WaiverOutcome> {
    if (max <= 0) return "cap-reached"
    const buf = hexToBuf(nameHash)

    const existing = await this.pool.query(`SELECT 1 FROM waiver_grants WHERE name_hash = $1`, [
      buf,
    ])
    if (existing.rows.length > 0) return "eligible"

    const inserted = await this.pool.query(
      `INSERT INTO waiver_grants (name_hash)
       SELECT $1 WHERE (SELECT count(*) FROM waiver_grants) < $2
       ON CONFLICT (name_hash) DO NOTHING
       RETURNING name_hash`,
      [buf, max],
    )
    if ((inserted.rowCount ?? 0) > 0) return "eligible"

    const recheck = await this.pool.query(`SELECT 1 FROM waiver_grants WHERE name_hash = $1`, [buf])
    return recheck.rows.length > 0 ? "eligible" : "cap-reached"
  }

  /**
   * Delete a batch of reservations past deadline + grace, oldest first. `SKIP LOCKED` keeps a sweep
   * from blocking a concurrent reserve holding the row lock. waiver_grants is never swept — it is a
   * permanent record of which names were granted a free registration, not transient state.
   */
  async cleanupExpiredReservations(limit = CLEANUP_BATCH): Promise<number> {
    const result = await this.pool.query(
      `DELETE FROM name_reservations r
        USING (
          SELECT name_hash FROM name_reservations
           WHERE deadline < EXTRACT(EPOCH FROM now()) - $2
           ORDER BY deadline
           LIMIT $1
           FOR UPDATE SKIP LOCKED
        ) victim
        WHERE r.name_hash = victim.name_hash`,
      [limit, RETENTION_GRACE_SECONDS],
    )
    return result.rowCount ?? 0
  }
}
