import { afterAll, beforeEach, describe, expect, it } from "vitest"
import type { Address, Hex } from "viem"

import { createPool } from "../src/db/pool.js"
import { PgClaimStore, type ReserveParams } from "../src/stores/PgClaimStore.js"

// createPool() reads DATABASE_URL set by globalSetup; max:10 gives the
// concurrent-reserve tests ≥2 real connections so reserves overlap at the DB.
const pool = createPool()
const store = new PgClaimStore(pool)

const NAME = ("0x" + "11".repeat(32)) as Hex
const OTHER_NAME = ("0x" + "22".repeat(32)) as Hex
const ADDR_A = ("0x" + "aa".repeat(20)) as Address
const ADDR_B = ("0x" + "bb".repeat(20)) as Address
const SIG = ("0x" + "cc".repeat(65)) as Hex
const KEY = "device-key-1"
const X_KEY = "x_same_numeric_user"
const buf = (h: string): Buffer => Buffer.from(h.slice(2), "hex")

function params(over: Partial<ReserveParams> = {}): ReserveParams {
  return {
    keyId: KEY,
    nameHash: NAME,
    userAddress: ADDR_A,
    freshNonce: 1n,
    nowSeconds: Math.floor(Date.now() / 1000),
    validityWindowSeconds: 3600,
    leaseSeconds: 120,
    maxAttempts: 5,
    ...over,
  }
}

beforeEach(async () => {
  await pool.query("TRUNCATE domain_claims")
})

afterAll(async () => {
  await pool.end()
})

describe("PgClaimStore", () => {
  it("two concurrent first reserves never raise a PK violation", async () => {
    const [r1, r2] = await Promise.all([
      store.reserve(params({ freshNonce: 10n })),
      store.reserve(params({ freshNonce: 20n })),
    ])
    // Exactly one wins the insert; the other resolves to a defined kind.
    expect([r1.kind, r2.kind].filter((k) => k === "reserved").length).toBe(1)
  })

  it("the loser of an uncommitted insert conflict gets inflight, deterministically", async () => {
    const blocker = await pool.connect()
    try {
      await blocker.query("BEGIN")
      // Hold an uncommitted first reservation so the next insert blocks on the unique index.
      const now = Math.floor(Date.now() / 1000)
      await blocker.query(
        `INSERT INTO domain_claims
           (key_id, name_hash, user_address, nonce, deadline, status, attempts, lease_expires_at)
         VALUES ($1, $2, $3, $4, $5, 'reserved', 1, $6)`,
        [KEY, buf(NAME), buf(ADDR_A), "1", String(now + 3600), new Date(Date.now() + 120_000)],
      )
      // This reserve enters ON CONFLICT and blocks until the blocker commits.
      const loser = store.reserve(params({ freshNonce: 2n }))
      await new Promise((r) => setTimeout(r, 100))
      await blocker.query("COMMIT")
      const res = await loser
      expect(res.kind).toBe("inflight")
    } finally {
      blocker.release()
    }
  })

  it("reserve -> finalize issues the grant; an in-window repeat replays it verbatim", async () => {
    const res = await store.reserve(params({ freshNonce: 7n }))
    expect(res.kind).toBe("reserved")
    if (res.kind !== "reserved") throw new Error("expected reserved")

    const fin = await store.finalize(KEY, NAME, res.nonce, res.deadline, SIG)
    expect(fin.kind).toBe("finalized")

    const replay = await store.reserve(params({ freshNonce: 8n }))
    expect(replay.kind).toBe("issued")
    if (replay.kind !== "issued") throw new Error("expected issued")
    expect(replay.signature).toBe(SIG)
    expect(replay.nonce).toBe(res.nonce)
  })

  it("blocks a second distinct name for the same X subject", async () => {
    const first = await store.reserve(params({ keyId: X_KEY, nameHash: NAME, freshNonce: 500n }))
    expect(first.kind).toBe("reserved")
    if (first.kind !== "reserved") throw new Error("expected reserved")

    const fin = await store.finalize(X_KEY, NAME, first.nonce, first.deadline, SIG)
    expect(fin.kind).toBe("finalized")

    const second = await store.reserve(
      params({ keyId: X_KEY, nameHash: OTHER_NAME, freshNonce: 501n }),
    )
    expect(second.kind).toBe("quota_exceeded")

    const replay = await store.reserve(params({ keyId: X_KEY, nameHash: NAME, freshNonce: 502n }))
    expect(replay.kind).toBe("issued")

    const rows = await pool.query("SELECT key_id, status FROM domain_claims WHERE key_id = $1", [
      X_KEY,
    ])
    expect(rows.rows).toEqual([{ key_id: X_KEY, status: "issued" }])
  })

  it("serializes concurrent distinct-name reserves for one X subject into one quota row", async () => {
    const [first, second] = await Promise.all([
      store.reserve(params({ keyId: X_KEY, nameHash: NAME, freshNonce: 600n })),
      store.reserve(params({ keyId: X_KEY, nameHash: OTHER_NAME, freshNonce: 601n })),
    ])

    expect([first.kind, second.kind].sort()).toEqual(["quota_exceeded", "reserved"])

    const rows = await pool.query("SELECT key_id FROM domain_claims WHERE key_id = $1", [X_KEY])
    expect(rows.rowCount).toBe(1)
  })

  it("keeps non-X device subjects scoped by name", async () => {
    const first = await store.reserve(params({ keyId: KEY, nameHash: NAME, freshNonce: 700n }))
    const second = await store.reserve(params({ keyId: KEY, nameHash: OTHER_NAME, freshNonce: 701n }))

    expect(first.kind).toBe("reserved")
    expect(second.kind).toBe("reserved")

    const rows = await pool.query("SELECT key_id FROM domain_claims WHERE key_id = $1", [KEY])
    expect(rows.rowCount).toBe(2)
  })

  it("an abandoned lease re-drives with the SAME nonce/deadline and still finalizes", async () => {
    const t0 = 2_000_000
    const first = await store.reserve(
      params({ freshNonce: 300n, nowSeconds: t0, validityWindowSeconds: 3600, leaseSeconds: 5 }),
    )
    expect(first.kind).toBe("reserved")
    if (first.kind !== "reserved") throw new Error("expected reserved")

    // Lease lapsed (t0+5 < t0+10) but deadline (t0+3600) still in window.
    const redrive = await store.reserve(
      params({ freshNonce: 999n, nowSeconds: t0 + 10, validityWindowSeconds: 3600, leaseSeconds: 5 }),
    )
    expect(redrive.kind).toBe("reserved")
    if (redrive.kind !== "reserved") throw new Error("expected reserved")
    expect(redrive.nonce).toBe(first.nonce) // SAME nonce, not 999n
    expect(redrive.deadline).toBe(first.deadline)

    const fin = await store.finalize(KEY, NAME, redrive.nonce, redrive.deadline, SIG)
    expect(fin.kind).toBe("finalized")
  })

  it("stale finalize after a post-expiry reissue is superseded; the fresh reservation still finalizes", async () => {
    const t0 = 3_000_000
    const first = await store.reserve(
      params({ freshNonce: 100n, nowSeconds: t0, validityWindowSeconds: 10, leaseSeconds: 5 }),
    )
    expect(first.kind).toBe("reserved")
    if (first.kind !== "reserved") throw new Error("expected reserved")

    // Jump past both lease and deadline -> post-expiry reissue with a fresh nonce.
    const reissue = await store.reserve(
      params({ freshNonce: 200n, nowSeconds: t0 + 100, validityWindowSeconds: 10, leaseSeconds: 5 }),
    )
    expect(reissue.kind).toBe("reserved")
    if (reissue.kind !== "reserved") throw new Error("expected reserved")
    expect(reissue.nonce).toBe(200n)

    // The slow original signer finalizes its stale reservation -> superseded.
    const stale = await store.finalize(KEY, NAME, first.nonce, first.deadline, SIG)
    expect(stale.kind).toBe("superseded")

    // The fresh reservation finalizes, and a replay returns the fresh signature.
    const freshSig = ("0x" + "ee".repeat(65)) as Hex
    const fin = await store.finalize(KEY, NAME, reissue.nonce, reissue.deadline, freshSig)
    expect(fin.kind).toBe("finalized")
    const replay = await store.reserve(params({ freshNonce: 555n, nowSeconds: t0 + 101 }))
    expect(replay.kind).toBe("issued")
    if (replay.kind === "issued") expect(replay.signature).toBe(freshSig)
  })

  it("post-expiry reissue is capped by maxAttempts -> exhausted", async () => {
    const t0 = 5_000_000
    const common = { validityWindowSeconds: 10, leaseSeconds: 5, maxAttempts: 2 }
    await store.reserve(params({ freshNonce: 1n, nowSeconds: t0, ...common })) // attempts=1
    const second = await store.reserve(params({ freshNonce: 2n, nowSeconds: t0 + 100, ...common }))
    expect(second.kind).toBe("reserved") // attempts -> 2, still under cap
    const third = await store.reserve(params({ freshNonce: 3n, nowSeconds: t0 + 200, ...common }))
    expect(third.kind).toBe("exhausted") // attempts(2) >= cap(2)
  })

  it("a repeat reserve with a different userAddress conflicts (reserved, issued, and expired rows)", async () => {
    // reserved row
    await store.reserve(params({ freshNonce: 400n, userAddress: ADDR_A }))
    expect((await store.reserve(params({ freshNonce: 401n, userAddress: ADDR_B }))).kind).toBe("conflict")

    // issued row
    await pool.query("TRUNCATE domain_claims")
    const res = await store.reserve(params({ freshNonce: 402n, userAddress: ADDR_A }))
    if (res.kind !== "reserved") throw new Error("expected reserved")
    await store.finalize(KEY, NAME, res.nonce, res.deadline, SIG)
    expect((await store.reserve(params({ freshNonce: 403n, userAddress: ADDR_B }))).kind).toBe("conflict")

    // expired row
    await pool.query("TRUNCATE domain_claims")
    const t0 = 6_000_000
    await store.reserve(
      params({ freshNonce: 404n, userAddress: ADDR_A, nowSeconds: t0, validityWindowSeconds: 10, leaseSeconds: 5 }),
    )
    expect(
      (await store.reserve(params({ freshNonce: 405n, userAddress: ADDR_B, nowSeconds: t0 + 100 }))).kind,
    ).toBe("conflict")
  })
})
