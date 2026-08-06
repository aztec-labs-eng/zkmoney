/**
 * PgClaimStore — the durable two-phase ledger for the domainOwner's NameClaim
 * signatures (a2). Hardened lifecycle (plan §4.6): RESERVE before the sign, ISSUE
 * after, so a crash between can't leak an unrecorded signature.
 *
 * The security-critical existing-row decision (conflict / replay / inflight /
 * re-drive / reissue / exhausted) lives in `decideRow`: an issued+in-window claim
 * replays; while it is live a same-(device,name) repeat for a different subject is
 * refused (conflict), never re-signed — only a post-expiry repeat reissues. X-session
 * subjects additionally consume one subject-global quota row, so changing only the
 * requested name cannot mint another grant for the same X account.
 */

import type { Pool, PoolClient } from "pg"
import type { Address, Hex } from "viem"

export type ReserveResult =
  | { kind: "issued"; nonce: bigint; deadline: bigint; signature: Hex }
  | { kind: "reserved"; nonce: bigint; deadline: bigint }
  | { kind: "inflight" }
  | { kind: "exhausted" }
  | { kind: "conflict" }
  | { kind: "quota_exceeded" }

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

type RowDecisionKind = "conflict" | "replay" | "inflight" | "redrive" | "reissue" | "exhausted"

interface ExistingRowState {
  subjectMatches: boolean
  status: "reserved" | "issued"
  inWindow: boolean
  leaseLive: boolean
  attempts: number
}

/**
 * The existing-row decision. A repeat carrying a different subject can never
 * re-bind onto the original (conflict). An issued+in-window grant replays. A live
 * lease means a first attempt is mid-sign (inflight). An abandoned lease with the
 * window still open re-drives the same reservation; anything expired reissues a
 * fresh one; both cap on attempts.
 */
function decideRow(s: ExistingRowState, maxAttempts: number): { kind: RowDecisionKind } {
  if (!s.subjectMatches) return { kind: "conflict" }
  if (s.status === "issued" && s.inWindow) return { kind: "replay" }
  if (s.status === "reserved" && s.leaseLive) return { kind: "inflight" }
  if (s.status === "reserved" && s.inWindow) {
    return { kind: s.attempts >= maxAttempts ? "exhausted" : "redrive" }
  }
  return { kind: s.attempts >= maxAttempts ? "exhausted" : "reissue" }
}

const hexToBuf = (h: Hex): Buffer => Buffer.from(h.slice(2), "hex")
const bufToHex = (b: Buffer): Hex => `0x${b.toString("hex")}`
const isXSubject = (keyId: string): boolean => keyId.startsWith("x_")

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
      const nameHash = hexToBuf(p.nameHash)
      const userAddress = hexToBuf(p.userAddress)
      const subjectGlobalQuota = isXSubject(p.keyId)

      if (subjectGlobalQuota) {
        // Serialize concurrent reservations for one X subject so a two-name race resolves to a
        // single grant + quota_exceeded, not a raw unique-index violation on the partial index.
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [p.keyId])
      }

      // Atomic first reservation: ON CONFLICT DO NOTHING means exactly one
      // concurrent caller wins the insert; the rest fall through to the
      // existing-row path. Closes the absent-row race a bare SELECT ... FOR
      // UPDATE (which locks nothing when no row exists) left open. X subjects
      // also conflict on key_id alone via the partial unique index added in
      // 006_x_subject_domain_claim_quota.sql.
      const onConflict = subjectGlobalQuota
        ? "ON CONFLICT DO NOTHING"
        : "ON CONFLICT (key_id, name_hash) DO NOTHING"
      const inserted = await client.query(
        `INSERT INTO domain_claims
           (key_id, name_hash, user_address, nonce, deadline, status, attempts, lease_expires_at)
         VALUES ($1, $2, $3, $4, $5, 'reserved', 1, $6)
         ${onConflict}
         RETURNING nonce`,
        [
          p.keyId,
          nameHash,
          userAddress,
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
        subjectGlobalQuota
          ? `SELECT name_hash, user_address, nonce, deadline, status, signature, attempts, lease_expires_at
             FROM domain_claims WHERE key_id = $1 FOR UPDATE`
          : `SELECT name_hash, user_address, nonce, deadline, status, signature, attempts, lease_expires_at
             FROM domain_claims WHERE key_id = $1 AND name_hash = $2 FOR UPDATE`,
        subjectGlobalQuota ? [p.keyId] : [p.keyId, nameHash],
      )
      if (existing.rows.length === 0) {
        // ON CONFLICT proved a row exists; absence means an external delete raced
        // us (this store has no delete path). Surface it rather than crash on undefined.
        throw new Error(
          `reserve: conflicting row for (${p.keyId}, ${p.nameHash}) vanished before lock`,
        )
      }
      // An existing row for this X subject under a different name means the one-per-subject quota
      // is already spent - refuse, don't mint a second grant. A same-name row falls through to the
      // idempotent replay/reissue path below.
      if (
        subjectGlobalQuota &&
        existing.rows.some((row) => Buffer.compare(row.name_hash, nameHash) !== 0)
      ) {
        await client.query("COMMIT")
        return { kind: "quota_exceeded" }
      }
      const result = await this.resolveDomainRow(
        client,
        existing.rows[0],
        p,
        newDeadline,
        leaseExpiry,
      )
      await client.query("COMMIT")
      return result
    } catch (err) {
      await client.query("ROLLBACK")
      throw err
    } finally {
      client.release()
    }
  }

  private async resolveDomainRow(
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
    const storedNonce = BigInt(row.nonce)
    const storedDeadline = BigInt(row.deadline)
    const nowMs = p.nowSeconds * 1000
    const decision = decideRow(
      {
        subjectMatches: Buffer.compare(row.user_address, hexToBuf(p.userAddress)) === 0,
        status: row.status as "reserved" | "issued",
        inWindow: storedDeadline > BigInt(p.nowSeconds),
        leaseLive: row.lease_expires_at != null && new Date(row.lease_expires_at).getTime() > nowMs,
        attempts: Number(row.attempts),
      },
      p.maxAttempts,
    )

    switch (decision.kind) {
      case "conflict":
        return { kind: "conflict" }
      case "replay":
        return {
          kind: "issued",
          nonce: storedNonce,
          deadline: storedDeadline,
          signature: bufToHex(row.signature as Buffer),
        }
      case "inflight":
        return { kind: "inflight" }
      case "exhausted":
        return { kind: "exhausted" }
      case "redrive":
        // Abandoned lease, nonce still valid -> re-drive with the SAME nonce.
        await client.query(
          `UPDATE domain_claims SET attempts = attempts + 1, lease_expires_at = $3
           WHERE key_id = $1 AND name_hash = $2`,
          [p.keyId, hexToBuf(p.nameHash), leaseExpiry],
        )
        return { kind: "reserved", nonce: storedNonce, deadline: storedDeadline }
      case "reissue":
        // Expired (issued-expired or reserved-expired) -> fresh nonce/window.
        await client.query(
          `UPDATE domain_claims
             SET nonce = $3, deadline = $4, status = 'reserved', signature = NULL,
                 attempts = attempts + 1, lease_expires_at = $5
           WHERE key_id = $1 AND name_hash = $2`,
          [
            p.keyId,
            hexToBuf(p.nameHash),
            p.freshNonce.toString(),
            newDeadline.toString(),
            leaseExpiry,
          ],
        )
        return { kind: "reserved", nonce: p.freshNonce, deadline: newDeadline }
    }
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
