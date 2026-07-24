import { describe, expect, it } from "vitest"
import type { Address } from "viem"

import { BundlerService } from "../src/services/bundler/bundler_service.js"
import type { ReserveDeployParams, ReserveDeployResult } from "../src/stores/PgClaimStore.js"

const BOOT = ("0x" + "a1".repeat(20)) as Address
const KEY = "device-x"

// Build a BundlerService whose chain clients throw if touched, so we can prove the
// quota gate short-circuits BEFORE any on-chain (gas-spending) work. `calls` records
// what was reached.
function makeService(reserve: ReserveDeployResult, calls: string[]) {
  const chainProxy = new Proxy(
    {},
    {
      get: (_t, prop) => () => {
        calls.push(`chain:${String(prop)}`)
        throw new Error(`chain touched: ${String(prop)}`)
      },
    },
  )
  const deploys = {
    reserveDeploy: async (p: ReserveDeployParams): Promise<ReserveDeployResult> => {
      calls.push(`reserveDeploy:${p.keyId}:${p.bootstrap}:${p.quotaPerDevice}`)
      return reserve
    },
  }
  const config = { factory: ("0x" + "ff".repeat(20)) as Address, deployQuotaPerDevice: 3 } as never
  return new BundlerService(
    config,
    chainProxy as never, // walletClient
    chainProxy as never, // publicClient
    ("0x" + "bb".repeat(20)) as Address, // beneficiary (bundler EOA)
    (async (_k: Address, fn: () => Promise<unknown>) => fn()) as never, // withAccountLock
    deploys as never,
  )
}

describe("BundlerService.deploy - per-device quota", () => {
  it("refuses with HTTP 429 when the device is over quota, before any chain work", async () => {
    const calls: string[] = []
    const svc = makeService({ kind: "quota_exceeded" }, calls)

    await expect(svc.deploy(BOOT, KEY)).rejects.toMatchObject({ status: 429 })

    // The gate consulted reserveDeploy and then stopped - no chain method was touched.
    expect(calls.some((c) => c.startsWith("reserveDeploy:"))).toBe(true)
    expect(calls.filter((c) => c.startsWith("chain:"))).toEqual([])
  })

  it("passes the App-Attest keyId, bootstrap, and configured quota to reserveDeploy", async () => {
    const calls: string[] = []
    // `reserved` lets it past the gate and into chain work (which the fake makes throw) -
    // we only assert the gate handed the right args to the quota store.
    const svc = makeService({ kind: "reserved" }, calls)

    await expect(svc.deploy(BOOT, KEY)).rejects.toThrow()
    expect(calls[0]).toBe(`reserveDeploy:${KEY}:${BOOT}:3`)
  })
})
