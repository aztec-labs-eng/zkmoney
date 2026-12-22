import { randomBytes } from "crypto"
import type { Pool, PoolClient } from "pg"
import type { Address, Hex } from "viem"

import { rollbackQuietly } from "../db/rollbackQuietly.js"

const CLEANUP_BATCH = 1_000
const RETENTION_GRACE_SECONDS = 86_400
const PG_UNIQUE_VIOLATION = "23505"

export interface IssuedHold {
  nameHash: Hex
  deadline: bigint
}

export type ReservationOutcome =
  | { kind: "ok"; deadline: bigint }
  | { kind: "blocked" }
  | { kind: "held-by-other" }
export type AvailabilityStatus = "available" | "reserved" | "blocked"
export type AvailabilityResult = {
  status: AvailabilityStatus
  blocked: boolean
  grantValid?: boolean
  grantBound?: boolean
}
export type TermsSchedule = { fee: bigint; minDeposit: bigint }
export type TermsGrant = {
  nonce: bigint
  fee: bigint
  minDeposit: bigint
  reduced: boolean
  ticket?: true
  drawn?: true
}
export type GrantKind = "operator" | "drawn" | "earned"
export type TicketBinding = {
  nullifier: Hex
  userAddress: Address
}
export type TermsSignContext = {
  deadline: bigint
  nowSeconds: number
  keyId: string
  ticket?: TicketBinding
  termsConsumed?: (nonce: bigint) => Promise<boolean>
}

export class TicketBoundError extends Error {
  constructor(readonly nullifier: Hex, readonly nameHash: Hex) {
    super("golden ticket is bound to a live grant for another name")
    this.name = "TicketBoundError"
  }
}

export class NameRegisteredError extends Error {
  constructor(readonly nameHash: Hex) {
    super("this name's terms were spent on chain")
    this.name = "NameRegisteredError"
  }
}

type TermsRow = {
  nonce: string
  fee: string
  min_deposit: string
  reduced: boolean
  drawn: boolean
  ticket_nullifier: Buffer | null
  retired_at: Date | null
  consumed_at: Date | null
  last_deadline: string | null
}
type BoundRow = {
  name_hash: Buffer
  nonce: string
  last_deadline: string
  consumed_at: Date | null
}

const TERMS_COLUMNS =
  "nonce, fee, min_deposit, reduced, drawn, ticket_nullifier, retired_at, consumed_at, last_deadline"
const LIVE_DRAW = "kind IN ('drawn', 'earned') AND revoked_at IS NULL AND expires_at > now()"
const REDUCED_CAP_LOCK = "SELECT pg_advisory_xact_lock(hashtext('terms_grants.reduced'))"

const hexToBuf = (h: Hex): Buffer => Buffer.from(h.slice(2), "hex")
const bufToHex = (b: Buffer): Hex => `0x${b.toString("hex")}`
const randomNonce = (): bigint => BigInt(`0x${randomBytes(32).toString("hex")}`)
const isNonceCollision = (err: unknown): boolean =>
  typeof err === "object" &&
  err !== null &&
  (err as { code?: string }).code === PG_UNIQUE_VIOLATION &&
  (err as { constraint?: string }).constraint === "terms_grants_nonce_idx"
const rowToGrant = (r: TermsRow): TermsGrant => ({
  nonce: BigInt(r.nonce),
  fee: BigInt(r.fee),
  minDeposit: BigInt(r.min_deposit),
  reduced: r.reduced,
  ...(r.ticket_nullifier !== null ? { ticket: true as const } : {}),
  ...(r.drawn ? { drawn: true as const } : {}),
})
const loweredMinimum = (row: TermsRow, reduced: TermsSchedule): bigint | null => {
  const total = reduced.fee + reduced.minDeposit
  const fee = BigInt(row.fee)
  const minDeposit = total > fee ? total - fee : 0n
  return minDeposit < BigInt(row.min_deposit) ? minDeposit : null
}

export class PgNamePolicyStore {
  constructor(private readonly pool: Pool) {}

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
    return this.underNameLock(nameHash, async (client) => {
      const drawn = await client.query(
        `SELECT 1 FROM name_grants
         WHERE name_hash = $1 AND ${LIVE_DRAW} AND used_by IS DISTINCT FROM $2`,
        [hexToBuf(nameHash), keyId],
      )
      if (drawn.rows.length > 0) return { kind: "held-by-other" }
      return this.reserve(client, nameHash, keyId, deadline, nowSeconds)
    })
  }

  private async reserve(
    client: PoolClient,
    nameHash: Hex,
    keyId: string,
    deadline: bigint,
    nowSeconds: number,
  ): Promise<ReservationOutcome> {
    const result = await client.query<{ deadline: string }>(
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

  async markIssued(nameHash: Hex, keyId: string): Promise<void> {
    await this.pool.query(
      `UPDATE name_reservations SET issued_at = COALESCE(issued_at, now())
       WHERE name_hash = $1 AND key_id = $2`,
      [hexToBuf(nameHash), keyId],
    )
  }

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

  async checkAvailability(
    nameHash: Hex,
    nowSeconds: number,
    grantTokenHash?: Buffer,
    keyId?: string,
  ): Promise<AvailabilityResult> {
    const reserved = await this.pool.query(
      `SELECT 1 FROM name_reservations WHERE name_hash = $1 AND deadline >= $2
       UNION ALL
       SELECT 1 FROM name_grants
        WHERE name_hash = $1 AND ${LIVE_DRAW} AND token_hash IS DISTINCT FROM $3`,
      [hexToBuf(nameHash), nowSeconds, grantTokenHash ?? null],
    )
    const blocked = await this.pool.query(`SELECT 1 FROM name_blocklist WHERE name_hash = $1`, [
      hexToBuf(nameHash),
    ])
    const grant = grantTokenHash
      ? (
          await this.pool.query<{ used_at: Date | null; used_by: string | null }>(
            `SELECT used_at, used_by FROM name_grants
             WHERE token_hash = $1 AND name_hash = $2 AND revoked_at IS NULL
               AND (used_at IS NOT NULL OR expires_at IS NULL OR expires_at > now())`,
            [grantTokenHash, hexToBuf(nameHash)],
          )
        ).rows[0]
      : undefined
    const grantBound = grant?.used_at != null && grant.used_by != null
    const grantValid = grantTokenHash
      ? Boolean(
          grant &&
            ((grant.used_at === null && grant.used_by === null) ||
              (grantBound && grant.used_by === keyId)),
        )
      : undefined
    const isBlocked = blocked.rows.length > 0
    return {
      status: reserved.rows.length > 0 ? "reserved" : isBlocked ? "blocked" : "available",
      blocked: isBlocked,
      ...(grantValid === undefined ? {} : { grantValid }),
      ...(grantTokenHash ? { grantBound: Boolean(grantBound) } : {}),
    }
  }

  async claimNameGrant(
    tokenHash: Buffer,
    nameHash: Hex,
    usedBy: string,
  ): Promise<GrantKind | undefined> {
    const result = await this.pool.query<{ kind: GrantKind }>(
      `UPDATE name_grants
       SET used_at = COALESCE(used_at, now()), used_by = COALESCE(used_by, $3)
       WHERE token_hash = $1 AND name_hash = $2
         AND revoked_at IS NULL
         AND $3 <> ''
         AND (used_at IS NOT NULL OR expires_at IS NULL OR expires_at > now())
         AND ((used_at IS NULL AND used_by IS NULL)
           OR (used_at IS NOT NULL AND used_by = $3))
       RETURNING kind`,
      [tokenHash, hexToBuf(nameHash), usedBy],
    )
    return result.rows[0]?.kind
  }

  async mintDrawnGrant(
    tokenHash: Buffer,
    nameHash: Hex,
    expiresAt: Date,
    nowSeconds: number,
    kind: "drawn" | "earned" = "drawn",
    earnedBy?: Buffer,
  ): Promise<boolean> {
    return this.underNameLock(nameHash, async (client) => {
      const result = await client.query(
        `INSERT INTO name_grants (token_hash, name_hash, kind, expires_at, earned_by)
         SELECT $1, $2, $5, $3, $6
          WHERE NOT EXISTS (
            SELECT 1 FROM name_reservations WHERE name_hash = $2 AND deadline >= $4)
         ON CONFLICT DO NOTHING`,
        [tokenHash, hexToBuf(nameHash), expiresAt, nowSeconds, kind, earnedBy ?? null],
      )
      return (result.rowCount ?? 0) > 0
    })
  }

  async holdsEarnedGrant(nameHash: Hex, earnedBy: Buffer): Promise<boolean> {
    const result = await this.pool.query(
      `SELECT 1 FROM name_grants
        WHERE name_hash = $1 AND kind = 'earned' AND earned_by = $2
          AND used_at IS NULL AND revoked_at IS NULL`,
      [hexToBuf(nameHash), earnedBy],
    )
    return (result.rowCount ?? 0) > 0
  }

  async revokeEarnedGrant(nameHash: Hex, earnedBy: Buffer): Promise<boolean> {
    const result = await this.pool.query(
      `UPDATE name_grants SET revoked_at = now()
        WHERE name_hash = $1 AND kind = 'earned' AND earned_by = $2
          AND used_at IS NULL AND revoked_at IS NULL`,
      [hexToBuf(nameHash), earnedBy],
    )
    return (result.rowCount ?? 0) > 0
  }

  private async underNameLock<T>(
    nameHash: Hex,
    run: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    const client = await this.pool.connect()
    try {
      await client.query("BEGIN")
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
        nameHash.toLowerCase(),
      ])
      const result = await run(client)
      await client.query("COMMIT")
      return result
    } catch (err) {
      await rollbackQuietly(client)
      throw err
    } finally {
      client.release()
    }
  }

  async drawnGrantSpentBy(nameHash: Hex, keyId: string): Promise<boolean> {
    const result = await this.pool.query(
      `SELECT 1 FROM name_grants
        WHERE name_hash = $1 AND kind IN ('drawn', 'earned') AND revoked_at IS NULL AND used_by = $2`,
      [hexToBuf(nameHash), keyId],
    )
    return result.rows.length > 0
  }

  async deleteExpiredDrawnGrants(limit = CLEANUP_BATCH): Promise<number> {
    const result = await this.pool.query(
      `DELETE FROM name_grants g
        USING (
           SELECT token_hash FROM name_grants
            WHERE kind IN ('drawn', 'earned') AND used_at IS NULL AND revoked_at IS NULL
              AND expires_at < now()
            LIMIT $1
            FOR UPDATE SKIP LOCKED
         ) victim
        WHERE g.token_hash = victim.token_hash`,
      [limit],
    )
    return result.rowCount ?? 0
  }

  async entitlementFor(subject: string): Promise<string | undefined> {
    const result = await this.pool.query(`SELECT camp FROM entitlements WHERE subject = $1`, [
      subject.toLowerCase(),
    ])
    return result.rows.length > 0 ? (result.rows[0] as { camp: string }).camp : undefined
  }

  async getOrCreateTerms(
    nameHash: Hex,
    freshNonce: bigint,
    standard: TermsSchedule,
    reduced: TermsSchedule,
    earnedTagMax: number,
    earned: boolean,
    sign?: TermsSignContext,
    drawn = false,
  ): Promise<TermsGrant> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const nonce = attempt === 0 ? freshNonce : randomNonce()
      const client = await this.pool.connect()
      const consumed: Buffer[] = []
      try {
        await client.query("BEGIN")
        const grant = await this.decideTerms(
          client,
          { nameHash, nonce, standard, reduced, earnedTagMax, earned, drawn, sign, consumed },
          true,
        )
        await client.query("COMMIT")
        return grant
      } catch (err) {
        await rollbackQuietly(client)
        await this.stampConsumed(client, consumed)
        if (!isNonceCollision(err)) throw err
      } finally {
        client.release()
      }
    }
    throw new Error("terms nonce collided twice across different names")
  }

  private async decideTerms(
    client: PoolClient,
    req: {
      nameHash: Hex
      nonce: bigint
      standard: TermsSchedule
      reduced: TermsSchedule
      earnedTagMax: number
      earned: boolean
      drawn: boolean
      sign?: TermsSignContext
      consumed: Buffer[]
    },
    retryOnLostInsert: boolean,
  ): Promise<TermsGrant> {
    const { nameHash, sign, earned, drawn } = req
    const buf = hexToBuf(nameHash)
    const ticket = sign?.ticket
    const ticketBuf = ticket ? hexToBuf(ticket.nullifier) : null
    const deadline = sign?.deadline.toString() ?? null

    if (earned) await client.query(REDUCED_CAP_LOCK)

    let existing = await this.lockTerms(client, buf)

    if (ticket && sign) {
      const bound = await client.query<BoundRow>(
        `SELECT name_hash, nonce, last_deadline, consumed_at FROM terms_grants
          WHERE ticket_nullifier = $1 AND retired_at IS NULL AND name_hash <> $2
          FOR UPDATE`,
        [ticketBuf, buf],
      )
      const other = bound.rows[0]
      if (other) {
        if (!(await this.retirable(client, other, sign, req.consumed))) {
          throw new TicketBoundError(ticket.nullifier, bufToHex(other.name_hash))
        }
        await this.retire(client, other.name_hash)
      }
    }

    if (existing && existing.retired_at === null) {
      const foreignTicket =
        existing.ticket_nullifier !== null &&
        (ticketBuf === null || !existing.ticket_nullifier.equals(ticketBuf))
      if (foreignTicket) {
        if (!sign || BigInt(existing.last_deadline!) >= BigInt(sign.nowSeconds)) {
          throw new TicketBoundError(bufToHex(existing.ticket_nullifier!), nameHash)
        }
        if (await this.consumed(client, { ...existing, name_hash: buf }, sign, req.consumed)) {
          throw new NameRegisteredError(nameHash)
        }
        await this.retire(client, buf)
        existing = { ...existing, retired_at: new Date() }
      } else if (existing.reduced || !(earned || drawn)) {
        const ticketIgnored = existing.drawn && ticketBuf !== null
        const bind =
          existing.reduced &&
          !ticketIgnored &&
          ticketBuf !== null &&
          existing.ticket_nullifier === null
        const lowered = !existing.reduced
          ? req.standard.minDeposit
          : ticketIgnored
          ? null
          : loweredMinimum(existing, req.reduced)
        const updated = await client.query<TermsRow>(
          `UPDATE terms_grants
              SET last_deadline = COALESCE($2, last_deadline),
                  ticket_nullifier = COALESCE(ticket_nullifier, $3),
                  min_deposit = LEAST(min_deposit, COALESCE($4::numeric, min_deposit)),
                  fee = CASE WHEN reduced OR consumed_at IS NOT NULL THEN fee
                             ELSE LEAST(fee, $6::numeric) END,
                  drawn = drawn OR ($5 AND reduced AND ticket_nullifier IS NULL)
            WHERE name_hash = $1
            RETURNING ${TERMS_COLUMNS}`,
          [
            buf,
            deadline,
            bind ? ticketBuf : null,
            lowered?.toString() ?? null,
            drawn,
            req.standard.fee.toString(),
          ],
        )
        if (bind) await this.recordFirstBind(client, ticket!)
        return rowToGrant(updated.rows[0] ?? existing)
      }
    }

    const open = drawn || (earned && (await this.liveReducedCount(client)) < req.earnedTagMax)
    const schedule = open ? req.reduced : req.standard
    const bind = open ? ticketBuf : null

    if (existing) {
      if (existing.retired_at === null && !open) {
        const updated = await client.query<TermsRow>(
          `UPDATE terms_grants
              SET last_deadline = COALESCE($2, last_deadline),
                  min_deposit = LEAST(min_deposit, $3::numeric),
                  fee = CASE WHEN consumed_at IS NOT NULL THEN fee ELSE LEAST(fee, $4::numeric) END
            WHERE name_hash = $1
            RETURNING ${TERMS_COLUMNS}`,
          [buf, deadline, req.standard.minDeposit.toString(), req.standard.fee.toString()],
        )
        return rowToGrant(updated.rows[0] ?? existing)
      }
      await client.query(
        `UPDATE terms_grants
            SET fee = $2, min_deposit = $3, reduced = $4, ticket_nullifier = $5,
                retired_at = NULL, last_deadline = $6, drawn = $7
          WHERE name_hash = $1`,
        [buf, schedule.fee.toString(), schedule.minDeposit.toString(), open, bind, deadline, drawn],
      )
      if (bind) await this.recordFirstBind(client, ticket!)
      return {
        nonce: BigInt(existing.nonce),
        fee: schedule.fee,
        minDeposit: schedule.minDeposit,
        reduced: open,
        ...(bind ? { ticket: true as const } : {}),
        ...(drawn ? { drawn: true as const } : {}),
      }
    }

    const inserted = await client.query<TermsRow>(
      `INSERT INTO terms_grants
         (name_hash, nonce, fee, min_deposit, reduced, ticket_nullifier, last_deadline, drawn)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (name_hash) DO NOTHING
       RETURNING ${TERMS_COLUMNS}`,
      [
        buf,
        req.nonce.toString(),
        schedule.fee.toString(),
        schedule.minDeposit.toString(),
        open,
        bind,
        deadline,
        drawn,
      ],
    )
    if (inserted.rows[0]) {
      if (bind) await this.recordFirstBind(client, ticket!)
      return rowToGrant(inserted.rows[0])
    }
    if (!retryOnLostInsert) throw new Error("terms row missing after a same-name insert conflict")
    return this.decideTerms(client, req, false)
  }

  private async retirable(
    client: PoolClient,
    row: BoundRow,
    sign: TermsSignContext,
    consumed: Buffer[],
  ): Promise<boolean> {
    const now = BigInt(sign.nowSeconds)
    if (BigInt(row.last_deadline) >= now) return false
    if (await this.consumed(client, row, sign, consumed)) return false
    const held = await client.query<{ key_id: string; deadline: string }>(
      `SELECT key_id, deadline FROM name_reservations WHERE name_hash = $1`,
      [row.name_hash],
    )
    const reservation = held.rows[0]
    if (!reservation) return true
    return BigInt(reservation.deadline) < now || reservation.key_id !== sign.keyId
  }

  private async consumed(
    client: PoolClient,
    row: Pick<BoundRow, "name_hash" | "nonce" | "consumed_at">,
    sign: TermsSignContext,
    consumed: Buffer[],
  ): Promise<boolean> {
    if (row.consumed_at !== null) return true
    if (!sign.termsConsumed) return true
    if (!(await sign.termsConsumed(BigInt(row.nonce)))) return false
    consumed.push(row.name_hash)
    await client.query(`UPDATE terms_grants SET consumed_at = now() WHERE name_hash = $1`, [
      row.name_hash,
    ])
    return true
  }

  private async stampConsumed(client: PoolClient, names: Buffer[]): Promise<void> {
    if (names.length === 0) return
    try {
      await client.query(
        `UPDATE terms_grants SET consumed_at = now() WHERE name_hash = ANY($1) AND consumed_at IS NULL`,
        [names],
      )
    } catch (err) {
      console.error("[terms] consumed stamp failed:", err)
    }
  }

  private async retire(client: PoolClient, nameHashBuf: Buffer): Promise<void> {
    await client.query(
      `UPDATE terms_grants SET retired_at = now() WHERE name_hash = $1 AND consumed_at IS NULL`,
      [nameHashBuf],
    )
  }

  private async recordFirstBind(client: PoolClient, ticket: TicketBinding): Promise<void> {
    await client.query(
      `UPDATE golden_tickets SET user_address = COALESCE(user_address, $2) WHERE nullifier = $1`,
      [hexToBuf(ticket.nullifier), ticket.userAddress.toLowerCase()],
    )
  }

  private async liveReducedCount(client: PoolClient): Promise<number> {
    const result = await client.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM terms_grants
        WHERE reduced AND NOT drawn AND retired_at IS NULL`,
    )
    return result.rows[0].n
  }

  private async lockTerms(client: PoolClient, nameHashBuf: Buffer): Promise<TermsRow | undefined> {
    const result = await client.query<TermsRow>(
      `SELECT ${TERMS_COLUMNS} FROM terms_grants WHERE name_hash = $1 FOR UPDATE`,
      [nameHashBuf],
    )
    return result.rows[0]
  }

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
