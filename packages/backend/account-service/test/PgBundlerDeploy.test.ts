import { afterAll, beforeEach, describe, expect, it } from "vitest"
import type { Address } from "viem"

import { createPool } from "../src/db/pool.js"
import { PgClaimStore, type ReserveDeployParams } from "../src/stores/PgClaimStore.js"

// reserveDeploy caps the distinct bootstraps one attested device can deploy, so it
// can't loop the unrefunded, operator-EOA-paid /bundler/deploy and drain the EOA.
const pool = createPool()
const store = new PgClaimStore(pool)

const KEY = "device-dep-1"
// A distinct 20-byte bootstrap address from a 2-hex-char seed.
const boot = (n: string): Address => (`0x${n.repeat(20)}`) as Address

function params(over: Partial<ReserveDeployParams> = {}): ReserveDeployParams {
  return { keyId: KEY, bootstrap: boot("a1"), quotaPerDevice: 3, ...over }
}

beforeEach(async () => {
  await pool.query("TRUNCATE bundler_deploys")
})

afterAll(async () => {
  await pool.end()
})

describe("PgClaimStore.reserveDeploy", () => {
  it("a first deploy for a device under quota is reserved", async () => {
    expect((await store.reserveDeploy(params())).kind).toBe("reserved")
  })

  it("re-reserving the SAME bootstrap is idempotent (already) and does not consume quota", async () => {
    expect((await store.reserveDeploy(params({ bootstrap: boot("01") }))).kind).toBe("reserved")
    // Same bootstrap again - a retry of a known deploy, not a new account.
    expect((await store.reserveDeploy(params({ bootstrap: boot("01") }))).kind).toBe("already")
    // Two MORE distinct bootstraps still fit under quota=3 -> the retry burned no slot.
    expect((await store.reserveDeploy(params({ bootstrap: boot("02") }))).kind).toBe("reserved")
    expect((await store.reserveDeploy(params({ bootstrap: boot("03") }))).kind).toBe("reserved")
  })

  it("distinct bootstraps beyond the per-device quota are refused", async () => {
    for (const b of ["01", "02", "03"]) {
      expect((await store.reserveDeploy(params({ bootstrap: boot(b) }))).kind).toBe("reserved")
    }
    expect((await store.reserveDeploy(params({ bootstrap: boot("04") }))).kind).toBe("quota_exceeded")
  })

  it("the quota is per-device - a different keyId has its own budget", async () => {
    for (const b of ["01", "02", "03"]) await store.reserveDeploy(params({ bootstrap: boot(b) }))
    expect((await store.reserveDeploy(params({ bootstrap: boot("04") }))).kind).toBe("quota_exceeded")
    // A different attested device is unaffected.
    expect(
      (await store.reserveDeploy(params({ keyId: "device-dep-2", bootstrap: boot("04") }))).kind,
    ).toBe("reserved")
  })

  it("two concurrent first reserves of the same bootstrap never raise a PK violation", async () => {
    const [r1, r2] = await Promise.all([store.reserveDeploy(params()), store.reserveDeploy(params())])
    // The per-device advisory lock serializes them: one inserts (reserved), the other
    // sees it already present (already) - no duplicate-key error, no double count.
    expect([r1.kind, r2.kind].sort()).toEqual(["already", "reserved"])
  })
})
