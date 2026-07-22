import { afterAll, beforeEach, describe, expect, it } from "vitest"
import type { Address, Hex } from "viem"

import { createPool } from "../src/db/pool.js"
import { PgClaimStore, type ReserveSponsorshipParams } from "../src/stores/PgClaimStore.js"

const pool = createPool()
const store = new PgClaimStore(pool)

const NAME = (n: string): Hex => (`0x${n.repeat(32)}`) as Hex
const ACCT_A = (`0x${"aa".repeat(20)}`) as Address
const ACCT_B = (`0x${"bb".repeat(20)}`) as Address
const FP1 = (`0x${"11".repeat(32)}`) as Hex
const FP2 = (`0x${"22".repeat(32)}`) as Hex
const PD = (`0x${"dd".repeat(40)}`) as Hex
const KEY = "device-sp-1"

function params(over: Partial<ReserveSponsorshipParams> = {}): ReserveSponsorshipParams {
  return {
    keyId: KEY,
    nameHash: NAME("11"),
    account: ACCT_A,
    userOpHash: FP1,
    nowSeconds: Math.floor(Date.now() / 1000),
    validityWindowSeconds: 180,
    leaseSeconds: 120,
    maxAttempts: 5,
    quotaPerDevice: 3,
    ...over,
  }
}

beforeEach(async () => {
  await pool.query("TRUNCATE sponsorship_claims")
})

afterAll(async () => {
  await pool.end()
})

describe("PgClaimStore — sponsorship_claims", () => {
  it("reserve -> finalize issues; a same-fingerprint in-window repeat replays the grant", async () => {
    const res = await store.reserveSponsorship(params())
    expect(res.kind).toBe("reserved")
    if (res.kind !== "reserved") throw new Error("expected reserved")

    const fin = await store.finalizeSponsorship(KEY, NAME("11"), res.validUntil, PD, FP1)
    expect(fin.kind).toBe("finalized")

    const replay = await store.reserveSponsorship(params())
    expect(replay.kind).toBe("issued")
    if (replay.kind === "issued") expect(replay.paymasterAndData).toBe(PD)
  })

  it("a different-fingerprint in-window repeat conflicts; the live grant is never re-minted", async () => {
    const res = await store.reserveSponsorship(params())
    if (res.kind !== "reserved") throw new Error("expected reserved")
    await store.finalizeSponsorship(KEY, NAME("11"), res.validUntil, PD, FP1)

    // The first paymaster sig is still live and can't be revoked, so a repeat with a
    // changed op (different fingerprint) must be refused — not signed into a second grant.
    const repeat = await store.reserveSponsorship(params({ userOpHash: FP2 }))
    expect(repeat.kind).toBe("conflict")

    // The exact same op still replays the one live grant.
    const replay = await store.reserveSponsorship(params({ userOpHash: FP1 }))
    expect(replay.kind).toBe("issued")
  })

  it("two concurrent first reserves never raise a PK violation", async () => {
    const [r1, r2] = await Promise.all([
      store.reserveSponsorship(params()),
      store.reserveSponsorship(params()),
    ])
    expect([r1.kind, r2.kind].filter((k) => k === "reserved").length).toBe(1)
  })

  it("an abandoned lease re-drives with the same window and still finalizes", async () => {
    const t0 = 2_000_000
    const first = await store.reserveSponsorship(params({ nowSeconds: t0, leaseSeconds: 5 }))
    if (first.kind !== "reserved") throw new Error("expected reserved")

    const redrive = await store.reserveSponsorship(params({ nowSeconds: t0 + 10, leaseSeconds: 5 }))
    expect(redrive.kind).toBe("reserved")
    if (redrive.kind === "reserved") expect(redrive.validUntil).toBe(first.validUntil)

    const fin = await store.finalizeSponsorship(KEY, NAME("11"), first.validUntil, PD, FP1)
    expect(fin.kind).toBe("finalized")
  })

  it("a stale finalize after a post-expiry reissue is superseded", async () => {
    const t0 = 3_000_000
    const first = await store.reserveSponsorship(
      params({ nowSeconds: t0, validityWindowSeconds: 10, leaseSeconds: 5 }),
    )
    if (first.kind !== "reserved") throw new Error("expected reserved")

    const reissue = await store.reserveSponsorship(
      params({ nowSeconds: t0 + 100, validityWindowSeconds: 10, leaseSeconds: 5 }),
    )
    expect(reissue.kind).toBe("reserved")
    if (reissue.kind !== "reserved") throw new Error("expected reserved")
    expect(reissue.validUntil).not.toBe(first.validUntil)

    const stale = await store.finalizeSponsorship(KEY, NAME("11"), first.validUntil, PD, FP1)
    expect(stale.kind).toBe("superseded")
    const fresh = await store.finalizeSponsorship(KEY, NAME("11"), reissue.validUntil, PD, FP1)
    expect(fresh.kind).toBe("finalized")
  })

  it("post-expiry reissue is capped by maxAttempts -> exhausted", async () => {
    const t0 = 5_000_000
    const common = { validityWindowSeconds: 10, leaseSeconds: 5, maxAttempts: 2 }
    await store.reserveSponsorship(params({ nowSeconds: t0, ...common }))
    const second = await store.reserveSponsorship(params({ nowSeconds: t0 + 100, ...common }))
    expect(second.kind).toBe("reserved")
    const third = await store.reserveSponsorship(params({ nowSeconds: t0 + 200, ...common }))
    expect(third.kind).toBe("exhausted")
  })

  it("a repeat with a different account conflicts", async () => {
    await store.reserveSponsorship(params({ account: ACCT_A }))
    const conflict = await store.reserveSponsorship(params({ account: ACCT_B }))
    expect(conflict.kind).toBe("conflict")
  })

  it("enforces the per-device distinct-name quota; replays/conflicts don't burn it", async () => {
    const now = Math.floor(Date.now() / 1000)
    const r1 = await store.reserveSponsorship(params({ nameHash: NAME("a1"), quotaPerDevice: 2, nowSeconds: now }))
    const r2 = await store.reserveSponsorship(params({ nameHash: NAME("a2"), quotaPerDevice: 2, nowSeconds: now }))
    expect(r1.kind).toBe("reserved")
    expect(r2.kind).toBe("reserved")

    const overQuota = await store.reserveSponsorship(
      params({ nameHash: NAME("a3"), quotaPerDevice: 2, nowSeconds: now }),
    )
    expect(overQuota.kind).toBe("quota_exceeded")

    // An existing name is not a new name -> resolved on its own row, never blocked by quota.
    const existing = await store.reserveSponsorship(params({ nameHash: NAME("a1"), quotaPerDevice: 2, nowSeconds: now }))
    expect(existing.kind).not.toBe("quota_exceeded")
  })

  it("hasLiveSponsorshipGrant matches only an issued, in-window row with the exact fingerprint", async () => {
    const now = Math.floor(Date.now() / 1000)

    // Reserved-only: no grant exists yet.
    const res = await store.reserveSponsorship(params({ nowSeconds: now }))
    if (res.kind !== "reserved") throw new Error("expected reserved")
    expect(await store.hasLiveSponsorshipGrant(KEY, NAME("11"), FP1, now)).toBe(false)

    await store.finalizeSponsorship(KEY, NAME("11"), res.validUntil, PD, FP1)
    expect(await store.hasLiveSponsorshipGrant(KEY, NAME("11"), FP1, now)).toBe(true)
    // A different op's fingerprint is not a replay of this grant.
    expect(await store.hasLiveSponsorshipGrant(KEY, NAME("11"), FP2, now)).toBe(false)
    // Past validUntil the grant is dead — a repeat is a reissue, not a replay.
    expect(await store.hasLiveSponsorshipGrant(KEY, NAME("11"), FP1, Number(res.validUntil))).toBe(false)
  })
})
