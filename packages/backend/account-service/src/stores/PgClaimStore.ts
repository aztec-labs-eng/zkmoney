import type { Pool, PoolClient } from "pg"
import type { Address, Hex } from "viem"

import { rollbackQuietly } from "../db/rollbackQuietly.js"
import type { IdentityHasher } from "./identityHash.js"

const CLEANUP_BATCH = 1_000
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

const SWEPT = "swept" as const

export class PgClaimStore {
  constructor(private readonly pool: Pool, private readonly hasher: IdentityHasher) {}

  private addressDigest(address: Address): Buffer {
    return this.hasher.hash("domain-claims:user-address", hexToBuf(address))
  }

  async reserve(p: ReserveParams): Promise<ReserveResult> {
    const first = await this.attemptReserve(p)
    if (first !== SWEPT) return first
    const second = await this.attemptReserve(p)
    if (second !== SWEPT) return second
    throw new Error(`reserve: conflicting row for (${p.keyId}, ${p.nameHash}) vanished twice`)
  }

  private async attemptReserve(p: ReserveParams): Promise<ReserveResult | typeof SWEPT> {
    const client = await this.pool.connect()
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

      const existing = await client.query(
        `SELECT user_address, nonce, deadline, status, signature, attempts, lease_expires_at
         FROM domain_claims WHERE key_id = $1 AND name_hash = $2 FOR UPDATE`,
        [p.keyId, hexToBuf(p.nameHash)],
      )
      if (existing.rows.length === 0) {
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
        await client.query(
          `UPDATE domain_claims SET attempts = attempts + 1, lease_expires_at = $3
           WHERE key_id = $1 AND name_hash = $2`,
          [p.keyId, hexToBuf(p.nameHash), leaseExpiry],
        )
        return { kind: "reserved", nonce: storedNonce, deadline: storedDeadline }
      case "reissue":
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

  async nameHashesFor(keyId: string): Promise<Hex[]> {
    const result = await this.pool.query<{ name_hash: Buffer }>(
      "SELECT name_hash FROM domain_claims WHERE key_id = $1",
      [keyId],
    )
    return result.rows.map((row) => bufToHex(row.name_hash))
  }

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
