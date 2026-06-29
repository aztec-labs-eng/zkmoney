/**
 * PgClaimStore — durable two-phase ledger for domain-owner NameClaim signatures
 * (plan §4.6). Guarantees one live grant per (device, name): RESERVE before the
 * sign, ISSUE after, so a crash between can't leak an unrecorded signature.
 *
 * Lifecycle on a repeat (key_id, name_hash):
 *   - different user_address     -> CONFLICT: a (device, name) is bound to one subject
 *   - issued + in-window         -> replay the stored {signature, nonce, deadline}
 *   - reserved + lease live       -> INFLIGHT: a first attempt is mid-sign (caller 409s)
 *   - reserved + lease lapsed + nonce still in-window -> re-drive with the SAME nonce
 *   - expired (either status)     -> re-issue with a fresh nonce + window (attempts-capped)
 *
 * The random nonce + deadline are allocated at RESERVE and never regenerated on
 * an in-window re-drive (plan §4.6). The on-chain `userByNameHash` reissue guard
 * (§4.6) is advisory (U6) and belongs on the a1 sponsor path; the domain-only
 * path leans on the Registry's `userSignup` revert as the authoritative guard.
 *
 * Only sponsorship_claims (a1) is omitted here — it lands with the paymaster
 * sub-service. The two tables share this lifecycle.
 */

import type { Pool, PoolClient } from "pg"
import type { Address, Hex } from "viem"

export type ReserveResult =
  | { kind: "issued"; nonce: bigint; deadline: bigint; signature: Hex }
  | { kind: "reserved"; nonce: bigint; deadline: bigint }
  | { kind: "inflight" }
  | { kind: "exhausted" }
  | { kind: "conflict" }

export type FinalizeResult = { kind: "finalized" } | { kind: "superseded" }

export interface ReserveParams {
  keyId: string
  nameHash: Hex
  userAddress: Address
  /** Freshly-generated 256-bit nonce; used only for a NEW or post-expiry reservation. */
  freshNonce: bigint
  nowSeconds: number
  validityWindowSeconds: number
  leaseSeconds: number
  maxAttempts: number
}

const hexToBuf = (h: Hex): Buffer => Buffer.from(h.slice(2), "hex")
const bufToHex = (b: Buffer): Hex => `0x${b.toString("hex")}`

export class PgClaimStore {
  constructor(private readonly pool: Pool) {}

  /**
   * Reserve (or resolve an existing) domain claim. The caller signs + finalize()s
   * only on a `reserved` result.
   */
  async reserve(p: ReserveParams): Promise<ReserveResult> {
    const client = await this.pool.connect()
    try {
      await client.query("BEGIN")

      const newDeadline = BigInt(p.nowSeconds + p.validityWindowSeconds)
      const leaseExpiry = new Date((p.nowSeconds + p.leaseSeconds) * 1000)

      // Atomic first reservation: ON CONFLICT DO NOTHING means exactly one
      // concurrent caller wins the insert; the rest fall through to the
      // existing-row path. Closes the absent-row race a bare SELECT ... FOR
      // UPDATE (which locks nothing when no row exists) left open.
      const inserted = await client.query(
        `INSERT INTO domain_claims
           (key_id, name_hash, user_address, nonce, deadline, status, attempts, lease_expires_at)
         VALUES ($1, $2, $3, $4, $5, 'reserved', 1, $6)
         ON CONFLICT (key_id, name_hash) DO NOTHING
         RETURNING nonce`,
        [
          p.keyId,
          hexToBuf(p.nameHash),
          hexToBuf(p.userAddress),
          p.freshNonce.toString(),
          newDeadline.toString(),
          leaseExpiry,
        ],
      )
      if ((inserted.rowCount ?? 0) > 0) {
        await client.query("COMMIT")
        return { kind: "reserved", nonce: p.freshNonce, deadline: newDeadline }
      }

      // A row already exists — lock it and resolve. The lock serializes every
      // existing-row transition (replay / inflight / re-drive / reissue).
      const existing = await client.query(
        `SELECT user_address, nonce, deadline, status, signature, attempts, lease_expires_at
         FROM domain_claims WHERE key_id = $1 AND name_hash = $2 FOR UPDATE`,
        [p.keyId, hexToBuf(p.nameHash)],
      )
      if (existing.rows.length === 0) {
        // ON CONFLICT proved a row exists; absence means an external delete raced
        // us (this store has no delete path). Surface it rather than crash on undefined.
        throw new Error(`reserve: conflicting row for (${p.keyId}, ${p.nameHash}) vanished before lock`)
      }
      const result = await this.resolveExistingRow(client, existing.rows[0], p, newDeadline, leaseExpiry)
      await client.query("COMMIT")
      return result
    } catch (err) {
      await client.query("ROLLBACK")
      throw err
    } finally {
      client.release()
    }
  }

  /**
   * Resolve a locked existing row. Shared by the conflict path so fresh and
   * conflict callers never diverge. Runs any state UPDATE inside the caller's
   * transaction; the caller commits.
   */
  private async resolveExistingRow(
    client: PoolClient,
    row: {
      user_address: Buffer
      nonce: string
      deadline: string
      status: string
      signature: Buffer | null
      attempts: number
      lease_expires_at: Date | string | null
    },
    p: ReserveParams,
    newDeadline: bigint,
    leaseExpiry: Date,
  ): Promise<ReserveResult> {
    // One subject per (device, name): a repeat carrying a different userAddress
    // can never re-bind onto the original subject's reservation.
    if (Buffer.compare(row.user_address, hexToBuf(p.userAddress)) !== 0) {
      return { kind: "conflict" }
    }

    const storedNonce = BigInt(row.nonce)
    const storedDeadline = BigInt(row.deadline)
    const status = row.status as "reserved" | "issued"
    const attempts = Number(row.attempts)
    const nowMs = p.nowSeconds * 1000
    const leaseLive =
      row.lease_expires_at != null && new Date(row.lease_expires_at).getTime() > nowMs
    const inWindow = storedDeadline > BigInt(p.nowSeconds)

    if (status === "issued" && inWindow) {
      return {
        kind: "issued",
        nonce: storedNonce,
        deadline: storedDeadline,
        signature: bufToHex(row.signature as Buffer),
      }
    }

    if (status === "reserved" && leaseLive) {
      return { kind: "inflight" }
    }

    if (status === "reserved" && inWindow) {
      // Abandoned lease, nonce still valid -> re-drive with the SAME nonce.
      if (attempts >= p.maxAttempts) return { kind: "exhausted" }
      await client.query(
        `UPDATE domain_claims SET attempts = attempts + 1, lease_expires_at = $3
         WHERE key_id = $1 AND name_hash = $2`,
        [p.keyId, hexToBuf(p.nameHash), leaseExpiry],
      )
      return { kind: "reserved", nonce: storedNonce, deadline: storedDeadline }
    }

    // Expired (issued-expired or reserved-expired) -> reissue with a fresh nonce/window.
    if (attempts >= p.maxAttempts) return { kind: "exhausted" }
    await client.query(
      `UPDATE domain_claims
         SET nonce = $3, deadline = $4, status = 'reserved', signature = NULL,
             attempts = attempts + 1, lease_expires_at = $5
       WHERE key_id = $1 AND name_hash = $2`,
      [p.keyId, hexToBuf(p.nameHash), p.freshNonce.toString(), newDeadline.toString(), leaseExpiry],
    )
    return { kind: "reserved", nonce: p.freshNonce, deadline: newDeadline }
  }

  /**
   * Finalize a reserved claim with the produced signature, but only if the row
   * still holds the exact (nonce, deadline) that was signed — a slow signer can
   * otherwise attach a stale signature onto a row another request re-issued.
   * A 0-rowcount finalize means the reservation moved on (`superseded`); the
   * caller must not return the now-stale signature.
   */
  async finalize(
    keyId: string,
    nameHash: Hex,
    nonce: bigint,
    deadline: bigint,
    signature: Hex,
  ): Promise<FinalizeResult> {
    const result = await this.pool.query(
      `UPDATE domain_claims SET status = 'issued', signature = $5
       WHERE key_id = $1 AND name_hash = $2 AND status = 'reserved'
         AND nonce = $3 AND deadline = $4`,
      [keyId, hexToBuf(nameHash), nonce.toString(), deadline.toString(), hexToBuf(signature)],
    )
    return (result.rowCount ?? 0) > 0 ? { kind: "finalized" } : { kind: "superseded" }
  }
}
