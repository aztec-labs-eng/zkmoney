/**
 * PgClaimStore — the durable two-phase ledger for the domainOwner's NameClaim
 * signatures (a2). Hardened lifecycle (plan §4.6): RESERVE before the sign, ISSUE
 * after, so a crash between can't leak an unrecorded signature.
 *
 * The security-critical existing-row decision (conflict / nonce_taken / replay / inflight /
 * re-drive / reissue / exhausted) lives in `decideRow`: an issued+in-window claim
 * replays under its own nonce; while it is live a same-(device,name) repeat for a different
 * subject is refused (conflict), never re-signed — only a post-expiry repeat reissues to it.
 *
 * The caller picks each claim's nonce. No two rows hold one nonce (`domain_claims_nonce_idx`): a
 * second signature over a pending nonce could be burned on L1 before its holder registers. A row
 * that takes another nonce keeps the one it replaced in `past_nonces` and is refused it, so a
 * replayed request cannot move the row back. The replaced nonce is free for other rows: it carried
 * a claim the wallet gave up.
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
/** Postgres unique_violation. */
const PG_UNIQUE_VIOLATION = "23505"

export type ReserveResult =
  | { kind: "issued"; nonce: bigint; deadline: bigint; signature: Hex }
  | { kind: "reserved"; nonce: bigint; deadline: bigint }
  | { kind: "inflight" }
  | { kind: "exhausted" }
  | { kind: "conflict" }
  | { kind: "nonce_taken" }

export type FinalizeResult = { kind: "finalized" } | { kind: "superseded" }

export interface ReserveParams {
  keyId: string
  nameHash: Hex
  userAddress: Address
  /** The nonce the claim must carry. */
  nonce: bigint
  nowSeconds: number
  validityWindowSeconds: number
  leaseSeconds: number
  maxAttempts: number
}

type RowDecisionKind =
  | "conflict"
  | "nonce_taken"
  | "replay"
  | "inflight"
  | "redrive"
  | "reissue"
  | "exhausted"

interface ExistingRowState {
  subjectMatches: boolean
  /** The requested nonce: the row's own, one it replaced, one another row holds, or a free one. */
  nonce: "current" | "past" | "taken" | "fresh"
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
 * a takeover spends from the same per-(device,name) budget. A nonce the row replaced or another
 * row holds is refused (nonce_taken) before the lease and the cap are read, and spends nothing: a
 * caller trying its nonces in turn must reach the one its row holds. A live lease means a first
 * attempt is mid-sign (inflight). Under the row's own nonce an issued+in-window grant replays,
 * and an abandoned lease with the window still open re-drives the same reservation. Anything else
 * reissues a fresh window under the requested nonce: an expired row, or a live one asked for a
 * nonce no row holds. Re-drive and reissue cap on attempts.
 */
function decideRow(s: ExistingRowState, maxAttempts: number): { kind: RowDecisionKind } {
  if (!s.subjectMatches && s.inWindow) return { kind: "conflict" }
  if (s.nonce === "past" || s.nonce === "taken") return { kind: "nonce_taken" }
  const capped = (kind: "redrive" | "reissue") =>
    s.attempts >= maxAttempts ? ({ kind: "exhausted" } as const) : { kind }
  if (!s.subjectMatches) return capped("reissue")
  if (s.status === "reserved" && s.leaseLive) return { kind: "inflight" }
  if (s.nonce === "current" && s.inWindow) {
    return s.status === "issued" ? { kind: "replay" } : capped("redrive")
  }
  return capped("reissue")
}

const hexToBuf = (h: Hex): Buffer => Buffer.from(h.slice(2), "hex")
const bufToHex = (b: Buffer): Hex => `0x${b.toString("hex")}`

/** A conflicting row that vanished before the lock; the caller retries on a fresh connection. */
const SWEPT = "swept" as const

/** Another row holds the nonce an insert or a reissue asked for. */
const isNonceCollision = (err: unknown): boolean =>
  typeof err === "object" &&
  err !== null &&
  (err as { code?: string }).code === PG_UNIQUE_VIOLATION &&
  (err as { constraint?: string }).constraint === "domain_claims_nonce_idx"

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
          p.nonce.toString(),
          newDeadline.toString(),
          leaseExpiry,
        ],
      )
      if ((inserted.rowCount ?? 0) > 0) {
        await client.query("COMMIT")
        return { kind: "reserved", nonce: p.nonce, deadline: newDeadline }
      }

      // A row already exists — lock it and resolve. The lock serializes every
      // existing-row transition (replay / inflight / re-drive / reissue). nonce_held reads whether
      // any row holds the requested nonce; one that commits later is caught by the index.
      const existing = await client.query(
        `SELECT user_address, nonce, deadline, status, signature, attempts, lease_expires_at,
                $3::numeric = ANY (past_nonces) AS nonce_replaced,
                EXISTS (SELECT 1 FROM domain_claims held WHERE held.nonce = $3::numeric)
                  AS nonce_held
         FROM domain_claims WHERE key_id = $1 AND name_hash = $2 FOR UPDATE`,
        [p.keyId, hexToBuf(p.nameHash), p.nonce.toString()],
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
      // The database refused the nonce and the rollback left the ledger as it was.
      if (isNonceCollision(err)) return { kind: "nonce_taken" }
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
      nonce_replaced: boolean
      nonce_held: boolean
    },
    p: ReserveParams,
    newDeadline: bigint,
    leaseExpiry: Date,
  ): Promise<ReserveResult> {
    const storedNonce = BigInt(row.nonce)
    const storedDeadline = BigInt(row.deadline)
    const nowMs = p.nowSeconds * 1000
    const otherNonce = row.nonce_replaced ? "past" : row.nonce_held ? "taken" : "fresh"
    const decision = decideRow(
      {
        subjectMatches: Buffer.compare(row.user_address, this.addressDigest(p.userAddress)) === 0,
        nonce: storedNonce === p.nonce ? "current" : otherNonce,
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
      case "nonce_taken":
        return { kind: "nonce_taken" }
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
        // A fresh window under the requested nonce; a nonce it replaces joins past_nonces. The
        // address is re-stamped: past the window a different subject may take the row over
        // (decideRow), and the same-subject case writes back its own digest.
        await client.query(
          `UPDATE domain_claims
             SET past_nonces = CASE WHEN nonce = $3::numeric THEN past_nonces
                                    ELSE array_append(past_nonces, nonce) END,
                 nonce = $3::numeric, deadline = $4, status = 'reserved', signature = NULL,
                 attempts = attempts + 1, lease_expires_at = $5, created_at = now(),
                 user_address = $6
           WHERE key_id = $1 AND name_hash = $2`,
          [
            p.keyId,
            hexToBuf(p.nameHash),
            p.nonce.toString(),
            newDeadline.toString(),
            leaseExpiry,
            this.addressDigest(p.userAddress),
          ],
        )
        return { kind: "reserved", nonce: p.nonce, deadline: newDeadline }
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
