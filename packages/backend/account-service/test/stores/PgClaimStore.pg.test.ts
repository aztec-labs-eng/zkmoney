import { afterAll, beforeEach, describe, expect, it } from "vitest"
import type { Address, Hex } from "viem"

import { createPool } from "../../src/db/pool.js"
import { PgClaimStore, type ReserveParams } from "../../src/stores/PgClaimStore.js"
import { IdentityHasher } from "../../src/stores/identityHash.js"

// createPool() reads DATABASE_URL set by globalSetup; max:10 gives the
// concurrent-reserve tests ≥2 real connections so reserves overlap at the DB.
const pool = createPool()
const hasher = new IdentityHasher("test-pepper")
const store = new PgClaimStore(pool, hasher)

const NAME = ("0x" + "11".repeat(32)) as Hex
const NAME_2 = ("0x" + "22".repeat(32)) as Hex
const ADDR_A = ("0x" + "aa".repeat(20)) as Address
const ADDR_B = ("0x" + "bb".repeat(20)) as Address
const SIG = ("0x" + "cc".repeat(65)) as Hex
const KEY = "device-key-1"
const KEY_2 = "device-key-2"
const buf = (h: string): Buffer => Buffer.from(h.slice(2), "hex")
// Rows written by raw SQL must carry the digest the store compares against.
const digest = (addr: string): Buffer => hasher.hash("domain-claims:user-address", buf(addr))

function params(over: Partial<ReserveParams> = {}): ReserveParams {
  return {
    keyId: KEY,
    nameHash: NAME,
    userAddress: ADDR_A,
    nonce: 1n,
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
      store.reserve(params({ nonce: 10n })),
      store.reserve(params({ nonce: 20n })),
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
        [KEY, buf(NAME), digest(ADDR_A), "1", String(now + 3600), new Date(Date.now() + 120_000)],
      )
      // This reserve enters ON CONFLICT and blocks until the blocker commits.
      const loser = store.reserve(params({ nonce: 2n }))
      await new Promise((r) => setTimeout(r, 100))
      await blocker.query("COMMIT")
      const res = await loser
      expect(res.kind).toBe("inflight")
    } finally {
      blocker.release()
    }
  })

  it("reserve -> finalize issues the grant; an in-window repeat replays it verbatim", async () => {
    const res = await store.reserve(params({ nonce: 7n }))
    expect(res.kind).toBe("reserved")
    if (res.kind !== "reserved") throw new Error("expected reserved")

    const fin = await store.finalize(KEY, NAME, res.nonce, res.deadline, SIG)
    expect(fin.kind).toBe("finalized")

    const replay = await store.reserve(params({ nonce: 7n }))
    expect(replay.kind).toBe("issued")
    if (replay.kind !== "issued") throw new Error("expected issued")
    expect(replay.signature).toBe(SIG)
    expect(replay.nonce).toBe(res.nonce)
    expect(replay.deadline).toBe(res.deadline)
  })

  it("an abandoned lease re-drives with the SAME nonce/deadline and still finalizes", async () => {
    const t0 = 2_000_000
    const first = await store.reserve(
      params({ nonce: 300n, nowSeconds: t0, validityWindowSeconds: 3600, leaseSeconds: 5 }),
    )
    expect(first.kind).toBe("reserved")
    if (first.kind !== "reserved") throw new Error("expected reserved")

    // Lease lapsed (t0+5 < t0+10) but deadline (t0+3600) still in window.
    const redrive = await store.reserve(
      params({
        nonce: 300n,
        nowSeconds: t0 + 10,
        validityWindowSeconds: 3600,
        leaseSeconds: 5,
      }),
    )
    expect(redrive.kind).toBe("reserved")
    if (redrive.kind !== "reserved") throw new Error("expected reserved")
    expect(redrive.nonce).toBe(first.nonce)
    // The SAME deadline, not t0 + 10 + 3600: a re-drive keeps its window.
    expect(redrive.deadline).toBe(first.deadline)

    const fin = await store.finalize(KEY, NAME, redrive.nonce, redrive.deadline, SIG)
    expect(fin.kind).toBe("finalized")
  })

  it("stale finalize after a post-expiry reissue is superseded; the fresh reservation still finalizes", async () => {
    const t0 = 3_000_000
    const first = await store.reserve(
      params({ nonce: 100n, nowSeconds: t0, validityWindowSeconds: 10, leaseSeconds: 5 }),
    )
    expect(first.kind).toBe("reserved")
    if (first.kind !== "reserved") throw new Error("expected reserved")

    // Jump past both lease and deadline -> post-expiry reissue with a fresh nonce.
    const reissue = await store.reserve(
      params({
        nonce: 200n,
        nowSeconds: t0 + 100,
        validityWindowSeconds: 10,
        leaseSeconds: 5,
      }),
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
    const replay = await store.reserve(params({ nonce: 200n, nowSeconds: t0 + 101 }))
    expect(replay.kind).toBe("issued")
    if (replay.kind === "issued") expect(replay.signature).toBe(freshSig)
  })

  it("post-expiry reissue is capped by maxAttempts -> exhausted", async () => {
    const t0 = 5_000_000
    const common = { validityWindowSeconds: 10, leaseSeconds: 5, maxAttempts: 2 }
    await store.reserve(params({ nonce: 1n, nowSeconds: t0, ...common })) // attempts=1
    const second = await store.reserve(params({ nonce: 2n, nowSeconds: t0 + 100, ...common }))
    expect(second.kind).toBe("reserved") // attempts -> 2, still under cap
    const third = await store.reserve(params({ nonce: 3n, nowSeconds: t0 + 200, ...common }))
    expect(third.kind).toBe("exhausted") // attempts(2) >= cap(2)
  })

  it("a repeat reserve with a different userAddress conflicts while the window is live", async () => {
    // reserved row
    await store.reserve(params({ nonce: 400n, userAddress: ADDR_A }))
    expect((await store.reserve(params({ nonce: 401n, userAddress: ADDR_B }))).kind).toBe(
      "conflict",
    )

    // issued row, asked under its own nonce: the nonce never outranks the address
    await pool.query("TRUNCATE domain_claims")
    const res = await store.reserve(params({ nonce: 402n, userAddress: ADDR_A }))
    if (res.kind !== "reserved") throw new Error("expected reserved")
    await store.finalize(KEY, NAME, res.nonce, res.deadline, SIG)
    expect((await store.reserve(params({ nonce: 402n, userAddress: ADDR_B }))).kind).toBe(
      "conflict",
    )
  })

  it("a different userAddress takes over an EXPIRED row — the wallet-reset unwedge", async () => {
    // The stored grant is past its deadline, so it authorizes nothing on-chain; holding the row
    // against the new address would only wedge the (device, name) pair until the retention sweep.
    const t0 = 6_000_000
    const win = { validityWindowSeconds: 10, leaseSeconds: 5 }
    const first = await store.reserve(
      params({ nonce: 404n, userAddress: ADDR_A, nowSeconds: t0, ...win }),
    )
    if (first.kind !== "reserved") throw new Error("expected reserved")
    await store.finalize(KEY, NAME, first.nonce, first.deadline, SIG)

    const takeover = await store.reserve(
      params({ nonce: 405n, userAddress: ADDR_B, nowSeconds: t0 + 100, ...win }),
    )
    expect(takeover.kind).toBe("reserved")
    if (takeover.kind !== "reserved") throw new Error("expected reserved")
    expect(takeover.nonce).toBe(405n)
    expect(takeover.deadline).toBe(BigInt(t0 + 110))

    // The row now belongs to B: B finalizes + replays; A is the conflicting subject while live.
    const freshSig = ("0x" + "dd".repeat(65)) as Hex
    expect(
      (await store.finalize(KEY, NAME, takeover.nonce, takeover.deadline, freshSig)).kind,
    ).toBe("finalized")
    const replay = await store.reserve(
      params({ nonce: 405n, userAddress: ADDR_B, nowSeconds: t0 + 101, ...win }),
    )
    expect(replay.kind).toBe("issued")
    if (replay.kind === "issued") expect(replay.signature).toBe(freshSig)
    expect(
      (
        await store.reserve(
          params({ nonce: 407n, userAddress: ADDR_A, nowSeconds: t0 + 101, ...win }),
        )
      ).kind,
    ).toBe("conflict")
  })

  it("a takeover spends from the same per-(device,name) attempts budget", async () => {
    const t0 = 7_000_000
    const common = { validityWindowSeconds: 10, leaseSeconds: 5, maxAttempts: 2 }
    await store.reserve(params({ nonce: 1n, userAddress: ADDR_A, nowSeconds: t0, ...common })) // attempts=1
    const takeover = await store.reserve(
      params({ nonce: 2n, userAddress: ADDR_B, nowSeconds: t0 + 100, ...common }),
    )
    expect(takeover.kind).toBe("reserved") // attempts -> 2, at cap
    const third = await store.reserve(
      params({ nonce: 3n, userAddress: ADDR_B, nowSeconds: t0 + 200, ...common }),
    )
    expect(third.kind).toBe("exhausted")
  })

  it("the same address in different hex casing still replays (digest is over parsed bytes)", async () => {
    const res = await store.reserve(params({ nonce: 500n, userAddress: ADDR_A }))
    if (res.kind !== "reserved") throw new Error("expected reserved")
    await store.finalize(KEY, NAME, res.nonce, res.deadline, SIG)
    const upper = ("0x" + "AA".repeat(20)) as Address
    const replay = await store.reserve(params({ nonce: 500n, userAddress: upper }))
    expect(replay.kind).toBe("issued")
  })
})

describe("PgClaimStore nonces", () => {
  /** A row as raw SQL writes it, so a test can hold it uncommitted or give it any nonce. */
  const insertRow = (
    db: { query: (sql: string, values: unknown[]) => Promise<unknown> },
    row: { keyId: string; nonce: bigint; status?: "reserved" | "issued" },
  ) =>
    db.query(
      `INSERT INTO domain_claims
         (key_id, name_hash, user_address, nonce, deadline, status, signature, attempts)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 1)`,
      [
        row.keyId,
        buf(NAME),
        digest(ADDR_A),
        row.nonce.toString(),
        String(Math.floor(Date.now() / 1000) + 3600),
        row.status ?? "reserved",
        row.status === "issued" ? buf(SIG) : null,
      ],
    )

  it("an in-window repeat under another nonce reissues under it and never moves back", async () => {
    const t0 = 8_000_000
    const first = await store.reserve(params({ nonce: 600n, nowSeconds: t0 }))
    if (first.kind !== "reserved") throw new Error("expected reserved")
    await store.finalize(KEY, NAME, first.nonce, first.deadline, SIG)

    const moved = await store.reserve(params({ nonce: 601n, nowSeconds: t0 + 10 }))
    expect(moved).toEqual({ kind: "reserved", nonce: 601n, deadline: BigInt(t0 + 10 + 3600) })
    // The replaced nonce is refused even while the reissue is mid-sign.
    expect(await store.reserve(params({ nonce: 600n, nowSeconds: t0 + 20 }))).toEqual({
      kind: "nonce_taken",
    })

    const freshSig = ("0x" + "ee".repeat(65)) as Hex
    await store.finalize(KEY, NAME, 601n, BigInt(t0 + 10 + 3600), freshSig)
    expect(await store.reserve(params({ nonce: 601n, nowSeconds: t0 + 30 }))).toEqual({
      kind: "issued",
      nonce: 601n,
      deadline: BigInt(t0 + 10 + 3600),
      signature: freshSig,
    })
    expect((await store.reserve(params({ nonce: 600n, nowSeconds: t0 + 30 }))).kind).toBe(
      "nonce_taken",
    )
  })

  it("an abandoned lease asked for another nonce reissues under it", async () => {
    const t0 = 8_100_000
    await store.reserve(params({ nonce: 610n, nowSeconds: t0, leaseSeconds: 5 }))
    const moved = await store.reserve(params({ nonce: 611n, nowSeconds: t0 + 10, leaseSeconds: 5 }))
    expect(moved).toEqual({ kind: "reserved", nonce: 611n, deadline: BigInt(t0 + 10 + 3600) })
    // The first reservation's late signature has no row to land on.
    expect((await store.finalize(KEY, NAME, 610n, BigInt(t0 + 3600), SIG)).kind).toBe("superseded")
  })

  it("a row past its deadline re-signs under its own nonce with a fresh window", async () => {
    const t0 = 8_200_000
    const win = { validityWindowSeconds: 10, leaseSeconds: 5 }
    const first = await store.reserve(params({ nonce: 620n, nowSeconds: t0, ...win }))
    if (first.kind !== "reserved") throw new Error("expected reserved")
    await store.finalize(KEY, NAME, first.nonce, first.deadline, SIG)

    expect(await store.reserve(params({ nonce: 620n, nowSeconds: t0 + 100, ...win }))).toEqual({
      kind: "reserved",
      nonce: 620n,
      deadline: BigInt(t0 + 110),
    })
  })

  it.each([
    ["another key", { keyId: KEY_2 }],
    ["the same key under another name", { nameHash: NAME_2 }],
  ])("refuses %s the nonce a row holds, and writes nothing", async (_, other) => {
    expect((await store.reserve(params({ nonce: 630n }))).kind).toBe("reserved")
    expect(await store.reserve(params({ nonce: 630n, ...other }))).toEqual({ kind: "nonce_taken" })
    const rows = await pool.query("SELECT key_id, name_hash FROM domain_claims")
    expect(rows.rows).toEqual([{ key_id: KEY, name_hash: buf(NAME) }])
  })

  it("a refused nonce spends no attempt and leaves the stored claim in place", async () => {
    const cap = { maxAttempts: 2 }
    const mine = await store.reserve(params({ nonce: 640n, ...cap }))
    if (mine.kind !== "reserved") throw new Error("expected reserved")
    await store.finalize(KEY, NAME, mine.nonce, mine.deadline, SIG)
    await store.reserve(params({ keyId: KEY_2, nonce: 641n, ...cap }))

    expect((await store.reserve(params({ nonce: 641n, ...cap }))).kind).toBe("nonce_taken")
    expect(await store.reserve(params({ nonce: 640n, ...cap }))).toMatchObject({
      kind: "issued",
      signature: SIG,
    })
    // attempts is still 1: one move fits under the cap of 2.
    expect((await store.reserve(params({ nonce: 642n, ...cap }))).kind).toBe("reserved")
  })

  it("a row mid-sign or out of attempts is still refused a held nonce, and replays its own", async () => {
    const cap = { maxAttempts: 1 }
    await store.reserve(params({ keyId: KEY_2, nonce: 645n }))
    const mine = await store.reserve(params({ nonce: 646n, ...cap }))
    if (mine.kind !== "reserved") throw new Error("expected reserved")
    // The lease is live: a nonce no row holds is inflight.
    expect((await store.reserve(params({ nonce: 645n, ...cap }))).kind).toBe("nonce_taken")
    expect((await store.reserve(params({ nonce: 647n, ...cap }))).kind).toBe("inflight")

    await store.finalize(KEY, NAME, mine.nonce, mine.deadline, SIG)
    expect((await store.reserve(params({ nonce: 645n, ...cap }))).kind).toBe("nonce_taken")
    expect((await store.reserve(params({ nonce: 647n, ...cap }))).kind).toBe("exhausted")
    expect(await store.reserve(params({ nonce: 646n, ...cap }))).toMatchObject({
      kind: "issued",
      signature: SIG,
    })
  })

  it.each([
    ["commits", "COMMIT", "nonce_taken"],
    ["rolls back", "ROLLBACK", "reserved"],
  ])(
    "a reserve racing an uncommitted insert of its nonce waits: the holder %s",
    async (_, end, kind) => {
      const blocker = await pool.connect()
      try {
        await blocker.query("BEGIN")
        await insertRow(blocker, { keyId: KEY_2, nonce: 650n })
        const racer = store.reserve(params({ nonce: 650n }))
        await new Promise((r) => setTimeout(r, 100))
        await blocker.query(end)
        expect((await racer).kind).toBe(kind)
      } finally {
        blocker.release()
      }
    },
  )

  it("a row moving to a nonce an uncommitted insert holds stays put once the holder commits", async () => {
    const mine = await store.reserve(params({ nonce: 655n }))
    if (mine.kind !== "reserved") throw new Error("expected reserved")
    await store.finalize(KEY, NAME, mine.nonce, mine.deadline, SIG)
    const blocker = await pool.connect()
    try {
      await blocker.query("BEGIN")
      await insertRow(blocker, { keyId: KEY_2, nonce: 656n })
      // The move's UPDATE parks on the index, and the holder's commit fails it.
      const racer = store.reserve(params({ nonce: 656n }))
      await new Promise((r) => setTimeout(r, 100))
      await blocker.query("COMMIT")
      expect((await racer).kind).toBe("nonce_taken")
    } finally {
      blocker.release()
    }
    // The rollback undid the whole move: the stored claim replays.
    expect(await store.reserve(params({ nonce: 655n }))).toMatchObject({
      kind: "issued",
      signature: SIG,
    })
  })

  it("a row past its deadline holds its nonce until the sweep deletes it", async () => {
    // A caller-clock epoch far in the DB clock's past, so the sweep sees the deadline as lapsed.
    const t0 = 2_000_000
    const win = { validityWindowSeconds: 10, leaseSeconds: 5 }
    await store.reserve(params({ nonce: 660n, nowSeconds: t0, ...win }))
    const late = params({ keyId: KEY_2, nonce: 660n, nowSeconds: t0 + 100, ...win })

    expect((await store.reserve(late)).kind).toBe("nonce_taken")

    await pool.query("UPDATE domain_claims SET created_at = now() - interval '48 hours'")
    expect(await store.cleanupExpired()).toBe(1)
    expect((await store.reserve(late)).kind).toBe("reserved")
  })

  it("a row whose nonce the service drew is still listed, and moves to the wallet's nonce", async () => {
    // Above the BN254 modulus, as most 256-bit draws are: no request can name it.
    await insertRow(pool, { keyId: KEY, nonce: 2n ** 256n - 1n, status: "issued" })

    expect(await store.nameHashesFor(KEY)).toEqual([NAME])
    expect(await store.reserve(params({ nonce: 670n }))).toMatchObject({
      kind: "reserved",
      nonce: 670n,
    })
    expect(await store.nameHashesFor(KEY)).toEqual([NAME])
  })
})

describe("PgClaimStore.cleanupExpired", () => {
  it("deletes rows past deadline + grace, keeps in-window rows, respects the batch bound", async () => {
    // Synthetic caller-clock epochs put deadlines far in the DB clock's past.
    const t0 = 2_000_000
    for (const [key, nonce] of [
      ["expired-1", 1n],
      ["expired-2", 2n],
      ["expired-3", 3n],
    ] as const) {
      await store.reserve(params({ keyId: key, nonce, nowSeconds: t0 }))
    }
    // A genuinely in-window row: deadline sits in the DB clock's future.
    await store.reserve(
      params({ keyId: "live", nonce: 4n, nowSeconds: Math.floor(Date.now() / 1000) }),
    )

    // The sweep needs both clocks to agree: age created_at past the grace window as well.
    await pool.query(
      "UPDATE domain_claims SET created_at = now() - interval '48 hours' WHERE key_id <> 'live'",
    )

    expect(await store.cleanupExpired(2)).toBe(2)
    expect(await store.cleanupExpired(10)).toBe(1)
    const rows = await pool.query("SELECT key_id FROM domain_claims")
    expect(rows.rows.map((r) => r.key_id)).toEqual(["live"])
  })

  it("never sweeps a freshly-created row, however far behind the chain clock runs", async () => {
    // A lagging L1 head signs deadlines deep in the DB clock's past; wall-clock row age is what
    // keeps the grant alive.
    await store.reserve(params({ keyId: "chain-lagged", nonce: 1n, nowSeconds: 2_000_000 }))
    expect(await store.cleanupExpired()).toBe(0)
    const rows = await pool.query("SELECT COUNT(*)::int AS n FROM domain_claims")
    expect(rows.rows[0].n).toBe(1)
  })

  it("never sweeps a row reissued against a lagging chain clock", async () => {
    const t0 = 2_000_000
    await store.reserve(params({ nonce: 1n, nowSeconds: t0, validityWindowSeconds: 10 }))
    // Age the first cycle past both floors, then reissue: the new cycle is live on chain time
    // even though its deadline is still far behind DB wall time.
    await pool.query("UPDATE domain_claims SET created_at = now() - interval '48 hours'")
    // Past both the deadline and the lease, so this is a reissue rather than an inflight repeat.
    const reissued = await store.reserve(
      params({ nonce: 2n, nowSeconds: t0 + 500, validityWindowSeconds: 10 }),
    )
    expect(reissued.kind).toBe("reserved")

    expect(await store.cleanupExpired()).toBe(0)
    const rows = await pool.query("SELECT COUNT(*)::int AS n FROM domain_claims")
    expect(rows.rows[0].n).toBe(1)
  })

  it("absorbs a sweep deleting the row between the conflicting insert and the lock", async () => {
    const t0 = 2_000_000
    await store.reserve(params({ nonce: 1n, nowSeconds: t0 }))
    const blocker = await pool.connect()
    try {
      // Hold the row lock so the reserve parks on its FOR UPDATE, then delete underneath it:
      // pins the delete inside the window ON CONFLICT leaves open. The retry's insert wins.
      await blocker.query("BEGIN")
      await blocker.query("SELECT 1 FROM domain_claims WHERE key_id = $1 FOR UPDATE", [KEY])
      const raced = store.reserve(params({ nonce: 2n, nowSeconds: t0 }))
      await new Promise((r) => setTimeout(r, 100))
      await blocker.query("DELETE FROM domain_claims")
      await blocker.query("COMMIT")
      expect((await raced).kind).toBe("reserved")
    } finally {
      blocker.release()
    }
  })
})
