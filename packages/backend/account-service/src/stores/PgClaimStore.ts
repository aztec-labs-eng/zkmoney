/**
 * PgClaimStore — durable two-phase ledgers for the operator's signed grants. Two
 * tables share one hardened lifecycle (plan §4.6): RESERVE before the sign, ISSUE
 * after, so a crash between can't leak an unrecorded signature.
 *
 *   - domain_claims      — domainOwner NameClaim signatures (a2). Subject = the L1
 *                          account; payload = the EIP-712 signature.
 *   - sponsorship_claims — paymaster sponsorship grants (a1). Subject = the
 *                          account; payload = {paymaster_and_data, user_op_hash}.
 *
 * The security-critical existing-row decision (conflict / replay / inflight /
 * re-drive / reissue / exhausted) lives once in `decideRow`. The only per-ledger
 * difference is what counts as a replay: domain replays any issued+in-window row;
 * sponsorship replays only when the incoming op's full fingerprint (`user_op_hash`,
 * since the paymaster sig binds the whole op) exact-matches the stored one. While a
 * grant is still live, a same-(device,name) repeat with different gas/calldata/nonce
 * is refused (conflict), never a second grant — only a post-expiry repeat reissues.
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
  /**
   * An issued in-window claim with less than this remaining is refreshed (fresh nonce/deadline,
   * no attempt consumed) instead of replayed, so the sponsor's per-op grant cap always has a
   * usable deadline to work against. Unset disables refresh.
   */
  refreshThresholdSeconds?: number
}

export interface ReserveSponsorshipParams {
  keyId: string
  nameHash: Hex
  account: Address
  /**
   * A stable fingerprint over the client-controlled unsigned op fields. The
   * paymaster sig binds the whole op, so an exact repeat replays the stored grant;
   * a repeat with different fields while the grant is live is refused (conflict),
   * and reissue happens only after the window expires. (Not the final getUserOpHash
   * — that isn't known pre-sign and varies with the validity window the server picks
   * each request.)
   */
  userOpHash: Hex
  nowSeconds: number
  validityWindowSeconds: number
  leaseSeconds: number
  maxAttempts: number
  /** Per-device distinct-name signup quota (§4.2). */
  quotaPerDevice: number
  /**
   * The op nonce PaymasterService proved consumed on-chain (EntryPoint.getNonce) for the grant
   * it peeked. Honored only if the row STILL holds exactly this nonce inside the locked reserve
   * transaction — a concurrent reissue+finalize between peek and lock changes op_nonce, so a
   * stale proof falls back to conflict rather than minting a second live grant.
   */
  provenConsumedOpNonce?: bigint
}

export type ReserveSponsorshipResult =
  | { kind: "issued"; paymasterAndData: Hex; validUntil: bigint }
  | { kind: "reserved"; validUntil: bigint }
  | { kind: "inflight" }
  | { kind: "exhausted" }
  | { kind: "conflict" }
  | { kind: "quota_exceeded" }

export type FinalizeSponsorshipResult = { kind: "finalized" } | { kind: "superseded" }

type RowDecisionKind = "conflict" | "replay" | "refresh" | "inflight" | "redrive" | "reissue" | "exhausted"

interface ExistingRowState {
  subjectMatches: boolean
  status: "reserved" | "issued"
  inWindow: boolean
  leaseLive: boolean
  attempts: number
  /** Whether an issued+in-window row may be replayed (domain: always; sponsorship: fingerprint match). */
  replayMatches: boolean
  /**
   * Domain rows only: an issued in-window claim whose remaining deadline is too short for a
   * fresh sponsorship grant is refreshed (fresh nonce/deadline) instead of replayed — a server
   * policy decision, so it does NOT consume an attempt.
   */
  refreshEligible: boolean
  /**
   * Sponsorship rows only: the stored grant's op nonce is already consumed on-chain, so the old
   * paymaster signature can never validate again — a mismatching fingerprint may reissue
   * without minting a second live burn capability.
   */
  storedNonceConsumed: boolean
}

/**
 * The shared existing-row decision. A repeat carrying a different subject can
 * never re-bind onto the original (conflict). An issued+in-window grant replays
 * only when `replayMatches`; a mismatching repeat while it's live is a conflict —
 * a second live grant can't be minted — unless the stored grant is provably dead
 * (`storedNonceConsumed`). A live lease means a first attempt is mid-sign
 * (inflight). An abandoned lease with the window still open re-drives the same
 * reservation; anything expired reissues a fresh one; both cap on attempts.
 */
function decideRow(s: ExistingRowState, maxAttempts: number): { kind: RowDecisionKind } {
  if (!s.subjectMatches) return { kind: "conflict" }
  if (s.status === "issued" && s.inWindow) {
    if (s.replayMatches) return { kind: s.refreshEligible ? "refresh" : "replay" }
    if (s.storedNonceConsumed) return { kind: s.attempts >= maxAttempts ? "exhausted" : "reissue" }
    return { kind: "conflict" }
  }
  if (s.status === "reserved" && s.leaseLive) return { kind: "inflight" }
  if (s.status === "reserved" && s.inWindow) {
    return { kind: s.attempts >= maxAttempts ? "exhausted" : "redrive" }
  }
  return { kind: s.attempts >= maxAttempts ? "exhausted" : "reissue" }
}

const hexToBuf = (h: Hex): Buffer => Buffer.from(h.slice(2), "hex")
const bufToHex = (b: Buffer): Hex => `0x${b.toString("hex")}`

export class PgClaimStore {
  constructor(private readonly pool: Pool) {}

  // ── domain_claims (a2) ───────────────────────────────────────────────────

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
      const result = await this.resolveDomainRow(client, existing.rows[0], p, newDeadline, leaseExpiry)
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
    const inWindow = storedDeadline > BigInt(p.nowSeconds)
    const decision = decideRow(
      {
        subjectMatches: Buffer.compare(row.user_address, hexToBuf(p.userAddress)) === 0,
        status: row.status as "reserved" | "issued",
        inWindow,
        leaseLive: row.lease_expires_at != null && new Date(row.lease_expires_at).getTime() > nowMs,
        attempts: Number(row.attempts),
        replayMatches: true,
        refreshEligible:
          p.refreshThresholdSeconds !== undefined &&
          inWindow &&
          storedDeadline - BigInt(p.nowSeconds) < BigInt(p.refreshThresholdSeconds),
        storedNonceConsumed: false,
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
      case "refresh":
        // Server-policy refresh (remaining deadline too short for a fresh grant): fresh
        // nonce/deadline WITHOUT consuming an attempt — this is not a client retry.
        await client.query(
          `UPDATE domain_claims
             SET nonce = $3, deadline = $4, status = 'reserved', signature = NULL,
                 lease_expires_at = $5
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

  // ── sponsorship_claims (a1) ──────────────────────────────────────────────

  /**
   * Reserve (or resolve an existing) sponsorship grant. Serialized per device by a
   * `pg_advisory_xact_lock(hashtext(key_id))` so the per-device distinct-name quota
   * count + insert is atomic across the device's names (the (key_id,name_hash) row
   * lock alone only covers one name). The caller signs + finalizeSponsorship()s
   * only on a `reserved` result.
   */
  async reserveSponsorship(p: ReserveSponsorshipParams): Promise<ReserveSponsorshipResult> {
    const client = await this.pool.connect()
    try {
      await client.query("BEGIN")
      // Serialize every reserve for this device — quota COUNT + INSERT must be atomic.
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [p.keyId])

      const validUntil = BigInt(p.nowSeconds + p.validityWindowSeconds)
      const leaseExpiry = new Date((p.nowSeconds + p.leaseSeconds) * 1000)

      const existing = await client.query(
        `SELECT account, valid_until, status, paymaster_and_data, user_op_hash, op_nonce, attempts, lease_expires_at
         FROM sponsorship_claims WHERE key_id = $1 AND name_hash = $2`,
        [p.keyId, hexToBuf(p.nameHash)],
      )

      if (existing.rows.length === 0) {
        // A new name for this device — enforce the distinct-name quota. Abandoned
        // (expired-lease) reservations don't count; issued + live-reserved do.
        const counted = await client.query(
          `SELECT count(*)::int AS n FROM sponsorship_claims
           WHERE key_id = $1
             AND (status = 'issued' OR (status = 'reserved' AND lease_expires_at > to_timestamp($2)))`,
          [p.keyId, p.nowSeconds],
        )
        if ((counted.rows[0].n as number) >= p.quotaPerDevice) {
          await client.query("ROLLBACK")
          return { kind: "quota_exceeded" }
        }
        await client.query(
          `INSERT INTO sponsorship_claims
             (key_id, name_hash, account, valid_until, status, attempts, lease_expires_at)
           VALUES ($1, $2, $3, $4, 'reserved', 1, $5)`,
          [p.keyId, hexToBuf(p.nameHash), hexToBuf(p.account), validUntil.toString(), leaseExpiry],
        )
        await client.query("COMMIT")
        return { kind: "reserved", validUntil }
      }

      const result = this.resolveSponsorshipRow(existing.rows[0], p, validUntil, leaseExpiry, client)
      const resolved = await result
      await client.query("COMMIT")
      return resolved
    } catch (err) {
      await client.query("ROLLBACK")
      throw err
    } finally {
      client.release()
    }
  }

  private async resolveSponsorshipRow(
    row: {
      account: Buffer
      valid_until: string
      status: string
      paymaster_and_data: Buffer | null
      user_op_hash: Buffer | null
      op_nonce: string | null
      attempts: number
      lease_expires_at: Date | string | null
    },
    p: ReserveSponsorshipParams,
    newValidUntil: bigint,
    leaseExpiry: Date,
    client: PoolClient,
  ): Promise<ReserveSponsorshipResult> {
    const storedValidUntil = BigInt(row.valid_until)
    const nowMs = p.nowSeconds * 1000
    const fingerprintMatches =
      row.user_op_hash != null && Buffer.compare(row.user_op_hash, hexToBuf(p.userOpHash)) === 0

    // The consumed-nonce proof is trusted only when the row still holds the exact nonce it was
    // proven against — a concurrent reissue+finalize changes op_nonce, invalidating a stale proof.
    const storedNonceConsumed =
      p.provenConsumedOpNonce !== undefined &&
      row.op_nonce !== null &&
      BigInt(row.op_nonce) === p.provenConsumedOpNonce

    const decision = decideRow(
      {
        subjectMatches: Buffer.compare(row.account, hexToBuf(p.account)) === 0,
        status: row.status as "reserved" | "issued",
        inWindow: storedValidUntil > BigInt(p.nowSeconds),
        leaseLive: row.lease_expires_at != null && new Date(row.lease_expires_at).getTime() > nowMs,
        attempts: Number(row.attempts),
        replayMatches: fingerprintMatches,
        refreshEligible: false,
        storedNonceConsumed,
      },
      p.maxAttempts,
    )

    switch (decision.kind) {
      case "conflict":
        return { kind: "conflict" }
      case "replay":
        return {
          kind: "issued",
          paymasterAndData: bufToHex(row.paymaster_and_data as Buffer),
          validUntil: storedValidUntil,
        }
      case "refresh":
        // Unreachable: refreshEligible is domain-only.
        return { kind: "conflict" }
      case "inflight":
        return { kind: "inflight" }
      case "exhausted":
        return { kind: "exhausted" }
      case "redrive":
        await client.query(
          `UPDATE sponsorship_claims SET attempts = attempts + 1, lease_expires_at = $3
           WHERE key_id = $1 AND name_hash = $2`,
          [p.keyId, hexToBuf(p.nameHash), leaseExpiry],
        )
        return { kind: "reserved", validUntil: storedValidUntil }
      case "reissue":
        await client.query(
          `UPDATE sponsorship_claims
             SET valid_until = $3, status = 'reserved', paymaster_and_data = NULL, user_op_hash = NULL,
                 op_nonce = NULL, attempts = attempts + 1, lease_expires_at = $4
           WHERE key_id = $1 AND name_hash = $2`,
          [p.keyId, hexToBuf(p.nameHash), newValidUntil.toString(), leaseExpiry],
        )
        return { kind: "reserved", validUntil: newValidUntil }
    }
  }

  /**
   * The issued, in-window sponsorship row for (keyId, nameHash), or null. Read-only: lets
   * pre-reserve policy checks (fee-floor replay exemption, the consumed-nonce proof) inspect
   * the live grant without consuming a reservation or a lease.
   */
  async getLiveSponsorship(
    keyId: string,
    nameHash: Hex,
    nowSeconds: number,
  ): Promise<{ fingerprint: Hex | null; opNonce: bigint | null; validUntil: bigint } | null> {
    const result = await this.pool.query(
      `SELECT user_op_hash, op_nonce, valid_until FROM sponsorship_claims
       WHERE key_id = $1 AND name_hash = $2 AND status = 'issued' AND valid_until > $3`,
      [keyId, hexToBuf(nameHash), nowSeconds.toString()],
    )
    if ((result.rowCount ?? 0) === 0) return null
    const row = result.rows[0] as { user_op_hash: Buffer | null; op_nonce: string | null; valid_until: string }
    return {
      fingerprint: row.user_op_hash ? bufToHex(row.user_op_hash) : null,
      opNonce: row.op_nonce !== null ? BigInt(row.op_nonce) : null,
      validUntil: BigInt(row.valid_until),
    }
  }

  /**
   * Finalize a reserved sponsorship with the produced grant, only if the row still
   * holds the exact `valid_until` that was signed (the sponsor sig binds the
   * validity window) — a stale finalize after a reissue is `superseded`.
   */
  async finalizeSponsorship(
    keyId: string,
    nameHash: Hex,
    validUntil: bigint,
    paymasterAndData: Hex,
    userOpHash: Hex,
    opNonce?: bigint,
  ): Promise<FinalizeSponsorshipResult> {
    const result = await this.pool.query(
      `UPDATE sponsorship_claims
         SET status = 'issued', paymaster_and_data = $4, user_op_hash = $5, op_nonce = $6
       WHERE key_id = $1 AND name_hash = $2 AND status = 'reserved' AND valid_until = $3`,
      [
        keyId,
        hexToBuf(nameHash),
        validUntil.toString(),
        hexToBuf(paymasterAndData),
        hexToBuf(userOpHash),
        opNonce !== undefined ? opNonce.toString() : null,
      ],
    )
    return (result.rowCount ?? 0) > 0 ? { kind: "finalized" } : { kind: "superseded" }
  }
}
