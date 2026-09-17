/**
 * PgClaimStore — the durable two-phase ledger for the domainOwner's NameClaim
 * signatures (a2). Hardened lifecycle (plan §4.6): RESERVE before the sign, ISSUE
 * after, so a crash between can't leak an unrecorded signature.
 *
 * The security-critical existing-row decision (conflict / replay / inflight /
 * re-drive / reissue / exhausted) lives in `decideRow`: an issued+in-window claim
 * replays; while it is live a same-(device,name) repeat for a different subject is
 * refused (conflict), never re-signed — only a post-expiry repeat reissues.
 *
 * Rows are transient: `cleanupExpired` drops them past deadline + grace (the chain
 * enforces expiry, nonce burn, and name uniqueness on its own), which also makes
 * `attempts` a per-retention-cycle cap rather than a lifetime one — a credentialed
 * caller may spend it again once its row is swept. `user_address` is stored as a
 * keyed digest, never raw — it is only ever compared for equality. `key_id` carries
 * a credential-kind prefix ("bootstrap-key:" / "test:") so the two subject spaces
 * cannot collide.
 */

import type { Pool, PoolClient } from "pg"
import type { Address, Hex } from "viem"

import { rollbackQuietly } from "../db/rollbackQuietly.js"
import type { IdentityHasher } from "./identityHash.js"

/** Rows removed per sweep pass; bounds the statement's cost. */
const CLEANUP_BATCH = 1_000
/** How long past its deadline a claim row is kept. */
const RETENTION_GRACE_SECONDS = 86_400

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

type RowDecisionKind = "conflict" | "replay" | "inflight" | "redrive" | "reissue" | "exhausted"

interface ExistingRowState {
  subjectMatches: boolean
  status: "reserved" | "issued"
  inWindow: boolean
  leaseLive: boolean
  attempts: number
}

/**
 * The existing-row decision. A repeat carrying a different subject can never re-bind onto a
 * LIVE grant (conflict) — but once the window has lapsed the stored signature is unusable
 * on-chain (the Registry enforces the deadline in block time), so holding the row against the
 * new address protects nothing: it only wedges a device that re-derived a different account
 * (wallet reset under a surviving keyId) until the retention sweep. An expired row therefore
 * reissues to whichever subject asks, adopting its address; the attempts cap still applies, so
 * a takeover spends from the same per-(device,name) budget. An issued+in-window grant replays.
 * A live lease means a first attempt is mid-sign (inflight). An abandoned lease with the window
 * still open re-drives the same reservation; anything expired reissues a fresh one; all cap on
 * attempts.
 */
function decideRow(s: ExistingRowState, maxAttempts: number): { kind: RowDecisionKind } {
  if (!s.subjectMatches && s.inWindow) return { kind: "conflict" }
  if (!s.subjectMatches) return { kind: s.attempts >= maxAttempts ? "exhausted" : "reissue" }
  if (s.status === "issued" && s.inWindow) return { kind: "replay" }
  if (s.status === "reserved" && s.leaseLive) return { kind: "inflight" }
  if (s.status === "reserved" && s.inWindow) {
    return { kind: s.attempts >= maxAttempts ? "exhausted" : "redrive" }
  }
  return { kind: s.attempts >= maxAttempts ? "exhausted" : "reissue" }
}

const hexToBuf = (h: Hex): Buffer => Buffer.from(h.slice(2), "hex")
const bufToHex = (b: Buffer): Hex => `0x${b.toString("hex")}`

/** A conflicting row that vanished before the lock; the caller retries on a fresh connection. */
const SWEPT = "swept" as const

export class PgClaimStore {
  constructor(private readonly pool: Pool, private readonly hasher: IdentityHasher) {}

  private addressDigest(address: Address): Buffer {
    return this.hasher.hash("domain-claims:user-address", hexToBuf(address))
  }

  /**
   * Reserve (or resolve an existing) domain claim. The caller signs + finalize()s
   * only on a `reserved` result.
   */
  async reserve(p: ReserveParams): Promise<ReserveResult> {
    const first = await this.attemptReserve(p)
    if (first !== SWEPT) return first
    // The conflicting row was deleted between the insert probe and the lock, so the retry's own
    // insert wins. Retried once: a second miss is a real fault, not a race worth absorbing.
    const second = await this.attemptReserve(p)
    if (second !== SWEPT) return second
    throw new Error(`reserve: conflicting row for (${p.keyId}, ${p.nameHash}) vanished twice`)
  }

  /** One transaction's worth of the reserve. `SWEPT` means the conflicting row is gone. */
  private async attemptReserve(p: ReserveParams): Promise<ReserveResult | typeof SWEPT> {
    const client = await this.pool.connect()
    // A dead checked-out connection emits `error`; unheard, that crashes the process.
    let connErrored = false
    const onConnError = () => {
      connErrored = true
    }
    client.on("error", onConnError)
    let rollbackFailed = false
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
          this.addressDigest(p.userAddress),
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
        // ON CONFLICT takes no lock on the conflicting row, so the retention sweep (or migration
        // 008) can delete it in this gap. Hand back to the caller, which retries on a fresh
        // connection — recursing here would hold this one for the whole retry.
        await client.query("COMMIT")
        return SWEPT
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
      rollbackFailed = !(await rollbackQuietly(client))
      throw err
    } finally {
      client.removeListener("error", onConnError)
      // Destroy on teardown failure only — never on the thrown value, which may be falsy.
      client.release(rollbackFailed || connErrored ? true : undefined)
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
        subjectMatches: Buffer.compare(row.user_address, this.addressDigest(p.userAddress)) === 0,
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
        // Expired (issued-expired or reserved-expired) -> fresh nonce/window. The address is
        // re-stamped: past the window a different subject may take the row over (decideRow), and
        // the same-subject case writes back its own digest.
        await client.query(
          `UPDATE domain_claims
             SET nonce = $3, deadline = $4, status = 'reserved', signature = NULL,
                 attempts = attempts + 1, lease_expires_at = $5, created_at = now(),
                 user_address = $6
           WHERE key_id = $1 AND name_hash = $2`,
          [
            p.keyId,
            hexToBuf(p.nameHash),
            p.freshNonce.toString(),
            newDeadline.toString(),
            leaseExpiry,
            this.addressDigest(p.userAddress),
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

  /** Every name claimed under `keyId`, whatever the row's status or deadline. */
  async nameHashesFor(keyId: string): Promise<Hex[]> {
    const result = await this.pool.query<{ name_hash: Buffer }>(
      "SELECT name_hash FROM domain_claims WHERE key_id = $1",
      [keyId],
    )
    return result.rows.map((row) => bufToHex(row.name_hash))
  }

  /** The names under `keyId` whose claim was signed: a `reserved` row whose sign never finished
   * is not one. Deadline is not a condition, since an issued claim stays a completed one. */
  async issuedNameHashesFor(keyId: string): Promise<Hex[]> {
    const result = await this.pool.query<{ name_hash: Buffer }>(
      "SELECT name_hash FROM domain_claims WHERE key_id = $1 AND status = 'issued'",
      [keyId],
    )
    return result.rows.map((row) => bufToHex(row.name_hash))
  }

  /**
   * Delete a batch of rows past deadline + grace, oldest first. Bounded per sweep; `SKIP LOCKED`
   * keeps a sweep from blocking a concurrent reserve holding the row lock.
   *
   * Both clocks must agree the row is dead. `deadline` is chain time (the Registry enforces it in
   * block time) while the sweep runs on DB wall time, and the two are independent: a lagging L1
   * head would otherwise make freshly-signed rows look long expired and delete live grants. The
   * wall-clock `created_at` floor is the guard — a row younger than the grace period is never
   * swept whatever the chain says. Reissue refreshes that floor, so it tracks the current claim
   * cycle rather than the row's first one.
   */
  async cleanupExpired(limit = CLEANUP_BATCH): Promise<number> {
    const result = await this.pool.query(
      `DELETE FROM domain_claims c
        USING (
          SELECT key_id, name_hash FROM domain_claims
           WHERE deadline < EXTRACT(EPOCH FROM now()) - $2
             AND created_at < now() - make_interval(secs => $2)
           ORDER BY deadline
           LIMIT $1
           FOR UPDATE SKIP LOCKED
        ) victim
        WHERE c.key_id = victim.key_id AND c.name_hash = victim.name_hash`,
      [limit, RETENTION_GRACE_SECONDS],
    )
    return result.rowCount ?? 0
  }
}
