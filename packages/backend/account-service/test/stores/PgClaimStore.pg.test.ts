import { afterAll, beforeEach, describe, expect, it } from "vitest"
import type { Address, Hex } from "viem"

import { createPool } from "../../src/db/pool.js"
import { PgClaimStore, type ReserveParams } from "../../src/stores/PgClaimStore.js"
import { IdentityHasher } from "../../src/stores/identityHash.js"

const pool = createPool()
const hasher = new IdentityHasher("test-pepper")
const store = new PgClaimStore(pool, hasher)

const NAME = ("0x" + "11".repeat(32)) as Hex
const ADDR_A = ("0x" + "aa".repeat(20)) as Address
const ADDR_B = ("0x" + "bb".repeat(20)) as Address
const SIG = ("0x" + "cc".repeat(65)) as Hex
const KEY = "device-key-1"
const buf = (h: string): Buffer => Buffer.from(h.slice(2), "hex")
const digest = (addr: string): Buffer => hasher.hash("domain-claims:user-address", buf(addr))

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
    expect([r1.kind, r2.kind].filter((k) => k === "reserved").length).toBe(1)
  })

  it("the loser of an uncommitted insert conflict gets inflight, deterministically", async () => {
    const blocker = await pool.connect()
    try {
      await blocker.query("BEGIN")
      const now = Math.floor(Date.now() / 1000)
      await blocker.query(
        `INSERT INTO domain_claims
           (key_id, name_hash, user_address, nonce, deadline, status, attempts, lease_expires_at)
         VALUES ($1, $2, $3, $4, $5, 'reserved', 1, $6)`,
        [KEY, buf(NAME), digest(ADDR_A), "1", String(now + 3600), new Date(Date.now() + 120_000)],
      )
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

  it("an abandoned lease re-drives with the SAME nonce/deadline and still finalizes", async () => {
    const t0 = 2_000_000
    const first = await store.reserve(
      params({ freshNonce: 300n, nowSeconds: t0, validityWindowSeconds: 3600, leaseSeconds: 5 }),
    )
    expect(first.kind).toBe("reserved")
    if (first.kind !== "reserved") throw new Error("expected reserved")

    const redrive = await store.reserve(
      params({
        freshNonce: 999n,
        nowSeconds: t0 + 10,
        validityWindowSeconds: 3600,
        leaseSeconds: 5,
      }),
    )
    expect(redrive.kind).toBe("reserved")
    if (redrive.kind !== "reserved") throw new Error("expected reserved")
    expect(redrive.nonce).toBe(first.nonce)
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

    const reissue = await store.reserve(
      params({
        freshNonce: 200n,
        nowSeconds: t0 + 100,
        validityWindowSeconds: 10,
        leaseSeconds: 5,
      }),
    )
    expect(reissue.kind).toBe("reserved")
    if (reissue.kind !== "reserved") throw new Error("expected reserved")
    expect(reissue.nonce).toBe(200n)

    const stale = await store.finalize(KEY, NAME, first.nonce, first.deadline, SIG)
    expect(stale.kind).toBe("superseded")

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
    await store.reserve(params({ freshNonce: 1n, nowSeconds: t0, ...common }))
    const second = await store.reserve(params({ freshNonce: 2n, nowSeconds: t0 + 100, ...common }))
    expect(second.kind).toBe("reserved")
    const third = await store.reserve(params({ freshNonce: 3n, nowSeconds: t0 + 200, ...common }))
    expect(third.kind).toBe("exhausted")
  })

  it("a repeat reserve with a different userAddress conflicts while the window is live", async () => {
    await store.reserve(params({ freshNonce: 400n, userAddress: ADDR_A }))
    expect((await store.reserve(params({ freshNonce: 401n, userAddress: ADDR_B }))).kind).toBe(
      "conflict",
    )

    await pool.query("TRUNCATE domain_claims")
    const res = await store.reserve(params({ freshNonce: 402n, userAddress: ADDR_A }))
    if (res.kind !== "reserved") throw new Error("expected reserved")
    await store.finalize(KEY, NAME, res.nonce, res.deadline, SIG)
    expect((await store.reserve(params({ freshNonce: 403n, userAddress: ADDR_B }))).kind).toBe(
      "conflict",
    )
  })

  it("a different userAddress takes over an EXPIRED row — the wallet-reset unwedge", async () => {
    const t0 = 6_000_000
    const win = { validityWindowSeconds: 10, leaseSeconds: 5 }
    const first = await store.reserve(
      params({ freshNonce: 404n, userAddress: ADDR_A, nowSeconds: t0, ...win }),
    )
    if (first.kind !== "reserved") throw new Error("expected reserved")
    await store.finalize(KEY, NAME, first.nonce, first.deadline, SIG)

    const takeover = await store.reserve(
      params({ freshNonce: 405n, userAddress: ADDR_B, nowSeconds: t0 + 100, ...win }),
    )
    expect(takeover.kind).toBe("reserved")
    if (takeover.kind !== "reserved") throw new Error("expected reserved")
    expect(takeover.nonce).toBe(405n)

    const freshSig = ("0x" + "dd".repeat(65)) as Hex
    expect(
      (await store.finalize(KEY, NAME, takeover.nonce, takeover.deadline, freshSig)).kind,
    ).toBe("finalized")
    const replay = await store.reserve(
      params({ freshNonce: 406n, userAddress: ADDR_B, nowSeconds: t0 + 101, ...win }),
    )
    expect(replay.kind).toBe("issued")
    if (replay.kind === "issued") expect(replay.signature).toBe(freshSig)
    expect(
      (
        await store.reserve(
          params({ freshNonce: 407n, userAddress: ADDR_A, nowSeconds: t0 + 101, ...win }),
        )
      ).kind,
    ).toBe("conflict")
  })

  it("a takeover spends from the same per-(device,name) attempts budget", async () => {
    const t0 = 7_000_000
    const common = { validityWindowSeconds: 10, leaseSeconds: 5, maxAttempts: 2 }
    await store.reserve(params({ freshNonce: 1n, userAddress: ADDR_A, nowSeconds: t0, ...common }))
    const takeover = await store.reserve(
      params({ freshNonce: 2n, userAddress: ADDR_B, nowSeconds: t0 + 100, ...common }),
    )
    expect(takeover.kind).toBe("reserved")
    const third = await store.reserve(
      params({ freshNonce: 3n, userAddress: ADDR_B, nowSeconds: t0 + 200, ...common }),
    )
    expect(third.kind).toBe("exhausted")
  })

  it("the same address in different hex casing still replays (digest is over parsed bytes)", async () => {
    const res = await store.reserve(params({ freshNonce: 500n, userAddress: ADDR_A }))
    if (res.kind !== "reserved") throw new Error("expected reserved")
    await store.finalize(KEY, NAME, res.nonce, res.deadline, SIG)
    const upper = ("0x" + "AA".repeat(20)) as Address
    const replay = await store.reserve(params({ freshNonce: 501n, userAddress: upper }))
    expect(replay.kind).toBe("issued")
  })
})

describe("PgClaimStore.cleanupExpired", () => {
  it("deletes rows past deadline + grace, keeps in-window rows, respects the batch bound", async () => {
    const t0 = 2_000_000
    for (const [key, nonce] of [
      ["expired-1", 1n],
      ["expired-2", 2n],
      ["expired-3", 3n],
    ] as const) {
      await store.reserve(params({ keyId: key, freshNonce: nonce, nowSeconds: t0 }))
    }
    await store.reserve(
      params({ keyId: "live", freshNonce: 4n, nowSeconds: Math.floor(Date.now() / 1000) }),
    )

    await pool.query(
      "UPDATE domain_claims SET created_at = now() - interval '48 hours' WHERE key_id <> 'live'",
    )

    expect(await store.cleanupExpired(2)).toBe(2)
    expect(await store.cleanupExpired(10)).toBe(1)
    const rows = await pool.query("SELECT key_id FROM domain_claims")
    expect(rows.rows.map((r) => r.key_id)).toEqual(["live"])
  })

  it("never sweeps a freshly-created row, however far behind the chain clock runs", async () => {
    await store.reserve(params({ keyId: "chain-lagged", freshNonce: 1n, nowSeconds: 2_000_000 }))
    expect(await store.cleanupExpired()).toBe(0)
    const rows = await pool.query("SELECT COUNT(*)::int AS n FROM domain_claims")
    expect(rows.rows[0].n).toBe(1)
  })

  it("never sweeps a row reissued against a lagging chain clock", async () => {
    const t0 = 2_000_000
    await store.reserve(params({ freshNonce: 1n, nowSeconds: t0, validityWindowSeconds: 10 }))
    await pool.query("UPDATE domain_claims SET created_at = now() - interval '48 hours'")
    const reissued = await store.reserve(
      params({ freshNonce: 2n, nowSeconds: t0 + 500, validityWindowSeconds: 10 }),
    )
    expect(reissued.kind).toBe("reserved")

    expect(await store.cleanupExpired()).toBe(0)
    const rows = await pool.query("SELECT COUNT(*)::int AS n FROM domain_claims")
    expect(rows.rows[0].n).toBe(1)
  })

  it("absorbs a sweep deleting the row between the conflicting insert and the lock", async () => {
    const t0 = 2_000_000
    await store.reserve(params({ freshNonce: 1n, nowSeconds: t0 }))
    const blocker = await pool.connect()
    try {
      await blocker.query("BEGIN")
      await blocker.query("SELECT 1 FROM domain_claims WHERE key_id = $1 FOR UPDATE", [KEY])
      const raced = store.reserve(params({ freshNonce: 2n, nowSeconds: t0 }))
      await new Promise((r) => setTimeout(r, 100))
      await blocker.query("DELETE FROM domain_claims")
      await blocker.query("COMMIT")
      expect((await raced).kind).toBe("reserved")
    } finally {
      blocker.release()
    }
  })
})
