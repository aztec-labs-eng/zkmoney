/**
 * The ledger of deposit receipts, and the cap on how many are open.
 *
 * A receipt is open from its signing until its name registers, or until `holdSeconds` past
 * `validUntil`, when what an unused or failed sweep locked has been refunded. A name that registers
 * closes its newest receipt only: an older one of the same name may still hold a lock.
 */

import type { Pool } from "pg"
import type { Hex } from "viem"

import { rollbackQuietly } from "../db/rollbackQuietly.js"

/** Rows removed per sweep pass; bounds the statement's cost. */
const CLEANUP_BATCH = 1_000
/** How long past its hold a receipt's row is kept. */
const RETENTION_GRACE_SECONDS = 86_400
/** Serializes every new receipt, so the open ones are counted under one lock. */
const RECEIPTS_LOCK = "SELECT pg_advisory_xact_lock(hashtext('deposit_receipts'))"

export interface DepositReceipt {
  nameHash: Hex
  /** The nonce of the sign-up's NameClaim. */
  claimNonce: bigint
  /** L1 seconds. */
  validUntil: bigint
}

export interface ReceiptLimits {
  /** How many receipts may be open at once. */
  limit: number
  /** How long past `validUntil` a receipt stays open while its name has not registered. */
  holdSeconds: number
}

export type OpenResult =
  | { kind: "open"; validUntil: bigint }
  /** The name gets its next receipt at `until`, in L1 seconds. */
  | { kind: "held"; until: bigint }
  | { kind: "full" }

const hexToBuf = (h: Hex): Buffer => Buffer.from(h.slice(2), "hex")
const bufToHex = (b: Buffer): Hex => `0x${b.toString("hex")}`

export class PgDepositReceiptStore {
  constructor(private readonly pool: Pool, private readonly limits: ReceiptLimits) {}

  /**
   * Opens a receipt for the claim, or finds the one it holds that is good for `minLeftSeconds` more.
   * A name has one valid receipt at a time, and its next one waits 0, 1, 3, 7… validities after the
   * last ends: a sweep that missed its time can be asked for again, but one deposit cannot take every
   * place.
   */
  async open(p: {
    nameHash: Hex
    claimNonce: bigint
    nowSeconds: number
    validitySeconds: number
    minLeftSeconds: number
  }): Promise<OpenResult> {
    const client = await this.pool.connect()
    // A dead checked-out connection emits `error`; unheard, that crashes the process.
    let broken = false
    const onConnError = () => {
      broken = true
    }
    client.on("error", onConnError)
    try {
      await client.query("BEGIN")
      await client.query(RECEIPTS_LOCK)
      const { rows } = await client.query<{ claim_nonce: string; valid_until: string }>(
        `SELECT claim_nonce, valid_until FROM deposit_receipts
          WHERE name_hash = $1 AND valid_until > $2
          ORDER BY valid_until DESC`,
        [hexToBuf(p.nameHash), this.heldSince(p.nowSeconds)],
      )
      const newest = rows[0] && {
        claimNonce: BigInt(rows[0].claim_nonce),
        validUntil: BigInt(rows[0].valid_until),
      }
      const nextAt =
        newest && newest.validUntil + BigInt((2 ** (rows.length - 1) - 1) * p.validitySeconds)
      let result: OpenResult
      if (
        newest?.claimNonce === p.claimNonce &&
        newest.validUntil >= BigInt(p.nowSeconds + p.minLeftSeconds)
      ) {
        result = { kind: "open", validUntil: newest.validUntil }
      } else if (nextAt !== undefined && nextAt > BigInt(p.nowSeconds)) {
        result = { kind: "held", until: nextAt }
      } else {
        const validUntil = BigInt(p.nowSeconds + p.validitySeconds)
        const inserted = await client.query(
          `INSERT INTO deposit_receipts (claim_nonce, valid_until, name_hash)
           SELECT $1::numeric, $2::bigint, $3::bytea
            WHERE (SELECT count(*) FROM deposit_receipts WHERE NOT landed AND valid_until > $4) < $5`,
          [
            p.claimNonce.toString(),
            validUntil.toString(),
            hexToBuf(p.nameHash),
            this.heldSince(p.nowSeconds),
            this.limits.limit,
          ],
        )
        result = (inserted.rowCount ?? 0) > 0 ? { kind: "open", validUntil } : { kind: "full" }
      }
      await client.query("COMMIT")
      return result
    } catch (err) {
      broken = !(await rollbackQuietly(client)) || broken
      throw err
    } finally {
      client.removeListener("error", onConnError)
      client.release(broken || undefined)
    }
  }

  /** The open receipts that close once their name registers: each name's newest. */
  async awaitingLanding(nowSeconds: number): Promise<DepositReceipt[]> {
    const { rows } = await this.pool.query<{
      name_hash: Buffer
      claim_nonce: string
      valid_until: string
    }>(
      `SELECT name_hash, claim_nonce, valid_until FROM (
         SELECT DISTINCT ON (name_hash) * FROM deposit_receipts
          WHERE valid_until > $1
          ORDER BY name_hash, valid_until DESC
       ) newest WHERE NOT landed`,
      [this.heldSince(nowSeconds)],
    )
    return rows.map((row) => ({
      nameHash: bufToHex(row.name_hash),
      claimNonce: BigInt(row.claim_nonce),
      validUntil: BigInt(row.valid_until),
    }))
  }

  /** Closes the receipts of sign-ups whose name registered. */
  async markLanded(receipts: DepositReceipt[]): Promise<void> {
    await this.pool.query(
      `UPDATE deposit_receipts SET landed = TRUE
        WHERE (claim_nonce, valid_until) IN (SELECT * FROM unnest($1::numeric[], $2::bigint[]))`,
      [
        receipts.map((receipt) => receipt.claimNonce.toString()),
        receipts.map((receipt) => receipt.validUntil.toString()),
      ],
    )
  }

  /**
   * Deletes a batch of receipts past their hold. `valid_until` is chain time and this runs on the
   * database clock, so a lagging L1 head must not age a row early: `created_at` guards that.
   */
  async cleanupExpired(limit = CLEANUP_BATCH): Promise<number> {
    const result = await this.pool.query(
      `DELETE FROM deposit_receipts r
        USING (
          SELECT claim_nonce, valid_until FROM deposit_receipts
           WHERE valid_until < EXTRACT(EPOCH FROM now()) - $2
             AND created_at < now() - make_interval(secs => $2)
           ORDER BY valid_until
           LIMIT $1
           FOR UPDATE SKIP LOCKED
        ) victim
        WHERE r.claim_nonce = victim.claim_nonce AND r.valid_until = victim.valid_until`,
      [limit, this.limits.holdSeconds + RETENTION_GRACE_SECONDS],
    )
    return result.rowCount ?? 0
  }

  /** A receipt that ends at or before this L1 second is past its hold. */
  private heldSince(nowSeconds: number): number {
    return nowSeconds - this.limits.holdSeconds
  }
}
