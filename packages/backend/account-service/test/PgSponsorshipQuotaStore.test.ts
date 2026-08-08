import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { afterAll, beforeEach, describe, expect, it } from "vitest"
import type { PoolClient } from "pg"
import type { Address } from "viem"

import { createPool } from "../src/db/pool.js"
import {
  PgSponsorshipQuotaStore,
  SETTLE_WINDOW_MS,
  type ClaimSlotParams,
} from "../src/stores/PgSponsorshipQuotaStore.js"
import { IdentityHasher } from "../src/stores/identityHash.js"

const WINDOW = 86_400

const pool = createPool()
const hasher = new IdentityHasher("test-pepper")
const store = new PgSponsorshipQuotaStore(pool, hasher)

const SUBJECT = "app-attest:device-1"
const OTHER_SUBJECT = "x-session:x_abc"
const ACCOUNT_A = ("0x" + "aa".repeat(20)) as Address
const ACCOUNT_B = ("0x" + "bb".repeat(20)) as Address

function params(over: Partial<ClaimSlotParams> = {}): ClaimSlotParams {
  return { subject: SUBJECT, account: ACCOUNT_A, nonce: 0n, windowSeconds: WINDOW, max: 5, ...over }
}

// Raw SQL bypasses the store, so it must address rows by the digest the store writes.
const accountDigest = (account: string): Buffer =>
  hasher.hash("sponsorship-quota:account", Buffer.from(account.slice(2), "hex"))

/** Age a slot by rewriting its granted_at — the store reads DB time, so timers can't move it. */
async function backdate(p: Pick<ClaimSlotParams, "subject" | "account" | "nonce">, ms: number) {
  await pool.query(
    `UPDATE sponsorship_quota SET granted_at = granted_at - make_interval(secs => $4)
      WHERE subject = $1 AND account = $2 AND nonce = $3`,
    [p.subject, accountDigest(p.account), p.nonce.toString(), ms / 1000],
  )
}

/** The default slot's row, or undefined once it is gone. */
async function slotRow(): Promise<
  { grantedAt: Date; sponsoredAt: Date | null; settled: boolean } | undefined
> {
  const r = await pool.query(
    `SELECT granted_at, sponsored_at FROM sponsorship_quota
      WHERE subject = $1 AND account = $2 AND nonce = $3`,
    [SUBJECT, accountDigest(ACCOUNT_A), "0"],
  )
  const row = r.rows[0] as { granted_at: Date; sponsored_at: Date | null } | undefined
  if (!row) return undefined
  return {
    grantedAt: row.granted_at,
    sponsoredAt: row.sponsored_at,
    settled: row.sponsored_at !== null,
  }
}

/**
 * Block until a claim is parked on the row lock. Without this the blocker commits first, the claim
 * reads an already-stamped row, and the test proves the ordinary replay path instead of the race.
 *
 * Scoped to this database, to a waiter blocked BY the blocker's own backend, and to the guarded
 * UPDATE specifically — an unrelated lock waiter would otherwise satisfy it and hand back a pass
 * for the path this is meant to exclude.
 */
async function waitForBlockedClaim(blocker: PoolClient): Promise<void> {
  const pid = (
    (await blocker.query("SELECT pg_backend_pid() AS pid")).rows[0] as { pid: number }
  ).pid
  for (let i = 0; i < 300; i++) {
    const r = await pool.query(
      `SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE datname = current_database()
          AND wait_event_type = 'Lock'
          AND $1 = ANY(pg_blocking_pids(pid))
          AND query ILIKE '%UPDATE sponsorship_quota SET lease_id%'`,
      [pid],
    )
    if ((r.rows[0] as { n: number }).n > 0) return
    await new Promise((res) => setTimeout(res, 10))
  }
  throw new Error("claim never parked on the guarded update")
}

/** Stamp and commit from a connection holding the row lock, releasing a blocked claim into it. */
async function settleFromBlocker(blocker: PoolClient): Promise<void> {
  await blocker.query(
    `UPDATE sponsorship_quota SET sponsored_at = clock_timestamp()
      WHERE subject = $1 AND account = $2 AND nonce = $3`,
    [SUBJECT, accountDigest(ACCOUNT_A), "0"],
  )
  await blocker.query("COMMIT")
}

async function deleteFromBlocker(blocker: PoolClient): Promise<void> {
  await blocker.query(
    `DELETE FROM sponsorship_quota WHERE subject = $1 AND account = $2 AND nonce = $3`,
    [SUBJECT, accountDigest(ACCOUNT_A), "0"],
  )
  await blocker.query("COMMIT")
}

async function countRows(subject = SUBJECT): Promise<number> {
  const r = await pool.query(`SELECT COUNT(*)::int AS n FROM sponsorship_quota WHERE subject = $1`, [
    subject,
  ])
  return (r.rows[0] as { n: number }).n
}

beforeEach(async () => {
  await pool.query("TRUNCATE sponsorship_quota")
})

afterAll(async () => {
  await pool.end()
})

describe("PgSponsorshipQuotaStore — slot accounting", () => {
  it("admits up to max distinct slots and denies the next with a positive Retry-After", async () => {
    for (let nonce = 0; nonce < 5; nonce++) {
      const r = await store.claimSlot(params({ nonce: BigInt(nonce) }))
      expect(r.kind).toBe("new")
    }
    const denied = await store.claimSlot(params({ nonce: 5n }))
    expect(denied.kind).toBe("denied")
    if (denied.kind !== "denied") throw new Error("unreachable")
    expect(denied.retryAfterSec).toBeGreaterThan(0)
    expect(denied.retryAfterSec).toBeLessThanOrEqual(WINDOW)
  })

  it("replays a sponsored slot without consuming another", async () => {
    const first = await store.claimSlot(params({ max: 1 }))
    expect(first.kind).toBe("new")
    await store.markSponsored(params())

    const again = await store.claimSlot(params({ max: 1 }))
    expect(again.kind).toBe("replay")
    expect(await countRows()).toBe(1)
  })

  it("treats a different nonce on the same account as new spend, not a replay", async () => {
    await store.claimSlot(params({ nonce: 0n }))
    await store.markSponsored(params({ nonce: 0n }))

    const next = await store.claimSlot(params({ nonce: 1n }))
    expect(next.kind).toBe("new")
    expect(await countRows()).toBe(2)
  })

  it("keeps subjects independent", async () => {
    await store.claimSlot(params({ max: 1 }))
    const other = await store.claimSlot(params({ subject: OTHER_SUBJECT, max: 1 }))
    expect(other.kind).toBe("new")
  })

  it("ages a slot out of the window so the subject can claim again", async () => {
    await store.claimSlot(params({ max: 1 }))
    await store.markSponsored(params())
    await backdate(params(), (WINDOW + 60) * 1000)

    const fresh = await store.claimSlot(params({ account: ACCOUNT_B, max: 1 }))
    expect(fresh.kind).toBe("new")
  })

  it("derives Retry-After from the oldest in-window slot", async () => {
    await store.claimSlot(params({ nonce: 0n, max: 2 }))
    await store.claimSlot(params({ nonce: 1n, max: 2 }))
    // Age the first slot most of the way through the window.
    await backdate(params({ nonce: 0n }), (WINDOW - 120) * 1000)

    const denied = await store.claimSlot(params({ nonce: 2n, max: 2 }))
    expect(denied.kind).toBe("denied")
    if (denied.kind !== "denied") throw new Error("unreachable")
    // The oldest slot expires in ~120s; the younger one is a whole window away.
    expect(denied.retryAfterSec).toBeLessThanOrEqual(130)
  })
})

describe("PgSponsorshipQuotaStore — settle lifecycle", () => {
  it("refuses a same-slot attempt while the first is unsettled", async () => {
    const first = await store.claimSlot(params())
    expect(first.kind).toBe("new")

    const second = await store.claimSlot(params())
    expect(second.kind).toBe("inflight")
    if (second.kind !== "inflight") throw new Error("unreachable")
    expect(second.retryAfterSec).toBeGreaterThan(0)
  })

  it("re-owns an abandoned slot once its settle window lapses", async () => {
    const first = await store.claimSlot(params())
    if (first.kind !== "new") throw new Error("expected new")
    await backdate(params(), SETTLE_WINDOW_MS + 5_000)

    const redrive = await store.claimSlot(params())
    expect(redrive.kind).toBe("redrive")
    if (redrive.kind !== "redrive") throw new Error("unreachable")
    expect(redrive.leaseId).not.toBe(first.leaseId)
    expect(await countRows()).toBe(1)
  })

  it("frees a slot whose sponsor failed", async () => {
    const claimed = await store.claimSlot(params())
    if (claimed.kind !== "new") throw new Error("expected new")
    await store.releaseSlot({ ...params(), leaseId: claimed.leaseId })

    expect(await countRows()).toBe(0)
    expect((await store.claimSlot(params())).kind).toBe("new")
  })

  it("ignores a release from a superseded lease", async () => {
    const first = await store.claimSlot(params())
    if (first.kind !== "new") throw new Error("expected new")
    await backdate(params(), SETTLE_WINDOW_MS + 5_000)
    const redrive = await store.claimSlot(params())
    if (redrive.kind !== "redrive") throw new Error("expected redrive")

    // The original owner finally fails and tries to clean up — it no longer owns the slot.
    await store.releaseSlot({ ...params(), leaseId: first.leaseId })
    expect(await countRows()).toBe(1)

    await store.releaseSlot({ ...params(), leaseId: redrive.leaseId })
    expect(await countRows()).toBe(0)
  })

  it("never deletes a slot whose sponsor succeeded", async () => {
    const claimed = await store.claimSlot(params())
    if (claimed.kind !== "new") throw new Error("expected new")
    await store.markSponsored(params())

    await store.releaseSlot({ ...params(), leaseId: claimed.leaseId })
    expect(await countRows()).toBe(1)
  })

  it("counts a success that lands after the slot was released", async () => {
    const claimed = await store.claimSlot(params())
    if (claimed.kind !== "new") throw new Error("expected new")
    await store.releaseSlot({ ...params(), leaseId: claimed.leaseId })
    expect(await countRows()).toBe(0)

    await store.markSponsored(params())
    expect(await countRows()).toBe(1)
  })

  it("records one success no matter how often it is marked", async () => {
    await store.claimSlot(params())
    await store.markSponsored(params())
    await store.markSponsored(params())

    const r = await pool.query(`SELECT COUNT(*)::int AS n FROM sponsorship_quota`)
    expect((r.rows[0] as { n: number }).n).toBe(1)
    expect((await store.claimSlot(params())).kind).toBe("replay")
  })
})

describe("PgSponsorshipQuotaStore — concurrency", () => {
  it("never admits more than max when claims race", async () => {
    const results = await Promise.all([
      store.claimSlot(params({ nonce: 0n, max: 2 })),
      store.claimSlot(params({ nonce: 1n, max: 2 })),
      store.claimSlot(params({ nonce: 2n, max: 2 })),
      store.claimSlot(params({ nonce: 3n, max: 2 })),
    ])
    expect(results.filter((r) => r.kind === "new")).toHaveLength(2)
    expect(results.filter((r) => r.kind === "denied")).toHaveLength(2)
    expect(await countRows()).toBe(2)
  })

  it("holds the cap when a failing claim releases while a rival slot is admitted", async () => {
    // A takes the only slot; B is blocked off the same slot rather than racing it downstream.
    const a = await store.claimSlot(params({ account: ACCOUNT_A, max: 1 }))
    if (a.kind !== "new") throw new Error("expected new")
    expect((await store.claimSlot(params({ account: ACCOUNT_A, max: 1 }))).kind).toBe("inflight")

    // A fails and gives the slot back; C legitimately takes the now-free capacity.
    await store.releaseSlot({ ...params({ account: ACCOUNT_A }), leaseId: a.leaseId })
    const c = await store.claimSlot(params({ account: ACCOUNT_B, max: 1 }))
    expect(c.kind).toBe("new")

    // A's op was never sponsored, so nothing restores its slot and C keeps the cap.
    expect(await countRows()).toBe(1)
    expect((await store.claimSlot(params({ account: ACCOUNT_A, max: 1 }))).kind).toBe("denied")
  })
})

describe("PgSponsorshipQuotaStore — column shape", () => {
  it("stores account as a 32-byte digest; distinct accounts stay distinct slots", async () => {
    expect((await store.claimSlot(params({ account: ACCOUNT_A }))).kind).toBe("new")
    expect((await store.claimSlot(params({ account: ACCOUNT_B }))).kind).toBe("new")
    const rows = await pool.query(
      "SELECT DISTINCT octet_length(account) AS len FROM sponsorship_quota",
    )
    expect(rows.rows).toEqual([{ len: 32 }])
    expect(await countRows()).toBe(2)
  })
})

describe("migration 008 predicate — sponsorship_quota", () => {
  const sql = readFileSync(
    resolve(
      dirname(fileURLToPath(import.meta.url)),
      "../src/db/migrations/0001_purge_plaintext_identity.sql",
    ),
    "utf-8",
  )

  it("deletes 20-byte plaintext accounts, never 32-byte digests, on every re-run", async () => {
    const insert = (account: Buffer, nonce: string) =>
      pool.query(
        `INSERT INTO sponsorship_quota (subject, account, nonce, lease_id, granted_at)
         VALUES ($1, $2, $3, gen_random_uuid(), clock_timestamp())`,
        [SUBJECT, account, nonce],
      )
    await insert(Buffer.from(ACCOUNT_A.slice(2), "hex"), "1")
    await insert(accountDigest(ACCOUNT_A), "2")

    await pool.query(sql)
    const first = await pool.query("SELECT nonce FROM sponsorship_quota")
    expect(first.rows.map((r) => String(r.nonce))).toEqual(["2"])

    await pool.query(sql)
    const second = await pool.query("SELECT nonce FROM sponsorship_quota")
    expect(second.rows.map((r) => String(r.nonce))).toEqual(["2"])
  })
})

describe("PgSponsorshipQuotaStore.cleanupExpired", () => {
  it("deletes rows past window + grace, keeps in-window rows, respects the batch bound", async () => {
    for (let nonce = 0; nonce < 3; nonce++) {
      await store.claimSlot(params({ nonce: BigInt(nonce) }))
      await backdate(params({ nonce: BigInt(nonce) }), (WINDOW + 7200) * 1000)
    }
    await store.claimSlot(params({ nonce: 9n })) // in-window survivor

    expect(await store.cleanupExpired(WINDOW, 2)).toBe(2)
    expect(await store.cleanupExpired(WINDOW, 10)).toBe(1)
    const rows = await pool.query("SELECT nonce FROM sponsorship_quota")
    expect(rows.rows.map((r) => String(r.nonce))).toEqual(["9"])
  })

  it("a retry of a swept slot opens a fresh slot — post-window spend is new spend", async () => {
    const first = await store.claimSlot(params({ max: 1 }))
    expect(first.kind).toBe("new")
    await store.markSponsored(params())
    await backdate(params(), (WINDOW + 7200) * 1000)
    expect(await store.cleanupExpired(WINDOW)).toBe(1)

    // The same (subject, account, nonce) no longer replays: the spend record is gone.
    const again = await store.claimSlot(params({ max: 1 }))
    expect(again.kind).toBe("new")
  })
})

describe("PgSponsorshipQuotaStore — terminalizing an abandoned slot", () => {
  it("stamps a slot left unsettled past the settle window", async () => {
    await store.claimSlot(params())
    await backdate(params(), SETTLE_WINDOW_MS + 5_000)

    expect(await store.settleAbandoned()).toBe(1)
    expect(await slotRow()).toMatchObject({ settled: true })
  })

  it("leaves a slot alone while its own attempt could still be settling", async () => {
    await store.claimSlot(params())

    expect(await store.settleAbandoned()).toBe(0)
    expect(await slotRow()).toMatchObject({ settled: false })
  })

  it("keeps the original timestamp on a slot that settled itself", async () => {
    await store.claimSlot(params())
    await store.markSponsored(params())
    const settledAt = (await slotRow())!.sponsoredAt
    await backdate(params(), SETTLE_WINDOW_MS + 5_000)

    expect(await store.settleAbandoned()).toBe(0)
    expect((await slotRow())!.sponsoredAt).toEqual(settledAt)
  })

  it("re-owns nothing once the slot is stamped — the next attempt replays", async () => {
    await store.claimSlot(params())
    await backdate(params(), SETTLE_WINDOW_MS + 5_000)
    await store.settleAbandoned()
    const before = (await slotRow())!.grantedAt

    const again = await store.claimSlot(params())
    expect(again.kind).toBe("replay")
    // A redrive would push the window out; a replay must not touch it.
    expect((await slotRow())!.grantedAt).toEqual(before)
  })

  it("replays rather than re-owns when the stamp lands mid-claim", async () => {
    await store.claimSlot(params())
    await backdate(params(), SETTLE_WINDOW_MS + 5_000)
    const before = (await slotRow())!.grantedAt

    // Hold the row so claimSlot reads it unstamped and then blocks on its guarded update.
    const blocker = await pool.connect()
    let claimed: Awaited<ReturnType<typeof store.claimSlot>>
    try {
      await blocker.query("BEGIN")
      await blocker.query(
        `SELECT 1 FROM sponsorship_quota WHERE subject = $1 AND account = $2 AND nonce = $3 FOR UPDATE`,
        [SUBJECT, accountDigest(ACCOUNT_A), "0"],
      )
      const inflight = store.claimSlot(params())
      await waitForBlockedClaim(blocker)
      await settleFromBlocker(blocker)
      claimed = await inflight
    } finally {
      await blocker.query("ROLLBACK").catch(() => {})
      blocker.release()
    }

    expect(claimed.kind).toBe("replay")
    expect((await slotRow())!.grantedAt).toEqual(before)
  })

  it("opens a fresh slot when the stamped row has aged out of the quota window", async () => {
    // A short window so the row can be both stamped and out-of-window; loadConfig forbids this
    // combination on a deployed tier, the store simply takes the window it is given.
    const short = { windowSeconds: 120, max: 1 }
    await store.claimSlot(params(short))
    await backdate(params(), SETTLE_WINDOW_MS + 5_000)
    await store.settleAbandoned()
    await backdate(params(), 121 * 1000)

    // Out-of-window means the count no longer sees it, so this is new spend under the cap.
    const again = await store.claimSlot(params(short))
    expect(again.kind).toBe("new")
    expect(await slotRow()).toMatchObject({ settled: false })
  })

  it("opens a fresh slot when a straggling release deletes the row mid-claim", async () => {
    const first = await store.claimSlot(params())
    if (first.kind !== "new") throw new Error("expected new")
    await backdate(params(), SETTLE_WINDOW_MS + 5_000)

    const blocker = await pool.connect()
    let claimed: Awaited<ReturnType<typeof store.claimSlot>>
    try {
      await blocker.query("BEGIN")
      await blocker.query(
        `SELECT 1 FROM sponsorship_quota WHERE subject = $1 AND account = $2 AND nonce = $3 FOR UPDATE`,
        [SUBJECT, accountDigest(ACCOUNT_A), "0"],
      )
      const inflight = store.claimSlot(params())
      await waitForBlockedClaim(blocker)
      await deleteFromBlocker(blocker)
      claimed = await inflight
    } finally {
      await blocker.query("ROLLBACK").catch(() => {})
      blocker.release()
    }

    // Replaying here would sponsor against no row at all — spend the cap never counts.
    expect(claimed.kind).toBe("new")
    expect(await countRows()).toBe(1)
  })

  it("bounds one pass, so a backlog cannot become unbounded work", async () => {
    for (let nonce = 0; nonce < 3; nonce++) {
      await store.claimSlot(params({ nonce: BigInt(nonce) }))
      await backdate(params({ nonce: BigInt(nonce) }), SETTLE_WINDOW_MS + 5_000)
    }

    expect(await store.settleAbandoned(2)).toBe(2)
    expect(await store.settleAbandoned(10)).toBe(1)
    expect(await store.settleAbandoned(10)).toBe(0)
  })
})
