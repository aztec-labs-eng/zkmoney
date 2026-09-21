/**
 * PgNamePolicyStore — the global name-availability gate `/domain/sign` checks before issuing a
 * NameClaim (registration-fee.md Campaign), plus the signed-registration-terms ledger.
 *
 * domain_claims (PgClaimStore) keys on (key_id, name_hash) — one row per device+name — so it can
 * only ever answer "did THIS device already claim this name", never "does ANY device hold it".
 * `name_reservations` is the missing global lock: one row per name_hash, atomically claimed or
 * refreshed by `checkAndReserve` in a single upsert; its `issued_at` records that the holder's claim
 * was signed, evidence that outlives the claim row. `name_blocklist` is a pure operator-seeded deny
 * list. `terms_grants` is a durable, idempotent record of the fee/min-deposit schedule quoted to
 * each name, gating the ACCOUNT_FREE_WAIVER_MAX reduced-schedule cap.
 */

import { randomBytes } from "crypto"
import type { Pool } from "pg"
import type { Hex } from "viem"

/** Rows removed per sweep pass; bounds the statement's cost. */
const CLEANUP_BATCH = 1_000
/** Mirrors PgClaimStore's grace: deadline is chain time, the sweep runs on wall time. */
const RETENTION_GRACE_SECONDS = 86_400
/** Postgres unique_violation. */
const PG_UNIQUE_VIOLATION = "23505"

export interface IssuedHold {
  nameHash: Hex
  /** The hold's end, unix seconds. */
  deadline: bigint
}

/** `ok` carries the hold's end (unix seconds): the first reserve's anchor, unchanged by a same-key
 * re-sign inside a live hold. */
export type ReservationOutcome =
  | { kind: "ok"; deadline: bigint }
  | { kind: "blocked" }
  | { kind: "held-by-other" }
export type AvailabilityStatus = "available" | "reserved" | "blocked"
export type TermsSchedule = { fee: bigint; minDeposit: bigint }
export type TermsGrant = { nonce: bigint; fee: bigint; minDeposit: bigint; reduced: boolean }

type TermsRow = { nonce: string; fee: string; min_deposit: string; reduced: boolean }

const hexToBuf = (h: Hex): Buffer => Buffer.from(h.slice(2), "hex")
const isUniqueViolation = (err: unknown): boolean =>
  typeof err === "object" && err !== null && (err as { code?: string }).code === PG_UNIQUE_VIOLATION
const rowToGrant = (r: TermsRow): TermsGrant => ({
  nonce: BigInt(r.nonce),
  fee: BigInt(r.fee),
  minDeposit: BigInt(r.min_deposit),
  reduced: r.reduced,
})

export class PgNamePolicyStore {
  constructor(private readonly pool: Pool) {}

  /**
   * Blocklist check, then an atomic claim-or-refresh of the global reservation. The upsert's WHERE
   * guard is what makes this one round trip rather than a lock-then-branch transaction: it updates
   * (and so "wins") only when the same key_id already holds the row, or the existing deadline has
   * lapsed — anything else leaves the row untouched and reports `held-by-other`.
   *
   * The hold is a HARD cap anchored at the holder's first reserve: `deadline` is set when the row
   * is claimed (fresh, or taken over after a lapse) and a same-key re-sign inside a live hold
   * changes NOTHING — the name frees for anyone at most `hold` after it was reserved, however
   * often its holder re-signs. A same-key re-reserve after its own lapse is a fresh claim with a
   * fresh anchor.
   */
  async checkAndReserve(
    nameHash: Hex,
    keyId: string,
    deadline: bigint,
    nowSeconds: number,
    allowBlocked = false,
  ): Promise<ReservationOutcome> {
    if (!allowBlocked) {
      const blocked = await this.pool.query(`SELECT 1 FROM name_blocklist WHERE name_hash = $1`, [
        hexToBuf(nameHash),
      ])
      if (blocked.rows.length > 0) return { kind: "blocked" }
    }

    const result = await this.pool.query<{ deadline: string }>(
      `INSERT INTO name_reservations (name_hash, key_id, deadline)
       VALUES ($1, $2, $3)
       ON CONFLICT (name_hash) DO UPDATE
         SET key_id = EXCLUDED.key_id,
             deadline = CASE
               WHEN name_reservations.key_id = EXCLUDED.key_id AND name_reservations.deadline >= $4
                 THEN name_reservations.deadline
               ELSE EXCLUDED.deadline
             END,
             created_at = CASE
               WHEN name_reservations.key_id = EXCLUDED.key_id AND name_reservations.deadline >= $4
                 THEN name_reservations.created_at
               ELSE now()
             END,
             issued_at = CASE
               WHEN name_reservations.key_id = EXCLUDED.key_id AND name_reservations.deadline >= $4
                 THEN name_reservations.issued_at
               ELSE NULL
             END
         WHERE name_reservations.key_id = EXCLUDED.key_id OR name_reservations.deadline < $4
       RETURNING deadline`,
      [hexToBuf(nameHash), keyId, deadline.toString(), nowSeconds],
    )
    const held = result.rows[0]
    return held ? { kind: "ok", deadline: BigInt(held.deadline) } : { kind: "held-by-other" }
  }

  /**
   * Read-only sibling of checkAndReserve for the unauthenticated availability probe
   * (GET /domain/available): the SAME blocklist + live-reservation reads, but no upsert and no
   * key_id — it answers only the global "is this name taken by anyone right now". A reservation
   * counts only while its deadline (chain time) is still ahead of nowSeconds; a lapsed row reads
   * `available`, exactly as checkAndReserve would let it be re-taken.
   */
  /** Records that `keyId`'s claim of the name it holds was signed; the first stamp stands. */
  async markIssued(nameHash: Hex, keyId: string): Promise<void> {
    await this.pool.query(
      `UPDATE name_reservations SET issued_at = COALESCE(issued_at, now())
       WHERE name_hash = $1 AND key_id = $2`,
      [hexToBuf(nameHash), keyId],
    )
  }

  /** The names `keyId` holds live with a signed claim, each with its hold's end (unix seconds). A
   * lapsed hold is free for anyone, stamp or not. */
  async issuedHoldsFor(keyId: string, nowSeconds: number): Promise<IssuedHold[]> {
    const result = await this.pool.query<{ name_hash: Buffer; deadline: string }>(
      `SELECT name_hash, deadline FROM name_reservations
       WHERE key_id = $1 AND issued_at IS NOT NULL AND deadline >= $2`,
      [keyId, nowSeconds],
    )
    return result.rows.map((row) => ({
      nameHash: `0x${row.name_hash.toString("hex")}` as Hex,
      deadline: BigInt(row.deadline),
    }))
  }

  async checkAvailability(nameHash: Hex, nowSeconds: number): Promise<AvailabilityStatus> {
    const blocked = await this.pool.query(`SELECT 1 FROM name_blocklist WHERE name_hash = $1`, [
      hexToBuf(nameHash),
    ])
    if (blocked.rows.length > 0) return "blocked"

    const reserved = await this.pool.query(
      `SELECT 1 FROM name_reservations WHERE name_hash = $1 AND deadline >= $2`,
      [hexToBuf(nameHash), nowSeconds],
    )
    return reserved.rows.length > 0 ? "reserved" : "available"
  }

  /** Binds an unused grant to `usedBy`; later presentations by that same identity remain valid.
   *  The conditional UPDATE prevents another identity from taking over the grant and fails closed
   *  if the timestamp and identity ever disagree about whether it has been used. */
  async claimNameGrant(tokenHash: Buffer, nameHash: Hex, usedBy: string): Promise<boolean> {
    const result = await this.pool.query(
      `UPDATE name_grants
       SET used_at = COALESCE(used_at, now()), used_by = COALESCE(used_by, $3)
       WHERE token_hash = $1 AND name_hash = $2
         AND $3 <> ''
         AND ((used_at IS NULL AND used_by IS NULL)
           OR (used_at IS NOT NULL AND used_by = $3))`,
      [tokenHash, hexToBuf(nameHash), usedBy],
    )
    return (result.rowCount ?? 0) > 0
  }

  /**
   * Records what `subject` earned. Add-only and idempotent: the first camp stands, so a repeated
   * grant (the campaign re-pinging after a restart, say) is a no-op rather than a rewrite.
   * Returns true when this call created the row.
   */
  async grantEntitlement(subject: string, camp: string): Promise<boolean> {
    const result = await this.pool.query(
      `INSERT INTO entitlements (subject, camp) VALUES ($1, $2)
       ON CONFLICT (subject) DO NOTHING`,
      [subject.toLowerCase(), camp],
    )
    return (result.rowCount ?? 0) > 0
  }

  /** The camp `subject` earned, or undefined. Read on every sign to price the name. */
  async entitlementFor(subject: string): Promise<string | undefined> {
    const result = await this.pool.query(`SELECT camp FROM entitlements WHERE subject = $1`, [
      subject.toLowerCase(),
    ])
    return result.rows.length > 0 ? (result.rows[0] as { camp: string }).camp : undefined
  }

  /**
   * Get-or-create the signed-terms row for a name. Nonce and amounts are decided once, at first
   * issuance, and every later call returns the SAME persisted values (even against a changed
   * schedule config) — the deadline may refresh on a re-sign, the quote must not, and the contract
   * burns a terms nonce only on a successful `register()`, so reusing it across re-signs is safe.
   * One exception: a reduced minimum falls until the row totals the current reduced schedule, so
   * an earned quote issued under an older schedule still totals what the campaign promises.
   * The reduced schedule needs BOTH: `earned` (the subject holds an entitlement) and room under
   * `earnedTagMax`. Without one a name is quoted the standard schedule, so a free tag can never be
   * issued to someone who has not reached a qualifying state.
   *
   * A standard row upgrades to reduced once the user earns it — the amounts only ever fall, the
   * nonce is preserved, and an already-reduced row never downgrades. Reserving happens before
   * earning in the campaign flow, so without this the earn actions could never take effect.
   * Standard grants get rows too — the on-chain nonce namespace is one global set across ALL
   * signed terms.
   *
   * `freshNonce` is generated by the caller (matching PgClaimStore's own nonce convention) and used
   * only for a genuinely new row. A nonce collision against a DIFFERENT name (vanishingly rare at
   * 256 bits) is caught via the unique index and retried once with a fresh value. The re-read after
   * a conflicting insert closes the race against a concurrent grant of the SAME name; the race
   * between two DIFFERENT names each reading the reduced cap as not-yet-full stays open — a soft
   * campaign cap, not a security boundary.
   */
  async getOrCreateTerms(
    nameHash: Hex,
    freshNonce: bigint,
    standard: TermsSchedule,
    reduced: TermsSchedule,
    earnedTagMax: number,
    earned: boolean,
  ): Promise<TermsGrant> {
    const buf = hexToBuf(nameHash)

    // An existing row settles it unless the caller has since earned the reduced schedule. A reduced
    // row only ever follows its minimum down, to the reduced total less its own fee: the fee is
    // committed into the deposit address, the minimum is not, and a lower minimum cannot strand a
    // deposit made against the higher one.
    const existing = await this.readTerms(buf)
    if (existing?.reduced) {
      const minDeposit = reduced.fee + reduced.minDeposit - existing.fee
      return minDeposit > 0n && minDeposit < existing.minDeposit
        ? this.lowerMinimum(buf, minDeposit)
        : existing
    }
    if (existing && !earned) return existing

    for (let attempt = 0; attempt < 2; attempt++) {
      const nonce = attempt === 0 ? freshNonce : BigInt(`0x${randomBytes(32).toString("hex")}`)
      let inserted: { rowCount: number | null; rows: TermsRow[] }
      try {
        // One statement decides the schedule: reduced only when the caller earned it and the cap
        // has room. On conflict the same test upgrades a standard row, never the reverse, and the
        // nonce stays out of the SET so a re-quote cannot mint a second live one.
        inserted = await this.pool.query(
          `INSERT INTO terms_grants (name_hash, nonce, fee, min_deposit, reduced)
           SELECT $1, $2,
                  CASE WHEN cap.open THEN $4::numeric ELSE $6::numeric END,
                  CASE WHEN cap.open THEN $5::numeric ELSE $7::numeric END,
                  cap.open
             FROM (SELECT $8::boolean
                     AND (SELECT count(*) FROM terms_grants WHERE reduced) < $3 AS open) AS cap
           ON CONFLICT (name_hash) DO UPDATE
              SET fee = EXCLUDED.fee, min_deposit = EXCLUDED.min_deposit, reduced = true
            WHERE terms_grants.reduced = false AND EXCLUDED.reduced
           RETURNING nonce, fee, min_deposit, reduced`,
          [
            buf,
            nonce.toString(),
            earnedTagMax,
            reduced.fee.toString(),
            reduced.minDeposit.toString(),
            standard.fee.toString(),
            standard.minDeposit.toString(),
            earned,
          ],
        )
      } catch (err) {
        if (!isUniqueViolation(err)) throw err
        continue // nonce collided with a DIFFERENT name's row — retry with a fresh one
      }
      if ((inserted.rowCount ?? 0) > 0) return rowToGrant(inserted.rows[0])

      // Lost the race for the SAME name — the winner's row is the durable truth.
      const winner = await this.readTerms(buf)
      if (winner) return winner
      throw new Error("terms row missing after a same-name insert conflict")
    }
    throw new Error("terms nonce collided twice across different names")
  }

  /** `LEAST` keeps a concurrent lowering from raising the row back. */
  private async lowerMinimum(nameHashBuf: Buffer, minDeposit: bigint): Promise<TermsGrant> {
    const result = await this.pool.query(
      `UPDATE terms_grants SET min_deposit = LEAST(min_deposit, $2::numeric)
        WHERE name_hash = $1
        RETURNING nonce, fee, min_deposit, reduced`,
      [nameHashBuf, minDeposit.toString()],
    )
    if (result.rows.length === 0) throw new Error("terms row missing while lowering its minimum")
    return rowToGrant(result.rows[0] as TermsRow)
  }

  private async readTerms(nameHashBuf: Buffer): Promise<TermsGrant | undefined> {
    const result = await this.pool.query(
      `SELECT nonce, fee, min_deposit, reduced FROM terms_grants WHERE name_hash = $1`,
      [nameHashBuf],
    )
    return result.rows.length > 0 ? rowToGrant(result.rows[0] as TermsRow) : undefined
  }

  /**
   * Delete a batch of reservations past deadline + grace, oldest first. `SKIP LOCKED` keeps a sweep
   * from blocking a concurrent reserve holding the row lock. terms_grants is never swept — it is a
   * permanent record of the schedule quoted to each name, not transient state.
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
