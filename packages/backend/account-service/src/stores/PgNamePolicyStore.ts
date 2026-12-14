/**
 * PgNamePolicyStore — the global name-availability gate `/domain/sign` checks before issuing a
 * NameClaim, plus the signed-registration-terms ledger.
 *
 * domain_claims (PgClaimStore) keys on (key_id, name_hash) — one row per device+name — so it can
 * only ever answer "did THIS device already claim this name", never "does ANY device hold it".
 * `name_reservations` is the missing global lock: one row per name_hash, atomically claimed or
 * refreshed by `checkAndReserve` in a single upsert; its `issued_at` records that the holder's claim
 * was signed, evidence that outlives the claim row. A live drawn grant in `name_grants` holds its
 * name the same way until it expires. `name_blocklist` is a pure operator-seeded deny list.
 * `terms_grants` is a durable, idempotent record of the fee/min-deposit schedule quoted to each
 * name, gating the ACCOUNT_FREE_WAIVER_MAX reduced-schedule cap.
 */

import { randomBytes } from "crypto"
import type { Pool, PoolClient } from "pg"
import type { Address, Hex } from "viem"

import { rollbackQuietly } from "../db/rollbackQuietly.js"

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
export type AvailabilityResult = {
  status: AvailabilityStatus
  blocked: boolean
  grantValid?: boolean
  grantBound?: boolean
}
export type TermsSchedule = { fee: bigint; minDeposit: bigint }
/** `ticket` marks a reduced grant a golden ticket bought, `drawn` one priced for a drawn name
 *  outside the cap; an earned grant leaves both unset. */
export type TermsGrant = {
  nonce: bigint
  fee: bigint
  minDeposit: bigint
  reduced: boolean
  ticket?: true
  drawn?: true
}
/**
 * Who minted a name grant: an operator through the CLI, or the service itself for a drawn name or
 * for a past zk.money user's proof. An earned grant is priced and held as a drawn one.
 */
export type GrantKind = "operator" | "drawn" | "earned"
/** A redeemed golden ticket the caller may spend on this name. */
export type TicketBinding = {
  nullifier: Hex
  userAddress: Address
}
/** What a sign records beside the quote. */
export type TermsSignContext = {
  /** The NameClaim deadline the terms ride, kept as last_deadline. */
  deadline: bigint
  nowSeconds: number
  /** The caller's reservation key: a ticket leaves a name only once this key no longer holds it. */
  keyId: string
  /** The caller's credential subject. An earned grant without a ticket is held for it, one at a time. */
  subject?: string
  ticket?: TicketBinding
  /** Whether the RegistrationController burned this terms nonce, i.e. the name registered. Absent,
   *  a lapsed reduced grant is kept charged: a registration that cannot be ruled out counts. */
  termsConsumed?: (nonce: bigint) => Promise<boolean>
}

/** The ticket already pays for a live grant on `nameHash`, and that grant cannot be retired yet. */
export class TicketBoundError extends Error {
  constructor(readonly nullifier: Hex, readonly nameHash: Hex) {
    super("golden ticket is bound to a live grant for another name")
    this.name = "TicketBoundError"
  }
}

/** Another subject's earned grant holds the name until the claim it was signed for lapses. */
export class NameHeldError extends Error {
  constructor(readonly nameHash: Hex) {
    super("another subject's earned grant holds this name")
    this.name = "NameHeldError"
  }
}

/** The name's reduced terms registered (or cannot be shown not to have), so its grant stays charged. */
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
  earned_by: string | null
}
/** A grant bound to a ticket or an earner; both are only written with a deadline. */
type BoundRow = {
  name_hash: Buffer
  nonce: string
  last_deadline: string
  consumed_at: Date | null
}

const TERMS_COLUMNS =
  "nonce, fee, min_deposit, reduced, drawn, ticket_nullifier, retired_at, consumed_at, last_deadline, earned_by"
/** A drawn grant that still holds its name: other keys cannot reserve it until it expires. */
const LIVE_DRAW = "kind IN ('drawn', 'earned') AND revoked_at IS NULL AND expires_at > now()"
/** Serializes every reduced-schedule decision, so the cap is counted under one lock. */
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
/**
 * The minimum a reduced row follows down to, or null when the schedule would not lower it: the fee
 * is committed into the deposit address, the minimum is not, and a lower minimum cannot strand a
 * deposit made against the higher one. The row only ever moves down, to the schedule's total less
 * its own fee and no further than zero — a ticket's schedule asks no minimum at all, and a total
 * the committed fee already covers asks none either.
 */
const loweredMinimum = (row: TermsRow, reduced: TermsSchedule): bigint | null => {
  const total = reduced.fee + reduced.minDeposit
  const fee = BigInt(row.fee)
  const minDeposit = total > fee ? total - fee : 0n
  return minDeposit < BigInt(row.min_deposit) ? minDeposit : null
}
/**
 * Whether an entitlement other than the caller's priced this reduced row. A row from before
 * migration 030 names no earner, so it is another's only to a caller with no entitlement, and only
 * once its claim lapsed.
 */
const earnedByAnother = (
  row: TermsRow,
  subject: string | null,
  earned: boolean,
  nowSeconds: number,
): boolean => {
  if (!row.reduced || row.drawn || row.ticket_nullifier !== null) return false
  if (row.earned_by !== null) return row.earned_by !== subject
  return !earned && (row.last_deadline === null || BigInt(row.last_deadline) < BigInt(nowSeconds))
}

export class PgNamePolicyStore {
  constructor(private readonly pool: Pool) {}

  /**
   * Blocklist check, then, under the per-name lock a draw also takes, the live-draw check and an
   * atomic claim-or-refresh of the global reservation. The upsert's WHERE guard updates (and so
   * "wins") only when the same key_id already holds the row, or the existing deadline has lapsed —
   * anything else leaves the row untouched and reports `held-by-other`.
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

  /**
   * Read-only sibling of checkAndReserve for /domain/available. A reservation counts only while
   * its deadline (chain time) is still ahead of nowSeconds; a live draw counts until it expires,
   * except to its own token. A grant probe reads the binding without changing it.
   */
  async checkAvailability(
    nameHash: Hex,
    nowSeconds: number,
    grantTokenHash?: Buffer,
    keyId?: string,
  ): Promise<AvailabilityResult> {
    // Reservation remains the primary status for grant links. Report the blocklist separately so
    // an ungranted resume cannot mistake a blocked, reserved name for one it may reclaim.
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

  /** Binds an unused grant to `usedBy`; later presentations by that same identity remain valid.
   *  The conditional UPDATE prevents another identity from taking over the grant and fails closed
   *  if the timestamp and identity ever disagree about whether it has been used. An unspent drawn
   *  grant past its expiry no longer binds. Returns the grant's kind, or undefined when it did not
   *  bind. */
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

  /**
   * Mints the grant behind a drawn name. False when the name already carries a live grant, so a
   * draw that lost the race picks another name. `spend` runs in the mint's transaction once the
   * grant is in, so what pays for the grant commits only with it.
   */
  async mintDrawnGrant(
    tokenHash: Buffer,
    nameHash: Hex,
    expiresAt: Date,
    nowSeconds: number,
    kind: "drawn" | "earned" = "drawn",
    /** The past-user nullifier an earned grant is minted for. */
    earnedBy?: Buffer,
    spend?: (client: PoolClient) => Promise<unknown>,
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
      const minted = (result.rowCount ?? 0) > 0
      if (minted) await spend?.(client)
      return minted
    })
  }

  /**
   * Gives the unspent earned grant `earnedBy` holds on the name a new token and expiry, voiding the
   * old token in the same statement. False when it holds none, or another key reserved the name.
   */
  async reissueEarnedGrant(
    tokenHash: Buffer,
    nameHash: Hex,
    expiresAt: Date,
    nowSeconds: number,
    earnedBy: Buffer,
  ): Promise<boolean> {
    return this.underNameLock(nameHash, async (client) => {
      const result = await client.query(
        `UPDATE name_grants SET token_hash = $1, expires_at = $3
          WHERE name_hash = $2 AND kind = 'earned' AND earned_by = $5
            AND used_at IS NULL AND revoked_at IS NULL
            AND NOT EXISTS (
              SELECT 1 FROM name_reservations WHERE name_hash = $2 AND deadline >= $4)`,
        [tokenHash, hexToBuf(nameHash), expiresAt, nowSeconds, earnedBy],
      )
      return (result.rowCount ?? 0) > 0
    })
  }

  /** Whether `earnedBy` holds an unspent earned grant on the name, the one a re-issue replaces. */
  async holdsEarnedGrant(nameHash: Hex, earnedBy: Buffer): Promise<boolean> {
    const result = await this.pool.query(
      `SELECT 1 FROM name_grants
        WHERE name_hash = $1 AND kind = 'earned' AND earned_by = $2
          AND used_at IS NULL AND revoked_at IS NULL`,
      [hexToBuf(nameHash), earnedBy],
    )
    return (result.rowCount ?? 0) > 0
  }

  /** Serializes the draw and the reservation of one name, so both cannot win it. */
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

  /** Whether `keyId` spent a drawn grant on this name, so a sign that resumes without the token
   *  keeps the drawn price. */
  async drawnGrantSpentBy(nameHash: Hex, keyId: string): Promise<boolean> {
    const result = await this.pool.query(
      `SELECT 1 FROM name_grants
        WHERE name_hash = $1 AND kind IN ('drawn', 'earned') AND revoked_at IS NULL AND used_by = $2`,
      [hexToBuf(nameHash), keyId],
    )
    return result.rows.length > 0
  }

  /** Deletes a batch of drawn grants that expired unspent, freeing their names for another draw. */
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
   * One exception: amounts fall on a re-sign. A reduced row's minimum falls until it totals the
   * current reduced schedule, so an earned quote issued under an older schedule still totals what
   * the campaign promises. An unregistered standard row's fee and minimum fall to the current
   * standard schedule, so a quote issued under an older schedule still clears the deposit the
   * wallets ask for.
   * The reduced schedule needs BOTH: `earned` (the subject holds an entitlement) and room under
   * `earnedTagMax`, counted over live reduced rows under one advisory lock so two names cannot both
   * take the last slot. Without one a name is quoted the standard schedule, so a free tag can never
   * be issued to someone who has not reached a qualifying state.
   *
   * A standard row upgrades to reduced once the user earns it — the amounts only ever fall, the
   * nonce is preserved, and a live reduced row never downgrades. Reserving happens before earning
   * in the campaign flow, so without this the earn actions could never take effect. Standard grants
   * get rows too — the on-chain nonce namespace is one global set across ALL signed terms.
   *
   * A golden ticket (`sign.ticket`) binds to the reduced grant it pays for, and pays for one at a
   * time: a re-sign of the bound name is idempotent; a sign of another name first retires the bound
   * grant, allowed only once its NameClaim lapsed and the caller no longer holds that name, and
   * throws `TicketBoundError` otherwise. A ticket-bound grant is never retired by expiry alone,
   * but a name whose bound claim lapsed and whose reservation passed to someone without that
   * ticket is retired and re-priced for the new holder. Retired rows keep their nonce and stop
   * counting against the cap.
   *
   * An entitlement without a ticket prices one name at a time (`earned_by`, the caller's
   * `sign.subject`). While the subject's row on another name cannot be retired by the ticket rules,
   * a new name is quoted the standard schedule. Another subject's row on this name is retired and
   * re-priced for the caller once its claim lapsed, and throws `NameHeldError` before.
   *
   * A grant is retired only once the chain shows its terms nonce unspent (`sign.termsConsumed`);
   * a nonce the RegistrationController burned means the name registered, so the grant is stamped
   * `consumed_at`, stays live and charged, and the sign that would have retired it is refused
   * (`TicketBoundError` for the ticket's own move, `NameRegisteredError` for a new holder). With no
   * chain read the grant is treated as consumed and never retired.
   *
   * `freshNonce` is generated by the caller (matching PgClaimStore's own nonce convention) and used
   * only for a genuinely new row. A nonce collision against a DIFFERENT name (vanishingly rare at
   * 256 bits) is caught via the unique index and retried once with a fresh value.
   *
   * `drawn` prices the name at the reduced schedule outside the cap: a drawn name is free whatever
   * the caller earned, and never counts as an earned tag.
   */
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
      // Names whose terms the chain showed burned: durable whatever the sign decides, so a refusal
      // that rolls back still leaves the stamp behind.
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
    const subject = sign?.subject?.toLowerCase() ?? null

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
        // Another ticket paid for this name. The caller holds the reservation now, so the grant
        // is theirs to re-price once the previous claim lapsed.
        if (!sign || BigInt(existing.last_deadline!) >= BigInt(sign.nowSeconds)) {
          throw new TicketBoundError(bufToHex(existing.ticket_nullifier!), nameHash)
        }
        if (await this.consumed(client, { ...existing, name_hash: buf }, sign, req.consumed)) {
          throw new NameRegisteredError(nameHash)
        }
        await this.retire(client, buf)
        existing = { ...existing, retired_at: new Date() }
      } else if (sign && earnedByAnother(existing, subject, earned, sign.nowSeconds)) {
        // Another subject's entitlement priced this name. The caller holds the reservation now, so
        // the row is retired and the name priced for the caller once that claim lapsed.
        if (BigInt(existing.last_deadline ?? 0) >= BigInt(sign.nowSeconds)) {
          throw new NameHeldError(nameHash)
        }
        if (await this.consumed(client, { ...existing, name_hash: buf }, sign, req.consumed)) {
          throw new NameRegisteredError(nameHash)
        }
        await this.retire(client, buf)
        existing = { ...existing, retired_at: new Date() }
      } else if (existing.reduced || !(earned || drawn)) {
        // Sticky quote. An offered ticket takes over a reduced, undrawn row it did not pay for yet,
        // and the row follows its minimum down; `LEAST` keeps a concurrent lowering from raising it
        // back. A drawn row ignores an offered ticket and its schedule. A drawn grant moves an earned
        // row out of the cap.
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

    // Fresh pricing: no row, a retired row, or a live standard row the caller may now upgrade.
    const earner = earned && !drawn && ticketBuf === null && sign ? subject : null
    const heldElsewhere =
      earner !== null && !(await this.freeEarnedRow(client, earner, buf, sign!, req.consumed))
    const open =
      drawn ||
      (earned && !heldElsewhere && (await this.liveReducedCount(client)) < req.earnedTagMax)
    const schedule = open ? req.reduced : req.standard
    const bind = open ? ticketBuf : null
    const earnedBy = open && !drawn ? earner : null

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
                retired_at = NULL, last_deadline = $6, drawn = $7, earned_by = $8
          WHERE name_hash = $1`,
        [
          buf,
          schedule.fee.toString(),
          schedule.minDeposit.toString(),
          open,
          bind,
          deadline,
          drawn,
          earnedBy,
        ],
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
         (name_hash, nonce, fee, min_deposit, reduced, ticket_nullifier, last_deadline, drawn,
          earned_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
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
        earnedBy,
      ],
    )
    if (inserted.rows[0]) {
      if (bind) await this.recordFirstBind(client, ticket!)
      return rowToGrant(inserted.rows[0])
    }
    // Lost the race for the SAME name: the winner's row is now visible, so decide against it.
    if (!retryOnLostInsert) throw new Error("terms row missing after a same-name insert conflict")
    return this.decideTerms(client, req, false)
  }

  /**
   * A bound grant frees once its NameClaim lapsed, its terms went unspent on chain, and its holder
   * no longer holds the name.
   */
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

  /**
   * Retires the subject's earned row on another name once the ticket rules free it. False while it
   * still stands, so this name gets the standard schedule.
   */
  private async freeEarnedRow(
    client: PoolClient,
    subject: string,
    nameHashBuf: Buffer,
    sign: TermsSignContext,
    consumed: Buffer[],
  ): Promise<boolean> {
    const held = await client.query<BoundRow>(
      `SELECT name_hash, nonce, last_deadline, consumed_at FROM terms_grants
        WHERE earned_by = $1 AND retired_at IS NULL AND name_hash <> $2
        FOR UPDATE`,
      [subject, nameHashBuf],
    )
    const other = held.rows[0]
    if (!other) return true
    if (!(await this.retirable(client, other, sign, consumed))) return false
    await this.retire(client, other.name_hash)
    return true
  }

  /**
   * Whether the grant's terms registered. A stamped row answers at once; otherwise the chain is
   * asked and a burned nonce is stamped (in this transaction, and again after a rollback). No
   * chain read means it cannot be ruled out, so: consumed.
   */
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

  /** On the transaction's own client, so a burst of refusals never waits on a second connection. */
  private async stampConsumed(client: PoolClient, names: Buffer[]): Promise<void> {
    if (names.length === 0) return
    try {
      await client.query(
        `UPDATE terms_grants SET consumed_at = now() WHERE name_hash = ANY($1) AND consumed_at IS NULL`,
        [names],
      )
    } catch (err) {
      // The refusal stands either way; the chain is simply asked again next time.
      console.error("[terms] consumed stamp failed:", err)
    }
  }

  private async retire(client: PoolClient, nameHashBuf: Buffer): Promise<void> {
    await client.query(
      `UPDATE terms_grants SET retired_at = now() WHERE name_hash = $1 AND consumed_at IS NULL`,
      [nameHashBuf],
    )
  }

  /** The ticket now pays for a grant: the account it first bound to is kept. */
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
