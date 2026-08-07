/**
 * PgSponsorshipQuotaStore — the per-subject sponsorship quota (at most N sponsored ops per
 * verified subject per rolling window). A slot is (subject, account, nonce), so pre-inclusion
 * retries replay for free while any nonce-advancing op is new spend.
 *
 * The lifecycle mirrors PgClaimStore's: claim before the downstream call, settle after. The
 * five outcomes exist to keep admitted spend at or below the cap under concurrency — in
 * particular `inflight`, which refuses a duplicate attempt on a slot whose first attempt has
 * not settled. Without it, a failing request could release a slot a concurrent attempt was
 * still spending against, and a third distinct slot could be admitted in the gap.
 *
 * `SETTLE_WINDOW_MS` must stay above everything an attempt can still spend on that slot — the
 * sponsor wait, the inline settle, and the settle retries. Only then does "older than the settle
 * window" prove the previous attempt is finished rather than merely slow. `loadConfig` asserts the
 * quota window clears the same bound, since an out-of-window row is admitted as fresh spend.
 *
 * `account` is stored as a keyed digest, never raw — it is a PK component compared only for
 * equality, and the in-window count is scoped by subject alone. Rows are transient:
 * `cleanupExpired` drops them once the window (plus grace) has lapsed, when they no longer
 * influence any decision.
 */

import { randomUUID } from "crypto"
import type { Pool } from "pg"
import type { Address } from "viem"

import { rollbackQuietly } from "../db/rollbackQuietly.js"
import type { IdentityHasher } from "./identityHash.js"

/** How long an unsettled slot blocks a same-slot retry. Must exceed the sponsor deadline. */
export const SETTLE_WINDOW_MS = 60_000

/** Rows removed per sweep pass; bounds the statement's cost. */
const CLEANUP_BATCH = 1_000
/** How long past its window a slot row is kept. */
const RETENTION_GRACE_SECONDS = 3_600

export type ClaimSlotResult =
  /** Slot is ours: proceed, and release it if the sponsor fails. */
  | { kind: "new"; leaseId: string }
  /**
   * An abandoned slot re-owned after its settle window: admitted like `new`, but the router keeps
   * no release right on it. The lease is still minted and still rotates the row's owner, which is
   * what makes a straggling `releaseSlot` from the previous owner a no-op.
   */
  | { kind: "redrive"; leaseId: string }
  /** Already sponsored in-window: proceed, but never release — the spend is recorded. */
  | { kind: "replay" }
  /** A first attempt on this exact slot is still unsettled. */
  | { kind: "inflight"; retryAfterSec: number }
  /** The subject's in-window slots are spent. */
  | { kind: "denied"; retryAfterSec: number }

export interface ClaimSlotParams {
  /** Namespaced by credential kind — see the migration header. */
  subject: string
  account: Address
  nonce: bigint
  windowSeconds: number
  max: number
}

type SlotKey = Pick<ClaimSlotParams, "subject" | "account" | "nonce">

const hexToBuf = (h: string): Buffer => Buffer.from(h.slice(2), "hex")

export class PgSponsorshipQuotaStore {
  constructor(private readonly pool: Pool, private readonly hasher: IdentityHasher) {}

  private accountDigest(account: Address): Buffer {
    return this.hasher.hash("sponsorship-quota:account", hexToBuf(account))
  }

  /**
   * Decide whether this op may be sponsored, recording the slot when it may. Serialized per
   * subject so a burst cannot overshoot the cap. All time comparisons run on DB time read
   * AFTER the lock — `now()` is fixed at transaction start, so a request that waited on the
   * lock would otherwise judge the window from a stale instant.
   */
  async claimSlot(p: ClaimSlotParams): Promise<ClaimSlotResult> {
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
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [p.subject])

      const account = this.accountDigest(p.account)
      const nonce = p.nonce.toString()
      const existing = await client.query(
        `SELECT sponsored_at,
                EXTRACT(EPOCH FROM (clock_timestamp() - granted_at)) AS age_seconds,
                granted_at > clock_timestamp() - make_interval(secs => $4) AS in_window
           FROM sponsorship_quota
          WHERE subject = $1 AND account = $2 AND nonce = $3`,
        [p.subject, account, nonce, p.windowSeconds],
      )

      const row = existing.rows[0] as
        | { sponsored_at: Date | null; age_seconds: string; in_window: boolean }
        | undefined

      if (row?.in_window) {
        if (row.sponsored_at !== null) {
          await client.query("COMMIT")
          return { kind: "replay" }
        }
        const ageMs = Number(row.age_seconds) * 1000
        if (ageMs < SETTLE_WINDOW_MS) {
          await client.query("COMMIT")
          return {
            kind: "inflight",
            retryAfterSec: Math.max(1, Math.ceil((SETTLE_WINDOW_MS - ageMs) / 1000)),
          }
        }
        // Unsettled past the settle window: nothing is still writing to it, so re-own it. The
        // guard catches `settleAbandoned` committing between the read above and this write —
        // it holds no advisory lock, so it can land inside this transaction's window.
        const leaseId = randomUUID()
        const reowned = await client.query(
          `UPDATE sponsorship_quota SET lease_id = $4, granted_at = clock_timestamp()
            WHERE subject = $1 AND account = $2 AND nonce = $3 AND sponsored_at IS NULL`,
          [p.subject, account, nonce, leaseId],
        )
        if (reowned.rowCount === 1) {
          await client.query("COMMIT")
          return { kind: "redrive", leaseId }
        }
        // No row updated: it was stamped, or a straggling release deleted it. Read it again, and
        // recompute in_window — the wait may have carried it out of the window meanwhile.
        const after = await client.query(
          `SELECT granted_at > clock_timestamp() - make_interval(secs => $4) AS in_window
             FROM sponsorship_quota
            WHERE subject = $1 AND account = $2 AND nonce = $3`,
          [p.subject, account, nonce, p.windowSeconds],
        )
        if ((after.rows[0] as { in_window: boolean } | undefined)?.in_window) {
          await client.query("COMMIT")
          return { kind: "replay" }
        }
        // Deleted, or aged out while we waited. Either way this is fresh spend and has to fit
        // under the cap, so fall through rather than replay a slot that no longer counts.
      }

      // A fresh slot (or one whose window lapsed) — it has to fit under the cap.
      const used = await client.query(
        `SELECT COUNT(*)::int AS used,
                CEIL(EXTRACT(EPOCH FROM (
                  MIN(granted_at) + make_interval(secs => $2) - clock_timestamp()
                )))::int AS retry_after
           FROM sponsorship_quota
          WHERE subject = $1
            AND granted_at > clock_timestamp() - make_interval(secs => $2)`,
        [p.subject, p.windowSeconds],
      )
      const { used: usedCount, retry_after: retryAfter } = used.rows[0] as {
        used: number
        retry_after: number | null
      }
      if (usedCount >= p.max) {
        await client.query("COMMIT")
        return { kind: "denied", retryAfterSec: Math.max(1, retryAfter ?? p.windowSeconds) }
      }

      const leaseId = randomUUID()
      // `markSponsored` writes without this lock, so a success can land between the count above and
      // this upsert. Resetting `sponsored_at` unconditionally would erase it; the predicate resets
      // only a row that records no spend, or one whose window has lapsed and so counts for nothing.
      const opened = await client.query(
        `INSERT INTO sponsorship_quota (subject, account, nonce, lease_id, granted_at, sponsored_at)
         VALUES ($1, $2, $3, $4, clock_timestamp(), NULL)
         ON CONFLICT (subject, account, nonce)
         DO UPDATE SET lease_id = $4, granted_at = clock_timestamp(), sponsored_at = NULL
          WHERE sponsorship_quota.sponsored_at IS NULL
             OR sponsorship_quota.granted_at <= clock_timestamp() - make_interval(secs => $5)`,
        [p.subject, account, nonce, leaseId, p.windowSeconds],
      )
      if (opened.rowCount === 0) {
        // An in-window spend appeared under us: it is recorded, so this op is already paid for.
        await client.query("COMMIT")
        return { kind: "replay" }
      }
      await client.query("COMMIT")
      return { kind: "new", leaseId }
    } catch (err) {
      rollbackFailed = !(await rollbackQuietly(client))
      throw err
    } finally {
      client.removeListener("error", onConnError)
      // Destroy on teardown failure only — never on the thrown value, which may be falsy.
      client.release(rollbackFailed || connErrored ? true : undefined)
    }
  }

  /**
   * Record that this op was actually sponsored. Upserts rather than updates so a success can
   * never end up uncounted, even in the interleaving where the row was released first.
   */
  async markSponsored(p: SlotKey): Promise<void> {
    await this.pool.query(
      `INSERT INTO sponsorship_quota (subject, account, nonce, lease_id, granted_at, sponsored_at)
       VALUES ($1, $2, $3, gen_random_uuid(), clock_timestamp(), clock_timestamp())
       ON CONFLICT (subject, account, nonce)
       DO UPDATE SET sponsored_at = COALESCE(sponsorship_quota.sponsored_at, clock_timestamp())`,
      [p.subject, this.accountDigest(p.account), p.nonce.toString()],
    )
  }

  /**
   * Give the slot back after a failed sponsor. Guarded twice: a recorded sponsor is never
   * deletable, and only the current lease holder may delete — so a release arriving late,
   * after another request redrove the slot, is a no-op instead of freeing someone else's slot.
   */
  async releaseSlot(p: SlotKey & { leaseId: string }): Promise<void> {
    await this.pool.query(
      `DELETE FROM sponsorship_quota
        WHERE subject = $1 AND account = $2 AND nonce = $3
          AND lease_id = $4 AND sponsored_at IS NULL`,
      [p.subject, this.accountDigest(p.account), p.nonce.toString(), p.leaseId],
    )
  }

  /**
   * Stamp rows nothing is still settling. Past the settle window an unsettled row is either a
   * crashed owner or a settle write that never landed, and neither is distinguishable from here.
   * Stamping costs that caller one slot; leaving it unstamped lets the slot be re-owned against
   * spend that may already have happened, and lets each re-own push its window out again.
   * Bounded per pass like `cleanupExpired`.
   */
  async settleAbandoned(limit = CLEANUP_BATCH): Promise<number> {
    const result = await this.pool.query(
      `UPDATE sponsorship_quota q
          SET sponsored_at = clock_timestamp()
         FROM (
           SELECT subject, account, nonce FROM sponsorship_quota
            WHERE sponsored_at IS NULL
              AND granted_at < clock_timestamp() - make_interval(secs => $2)
            ORDER BY granted_at
            LIMIT $1
            FOR UPDATE SKIP LOCKED
         ) victim
        WHERE q.subject = victim.subject AND q.account = victim.account AND q.nonce = victim.nonce`,
      [limit, SETTLE_WINDOW_MS / 1000],
    )
    return result.rowCount ?? 0
  }

  /**
   * Delete a batch of rows past window + grace, oldest first. Bounded per sweep; `SKIP LOCKED`
   * keeps a sweep from blocking a concurrent claim. Takes the window per call, like `claimSlot`,
   * so the sweep can never age rows out on a different window than the one deciding them.
   */
  async cleanupExpired(windowSeconds: number, limit = CLEANUP_BATCH): Promise<number> {
    const result = await this.pool.query(
      `DELETE FROM sponsorship_quota q
        USING (
          SELECT subject, account, nonce FROM sponsorship_quota
           WHERE granted_at < clock_timestamp() - make_interval(secs => $2)
           ORDER BY granted_at
           LIMIT $1
           FOR UPDATE SKIP LOCKED
        ) victim
        WHERE q.subject = victim.subject AND q.account = victim.account AND q.nonce = victim.nonce`,
      [limit, windowSeconds + RETENTION_GRACE_SECONDS],
    )
    return result.rowCount ?? 0
  }
}
